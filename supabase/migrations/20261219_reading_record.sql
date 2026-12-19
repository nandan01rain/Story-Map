-- The reading record (impact build R3, handoff §68). Re-runnable: every step checks before it acts, and
-- the whole file is one transaction, so it either lands complete or changes nothing.
--
-- Run supabase/checks/20261219_precheck.sql first: it only reads, and says whether existing rows fit.
-- Undo with supabase/reverse/20261219_reading_record_reverse.sql.
--
-- What it does:
--   1. graph_nodes and graph_edges become the record a reading pass writes to. New columns: branch_id
--      (null = main), status (candidate | confirmed | dismissed | superseded), quote (the scene's own words),
--      source_type + source_id (which scene or chapter), source_hash, model, story_time, item_key; and on
--      nodes cast_id, which ties a character here to the writer's own Characters list (one roster, not two).
--      Existing rows: what was made or corrected by hand counts as confirmed, anything extracted is a candidate.
--   2. ONE unique key per table, (project_id, branch_id, item_key), in place of four partial ones. A plain
--      column list, so the apps' upserts can name it, and NULLS NOT DISTINCT, so main (null) is one branch.
--      item_key is always computed by a trigger from the row itself, never by the caller, so it is right after
--      a rename and after a backup is restored under new ids.
--   3. scene_reads: one row per scene text and model that was sent. This is what makes a run resumable and an
--      unchanged scene free. Numbers only, except for the trial (column trial), so the writer can see what was
--      thrown away and say what should not have been.
--   4. Functions: reading_queue (what there is to read), claim_reading, record_reading (one scene's items, all
--      or none), decide_reading (the writer's confirm / edit / drop), merge_graph_entity.
--   5. character_graph() and its pair view leave out what is dismissed, superseded, on a branch, or read from a
--      scene sketch (a sketch has no chapter, so it has no place on the braid). Otherwise as 20260825.
--      The pair view now also obeys row-level security; before, it did not.
--
-- Nothing is deleted, and nothing here sends anything anywhere.

begin;

-- ---------------------------------------------------------------- 0. refuse early, in plain words
do $$
declare n int;
begin
  if current_setting('server_version_num')::int < 150000 then
    raise exception 'This needs Postgres 15 or later (this is %). Nothing was changed.', current_setting('server_version');
  end if;
  if to_regclass('public.graph_nodes') is null or to_regclass('public.storyboard_cast') is null or to_regclass('public.treatment_versions') is null then
    raise exception 'Run 20260821b_character_graph.sql, 20260830b_treatments.sql and 20261011b_storyboard_wall.sql first. Nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'graph_nodes' and column_name = 'item_key') then
    select count(*) into n from (
      select 1 from public.graph_nodes where node_type = 'event' and properties ->> 'chapter_id' is not null
       group by project_id, properties ->> 'chapter_id', coalesce(properties ->> 'scene_id', '') having count(*) > 1
      union all
      select 1 from public.graph_nodes where node_type in ('character', 'location', 'faction')
       group by project_id, node_type, lower(label) having count(*) > 1) d;
    if n > 0 then
      raise exception '% group(s) of duplicate graph rows do not fit the new key. Run supabase/checks/20261219_precheck.sql to see how many of each. Nothing was changed.', n;
    end if;
  end if;
end $$;

-- ---------------------------------------------------------------- 1. the columns
alter table public.graph_nodes
  add column if not exists branch_id   uuid,
  add column if not exists status      text,
  add column if not exists quote       text,
  add column if not exists source_type text,
  add column if not exists source_id   uuid,
  add column if not exists source_hash text,
  add column if not exists model       text,
  add column if not exists story_time  numeric,
  add column if not exists cast_id     uuid references public.storyboard_cast (id) on delete set null,
  add column if not exists item_key    text;

alter table public.graph_edges
  add column if not exists branch_id   uuid,
  add column if not exists status      text,
  add column if not exists quote       text,
  add column if not exists source_type text,
  add column if not exists source_id   uuid,
  add column if not exists source_hash text,
  add column if not exists model       text,
  add column if not exists story_time  numeric,
  add column if not exists item_key    text;

comment on column public.graph_nodes.status is
  'candidate (read, not yet looked at) | confirmed (by the writer) | dismissed (by the writer) | superseded '
  '(a later reading of the same scene no longer says it). A reading never confirms anything it found.';
comment on column public.graph_nodes.story_time is
  'For an event: when its source happens, copied from chapters.story_time and kept in step by a trigger. '
  'Null means "use chapter order, or the sketch''s place in the saga".';

-- Coming back after the reverse script: pick up what it folded into properties.
update public.graph_nodes n set
  status = n.properties #>> '{r3,status}', quote = n.properties #>> '{r3,quote}',
  source_type = n.properties #>> '{r3,source_type}', source_id = (n.properties #>> '{r3,source_id}')::uuid,
  source_hash = n.properties #>> '{r3,source_hash}', model = n.properties #>> '{r3,model}',
  story_time = (n.properties #>> '{r3,story_time}')::numeric,
  cast_id = (select c.id from public.storyboard_cast c where c.id = (n.properties #>> '{r3,cast_id}')::uuid),
  properties = n.properties - 'r3'
where n.properties ? 'r3';
update public.graph_edges e set
  status = e.properties #>> '{r3,status}', quote = e.properties #>> '{r3,quote}',
  source_type = e.properties #>> '{r3,source_type}', source_id = (e.properties #>> '{r3,source_id}')::uuid,
  source_hash = e.properties #>> '{r3,source_hash}', model = e.properties #>> '{r3,model}',
  story_time = (e.properties #>> '{r3,story_time}')::numeric, properties = e.properties - 'r3'
where e.properties ? 'r3';

-- ---------------------------------------------------------------- 2. the key, kept by a trigger
create or replace function public.graph_node_key() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.node_type = 'event' and new.source_id is null
     and (new.properties ->> 'chapter_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    new.source_type := 'chapter';
    new.source_id := (new.properties ->> 'chapter_id')::uuid;
  end if;
  if new.status is null then
    new.status := case when new.source = 'extracted' then 'candidate' else 'confirmed' end;
  elsif tg_op = 'UPDATE' and new.status = 'candidate' and old.source = 'extracted' and new.source = 'manual_override' then
    new.status := 'confirmed';  -- a correction by hand is the writer's word (an app from before this migration)
  end if;
  new.item_key := case
    when new.node_type = 'event' and new.source_id is not null
      then 'event:' || new.source_type || ':' || new.source_id || ':' || coalesce(new.properties ->> 'scene_id', '')
    when new.node_type = 'fact' and new.source_id is not null and new.properties ->> 'fact_key' is not null
      then 'fact:' || new.source_type || ':' || new.source_id || ':' || (new.properties ->> 'fact_key')
    when new.node_type in ('event', 'fact') then new.node_type || ':' || new.id
    else new.node_type || ':' || lower(new.label) end;
  return new;
end $$;

create or replace function public.graph_edge_key() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status is null then
    new.status := case when new.source = 'extracted' then 'candidate' else 'confirmed' end;
  elsif tg_op = 'UPDATE' and new.status = 'candidate' and old.source = 'extracted' and new.source = 'manual_override' then
    new.status := 'confirmed';
  end if;
  new.item_key := new.edge_type || ':' || new.from_node_id || ':' || new.to_node_id || ':' || coalesce(new.event_id::text, '');
  return new;
end $$;

drop trigger if exists graph_nodes_key on public.graph_nodes;
create trigger graph_nodes_key before insert or update on public.graph_nodes for each row execute function public.graph_node_key();
drop trigger if exists graph_edges_key on public.graph_edges;
create trigger graph_edges_key before insert or update on public.graph_edges for each row execute function public.graph_edge_key();

-- The backfill: touching a row runs the trigger.
update public.graph_nodes set status = status where item_key is null;
update public.graph_edges e set source_type = ev.source_type, source_id = ev.source_id
  from public.graph_nodes ev where ev.id = e.event_id and ev.source_id is not null and e.source_id is null;
update public.graph_edges set status = status where item_key is null;
-- What hangs off a chapter takes its story time (where 20260825 has run).
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'chapters' and column_name = 'story_time') then
    execute 'update public.graph_nodes n set story_time = c.story_time from public.chapters c
              where n.source_type = ''chapter'' and n.source_id = c.id and n.story_time is distinct from c.story_time';
    execute 'update public.graph_edges e set story_time = c.story_time from public.chapters c
              where e.source_type = ''chapter'' and e.source_id = c.id and e.story_time is distinct from c.story_time';
  end if;
end $$;

alter table public.graph_nodes alter column status set not null, alter column item_key set not null;
alter table public.graph_edges alter column status set not null, alter column item_key set not null;
-- (graph_nodes_source_check already exists: it is the original check on `source`.)
alter table public.graph_nodes drop constraint if exists graph_nodes_status_check;
alter table public.graph_nodes add constraint graph_nodes_status_check check (status in ('candidate', 'confirmed', 'dismissed', 'superseded'));
alter table public.graph_edges drop constraint if exists graph_edges_status_check;
alter table public.graph_edges add constraint graph_edges_status_check check (status in ('candidate', 'confirmed', 'dismissed', 'superseded'));
alter table public.graph_nodes drop constraint if exists graph_nodes_read_from_check;
alter table public.graph_nodes add constraint graph_nodes_read_from_check
  check ((source_type in ('chapter', 'treatment') and source_id is not null) or (source_type is null and source_id is null));
alter table public.graph_edges drop constraint if exists graph_edges_read_from_check;
alter table public.graph_edges add constraint graph_edges_read_from_check
  check ((source_type in ('chapter', 'treatment') and source_id is not null) or (source_type is null and source_id is null));

create unique index if not exists graph_nodes_item_key on public.graph_nodes (project_id, branch_id, item_key) nulls not distinct;
create unique index if not exists graph_edges_item_key on public.graph_edges (project_id, branch_id, item_key) nulls not distinct;
drop index if exists public.graph_nodes_character_label_idx;
drop index if exists public.graph_nodes_event_scope_idx;
drop index if exists public.graph_edges_scoped_key_idx;
drop index if exists public.graph_edges_unscoped_key_idx;

create index if not exists graph_nodes_time_idx on public.graph_nodes (project_id, branch_id, story_time);
create index if not exists graph_nodes_kind_idx on public.graph_nodes (project_id, branch_id, node_type);
create index if not exists graph_nodes_read_from_idx on public.graph_nodes (project_id, source_type, source_id);
create index if not exists graph_edges_time_idx on public.graph_edges (project_id, branch_id, story_time);
create index if not exists graph_edges_read_from_idx on public.graph_edges (project_id, source_type, source_id);

-- Marking when a chapter happens moves what was read from it.
create or replace function public.graph_follow_story_time() returns trigger
language plpgsql set search_path = public as $$
begin
  update public.graph_nodes set story_time = new.story_time where project_id = new.project_id and source_type = 'chapter' and source_id = new.id;
  update public.graph_edges set story_time = new.story_time where project_id = new.project_id and source_type = 'chapter' and source_id = new.id;
  return null;
end $$;
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'chapters' and column_name = 'story_time') then
    execute 'drop trigger if exists chapters_graph_story_time on public.chapters';
    execute 'create trigger chapters_graph_story_time after update of story_time on public.chapters
             for each row when (old.story_time is distinct from new.story_time) execute function public.graph_follow_story_time()';
  end if;
end $$;

-- ---------------------------------------------------------------- 3. what has been read
create table if not exists public.scene_reads (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id     uuid not null references public.projects (id) on delete cascade,
  branch_id      uuid,
  source_type    text not null check (source_type in ('chapter', 'treatment')),
  source_id      uuid not null,
  source_hash    text not null,
  model          text not null,          -- provider:model, as the capability reports key it
  status         text not null default 'reading' check (status in ('reading', 'waiting', 'read', 'failed')),
  attempts       integer not null default 0,
  chars          integer not null default 0,
  found          integer not null default 0,
  kept           integer not null default 0,
  discarded      integer not null default 0,
  reasons        jsonb not null default '{}'::jsonb,   -- why items were discarded, as counts; never their text
  input_tokens   integer not null default 0,
  output_tokens  integer not null default 0,
  error          text check (error is null or length(error) <= 300),
  -- Only for the five-scene trial, null for every other read: {replies: [what the model answered], dropped: [what was
  -- thrown away, why, and whether the writer says it should have been kept]}. This one holds scene text.
  trial          jsonb,
  started_at     timestamptz not null default now(),
  finished_at    timestamptz
);
create unique index if not exists scene_reads_key on public.scene_reads (project_id, branch_id, source_type, source_id, source_hash, model) nulls not distinct;

alter table public.scene_reads enable row level security;
drop policy if exists scene_reads_own on public.scene_reads;
create policy scene_reads_own on public.scene_reads
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on table public.scene_reads to authenticated;

-- ---------------------------------------------------------------- 4. the functions
-- Every source there is, one row each: the newest LIVE version of a scene sketch, and every chapter with
-- prose. A sketch that became a chapter with prose is not read twice. `why_not` names what is left out.
create or replace function public.reading_sources(p_project_id uuid, p_source_id uuid default null)
returns table (source_type text, source_id uuid, title text, body text, source_hash text, place int, seq numeric, other_live int, why_not text)
language sql stable set search_path = public as $$
  with live as (
    select v.treatment_id, v.content, row_number() over (partition by v.treatment_id order by v.created_at desc, v.id) as n,
           count(*) over (partition by v.treatment_id) as live_count
      from treatment_versions v where v.project_id = p_project_id and v.status = 'live'
  ),
  sketches as (
    select 'treatment'::text as source_type, t.id as source_id, coalesce(btrim(t.title), '') as title,
           coalesce(l.content, '') as body, 0 as place, t."position" as seq, greatest(coalesce(l.live_count, 0) - 1, 0)::int as other_live,
           case when l.treatment_id is null then 'set aside: it has no live version'
                when btrim(coalesce(l.content, '')) = '' then 'empty'
                when t.became_type = 'chapter' and exists (select 1 from chapters c where c.id = t.became_id and c.project_id = p_project_id and btrim(coalesce(c.content, '')) <> '')
                  then 'became a chapter, which is read instead' end as why_not
      from treatments t left join live l on l.treatment_id = t.id and l.n = 1
     where t.project_id = p_project_id
  ),
  prose as (
    select 'chapter'::text, c.id, coalesce(c.title, ''), coalesce(c.content, ''), 1,
           (coalesce(c.book, 0) * 1000000 + coalesce(c.act, 0) * 1000 + coalesce(c."order", 0))::numeric, 0,
           case when btrim(coalesce(c.content, '')) = '' then 'empty' end
      from chapters c where c.project_id = p_project_id
  )
  select s.source_type, s.source_id, s.title, s.body, md5(s.body), s.place, s.seq, s.other_live, s.why_not
    from (select * from sketches union all select * from prose) s
   where p_source_id is null or s.source_id = p_source_id
$$;

-- The queue, without the text, 1,000 rows at a time (the API stops a list there without saying so).
-- state: unread | changed | read | failed | reading | not_read.
create or replace function public.reading_queue(p_project_id uuid, p_branch_id uuid, p_model text, p_offset int default 0)
returns table (source_type text, source_id uuid, title text, chars int, source_hash text, place int, seq numeric, other_live int, why_not text,
               state text, attempts int, error text, found int, kept int, discarded int)
language sql stable set search_path = public as $$
  select s.source_type, s.source_id, s.title, length(s.body), s.source_hash, s.place, s.seq, s.other_live, s.why_not,
         case when s.why_not is not null then 'not_read'
              when r.status in ('read', 'failed') then r.status
              when r.status = 'reading' and r.started_at > now() - interval '5 minutes' then 'reading'
              when exists (select 1 from scene_reads o where o.project_id = p_project_id and o.branch_id is not distinct from p_branch_id
                             and o.source_type = s.source_type and o.source_id = s.source_id and o.model = p_model
                             and o.status = 'read' and o.source_hash <> s.source_hash) then 'changed'
              else 'unread' end,
         coalesce(r.attempts, 0), r.error, coalesce(r.found, 0), coalesce(r.kept, 0), coalesce(r.discarded, 0)
    from reading_sources(p_project_id) s
    left join scene_reads r on r.project_id = p_project_id and r.branch_id is not distinct from p_branch_id
     and r.source_type = s.source_type and r.source_id = s.source_id and r.source_hash = s.source_hash and r.model = p_model
   order by s.place, s.seq, s.source_id
   limit 1000 offset greatest(p_offset, 0)
$$;

-- What each model has done here: scenes read, what they took, what was kept and what failed the quote check.
create or replace function public.reading_totals(p_project_id uuid, p_branch_id uuid)
returns table (model text, scenes int, chars bigint, input_tokens bigint, output_tokens bigint, found bigint, kept bigint, discarded bigint, reasons jsonb)
language sql stable set search_path = public as $$
  with mine as (select * from scene_reads r where r.project_id = p_project_id and r.branch_id is not distinct from p_branch_id and r.status = 'read')
  select m.model, count(*)::int, sum(m.chars), sum(m.input_tokens), sum(m.output_tokens), sum(m.found), sum(m.kept), sum(m.discarded),
         (select coalesce(jsonb_object_agg(w.why, w.n), '{}'::jsonb)
            from (select e.key as why, sum(e.value::int) as n from mine x cross join lateral jsonb_each_text(x.reasons) e where x.model = m.model group by e.key) w)
    from mine m group by m.model order by m.model
$$;

-- Per scene, what waits for the writer and what has lost its line: {"<scene id>": {"waiting": n, "gone": n}}.
-- Counted as the screens show it: who is there, what passes between people, and each fact once.
create or replace function public.reading_waiting(p_project_id uuid, p_branch_id uuid)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_object_agg(s.source_id, jsonb_build_object('waiting', s.waiting, 'gone', s.gone)), '{}'::jsonb) from (
    select i.source_id, count(*) filter (where i.status = 'candidate') as waiting, count(*) filter (where i.status = 'confirmed' and i.needs_review) as gone from (
      select e.source_id, e.status, e.needs_review from graph_edges e
       where e.project_id = p_project_id and e.branch_id is not distinct from p_branch_id and e.source_id is not null and e.edge_type in ('PRESENT_AT', 'INTERACTS_WITH')
      union all
      select n.source_id, n.status, n.needs_review from graph_nodes n
       where n.project_id = p_project_id and n.branch_id is not distinct from p_branch_id and n.source_id is not null and n.node_type = 'fact'
    ) i group by i.source_id) s where s.waiting > 0 or s.gone > 0
$$;

-- Every name already known, in one value (a list would stop at the API's 1,000 rows): the writer's Characters
-- first, then names read and not dismissed. A name tied to the Characters list appears once, with its aliases.
create or replace function public.reading_roster(p_project_id uuid, p_branch_id uuid)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('node_id', r.node_id, 'cast_id', r.cast_id, 'kind', r.kind, 'name', r.name, 'aliases', r.aliases) order by r.cast_id is null, r.name), '[]'::jsonb)
    from (
      select n.id as node_id, c.id as cast_id, 'character'::text as kind, btrim(c.name) as name, coalesce(n.properties -> 'aliases', '[]'::jsonb) as aliases
        from storyboard_cast c left join graph_nodes n on n.cast_id = c.id and n.project_id = p_project_id and n.branch_id is not distinct from p_branch_id and n.status <> 'dismissed'
       where c.project_id = p_project_id and btrim(c.name) <> '' and (to_jsonb(c) ->> 'set_aside_at') is null
      union all
      select n.id, null, n.node_type, n.label, coalesce(n.properties -> 'aliases', '[]'::jsonb)
        from graph_nodes n
       where n.project_id = p_project_id and n.branch_id is not distinct from p_branch_id and n.node_type in ('character', 'location', 'faction')
         and n.status in ('candidate', 'confirmed') and n.cast_id is null
         and not (n.node_type = 'character' and exists (select 1 from storyboard_cast c where c.project_id = p_project_id and lower(btrim(c.name)) = lower(n.label) and (to_jsonb(c) ->> 'set_aside_at') is null))
    ) r
$$;

-- Take one scene to read it. False when it is already read, or another device has it.
create or replace function public.claim_reading(p_project_id uuid, p_branch_id uuid, p_source_type text, p_source_id uuid, p_hash text, p_model text)
returns boolean language plpgsql set search_path = public as $$
declare took int;
begin
  insert into scene_reads as r (project_id, branch_id, source_type, source_id, source_hash, model, status, attempts, started_at)
  values (p_project_id, p_branch_id, p_source_type, p_source_id, p_hash, p_model, 'reading', 1, now())
  on conflict (project_id, branch_id, source_type, source_id, source_hash, model) do update
     set status = 'reading', attempts = r.attempts + 1, started_at = now(), finished_at = null, error = null
   where r.status in ('failed', 'waiting') or (r.status = 'reading' and r.started_at <= now() - interval '5 minutes');
  get diagnostics took = row_count;
  return took = 1;
end $$;

-- One scene's items, all or none, in one transaction. The caller (reading.ts) has already held every quote
-- to the scene's words; this holds the rules about what a reading may touch:
--   * a candidate is added, refreshed, or (no longer said) superseded;
--   * confirmed, dismissed and hand-made or hand-corrected items are never changed. If the line a kept item
--     rests on has gone from the scene it is marked needs_review, and only the writer decides.
create or replace function public.record_reading(p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_project uuid := (p ->> 'project_id')::uuid;
  v_branch  uuid := (p ->> 'branch_id')::uuid;
  v_type    text := p ->> 'source_type';
  v_source  uuid := (p ->> 'source_id')::uuid;
  v_hash    text := p ->> 'source_hash';
  v_model   text := p ->> 'model';
  v_user    uuid := auth.uid();
  v_now     text;
  v_time    numeric;
  v_event   uuid;
  v_id      uuid;
  v_fact    uuid;
  v_status  text;
  v_gone    text[] := array(select jsonb_array_elements_text(coalesce(p -> 'quote_gone', '[]'::jsonb)));
  v_ids     jsonb := '{}'::jsonb;   -- name -> node id, for names not dismissed
  v_nodes   uuid[] := '{}';
  v_edges   uuid[] := '{}';
  x         jsonb;
  v_name    text;
  v_written int := 0;
  v_dropped int := 0;
  n         int;
begin
  if not exists (select 1 from projects pr where pr.id = v_project and pr.user_id = v_user) then
    raise exception 'That project is not this account''s.';
  end if;
  -- The scene must still say what was read.
  select s.source_hash into v_now from reading_sources(v_project, v_source) s where s.source_type = v_type;
  if v_now is distinct from v_hash then
    update scene_reads set status = 'failed', error = 'The scene changed while it was being read. Nothing was kept; the new text will be read.', finished_at = now()
     where project_id = v_project and branch_id is not distinct from v_branch and source_type = v_type and source_id = v_source and source_hash = v_hash and model = v_model;
    return jsonb_build_object('stale', true);
  end if;
  if v_type = 'chapter' then
    -- through jsonb, so a database without chapters.story_time still reads
    select (to_jsonb(c) ->> 'story_time')::numeric into v_time from chapters c where c.id = v_source;
  end if;

  -- The scene itself: the anchor everything hangs from. It is the writer's own scene, not something read.
  insert into graph_nodes as g (user_id, project_id, branch_id, node_type, label, properties, source, status, source_type, source_id, source_hash, model, story_time)
  values (v_user, v_project, v_branch, 'event', coalesce(nullif(p ->> 'title', ''), 'Untitled'),
          case when v_type = 'chapter' then jsonb_build_object('anchor', true, 'chapter_id', v_source) else jsonb_build_object('anchor', true) end,
          'extracted', 'confirmed', v_type, v_source, v_hash, v_model, v_time)
  on conflict (project_id, branch_id, item_key) do update
     set source_hash = excluded.source_hash, model = excluded.model, story_time = excluded.story_time, updated_at = now(),
         label = case when g.source = 'extracted' then excluded.label else g.label end
  returning id into v_event;

  -- Who and what is in it: characters, places, factions.
  for x in select value from jsonb_array_elements(coalesce(p -> 'entities', '[]'::jsonb)) loop
    v_id := null;
    if x ->> 'node_id' is not null then
      select id into v_id from graph_nodes
       where id = (x ->> 'node_id')::uuid and project_id = v_project and branch_id is not distinct from v_branch;
    elsif x ->> 'cast_id' is not null then
      select id into v_id from graph_nodes
       where cast_id = (x ->> 'cast_id')::uuid and project_id = v_project and branch_id is not distinct from v_branch limit 1;
    end if;
    if v_id is null and x ->> 'cast_id' is not null then
      -- The writer's own character, mirrored: theirs already, so not a candidate.
      insert into graph_nodes as g (user_id, project_id, branch_id, node_type, label, properties, source, status, cast_id)
      select v_user, v_project, v_branch, 'character', c.name, '{"aliases": [], "pov_eligible": false, "factions": []}'::jsonb, 'manual', 'confirmed', c.id
        from storyboard_cast c where c.id = (x ->> 'cast_id')::uuid and c.project_id = v_project
      on conflict (project_id, branch_id, item_key) do update
         set cast_id = coalesce(g.cast_id, excluded.cast_id), status = case when g.status in ('candidate', 'superseded') then 'confirmed' else g.status end
      returning id into v_id;
    elsif v_id is null then
      insert into graph_nodes as g (user_id, project_id, branch_id, node_type, label, properties, source, status, quote, source_type, source_id, source_hash, model, story_time, confidence)
      values (v_user, v_project, v_branch, x ->> 'kind', x ->> 'name',
              case when x ->> 'kind' = 'character' then '{"aliases": [], "pov_eligible": false, "factions": []}'::jsonb else '{}'::jsonb end,
              'extracted', 'candidate', x ->> 'quote', v_type, v_source, v_hash, v_model, v_time, (x ->> 'confidence')::real)
      on conflict (project_id, branch_id, item_key) do update set updated_at = g.updated_at
      returning id into v_id;
    end if;
    if v_id is null then continue; end if;
    -- A new name met again: its line is this scene's, if this is where it came from or it had been let go.
    update graph_nodes set status = 'candidate', quote = x ->> 'quote', source_type = v_type, source_id = v_source, source_hash = v_hash, model = v_model,
           story_time = v_time, confidence = (x ->> 'confidence')::real, updated_at = now()
     where id = v_id and source = 'extracted' and node_type <> 'event' and (status = 'superseded' or (status = 'candidate' and source_id = v_source));
    select status into v_status from graph_nodes where id = v_id;
    if v_status = 'dismissed' then continue; end if;
    v_ids := v_ids || jsonb_build_object(lower(x ->> 'name'), v_id);
    v_nodes := v_nodes || v_id;

    insert into graph_edges as g (user_id, project_id, branch_id, from_node_id, to_node_id, edge_type, event_id, properties, source, status, quote, source_type, source_id, source_hash, model, story_time, confidence)
    values (v_user, v_project, v_branch, v_id, v_event, 'PRESENT_AT', v_event, jsonb_build_object('as', x ->> 'kind'), 'extracted', 'candidate', x ->> 'quote',
            v_type, v_source, v_hash, v_model, v_time, (x ->> 'confidence')::real)
    on conflict (project_id, branch_id, item_key) do update
       set status = 'candidate', quote = excluded.quote, source_hash = excluded.source_hash, model = excluded.model, story_time = excluded.story_time,
           confidence = excluded.confidence, properties = excluded.properties, updated_at = now()
     where g.source = 'extracted' and g.status in ('candidate', 'superseded')
    returning id into v_id;
    if v_id is not null then v_edges := v_edges || v_id; v_written := v_written + 1; end if;
  end loop;

  -- Who did what to whom.
  for x in select value from jsonb_array_elements(coalesce(p -> 'interactions', '[]'::jsonb)) loop
    if v_ids ->> lower(x ->> 'from') is null or v_ids ->> lower(x ->> 'to') is null then continue; end if;
    v_id := null;
    insert into graph_edges as g (user_id, project_id, branch_id, from_node_id, to_node_id, edge_type, event_id, properties, source, status, quote, source_type, source_id, source_hash, model, story_time, confidence)
    values (v_user, v_project, v_branch, (v_ids ->> lower(x ->> 'from'))::uuid, (v_ids ->> lower(x ->> 'to'))::uuid, 'INTERACTS_WITH', v_event,
            jsonb_build_object('interaction_type', x ->> 'type', 'valence', x ->> 'valence', 'description', x ->> 'description'),
            'extracted', 'candidate', x ->> 'quote', v_type, v_source, v_hash, v_model, v_time, (x ->> 'confidence')::real)
    on conflict (project_id, branch_id, item_key) do update
       set status = 'candidate', quote = excluded.quote, source_hash = excluded.source_hash, model = excluded.model, story_time = excluded.story_time,
           confidence = excluded.confidence, properties = excluded.properties, updated_at = now()
     where g.source = 'extracted' and g.status in ('candidate', 'superseded')
    returning id into v_id;
    if v_id is not null then v_edges := v_edges || v_id; v_written := v_written + 1; end if;
  end loop;

  -- What happens, and what somebody learns. The key is the kind and the quoted words (reading.ts), so the same
  -- line read twice is one fact, however the description is worded the second time.
  for x in select value from jsonb_array_elements(coalesce(p -> 'facts', '[]'::jsonb)) loop
    v_fact := null;
    insert into graph_nodes as g (user_id, project_id, branch_id, node_type, label, properties, source, status, quote, source_type, source_id, source_hash, model, story_time, confidence)
    values (v_user, v_project, v_branch, 'fact', left(x ->> 'description', 120),
            jsonb_build_object('description', x ->> 'description', 'kind', x ->> 'kind', 'fact_key', x ->> 'fact_key', 'first_seen_event_id', v_event),
            'extracted', 'candidate', x ->> 'quote', v_type, v_source, v_hash, v_model, v_time, (x ->> 'confidence')::real)
    on conflict (project_id, branch_id, item_key) do update
       set status = 'candidate', label = excluded.label, properties = excluded.properties, quote = excluded.quote, source_hash = excluded.source_hash,
           model = excluded.model, story_time = excluded.story_time, confidence = excluded.confidence, updated_at = now()
     where g.source = 'extracted' and g.status in ('candidate', 'superseded')
    returning id into v_fact;
    if v_fact is not null then v_written := v_written + 1;
    else
      select id, status into v_fact, v_status from graph_nodes
       where project_id = v_project and branch_id is not distinct from v_branch and item_key = 'fact:' || v_type || ':' || v_source || ':' || (x ->> 'fact_key');
      if v_fact is null or v_status = 'dismissed' then continue; end if;
    end if;
    v_nodes := v_nodes || v_fact;
    for v_name in select value from jsonb_array_elements_text(coalesce(x -> 'known_by', '[]'::jsonb)) loop
      if v_ids ->> lower(v_name) is null then continue; end if;
      v_id := null;
      insert into graph_edges as g (user_id, project_id, branch_id, from_node_id, to_node_id, edge_type, event_id, properties, source, status, quote, source_type, source_id, source_hash, model, story_time, confidence)
      values (v_user, v_project, v_branch, (v_ids ->> lower(v_name))::uuid, v_fact, 'KNOWS_ABOUT', v_event,
              jsonb_build_object('learned_at_event_id', v_event, 'certainty', x ->> 'certainty'),
              'extracted', 'candidate', x ->> 'quote', v_type, v_source, v_hash, v_model, v_time, (x ->> 'confidence')::real)
      on conflict (project_id, branch_id, item_key) do update
         set status = 'candidate', quote = excluded.quote, source_hash = excluded.source_hash, model = excluded.model, story_time = excluded.story_time,
             confidence = excluded.confidence, properties = excluded.properties, updated_at = now()
       where g.source = 'extracted' and g.status in ('candidate', 'superseded')
      returning id into v_id;
      if v_id is not null then v_edges := v_edges || v_id; end if;
    end loop;
  end loop;

  -- What an earlier reading said and this one does not: superseded, never deleted. Candidates only.
  update graph_edges set status = 'superseded', updated_at = now()
   where project_id = v_project and branch_id is not distinct from v_branch and source_type = v_type and source_id = v_source
     and source = 'extracted' and status = 'candidate' and not (id = any (v_edges));
  get diagnostics v_dropped = row_count;
  -- A new name first met here that this scene no longer has: it rests on another scene that does, or goes.
  update graph_nodes g set quote = e.quote, source_type = e.source_type, source_id = e.source_id, source_hash = e.source_hash, model = e.model, story_time = e.story_time, updated_at = now()
    from (select distinct on (from_node_id) * from graph_edges
           where project_id = v_project and edge_type = 'PRESENT_AT' and status in ('candidate', 'confirmed') and quote is not null and source_id is not null
           order by from_node_id, created_at, id) e
   where e.from_node_id = g.id and g.project_id = v_project and g.branch_id is not distinct from v_branch and g.source_type = v_type and g.source_id = v_source
     and g.source = 'extracted' and g.status = 'candidate' and g.node_type in ('character', 'location', 'faction') and not (g.id = any (v_nodes));
  update graph_nodes set status = 'superseded', updated_at = now()
   where project_id = v_project and branch_id is not distinct from v_branch and source_type = v_type and source_id = v_source
     and source = 'extracted' and status = 'candidate' and not (id = any (v_nodes));
  get diagnostics n = row_count;
  v_dropped := v_dropped + n;

  -- Kept items whose line has gone from the scene (the caller checked the words): ask the writer, change nothing else.
  update graph_nodes set needs_review = (id::text = any (v_gone)), updated_at = now()
   where project_id = v_project and branch_id is not distinct from v_branch and source_type = v_type and source_id = v_source
     and status = 'confirmed' and quote is not null and needs_review <> (id::text = any (v_gone));
  update graph_edges set needs_review = (id::text = any (v_gone)), updated_at = now()
   where project_id = v_project and branch_id is not distinct from v_branch and source_type = v_type and source_id = v_source
     and status = 'confirmed' and quote is not null and needs_review <> (id::text = any (v_gone));

  update scene_reads set status = 'read', error = null, finished_at = now(), chars = coalesce((p ->> 'chars')::int, 0), found = coalesce((p ->> 'found')::int, 0),
         kept = coalesce((p ->> 'kept')::int, 0), discarded = coalesce((p ->> 'discarded')::int, 0), reasons = coalesce(p -> 'reasons', '{}'::jsonb),
         input_tokens = coalesce((p ->> 'input_tokens')::int, 0), output_tokens = coalesce((p ->> 'output_tokens')::int, 0)
   where project_id = v_project and branch_id is not distinct from v_branch and source_type = v_type and source_id = v_source and source_hash = v_hash and model = v_model;
  return jsonb_build_object('stale', false, 'event_id', v_event, 'written', v_written, 'superseded', v_dropped);
end $$;

-- The writer's decisions on what was read, a batch at a time, all or none. Each item:
--   {"table": "node" | "edge", "id": "...", "decision": "confirm" | "dismiss" | "candidate", "edit": {...}?}
-- An edit (a node's label or description; an edge's interaction_type or valence) marks it corrected by hand.
--   * Confirming a relation confirms the names at its ends: "X is in this scene" says X is somebody.
--   * Dismissing a name or a fact dismisses what was read about it and not yet confirmed.
--   * Confirming a fact confirms who learnt it, unless that was dismissed on its own.
create or replace function public.decide_reading(p_project_id uuid, p_items jsonb)
returns int language plpgsql set search_path = public as $$
declare
  x jsonb; v_id uuid; v_to text; v_edit jsonb; v_done int := 0; n int;
begin
  for x in select value from jsonb_array_elements(p_items) loop
    v_id := (x ->> 'id')::uuid;
    v_edit := nullif(x -> 'edit', 'null'::jsonb);
    v_to := case x ->> 'decision' when 'confirm' then 'confirmed' when 'dismiss' then 'dismissed' when 'candidate' then 'candidate' end;
    if v_to is null or x ->> 'table' not in ('node', 'edge') then raise exception 'Not a decision this understands: %', x ->> 'decision'; end if;
    if x ->> 'table' = 'node' then
      update graph_nodes set status = v_to, needs_review = false, updated_at = now(),
             source = case when v_edit is null or source = 'manual' then source else 'manual_override' end,
             label = case when nullif(btrim(v_edit ->> 'label'), '') is not null then btrim(v_edit ->> 'label')
                          when nullif(btrim(v_edit ->> 'description'), '') is not null then left(btrim(v_edit ->> 'description'), 120) else label end,
             properties = case
               when nullif(btrim(v_edit ->> 'description'), '') is not null then properties || jsonb_build_object('description', btrim(v_edit ->> 'description'))
               -- A name put right keeps what the scenes call it, or the next reading would offer the old one as somebody new.
               when node_type in ('character', 'location', 'faction') and nullif(btrim(v_edit ->> 'label'), '') is not null and lower(btrim(v_edit ->> 'label')) <> lower(label)
                    and not coalesce(properties -> 'aliases', '[]'::jsonb) ? label
                 then properties || jsonb_build_object('aliases', coalesce(properties -> 'aliases', '[]'::jsonb) || to_jsonb(label))
               else properties end
       where id = v_id and project_id = p_project_id;
      get diagnostics n = row_count;
      if v_to = 'dismissed' then
        update graph_edges set status = 'dismissed', updated_at = now() where project_id = p_project_id and status = 'candidate' and (from_node_id = v_id or to_node_id = v_id);
      elsif v_to = 'confirmed' then
        update graph_edges set status = 'confirmed', updated_at = now() where project_id = p_project_id and status = 'candidate' and edge_type = 'KNOWS_ABOUT' and to_node_id = v_id;
        update graph_nodes w set status = 'confirmed', updated_at = now() from graph_edges e
         where e.project_id = p_project_id and e.edge_type = 'KNOWS_ABOUT' and e.to_node_id = v_id and e.status = 'confirmed' and w.id = e.from_node_id and w.status = 'candidate';
      end if;
    else
      update graph_edges set status = v_to, needs_review = false, updated_at = now(),
             source = case when v_edit is null or source = 'manual' then source else 'manual_override' end,
             properties = properties || coalesce(v_edit, '{}'::jsonb)
       where id = v_id and project_id = p_project_id;
      get diagnostics n = row_count;
      if v_to = 'confirmed' then
        update graph_nodes w set status = 'confirmed', updated_at = now() from graph_edges e
         where e.id = v_id and e.project_id = p_project_id and w.id in (e.from_node_id, e.to_node_id) and w.status = 'candidate' and w.node_type <> 'fact';
      end if;
    end if;
    v_done := v_done + n;
  end loop;
  return v_done;
end $$;

-- "The same as...": one name folds into another. Everything read about it moves across, its name becomes an
-- alias so the next reading resolves it, and the old row stays, dismissed, saying where it went. Nothing is
-- deleted. Fold into an existing name (p_into) or into one of the writer's characters (p_into_cast).
create or replace function public.merge_graph_entity(p_project_id uuid, p_from uuid, p_into uuid, p_into_cast uuid default null)
returns uuid language plpgsql set search_path = public as $$
declare
  v_into uuid := p_into; f graph_nodes; t graph_nodes; v_aliases jsonb;
begin
  select * into f from graph_nodes where id = p_from and project_id = p_project_id;
  if f.id is null then raise exception 'That name is no longer there.'; end if;
  if v_into is null and p_into_cast is not null then
    select id into v_into from graph_nodes where cast_id = p_into_cast and project_id = p_project_id and branch_id is not distinct from f.branch_id limit 1;
    if v_into is null then
      insert into graph_nodes as g (user_id, project_id, branch_id, node_type, label, properties, source, status, cast_id)
      select f.user_id, p_project_id, f.branch_id, 'character', c.name, '{"aliases": [], "pov_eligible": false, "factions": []}'::jsonb, 'manual', 'confirmed', c.id
        from storyboard_cast c where c.id = p_into_cast and c.project_id = p_project_id
      on conflict (project_id, branch_id, item_key) do update set cast_id = coalesce(g.cast_id, excluded.cast_id), status = 'confirmed'
      returning id into v_into;
    end if;
  end if;
  select * into t from graph_nodes where id = v_into and project_id = p_project_id;
  if t.id is null or t.id = f.id or t.node_type <> f.node_type then raise exception 'Choose a different name of the same kind to fold it into.'; end if;

  select coalesce(jsonb_agg(a order by a), '[]'::jsonb) into v_aliases from (
    select jsonb_array_elements_text(coalesce(t.properties -> 'aliases', '[]'::jsonb)) as a
    union select jsonb_array_elements_text(coalesce(f.properties -> 'aliases', '[]'::jsonb))
    union select f.label) s where lower(a) <> lower(t.label);
  update graph_nodes set properties = properties || jsonb_build_object('aliases', v_aliases), status = 'confirmed', updated_at = now() where id = t.id;

  -- Move each relation unless the survivor already has that very one (or it would point at itself).
  update graph_edges e set from_node_id = t.id, updated_at = now() where e.from_node_id = f.id and e.to_node_id <> t.id
     and not exists (select 1 from graph_edges d where d.project_id = e.project_id and d.branch_id is not distinct from e.branch_id
                       and d.item_key = e.edge_type || ':' || t.id || ':' || e.to_node_id || ':' || coalesce(e.event_id::text, ''));
  update graph_edges e set to_node_id = t.id, updated_at = now() where e.to_node_id = f.id and e.from_node_id <> t.id
     and not exists (select 1 from graph_edges d where d.project_id = e.project_id and d.branch_id is not distinct from e.branch_id
                       and d.item_key = e.edge_type || ':' || e.from_node_id || ':' || t.id || ':' || coalesce(e.event_id::text, ''));
  update graph_edges set status = 'superseded', updated_at = now() where (from_node_id = f.id or to_node_id = f.id) and status <> 'dismissed';
  update graph_nodes set status = 'dismissed', properties = properties || jsonb_build_object('merged_into', t.id), updated_at = now() where id = f.id;
  return t.id;
end $$;

-- Signed-in accounts only, and every function runs as the caller, so row-level security still decides.
do $$
declare fn text;
begin
  foreach fn in array array['reading_sources(uuid, uuid)', 'reading_roster(uuid, uuid)', 'reading_waiting(uuid, uuid)', 'reading_queue(uuid, uuid, text, int)', 'reading_totals(uuid, uuid)', 'claim_reading(uuid, uuid, text, uuid, text, text)',
                            'record_reading(jsonb)', 'decide_reading(uuid, jsonb)', 'merge_graph_entity(uuid, uuid, uuid, uuid)'] loop
    execute format('revoke all on function public.%s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon', fn); end if;
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on table public.scene_reads from anon'; end if;
end $$;

-- ---------------------------------------------------------------- 5. the braid leaves out what is not settled there
create or replace function public.graph_on_braid(p_status text, p_branch uuid, p_source text)
returns boolean language sql immutable as $$
  select p_status in ('candidate', 'confirmed') and p_branch is null and p_source is distinct from 'treatment'
$$;

create or replace view public.character_pair_edges with (security_invoker = true) as
with pairs as (
  select
    e.project_id,
    -- Undirected: A-meets-B and B-meets-A are the same relationship, so the pair is
    -- normalised by id order before grouping.
    least(e.from_node_id, e.to_node_id) as node_a,
    greatest(e.from_node_id, e.to_node_id) as node_b,
    e.event_id,
    e.properties ->> 'interaction_type' as interaction_type,
    e.properties ->> 'valence' as valence,
    e.needs_review
  from public.graph_edges e
  where e.edge_type = 'INTERACTS_WITH'
    and public.graph_on_braid(e.status, e.branch_id, e.source_type)
)
select
  project_id,
  node_a,
  node_b,
  count(*)::int as interaction_count,
  array_remove(array_agg(distinct event_id), null) as event_ids,
  mode() within group (order by interaction_type) as dominant_type,
  mode() within group (order by valence) as dominant_valence,
  bool_or(needs_review) as needs_review
from pairs
group by project_id, node_a, node_b;

create or replace function public.character_graph(p_project_id uuid)
returns jsonb
language sql
stable
as $$
  with character_nodes as (
    select
      n.id, n.label, n.node_type, n.properties, n.source, n.needs_review,
      (select count(*) from public.graph_edges e
        where e.edge_type = 'INTERACTS_WITH' and (e.from_node_id = n.id or e.to_node_id = n.id)
          and public.graph_on_braid(e.status, e.branch_id, e.source_type)
      ) as degree
    from public.graph_nodes n
    where n.project_id = p_project_id
      and n.node_type in ('character', 'faction', 'location')
      -- A name met in a scene sketch joins the braid only once the writer has confirmed it.
      and (public.graph_on_braid(n.status, n.branch_id, n.source_type)
           or (n.status = 'confirmed' and n.branch_id is null))
  ),
  event_nodes as (
    select
      n.id, n.label, n.properties, n.needs_review,
      count(distinct e.from_node_id) as participants
    from public.graph_nodes n
    join public.graph_edges e
      on e.event_id = n.id and e.edge_type = 'PRESENT_AT'
     and public.graph_on_braid(e.status, e.branch_id, e.source_type)
    join public.graph_nodes who on who.id = e.from_node_id and who.node_type = 'character'
    where n.project_id = p_project_id and n.node_type = 'event'
      and public.graph_on_braid(n.status, n.branch_id, n.source_type)
    group by n.id, n.label, n.properties, n.needs_review
  ),
  -- Every chapter, populated or not. The event id is carried here rather than looked up
  -- again per flag, which is what the previous version did once for every annotation.
  chapter_rows as (
    select
      c.id, c.title, c.book, c.act, c."order" as seq, c.status, c.story_time,
      length(coalesce(c.content, '')) as content_length,
      (
        select ev.id from public.graph_nodes ev
        where ev.project_id = p_project_id
          and ev.node_type = 'event'
          and ev.branch_id is null
          and ev.properties ->> 'chapter_id' = c.id::text
        limit 1
      ) as event_id
    from public.chapters c
    where c.project_id = p_project_id
  ),
  scene_rows as (
    select s.id, s.chapter_id, s."order" as seq, s.title, s.summary, s.pov, s.status,
           s.story_time, s.requires, s.provides, s.deferred_requires
    from public.scenes s
    where s.project_id = p_project_id
  ),
  -- Plants, reveals AND notes now. A note is not one end of a pair and never has a pairId,
  -- but it is a flag on a line of prose in exactly the same way, and it was the one kind of
  -- annotation with nowhere to appear.
  flag_rows as (
    select
      coalesce(nullif(a ->> 'id', ''), c.id::text || ':' || idx::text) as id,
      a ->> 'type' as flag_type,
      a ->> 'text' as text,
      -- An annotation re-locates itself by searching the prose for its own flagged
      -- substring, so one with no text cannot be positioned. It used to be dropped here by
      -- a WHERE clause, silently: the writer saw a note in the editor and nothing in the
      -- graph, with nothing anywhere saying why. It now comes back MARKED. The filter was
      -- never the problem; the silence was.
      (coalesce(a ->> 'text', '') = '') as unanchorable,
      coalesce(a ->> 'label', '') as label,
      -- Many-to-many. Legacy single-pair annotations are promoted to a one-element array
      -- here rather than anywhere else, so the client only ever sees the new shape.
      case
        when jsonb_typeof(a -> 'pairs') = 'array' then a -> 'pairs'
        when nullif(a ->> 'pairId', '') is not null
          then jsonb_build_array(jsonb_build_object(
            'id', a ->> 'pairId',
            'label', coalesce(nullif(a ->> 'pairLabel', ''), '')
          ))
        else '[]'::jsonb
      end as pairs,
      -- The mythic thread's name, e.g. "Sita-Zia". Only ever set on a note.
      nullif(a ->> 'thread', '') as thread,
      -- Which character's arc the parallel belongs to. A graph_nodes id, kept as text
      -- because an annotation is jsonb and has no foreign key to enforce it -- the renderer
      -- resolves it and silently ignores an id that no longer exists.
      nullif(a ->> 'characterId', '') as character_id,
      -- Optional. Nothing writes it yet, but a note about one scene rather than a whole
      -- chapter is the obvious next thing to want, and reading it now costs nothing.
      nullif(a ->> 'sceneId', '') as scene_id,
      c.id as chapter_id,
      c.title as chapter_title,
      c.seq,
      c.event_id
    from chapter_rows c
    join public.chapters raw on raw.id = c.id
    cross join lateral jsonb_array_elements(
      case jsonb_typeof(raw.annotations::jsonb)
        when 'array' then raw.annotations::jsonb
        else '[]'::jsonb
      end
    ) with ordinality as t(a, idx)
    where a ->> 'type' in ('plant', 'reveal', 'note')
  )
  select jsonb_build_object(
    'nodes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'label', c.label, 'type', c.node_type, 'properties', c.properties,
        'source', c.source, 'needsReview', c.needs_review, 'degree', c.degree
      )) from character_nodes c
    ), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ev.id, 'label', ev.label, 'type', 'event', 'properties', ev.properties,
        'needsReview', ev.needs_review, 'participants', ev.participants,
        'seq', coalesce((ev.properties ->> 'order')::int, (ev.properties ->> 'act')::int, 0)
      ) order by coalesce((ev.properties ->> 'order')::int, 0)) from event_nodes ev
    ), '[]'::jsonb),
    'links', coalesce((
      select jsonb_agg(jsonb_build_object(
        'source', p.node_a, 'target', p.node_b, 'count', p.interaction_count,
        'type', p.dominant_type, 'valence', p.dominant_valence,
        'eventIds', p.event_ids, 'needsReview', p.needs_review
      )) from public.character_pair_edges p where p.project_id = p_project_id
    ), '[]'::jsonb),
    'interactions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id,
        'from', e.from_node_id,
        'to', e.to_node_id,
        'type', e.properties ->> 'interaction_type',
        'valence', e.properties ->> 'valence',
        'description', e.properties ->> 'description',
        'eventId', e.event_id,
        'eventLabel', ev.label,
        'seq', coalesce((ev.properties ->> 'order')::int, -1),
        'needsReview', e.needs_review
      ) order by coalesce((ev.properties ->> 'order')::int, -1))
      from public.graph_edges e
      left join public.graph_nodes ev on ev.id = e.event_id and ev.node_type = 'event'
      where e.project_id = p_project_id and e.edge_type = 'INTERACTS_WITH'
        and public.graph_on_braid(e.status, e.branch_id, e.source_type)
    ), '[]'::jsonb),
    'presence', coalesce((
      select jsonb_agg(jsonb_build_object(
        'character', e.from_node_id,
        'event', e.event_id,
        'isPov', (ev.properties ->> 'pov_character_id') = e.from_node_id::text
      ))
      from public.graph_edges e
      join event_nodes ev on ev.id = e.event_id
      join public.graph_nodes who on who.id = e.from_node_id and who.node_type = 'character'
      where e.project_id = p_project_id and e.edge_type = 'PRESENT_AT'
        and public.graph_on_braid(e.status, e.branch_id, e.source_type)
    ), '[]'::jsonb),
    'chapters', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'title', c.title, 'book', c.book, 'act', c.act, 'seq', c.seq,
        'status', c.status, 'words', c.content_length, 'eventId', c.event_id,
        'storyTime', c.story_time
      ) order by c.book, c.seq) from chapter_rows c
    ), '[]'::jsonb),
    'scenes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'chapterId', s.chapter_id, 'seq', s.seq, 'title', s.title,
        'summary', s.summary, 'pov', s.pov, 'status', s.status,
        'storyTime', s.story_time,
        'requires', coalesce(s.requires, '[]'::jsonb),
        'provides', coalesce(s.provides, '[]'::jsonb),
        'deferredRequires', coalesce(s.deferred_requires, '[]'::jsonb)
      ) order by s.chapter_id, s.seq) from scene_rows s
    ), '[]'::jsonb),
    'flags', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', f.id,
        'type', f.flag_type,
        'text', f.text,
        'unanchorable', f.unanchorable,
        'label', f.label,
        'pairs', f.pairs,
        'thread', f.thread,
        'characterId', f.character_id,
        'chapterId', f.chapter_id,
        'chapterTitle', f.chapter_title,
        'sceneId', f.scene_id,
        'eventId', f.event_id,
        'seq', f.seq
      ) order by f.seq, f.flag_type desc, f.id)
      from flag_rows f
    ), '[]'::jsonb)
  );
$$;

commit;

-- The API reads its picture of the database once; tell it to look again.
notify pgrst, 'reload schema';
