-- Retired versions are kept out of what is searched and read, in the database rather than in a
-- prompt (2026-12-10, handoff §58). Safe to run twice. Paste into the Supabase SQL editor once.
--
-- WHAT IT CHANGES
--   1. documents gains `status` ('current' | 'retired'), `retired_on` and `retired_by` (the
--      ruling that retired it; the rulings table comes with the next migration, so this is a
--      plain uuid for now). Every document typed Archive is marked retired. Nothing is deleted
--      and no document's text, title or type is touched.
--   2. A trigger keeps type and status together from now on: a document typed Archive becomes
--      retired; typed out of Archive again it becomes current -- unless a ruling retired it
--      (retired_by set), which only a ruling can undo.
--   3. match_content_chunks() and search_everything() are replaced. Each takes a new last
--      argument, p_include_history (default false), and by default leaves out retired documents
--      and set-aside ("stale") scene-sketch versions. Both return a new `retired` column, so a
--      history search can mark what it shows. Existing callers keep working unchanged: the new
--      argument has a default, and the apps read columns by name.
--
-- WHEN TO PASTE: any time. It needs only what is already applied (20260821 retrieval, 20260826
-- pages, 20260830b treatments). If 20261012_assistant_library is pasted later, nothing here has
-- to be run again.
--
-- RISK: low. Columns are added with a default, so nothing reading documents breaks. The two
-- functions are dropped and recreated in one transaction (the SQL editor runs a paste as one),
-- so no caller sees them missing; their bodies are the current ones plus the history filter.

-- 1. The columns -------------------------------------------------------------------------------
alter table public.documents add column if not exists status text not null default 'current';
alter table public.documents add column if not exists retired_on timestamptz;
alter table public.documents add column if not exists retired_by uuid;

do $$
begin
  alter table public.documents add constraint documents_status_check check (status in ('current', 'retired'));
exception when duplicate_object then null;
end $$;

-- Archive means retired: every Archive document now, dated by its last change.
update public.documents
   set status = 'retired', retired_on = coalesce(retired_on, updated_at, now())
 where type = 'Archive' and status = 'current';

create index if not exists documents_project_status_idx on public.documents (project_id, status);

-- 2. Type and status kept together -------------------------------------------------------------
create or replace function public.documents_archive_status()
returns trigger
language plpgsql
as $fn$
begin
  if new.type = 'Archive' and new.status = 'current'
     and (tg_op = 'INSERT' or old.type is distinct from 'Archive') then
    new.status := 'retired';
    new.retired_on := coalesce(new.retired_on, now());
  elsif tg_op = 'UPDATE' and old.type = 'Archive' and new.type is distinct from 'Archive'
     and old.status = 'retired' and new.status = 'retired' and new.retired_by is null then
    new.status := 'current';
    new.retired_on := null;
  end if;
  return new;
end
$fn$;

drop trigger if exists documents_archive_status on public.documents;
create trigger documents_archive_status
  before insert or update on public.documents
  for each row execute function public.documents_archive_status();

-- 3a. Semantic search -------------------------------------------------------------------------
-- A document chunk is history when its document is retired. A scene chunk (source_id is the
-- scene sketch) is history when the sketch has no live version: the index stores a sketch's live
-- text, and one with only set-aside versions has nothing current to offer.
drop function if exists public.match_content_chunks(uuid, vector, int, text);
drop function if exists public.match_content_chunks(uuid, vector, int, text, boolean);

create or replace function public.match_content_chunks(
  p_project_id uuid,
  p_query_embedding vector(1024),
  p_match_count int default 15,
  p_source_type text default null,
  p_include_history boolean default false
)
returns table (
  id uuid,
  source_type text,
  source_id uuid,
  source_title text,
  chunk_index int,
  content text,
  similarity float,
  retired boolean
)
language sql
stable
as $$
  with h as (
    select c.*,
           (   (c.source_type = 'document' and exists (
                  select 1 from public.documents d where d.id = c.source_id and d.status = 'retired'))
            or (c.source_type = 'scene' and not exists (
                  select 1 from public.treatment_versions v where v.treatment_id = c.source_id and v.status = 'live'))
           ) as retired
      from public.content_chunks c
     where c.project_id = p_project_id
       and c.embedding is not null
       and (p_source_type is null or c.source_type = p_source_type)
  )
  select h.id, h.source_type, h.source_id, h.source_title, h.chunk_index, h.content,
         1 - (h.embedding <=> p_query_embedding) as similarity,
         h.retired
    from h
   where p_include_history or not h.retired
   order by h.embedding <=> p_query_embedding
   limit greatest(1, least(p_match_count, 50));
$$;

-- 3b. Exact-word search -------------------------------------------------------------------------
-- The body is 20260830b's, unchanged but for: documents report their status, every row says
-- whether it is retired, and by default retired documents and stale sketch versions are left out.
-- The ORDER BY is still by position (rank, then recency): see 20260830b for why.
drop function if exists public.search_everything(uuid, text);
drop function if exists public.search_everything(uuid, text, boolean);

create or replace function public.search_everything(p_project_id uuid, p_query text, p_include_history boolean default false)
returns table (
  kind       text,
  id         uuid,
  parent_id  uuid,
  title      text,
  snippet    text,
  rank       real,
  at         timestamptz,
  status     text,
  retired    boolean
)
language sql
stable
security invoker
set search_path = public
as $fn$
  with q as (select websearch_to_tsquery('english', p_query) as ts),
  owns as (
    select 1 from public.projects p
     where p.id = p_project_id and p.user_id = auth.uid()
  )
  select 'page'::text as kind, n.id as id, null::uuid as parent_id,
         nullif(trim(split_part(regexp_replace(coalesce(n.content, ''), '^\s+', ''), E'\n', 1)), '') as title,
         ts_headline('english', coalesce(n.content, ''), q.ts,
                     'MaxFragments=2,MinWords=8,MaxWords=22,StartSel=<mark>,StopSel=</mark>') as snippet,
         ts_rank(n.search, q.ts) as rank,
         coalesce(n.updated_at, n.created_at) as at,
         null::text as status,
         false as retired
    from public.sticky_notes n, q
   where n.project_id = p_project_id and n.search @@ q.ts and exists (select 1 from owns)

  union all
  select 'chapter', c.id, null::uuid, c.title,
         ts_headline('english', coalesce(c.content, ''), q.ts,
                     'MaxFragments=2,MinWords=8,MaxWords=22,StartSel=<mark>,StopSel=</mark>'),
         ts_rank(c.search, q.ts), c.updated_at, null::text, false
    from public.chapters c, q
   where c.project_id = p_project_id and c.search @@ q.ts and exists (select 1 from owns)

  union all
  select 'scene', s.id, s.chapter_id, s.title,
         ts_headline('english', coalesce(s.summary, ''), q.ts,
                     'MaxFragments=2,MinWords=8,MaxWords=22,StartSel=<mark>,StopSel=</mark>'),
         ts_rank(s.search, q.ts), s.updated_at, null::text, false
    from public.scenes s, q
   where s.project_id = p_project_id and s.search @@ q.ts and exists (select 1 from owns)

  union all
  select 'document', d.id, null::uuid, d.title,
         ts_headline('english', coalesce(d.content, ''), q.ts,
                     'MaxFragments=2,MinWords=8,MaxWords=22,StartSel=<mark>,StopSel=</mark>'),
         ts_rank(d.search, q.ts), d.updated_at, d.status, d.status = 'retired'
    from public.documents d, q
   where d.project_id = p_project_id and d.search @@ q.ts and exists (select 1 from owns)
     and (p_include_history or d.status <> 'retired')

  union all
  select 'treatment', v.id, v.treatment_id,
         coalesce(nullif(trim(t.title), ''),
                  nullif(trim(split_part(regexp_replace(coalesce(v.content, ''), '^\s+', ''), E'\n', 1)), '')),
         ts_headline('english', coalesce(v.content, ''), q.ts,
                     'MaxFragments=2,MinWords=8,MaxWords=22,StartSel=<mark>,StopSel=</mark>'),
         ts_rank(v.search, q.ts), coalesce(v.updated_at, v.created_at), v.status, v.status = 'stale'
    from public.treatment_versions v
    join public.treatments t on t.id = v.treatment_id, q
   where v.project_id = p_project_id and v.search @@ q.ts and exists (select 1 from owns)
     and (p_include_history or v.status <> 'stale')

  order by 6 desc, 7 desc nulls last
  limit 200;
$fn$;

comment on function public.search_everything(uuid, text, boolean) is
  'Full-text search across pages, chapters, scenes, documents and scene-sketch versions. Leaves out retired documents and stale versions unless p_include_history (handoff §58).';
