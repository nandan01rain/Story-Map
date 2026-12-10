-- Rulings, the wording they retire, and the sweep that finds it (2026-12-10, handoff §59).
-- Safe to run twice. Paste into the Supabase SQL editor once.
--
-- WHAT IT CHANGES
--   1. rulings -- the writer's decisions, in the writer's words: a label, a date, the statement,
--      what it replaces (free text, plus links to documents or earlier rulings), and where it
--      applies from: 'always' (it rewrites history) or a chapter (it holds from there on).
--   2. retired_terms -- the old names, phrases and facts a ruling retires, each with a note.
--   3. sweep_dismissals -- a hit the writer has looked at and marked "fine", with the reason.
--   4. sweep_ruling(ruling) -- plain search, no AI: every place a ruling's retired terms still
--      appear, as whole words in any case, with simple plurals and possessives. It reads
--      chapters, chapter scenes, current documents, pages, live scene-sketch versions, storyboard
--      notes and characters. History (retired documents, set-aside versions) is left out.
--   5. documents.retired_by now points at the ruling that retired a document.
--   6. A ruling's wording is never silently overwritten: when its label, statement or "replaces"
--      text is changed, a trigger first appends the old wording, dated, to rulings.history.
--
--   NOTHING IS DELETED, by the database's own rule: these tables let their owner read, add and
--   change rows, and have no policy that lets anyone delete one. A ruling that no longer holds is
--   marked 'withdrawn' or 'superseded', never removed.
--
-- WHEN TO PASTE: after 20261210_retired_versions.sql (it uses documents.status). Needs Postgres 15
-- or later for regexp_instr/regexp_count, which Supabase has.
--
-- RISK: low. New tables and one new function; one foreign key added NOT VALID so existing rows are
-- not checked. No existing table's data is touched.

create table if not exists public.rulings (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  project_id    uuid not null references public.projects (id) on delete cascade,
  label         text not null default '',
  ruled_on      date not null default current_date,
  statement     text not null default '',
  replaces_text text not null default '',
  -- [{ "type": "document" | "ruling", "id": uuid }]
  replaces_refs jsonb not null default '[]'::jsonb,
  -- 'always' rewrites history; 'chapter' holds from applies_chapter_id on.
  applies_from  text not null default 'always' check (applies_from in ('always', 'chapter')),
  applies_chapter_id uuid references public.chapters (id) on delete set null,
  status        text not null default 'active' check (status in ('active', 'superseded', 'withdrawn')),
  -- Earlier wording, oldest first: [{ "label", "statement", "replaces_text", "replaced_at" }].
  -- Written by the trigger below, never by the apps.
  history       jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists rulings_project_idx on public.rulings (project_id, ruled_on desc);
-- (For a database that ran an earlier copy of this file.)
alter table public.rulings add column if not exists history jsonb not null default '[]'::jsonb;

-- The old wording goes into history before it is replaced -- in the database, so no app (or
-- assistant) can change a ruling's words without the old ones being kept. History itself cannot
-- be rewritten through an update: whatever an update sends for it is ignored.
create or replace function public.rulings_keep_history()
returns trigger
language plpgsql
as $fn$
begin
  new.history := old.history;
  if new.label is distinct from old.label
     or new.statement is distinct from old.statement
     or new.replaces_text is distinct from old.replaces_text then
    new.history := old.history || jsonb_build_array(jsonb_build_object(
      'label', old.label, 'statement', old.statement, 'replaces_text', old.replaces_text, 'replaced_at', now()));
    new.updated_at := now();
  end if;
  return new;
end
$fn$;

drop trigger if exists rulings_keep_history on public.rulings;
create trigger rulings_keep_history
  before update on public.rulings
  for each row execute function public.rulings_keep_history();

create table if not exists public.retired_terms (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  project_id  uuid not null references public.projects (id) on delete cascade,
  ruling_id   uuid not null references public.rulings (id) on delete cascade,
  term        text not null,
  note        text not null default '',
  -- A term mistyped or no longer wanted is set aside, not deleted.
  status      text not null default 'active' check (status in ('active', 'withdrawn')),
  created_at  timestamptz not null default now()
);
create index if not exists retired_terms_ruling_idx on public.retired_terms (ruling_id);

create table if not exists public.sweep_dismissals (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  project_id   uuid not null references public.projects (id) on delete cascade,
  ruling_id    uuid not null references public.rulings (id) on delete cascade,
  -- The hit's identity, as sweep_ruling() returns it: where it is and the words around it. Text
  -- edited nearby gives a new key, and the hit comes back to be looked at again.
  hit_key      text not null,
  term         text not null,
  source_kind  text not null,
  source_id    uuid not null,
  snippet      text not null default '',
  reason       text not null,
  dismissed_at timestamptz not null default now()
);
create unique index if not exists sweep_dismissals_hit_idx on public.sweep_dismissals (ruling_id, hit_key);

alter table public.rulings enable row level security;
alter table public.retired_terms enable row level security;
alter table public.sweep_dismissals enable row level security;

-- Read, add, change. No delete policy, so no one can delete.
do $$
declare t text;
begin
  foreach t in array array['rulings', 'retired_terms', 'sweep_dismissals'] loop
    execute format('drop policy if exists "own rows read" on public.%I', t);
    execute format('drop policy if exists "own rows add" on public.%I', t);
    execute format('drop policy if exists "own rows change" on public.%I', t);
    execute format('create policy "own rows read" on public.%I for select using (auth.uid() = user_id)', t);
    execute format('create policy "own rows add" on public.%I for insert with check (auth.uid() = user_id)', t);
    execute format('create policy "own rows change" on public.%I for update using (auth.uid() = user_id) with check (auth.uid() = user_id)', t);
  end loop;
end $$;

-- A document retired by a ruling points at it. NOT VALID: existing retired_by values (none are
-- expected) are not checked.
do $$
begin
  alter table public.documents
    add constraint documents_retired_by_fkey foreign key (retired_by) references public.rulings (id) on delete set null not valid;
exception when duplicate_object then null;
end $$;

-- The pattern for one term: whole words, any case, the term's simple plurals and possessives.
-- Regex characters in the term are taken literally; a space matches any run of spaces.
create or replace function public.retired_term_pattern(p_term text)
returns text
language sql
immutable
as $fn$
  with t as (select regexp_replace(trim(p_term), '([]^$.*+?(){}|\\[-])', '\\\1', 'g') as e),
  s as (select regexp_replace(e, '\s+', '\\s+', 'g') as e from t)
  select '(?<![[:alnum:]_])(' || s.e || '(s|es)?'
         || case when s.e ~* '[^aeiou]y$' then '|' || left(s.e, -1) || 'ies' else '' end
         || ')(''s|’s|''|’)?(?![[:alnum:]_])'
    from s
$fn$;

create or replace function public.sweep_ruling(p_ruling_id uuid)
returns table (
  hit_key     text,
  term        text,
  source_kind text,
  source_id   uuid,
  open_id     uuid,
  field       text,
  title       text,
  book        int,
  rank        int,
  before_ruling boolean,
  snippet     text,
  match_text  text,
  dismissed   boolean,
  reason      text
)
language sql
stable
security invoker
set search_path = public
as $fn$
  with r as (
    select ru.* from public.rulings ru where ru.id = p_ruling_id and ru.user_id = auth.uid()
  ),
  terms as (
    select t.term, public.retired_term_pattern(t.term) as pat
      from public.retired_terms t join r on r.id = t.ruling_id
     where t.status = 'active' and trim(t.term) <> ''
  ),
  -- Reading order of chapters: (book, act, order).
  ch as (
    select c.*, row_number() over (order by c.book, c.act, c."order")::int as rk
      from public.chapters c join r on c.project_id = r.project_id
  ),
  anchor as (select ch.rk from ch join r on ch.id = r.applies_chapter_id where r.applies_from = 'chapter'),
  -- Every text the sweep reads, one row per field.
  texts as (
    select 'chapter'::text as kind, ch.id, ch.id as open_id, 'prose'::text as field, ch.title, ch.book, ch.rk, coalesce(ch.content, '') as body from ch
    union all select 'chapter', ch.id, ch.id, 'title', ch.title, ch.book, ch.rk, coalesce(ch.title, '') from ch
    union all select 'chapter', ch.id, ch.id, 'notes', ch.title, ch.book, ch.rk, coalesce(ch.notes, '') from ch
    union all select 'scene', s.id, s.chapter_id, f.field, s.title, ch.book, ch.rk, f.body
      from public.scenes s join ch on ch.id = s.chapter_id
      cross join lateral (values ('title', coalesce(s.title, '')), ('summary', coalesce(s.summary, '')), ('notes', coalesce(s.notes, ''))) f(field, body)
    union all select 'document', d.id, d.id, f.field, d.title, null::int, null::int, f.body
      from public.documents d join r on d.project_id = r.project_id
      cross join lateral (values ('title', coalesce(d.title, '')), ('text', coalesce(d.content, ''))) f(field, body)
     where d.status <> 'retired'
    union all select 'page', n.id, n.id, 'text', split_part(coalesce(n.content, ''), E'\n', 1), null::int, null::int, coalesce(n.content, '')
      from public.sticky_notes n join r on n.project_id = r.project_id
    union all select 'sketch', v.id, v.treatment_id, 'text', coalesce(nullif(trim(t.title), ''), split_part(coalesce(v.content, ''), E'\n', 1)), null::int, null::int, coalesce(v.content, '')
      from public.treatment_versions v join public.treatments t on t.id = v.treatment_id join r on v.project_id = r.project_id
     where v.status = 'live'
    union all select 'storyboard', e.id, e.id, f.field, e.title, e.book, ch.rk, f.body
      from public.storyboard_events e join r on e.project_id = r.project_id
      left join ch on ch.id = e.chapter_id
      cross join lateral (values ('title', coalesce(e.title, '')), ('summary', coalesce(e.summary, ''))) f(field, body)
    union all select 'character', c.id, c.id, f.field, c.name, null::int, null::int, f.body
      from public.storyboard_cast c join r on c.project_id = r.project_id
      cross join lateral (values
        ('name', coalesce(c.name, '')),
        ('card line', coalesce(c.description, '')),
        ('fields', coalesce((select string_agg(v.value, E'\n') from jsonb_each_text(coalesce(c.fields, '{}'::jsonb)) v), ''))
      ) f(field, body)
  ),
  hits as (
    select x.*, tm.term, tm.pat, n,
           regexp_instr(x.body, tm.pat, 1, n, 0, 'i') as pos,
           regexp_substr(x.body, tm.pat, 1, n, 'i') as m
      from texts x
      cross join terms tm
      cross join lateral generate_series(1, regexp_count(x.body, tm.pat, 1, 'i')) n
     where x.body ~* tm.pat
  ),
  keyed as (
    select h.*,
           substr(h.body, greatest(1, h.pos - 70), length(h.m) + 140) as snip,
           md5(h.kind || ':' || h.id || ':' || h.field || ':' || lower(h.term) || ':' ||
               lower(substr(h.body, greatest(1, h.pos - 40), length(h.m) + 80))) as k
      from hits h
  )
  select k.k, k.term, k.kind, k.id, k.open_id, k.field, k.title, k.book, k.rk,
         coalesce(k.rk < (select a.rk from anchor a), false) as before_ruling,
         k.snip, k.m,
         (sd.id is not null) as dismissed, sd.reason
    from keyed k
    left join public.sweep_dismissals sd on sd.ruling_id = p_ruling_id and sd.hit_key = k.k
   order by k.book nulls last, k.rk nulls last, k.kind, k.title, k.pos;
$fn$;

comment on function public.sweep_ruling(uuid) is
  'Every place a ruling''s retired terms still appear (whole words, any case, plurals, possessives), current material only, with any "fine" dismissal and its reason. No AI (handoff §59).';
