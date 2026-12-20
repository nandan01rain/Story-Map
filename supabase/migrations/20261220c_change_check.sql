-- 20261220c_change_check.sql -- the change check: what a change touches, with proof (impact build R6, handoff §71)
--
-- NOT APPLIED until the writer pastes it. Additive only, and safe to run twice. Needs 20261220b_arcs.sql and
-- 20261211_decisions.sql, and stops before changing anything if either is missing.
-- To back it out: supabase/reverse/20261220c_change_check_reverse.sql.
--
-- What it does:
--   1. changes       a change the writer is thinking about, in their words: who it is about, where it holds from.
--                    Not a ruling: nothing is decided by writing one down. The words never change afterwards.
--   2. impact_runs   one check of one change: which nets ran, what could not be checked, what is still to be asked.
--   3. impact_hits   the flags: a place in the story, its own words, the earlier lines it rests on, a question.
--   4. Functions to run a check a piece at a time, and to read and close flags.
--
-- Rules the database holds, whoever calls:
--   * A flag whose quote is not in the text it names is refused.
--   * A flag that came from a model needs at least one other line as evidence.
--   * What a flag says never changes. It is closed only with a reason in words, and closing one, opening it again and
--     going ahead in spite of it are written to the decision record by the database itself.
--   * "I am doing it anyway" keeps the flag open.
--   * A closed flag comes back when the words it rests on change.
--   * Nothing is deleted: there is no delete policy.
--   * Every list gives 1,000 rows at a time with the true total on each row: the API cuts an answer there in silence.

do $$
begin
  if to_regprocedure('public.arcs_for_check(uuid, uuid, uuid, numeric, uuid, boolean, int)') is null then
    raise exception 'Run 20261220b_arcs.sql first. Nothing was changed.';
  end if;
  if to_regclass('public.decisions') is null then
    raise exception 'Run 20261211_decisions.sql first. Nothing was changed.';
  end if;
end $$;

-- ---------------------------------------------------------------- the tables
create table if not exists public.changes (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id          uuid not null references public.projects (id) on delete cascade,
  branch_id           uuid,                  -- null = the main story
  supersedes_id       uuid,                  -- on a branch's row: the main row it replaces there (R7)
  words               text not null check (btrim(words) <> ''),
  names               jsonb not null default '[]'::jsonb,  -- [{"id", "label", "how": "gone" | "changed"}]
  terms               text[] not null default '{}',        -- names or phrases that no longer hold, if the writer gave any
  applies_from        text not null default 'always' check (applies_from in ('always', 'time', 'scene')),
  applies_from_story_time numeric,
  applies_source_type text check (applies_source_type in ('chapter', 'treatment')),
  applies_source_id   uuid,
  retired_at          timestamptz,           -- set aside
  said_at             timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check ((applies_from = 'time') = (applies_from_story_time is not null)),
  check ((applies_from = 'scene') = (applies_source_id is not null and applies_source_type is not null))
);

create table if not exists public.impact_runs (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id    uuid not null references public.projects (id) on delete cascade,
  branch_id     uuid,
  change_id     uuid not null references public.changes (id) on delete cascade,
  status        text not null default 'open' check (status in ('open', 'done', 'replaced')),
  nets          jsonb not null default '{}'::jsonb,  -- each net: did it run, and if not, why
  coverage      jsonb not null default '{}'::jsonb,  -- counts: what it stood on, and what it could not look at
  touched       jsonb not null default '[]'::jsonb,  -- places it looked at or could not place, and did not flag
  work          jsonb not null default '[]'::jsonb,  -- the pieces for the third net, and how each went
  models        text[] not null default '{}',
  started_at    timestamptz not null default now(),
  finished_at   timestamptz
);

create table if not exists public.impact_hits (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id    uuid not null references public.projects (id) on delete cascade,
  branch_id     uuid,
  change_id     uuid not null references public.changes (id) on delete cascade,
  run_id        uuid not null references public.impact_runs (id) on delete cascade,  -- the last check that found it
  net           smallint not null check (net in (1, 2, 3)),
  layer         smallint not null check (layer in (1, 2)),    -- 1 direct, 2 follows from it
  kind          text not null check (kind in ('direct_contradiction', 'knowledge_break', 'timeline', 'arc_setup_orphaned', 'arc_payoff_displaced', 'theme_undercut', 'symbol_break', 'other')),
  arc_id        uuid,
  places        jsonb not null check (jsonb_typeof(places) = 'array' and jsonb_array_length(places) > 0),  -- [{"type", "id", "quote", "around"}]
  evidence      jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence) = 'array'),               -- the same shape: lines it rests on
  says          text not null default '',
  question      text not null check (btrim(question) <> ''),
  options       text[] not null default '{}',
  unsure        text not null default '',                     -- what it could not tell, in its own words
  model         text,
  hit_key       text not null,
  status        text not null default 'open' check (status in ('open', 'dismissed', 'resolved')),
  reason        text not null default '',
  looked_at     jsonb not null default '[]'::jsonb,           -- the texts as they were when it was closed
  decided_at    timestamptz,
  going_ahead_at     timestamptz,                             -- "I am doing it anyway": the flag stays
  going_ahead_reason text not null default '',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (status = 'open' or btrim(reason) <> ''),
  check (going_ahead_at is null or btrim(going_ahead_reason) <> ''),
  check (net = 1 or (model is not null and jsonb_array_length(evidence) > 0))
);
comment on column public.impact_hits.net is '1 exact lookups; 2 a model, about a place only the meaning search found; 3 a model, about a place the exact lookups found.';

create index if not exists changes_project_idx on public.changes (project_id, said_at desc);
create index if not exists impact_runs_change_idx on public.impact_runs (change_id, started_at desc);
create unique index if not exists impact_runs_one_open on public.impact_runs (change_id) where status = 'open';
create unique index if not exists impact_hits_item_key on public.impact_hits (project_id, branch_id, change_id, hit_key) nulls not distinct;

-- ---------------------------------------------------------------- the texts a flag may point at
-- Every chapter and sketch as it is read, and every current document. Nothing else is looked at by a check.
create or replace function public.check_texts(p_project_id uuid)
returns table (source_type text, source_id uuid, title text, body text, source_hash text)
language sql stable set search_path = public as $$
  select r.source_type, r.source_id, r.title, r.body, r.source_hash from reading_sources(p_project_id) r where r.why_not is null
  union all
  select 'document', d.id, coalesce(d.title, ''), coalesce(d.content, ''), md5(coalesce(d.content, '')) from documents d
   where d.project_id = p_project_id and d.status <> 'retired' and btrim(coalesce(d.content, '')) <> ''
$$;

-- A line with a little of what stands either side of it, as a fingerprint. Null when the line is not there.
create or replace function public.words_around(p_body text, p_quote text) returns text
language sql immutable as $$
  select case when btrim(coalesce(p_quote, '')) <> '' and strpos(p_body, p_quote) > 0
              then md5(lower(substring(p_body from greatest(1, strpos(p_body, p_quote) - 40) for length(p_quote) + 40 + least(40, strpos(p_body, p_quote) - 1)))) end
$$;

-- ---------------------------------------------------------------- what stands, stands
create or replace function public.change_stands() returns trigger
language plpgsql set search_path = public as $$
begin
  if (to_jsonb(new) - array['retired_at', 'updated_at']) is distinct from (to_jsonb(old) - array['retired_at', 'updated_at']) then
    raise exception 'A change is kept as you wrote it, because checks were made on those words. Write a new one instead.';
  end if;
  return new;
end $$;
drop trigger if exists changes_stand on public.changes;
create trigger changes_stand before update on public.changes for each row execute function public.change_stands();

-- The name a flag goes by: its kind, its arc and the words it points at. The same words found again are the same flag,
-- closed or not; other words are another flag. Worked out here, so a copy put back under new ids has the right one.
create or replace function public.impact_hit_stands() returns trigger
language plpgsql set search_path = public as $$
declare
  may text[] := array['run_id', 'status', 'reason', 'looked_at', 'decided_at', 'going_ahead_at', 'going_ahead_reason', 'updated_at'];
begin
  if tg_op = 'INSERT' then
    new.hit_key := md5(new.kind || ':' || coalesce(new.arc_id::text, '') || ':' ||
      (select string_agg((p ->> 'id') || '/' || coalesce(p ->> 'around', ''), ',' order by p ->> 'id', p ->> 'around') from jsonb_array_elements(new.places) p));
    return new;
  end if;
  if (to_jsonb(new) - may) is distinct from (to_jsonb(old) - may) then
    raise exception 'What a flag says is not changed. Close it with a reason, or check again.';
  end if;
  if new.status <> old.status then
    if new.status <> 'open' and btrim(new.reason) = '' then raise exception 'Say why, in your own words.'; end if;
    new.decided_at := case when new.status = 'open' then null else now() end;
    new.looked_at := case when new.status = 'open' then '[]'::jsonb else (
      select coalesce(jsonb_agg(jsonb_build_object('id', t.source_id, 'hash', t.source_hash)), '[]'::jsonb) from check_texts(new.project_id) t
       where t.source_id in (select (p ->> 'id')::uuid from jsonb_array_elements(new.places || new.evidence) p)) end;
  elsif new.status <> 'open' and (new.reason, new.looked_at, new.decided_at) is distinct from (old.reason, old.looked_at, old.decided_at) then
    raise exception 'A closed flag keeps the reason it was closed with. Open it again first.';
  end if;
  return new;
end $$;
drop trigger if exists impact_hits_stand on public.impact_hits;
create trigger impact_hits_stand before insert or update on public.impact_hits for each row execute function public.impact_hit_stands();

-- Closing a flag, and going ahead in spite of one, is a decision: the database writes it down, so no app can forget to.
-- A flag dealt with is logged under the kind that already exists, 'flag_dismissed', with detail.to = 'resolved': the
-- installed phone app stops on a kind it does not know.
create or replace function public.impact_hit_log() returns trigger
language plpgsql set search_path = public as $$
declare v_kind text; v_reason text := ''; v_refers uuid;
begin
  if new.status <> old.status and new.status <> 'open' then
    v_kind := 'flag_dismissed'; v_reason := new.reason;
  elsif new.status <> old.status then
    v_kind := 'correction';
    select d.id into v_refers from decisions d where d.project_id = new.project_id and d.source_kind = 'flag' and d.source_id = new.id and d.kind = 'flag_dismissed' order by d.created_at desc limit 1;
    -- A copy put back without its decisions has nothing to point a correction at; the flag opens all the same.
    if v_refers is null then return new; end if;
  elsif new.going_ahead_at is not null and new.going_ahead_at is distinct from old.going_ahead_at then
    v_kind := 'flag_overridden'; v_reason := new.going_ahead_reason;
  else
    return new;
  end if;
  insert into decisions (user_id, project_id, kind, subject, reason, source_kind, source_id, quote, detail, refers_to)
  select new.user_id, new.project_id, v_kind, new.question, v_reason, 'flag', new.id, coalesce(new.places -> 0 ->> 'quote', ''),
         jsonb_build_object('change_id', new.change_id, 'change', c.words, 'branch_id', new.branch_id, 'flag', new.kind, 'to', new.status), v_refers
    from changes c where c.id = new.change_id;
  return new;
end $$;
drop trigger if exists impact_hits_log on public.impact_hits;
create trigger impact_hits_log after update on public.impact_hits for each row execute function public.impact_hit_log();

-- ---------------------------------------------------------------- own rows only; nothing deleted
do $$
declare t text;
begin
  foreach t in array array['changes', 'impact_runs', 'impact_hits'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "own rows read" on public.%I', t);
    execute format('create policy "own rows read" on public.%I for select to authenticated using (user_id = auth.uid())', t);
    execute format('drop policy if exists "own rows add" on public.%I', t);
    execute format('create policy "own rows add" on public.%I for insert to authenticated with check (user_id = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid()))', t);
    execute format('drop policy if exists "own rows change" on public.%I', t);
    execute format('create policy "own rows change" on public.%I for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
    execute format('grant select, insert, update on table public.%I to authenticated', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on table public.%I from anon', t); end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- what the first net asks
-- Names the writer has (kept in the record, or on the Characters list). With words, only those that are in them.
create or replace function public.change_names(p_project_id uuid, p_branch_id uuid, p_words text default null, p_offset int default 0)
returns table (id uuid, label text, kind text, aliases text[], total int)
language sql stable set search_path = public as $$
  with r as materialized (select x.* from record_nodes(p_project_id, p_branch_id) x where x.status = 'confirmed' and x.node_type in ('character', 'location', 'faction')),
  n as (
    select r.id, r.label, r.node_type as kind, array(select jsonb_array_elements_text(coalesce(r.properties -> 'aliases', '[]'::jsonb))) as aliases from r
    union all
    select c.id, c.name, 'character', '{}'::text[] from storyboard_cast c
     where c.project_id = p_project_id and c.set_aside_at is null
       and not exists (select 1 from r where r.cast_id = c.id or (r.node_type = 'character' and lower(r.label) = lower(c.name)))
  )
  select n.id, n.label, n.kind, n.aliases, (count(*) over ())::int from n
   where p_words is null or exists (select 1 from unnest(n.label || n.aliases) t where btrim(coalesce(t, '')) <> '' and p_words ~* retired_term_pattern(t))
   order by n.label, n.id limit 1000 offset greatest(p_offset, 0)
$$;

-- Every scene the named ones are in from a point on, a row for each name in each. side null: it cannot be told whether
-- the scene is before that point or after, and such a scene is given, never dropped.
create or replace function public.change_scenes(p_project_id uuid, p_branch_id uuid, p_entities uuid[], p_time numeric default null, p_source uuid default null, p_offset int default 0)
returns table (entity uuid, source_type text, source_id uuid, title text, part text, reading_rank int, story_time numeric, time_basis text, flashback boolean, side int, how text[], quotes text[], total int)
language sql stable set search_path = public as $$
  select x.e, s.source_type, s.source_id, s.title, source_part(s.book, s.title), s.reading_rank, s.story_time, s.time_basis, s.flashback, s.side, s.how, s.quotes, (count(*) over ())::int
    from (select distinct e from unnest(p_entities) e) x cross join lateral entity_scenes(p_project_id, p_branch_id, x.e, p_time, p_source) s
   where s.source_id is not null
   order by s.story_time nulls last, s.source_type, s.reading_rank, s.source_id, x.e, s.event_id limit 1000 offset greatest(p_offset, 0)
$$;

-- What somebody else learns from a point on, in lines that name one of these. known_otherwise: the same person learns
-- the same thing in a line that does not name them, so it does not hang on them.
create or replace function public.change_lessons(p_project_id uuid, p_branch_id uuid, p_entities uuid[], p_time numeric default null, p_source uuid default null, p_offset int default 0)
returns table (entity uuid, knower uuid, knower_label text, knower_names text[], what text, quote text, source_type text, source_id uuid, title text, part text, reading_rank int, story_time numeric,
               side int, known_otherwise boolean, total int)
language sql stable set search_path = public as $$
  with e as materialized (
    select x.id, x.from_id, x.quote, x.source_type, x.source_id, lower(coalesce(f.properties ->> 'description', f.label)) as same, coalesce(f.properties ->> 'description', f.label) as what
      from record_edges(p_project_id, p_branch_id) x join graph_nodes f on f.id = x.to_id where x.edge_type = 'KNOWS_ABOUT' and x.status = 'confirmed' and x.source_id is not null),
  me as materialized (
    select w.asked, w.id, array(select retired_term_pattern(t.t) from (select w.label union select jsonb_array_elements_text(coalesce(g.properties -> 'aliases', '[]'::jsonb))) t(t) where btrim(coalesce(t.t, '')) <> '') as pats
      from record_names(p_project_id, p_branch_id, p_entities) w left join graph_nodes g on g.id = w.id
  ),
  o as materialized (select * from story_side(p_project_id, p_time, p_source)),
  hit as materialized (select me.asked, me.pats, e.* from e join me on e.from_id <> me.id and e.quote ~* any (me.pats))
  select h.asked, k.id, k.label, array_append(array(select jsonb_array_elements_text(coalesce(k.properties -> 'aliases', '[]'::jsonb))), k.label), h.what, h.quote,
         h.source_type, h.source_id, o.title, source_part(o.book, o.title), o.reading_rank, o.story_time, o.side,
         exists (select 1 from e x where x.from_id = h.from_id and x.same = h.same and x.id <> h.id and not (x.quote ~* any (h.pats))),
         (count(*) over ())::int
    from hit h join graph_nodes k on k.id = h.from_id
    join o on o.source_type = h.source_type and o.source_id = h.source_id and o.left_out is null
   where coalesce(o.side, 0) >= 0
   order by o.story_time nulls last, o.place, o.reading_rank, h.id, h.asked limit 1000 offset greatest(p_offset, 0)
$$;

-- Where words still stand in the texts: chapters and sketches from a point on, and documents, which have no place in
-- the story. The sweep's matcher. line: the sentence they stand in, as it is written.
create or replace function public.change_terms(p_project_id uuid, p_branch_id uuid, p_terms text[], p_time numeric default null, p_source uuid default null, p_offset int default 0)
returns table (term text, source_type text, source_id uuid, title text, part text, reading_rank int, story_time numeric, side int, line text, hits int, total int)
language sql stable set search_path = public as $$
  with terms as (select distinct btrim(t) as term, retired_term_pattern(t) as pat from unnest(p_terms) t where btrim(coalesce(t, '')) <> ''),
  o as materialized (select * from story_side(p_project_id, p_time, p_source)),
  x as (
    select t.term, t.pat, c.source_type, c.source_id, c.title, c.body, regexp_instr(c.body, t.pat, 1, 1, 0, 'i') as at
      from check_texts(p_project_id) c cross join terms t where c.body ~* t.pat
  )
  select x.term, x.source_type, x.source_id, x.title, case when x.source_type <> 'document' then source_part(o.book, o.title) end, o.reading_rank, o.story_time, o.side,
         btrim(coalesce(substring(left(x.body, x.at - 1) from '[^.!?\n]*$'), '') || coalesce(substring(substr(x.body, x.at) from '^[^.!?\n]*[.!?]?'), ''), E' \t\r\n'),
         regexp_count(x.body, x.pat, 1, 'i'), (count(*) over ())::int
    from x left join o on o.source_type = x.source_type and o.source_id = x.source_id
   where x.source_type = 'document' or (o.source_id is not null and o.left_out is null and coalesce(o.side, 0) >= 0)
   order by (x.source_type = 'document'), o.story_time nulls last, o.place, o.reading_rank, x.title, x.source_id, x.term limit 1000 offset greatest(p_offset, 0)
$$;

-- The texts themselves, with where each stands in the story. at: smaller is earlier; null for a document, and for a scene
-- that cannot be put in order with the rest.
create or replace function public.change_texts(p_project_id uuid, p_ids uuid[], p_time numeric default null, p_source uuid default null, p_offset int default 0)
returns table (source_type text, source_id uuid, title text, part text, body text, source_hash text, at int, side int, total int)
language sql stable set search_path = public as $$
  with o as materialized (
    select s.*, (row_number() over (order by s.story_time, s.place, s.reading_rank))::int as rk, count(s.story_time) over (partition by true) as timed, count(*) over (partition by true) as scenes,
           min(s.place) over (partition by true) = max(s.place) over (partition by true) as one_kind
      from story_side(p_project_id, p_time, p_source) s where s.left_out is null)
  select c.source_type, c.source_id, c.title, case when o.source_id is not null then source_part(o.book, o.title) end, c.body, c.source_hash,
         case when o.story_time is not null or (o.timed = 0 and o.one_kind) then o.rk end, o.side, (count(*) over ())::int
    from check_texts(p_project_id) c left join o on o.source_type = c.source_type and o.source_id = c.source_id
   where c.source_id = any (p_ids) and (c.source_type = 'document' or o.source_id is not null)
   order by o.rk nulls last, c.source_id limit 1000 offset greatest(p_offset, 0)
$$;

-- What the writer says these arcs are for, and still stands.
create or replace function public.change_purposes(p_project_id uuid, p_branch_id uuid, p_arcs uuid[], p_offset int default 0)
returns table (arc_id uuid, text text, total int)
language sql stable set search_path = public as $$
  select a.a, i.text, (count(*) over ())::int from (select distinct a from unnest(p_arcs) a) a cross join lateral intent_for(p_project_id, p_branch_id, 'arc', a.a) i
   where i.status = 'current' and btrim(i.text) <> '' order by a.a, i.said_at, i.id limit 1000 offset greatest(p_offset, 0)
$$;

-- What a check stands on, and what it cannot: for the whole story and for each part of it. asked: scenes a model has
-- been asked about arcs, at the text they have now. One value, so nothing is cut short.
create or replace function public.change_coverage(p_project_id uuid, p_branch_id uuid, p_time numeric default null, p_source uuid default null)
returns jsonb language plpgsql stable set search_path = public as $$
declare v_indexed uuid[] := '{}'; v_arcs jsonb := arc_counts(p_project_id, p_branch_id); v jsonb;
begin
  -- Looked up by name: the meaning index comes from a migration of its own, and a check must work without it. A scene
  -- counts only when every piece of it in the index still stands in its text, and the last one reaches the end: one
  -- edited since would be searched as it was, not as it is.
  if to_regclass('public.content_chunks') is not null then
    execute $q$
      with c as materialized (select x.source_id, btrim(regexp_replace(x.content, '\s+', ' ', 'g')) as words, x.embedding is not null as there from public.content_chunks x
                               where x.project_id = $1 and x.source_type in ('chapter', 'scene')),
      t as materialized (select r.source_id, btrim(regexp_replace(r.body, '\s+', ' ', 'g')) as words from reading_sources($1) r where r.why_not is null and r.source_id in (select c.source_id from c)),
      s as (select t.source_id from t join c on c.source_id = t.source_id group by t.source_id, t.words
            having bool_and(c.there and strpos(t.words, c.words) > 0) and bool_or(right(t.words, length(c.words)) = c.words))
      select coalesce(array_agg(s.source_id), '{}') from s $q$ into v_indexed using p_project_id;
  end if;
  with o as materialized (select s.*, source_part(s.book, s.title) as part_name from story_side(p_project_id, p_time, p_source) s where s.left_out is null),
  t as materialized (select r.source_type, r.source_id, r.source_hash from reading_sources(p_project_id) r where r.why_not is null),
  kept as materialized (
    select e.source_type, e.source_id from record_edges(p_project_id, p_branch_id) e where e.status = 'confirmed' and e.source_id is not null
    union select n.source_type, n.source_id from record_nodes(p_project_id, p_branch_id) n where n.status = 'confirmed' and n.node_type = 'fact' and n.source_id is not null
  ),
  asked as materialized (
    select distinct s.value ->> 'type' as source_type, (s.value ->> 'id')::uuid as source_id, s.value ->> 'hash' as source_hash
      from arc_passes p cross join lateral jsonb_array_elements(p.scenes) s where p.project_id = p_project_id and p.branch_id is not distinct from p_branch_id and p.status = 'read'
  ),
  s as materialized (
    select o.*, k.source_id is not null as is_kept, a.source_id is not null as is_asked, o.source_id = any (v_indexed) as is_indexed
      from o join t on t.source_type = o.source_type and t.source_id = o.source_id
      left join kept k on k.source_type = o.source_type and k.source_id = o.source_id
      left join asked a on a.source_type = t.source_type and a.source_id = t.source_id and a.source_hash = t.source_hash
  ),
  p as (
    select s.part_name, min(s.place) as place, min(s.reading_rank) as first, count(*) as scenes, count(*) filter (where s.is_kept) as kept, count(*) filter (where s.is_asked) as asked,
           count(*) filter (where s.time_basis = 'marked') as marked, count(*) filter (where s.time_basis = 'carried') as carried, count(*) filter (where s.time_basis = 'reading order') as unknown
      from s group by s.part_name
  )
  select jsonb_build_object(
    'scenes', (select jsonb_build_object('total', count(*), 'kept', count(*) filter (where s.is_kept), 'asked', count(*) filter (where s.is_asked), 'indexed', count(*) filter (where s.is_indexed),
                                         'marked', count(*) filter (where s.time_basis = 'marked'), 'carried', count(*) filter (where s.time_basis = 'carried'), 'unknown', count(*) filter (where s.time_basis = 'reading order'),
                                         'from_there', count(*) filter (where s.side >= 0), 'cannot_tell', count(*) filter (where s.side is null)) from s),
    'parts', (select coalesce(jsonb_agg(jsonb_build_object('part', p.part_name, 'scenes', p.scenes, 'kept', p.kept, 'asked', p.asked, 'marked', p.marked, 'carried', p.carried, 'unknown', p.unknown) order by p.place, p.first), '[]'::jsonb) from p),
    'arcs', v_arcs -> 'arcs', 'beats', v_arcs -> 'beats',
    'documents', (select count(*) from check_texts(p_project_id) c where c.source_type = 'document'))
  into v;
  return v;
end $$;

-- ---------------------------------------------------------------- one check
-- Save the writer's change. Who it names must be theirs.
create or replace function public.save_change(p jsonb)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid; v_project uuid := (p ->> 'project_id')::uuid; v_branch uuid := (p ->> 'branch_id')::uuid;
begin
  if exists (select 1 from jsonb_array_elements(coalesce(p -> 'names', '[]'::jsonb)) n
              where coalesce(n ->> 'how', '') not in ('gone', 'changed') or not exists (select 1 from change_names(v_project, v_branch, n ->> 'label') k where k.id = (n ->> 'id')::uuid)) then
    raise exception 'One of those names is not in this project.';
  end if;
  if p ->> 'applies_source_id' is not null and not exists (select 1 from story_order(v_project) o where o.source_id = (p ->> 'applies_source_id')::uuid and o.source_type = p ->> 'applies_source_type') then
    raise exception 'That scene is not in this project.';
  end if;
  insert into changes (project_id, branch_id, words, names, terms, applies_from, applies_from_story_time, applies_source_type, applies_source_id)
  values (v_project, v_branch, btrim(p ->> 'words'), coalesce(p -> 'names', '[]'::jsonb),
          array(select btrim(t) from jsonb_array_elements_text(coalesce(p -> 'terms', '[]'::jsonb)) t where btrim(t) <> ''),
          coalesce(p ->> 'applies_from', 'always'), (p ->> 'applies_from_story_time')::numeric, p ->> 'applies_source_type', (p ->> 'applies_source_id')::uuid)
  returning id into v_id;
  return v_id;
end $$;

-- Flags into the table, each held to the texts. Gives back how many were refused. Used by the two functions below.
create or replace function public.put_impact_hits(p_run uuid, p_hits jsonb, p_model text)
returns int language plpgsql set search_path = public as $$
declare r impact_runs; h jsonb; v_places jsonb; v_evidence jsonb; v_texts jsonb; v_refused int := 0;
begin
  select * into r from impact_runs where id = p_run;
  select coalesce(jsonb_object_agg(t.source_type || ':' || t.source_id, t.body), '{}'::jsonb) into v_texts from check_texts(r.project_id) t
   where t.source_id in (select (x ->> 'id')::uuid from jsonb_array_elements(p_hits) f, jsonb_array_elements((f -> 'places') || coalesce(f -> 'evidence', '[]'::jsonb)) x);
  for h in select value from jsonb_array_elements(p_hits) loop
    select jsonb_agg(jsonb_build_object('type', x ->> 'type', 'id', x ->> 'id', 'quote', x ->> 'quote', 'around', words_around(v_texts ->> ((x ->> 'type') || ':' || (x ->> 'id')), x ->> 'quote'))) into v_places
      from jsonb_array_elements(h -> 'places') x;
    select coalesce(jsonb_agg(jsonb_build_object('type', x ->> 'type', 'id', x ->> 'id', 'quote', x ->> 'quote', 'around', words_around(v_texts ->> ((x ->> 'type') || ':' || (x ->> 'id')), x ->> 'quote'))), '[]'::jsonb) into v_evidence
      from jsonb_array_elements(coalesce(h -> 'evidence', '[]'::jsonb)) x;
    if v_places is null or exists (select 1 from jsonb_array_elements(v_places || v_evidence) x where x ->> 'around' is null)
       or (h ->> 'arc_id' is not null and not exists (select 1 from arcs a where a.id = (h ->> 'arc_id')::uuid and a.project_id = r.project_id)) then
      v_refused := v_refused + 1; continue;
    end if;
    insert into impact_hits (project_id, branch_id, change_id, run_id, net, layer, kind, arc_id, places, evidence, says, question, options, unsure, model, hit_key)
    values (r.project_id, r.branch_id, r.change_id, r.id, (h ->> 'net')::smallint, (h ->> 'layer')::smallint, h ->> 'kind', (h ->> 'arc_id')::uuid, v_places, v_evidence,
            coalesce(h ->> 'says', ''), h ->> 'question', array(select jsonb_array_elements_text(coalesce(h -> 'options', '[]'::jsonb))), coalesce(h ->> 'unsure', ''), p_model, '')
    on conflict (project_id, branch_id, change_id, hit_key) do update set run_id = excluded.run_id, updated_at = now();
  end loop;
  return v_refused;
end $$;

-- Begin a check: what the first two nets found goes in at once, with the pieces the third is to be asked about.
create or replace function public.start_impact_run(p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare c changes; v_run uuid; n int; v_open boolean := jsonb_array_length(p -> 'work') > 0;
begin
  select * into c from changes where id = (p ->> 'change_id')::uuid and project_id = (p ->> 'project_id')::uuid and branch_id is not distinct from (p ->> 'branch_id')::uuid for update;
  if c.id is null then raise exception 'That change is not in this project.'; end if;
  update impact_runs set status = 'replaced', finished_at = now() where change_id = c.id and status = 'open';
  insert into impact_runs (project_id, branch_id, change_id, nets, coverage, touched, work, status, started_at, finished_at)
  values (c.project_id, c.branch_id, c.id, p -> 'nets', p -> 'coverage', p -> 'touched', p -> 'work', case when v_open then 'open' else 'done' end, clock_timestamp(), case when v_open then null else clock_timestamp() end)
  returning id into v_run;
  n := put_impact_hits(v_run, p -> 'hits', null);
  -- The first net quotes what it has just read, so this is a scene edited in between.
  if n > 0 then raise exception 'A scene changed while it was being checked. Check again.'; end if;
  return jsonb_build_object('run', v_run);
end $$;

-- The next piece to ask about. One at a time; a piece left hanging for five minutes is taken up again.
create or replace function public.claim_impact_piece(p_run uuid)
returns jsonb language plpgsql set search_path = public as $$
declare r impact_runs; w jsonb; i int;
begin
  select * into r from impact_runs where id = p_run for update;
  if r.id is null or r.status <> 'open' then return jsonb_build_object('closed', true); end if;
  if exists (select 1 from jsonb_array_elements(r.work) x where x ->> 'state' = 'asking' and (x ->> 'at')::timestamptz > now() - interval '5 minutes') then return jsonb_build_object('busy', true); end if;
  select (x.n - 1)::int, x.value into i, w from jsonb_array_elements(r.work) with ordinality x(value, n)
   where x.value ->> 'state' in ('waiting', 'asking') order by coalesce((x.value ->> 'tries')::int, 0), x.n limit 1;
  if i is null then return jsonb_build_object('closed', true); end if;
  update impact_runs set work = jsonb_set(work, array[i::text], w || jsonb_build_object('state', 'asking', 'at', now())) where id = r.id;
  return jsonb_build_object('n', i, 'piece', w);
end $$;

-- How a piece went, and the flags it raised. The check is done when no piece is left.
create or replace function public.end_impact_piece(p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare r impact_runs; i int := (p ->> 'n')::int; v_refused int := 0; v_left int;
begin
  select * into r from impact_runs where id = (p ->> 'run_id')::uuid for update;
  if r.id is null or r.status <> 'open' or (r.work -> i ->> 'state') is distinct from 'asking' then return jsonb_build_object('stale', true); end if;
  -- Flags that stood go in even when the piece is to be asked about again: a second answer never takes one away.
  v_refused := put_impact_hits(r.id, coalesce(p -> 'hits', '[]'::jsonb), p ->> 'model');
  r.work := jsonb_set(r.work, array[i::text], (r.work -> i) || coalesce(p -> 'result', '{}'::jsonb) || jsonb_build_object('state', p ->> 'state', 'at', now(), 'refused', v_refused));
  select count(*) into v_left from jsonb_array_elements(r.work) x where x ->> 'state' in ('waiting', 'asking');
  update impact_runs set work = r.work, models = (select coalesce(array_agg(distinct m), '{}') from unnest(models || (p ->> 'model')) m where m is not null),
         status = case when v_left = 0 then 'done' else 'open' end, finished_at = case when v_left = 0 then clock_timestamp() end where id = r.id;
  return jsonb_build_object('left', v_left, 'refused', v_refused);
end $$;

-- ---------------------------------------------------------------- the screens
-- A closed flag whose words have changed since: it is open again, whatever its row says.
create or replace function public.flags_back(p_project_id uuid, p_change uuid default null)
returns table (id uuid)
language sql stable set search_path = public as $$
  with h as materialized (select x.id, x.looked_at, p.value as p from impact_hits x cross join lateral jsonb_array_elements(x.places || x.evidence) p
                           where x.project_id = p_project_id and x.status <> 'open' and (p_change is null or x.change_id = p_change)),
  t as materialized (select c.* from check_texts(p_project_id) c where c.source_id in (select (h.p ->> 'id')::uuid from h))
  select distinct h.id from h left join t on t.source_type = h.p ->> 'type' and t.source_id = (h.p ->> 'id')::uuid
   where words_around(t.body, h.p ->> 'quote') is distinct from (h.p ->> 'around')
     -- and it is not the text the writer had before them when they closed it
     and not exists (select 1 from jsonb_array_elements(h.looked_at) l where l ->> 'id' = h.p ->> 'id' and l ->> 'hash' = t.source_hash)
$$;

-- The changes, newest first, each with its last check and how its flags stand.
create or replace function public.changes_list(p_project_id uuid, p_branch_id uuid, p_offset int default 0)
returns table (id uuid, words text, names jsonb, terms text[], applies_from text, applies_from_story_time numeric, applies_source_id uuid, applies_title text, said_at timestamptz, retired_at timestamptz,
               run_id uuid, run_status text, checked_at timestamptz, open_flags int, closed_flags int, total int)
language sql stable set search_path = public as $$
  with back as materialized (select b.id from flags_back(p_project_id) b),
  f as (select h.change_id, count(*) filter (where h.status = 'open' or b.id is not null) as open, count(*) filter (where h.status <> 'open' and b.id is null) as closed
          from impact_hits h left join back b on b.id = h.id where h.project_id = p_project_id group by 1)
  select c.id, c.words, c.names, c.terms, c.applies_from, c.applies_from_story_time, c.applies_source_id,
         case when c.applies_source_type = 'chapter' then (select h.title from chapters h where h.id = c.applies_source_id) else (select t.title from treatments t where t.id = c.applies_source_id) end,
         c.said_at, c.retired_at, r.id, r.status, r.started_at, coalesce(f.open, 0)::int, coalesce(f.closed, 0)::int, (count(*) over ())::int
    from changes c left join lateral (select x.* from impact_runs x where x.change_id = c.id order by x.started_at desc, x.id limit 1) r on true left join f on f.change_id = c.id
   where c.project_id = p_project_id and c.branch_id is not distinct from p_branch_id
   order by c.said_at desc, c.id limit 1000 offset greatest(p_offset, 0)
$$;

-- Every flag on a change, open ones first, layer by layer, in story order. stands: how it stands now, which is 'open'
-- again when it has come back. there, in each place: its quote is still where it was. last: the latest check found it too.
create or replace function public.impact_flags(p_project_id uuid, p_branch_id uuid, p_change uuid, p_offset int default 0)
returns table (id uuid, stands text, back boolean, last boolean, net int, layer int, kind text, arc_id uuid, arc_title text, places jsonb, evidence jsonb, says text, question text, options text[],
               unsure text, model text, reason text, decided_at timestamptz, going_ahead_at timestamptz, going_ahead_reason text, created_at timestamptz, open_total int, total int)
language sql stable set search_path = public as $$
  with h as materialized (select x.*, b.id is not null as is_back from impact_hits x left join flags_back(p_project_id, p_change) b on b.id = x.id
                           where x.project_id = p_project_id and x.branch_id is not distinct from p_branch_id and x.change_id = p_change),
  t as materialized (select c.* from check_texts(p_project_id) c where c.source_id in (select (p ->> 'id')::uuid from h, jsonb_array_elements(h.places || h.evidence) p)),
  o as materialized (select * from story_order(p_project_id)),
  q as materialized (
    select h.id, e.what, coalesce(o.story_time, 1e18) as at, coalesce(o.place, 9) as place, coalesce(o.reading_rank, 0) as rk,
           jsonb_build_object('type', p.value ->> 'type', 'id', p.value ->> 'id', 'quote', p.value ->> 'quote', 'title', coalesce(t.title, o.title, ''), 'part', case when o.source_id is not null then source_part(o.book, o.title) end,
                              'story_time', o.story_time, 'time_basis', o.time_basis, 'there', words_around(t.body, p.value ->> 'quote') is not distinct from (p.value ->> 'around')) as p
      from h cross join lateral (select 'places' as what, h.places as list union all select 'evidence', h.evidence) e
      cross join lateral jsonb_array_elements(e.list) p
      left join t on t.source_type = p.value ->> 'type' and t.source_id = (p.value ->> 'id')::uuid
      left join o on o.source_type = p.value ->> 'type' and o.source_id = (p.value ->> 'id')::uuid
  ),
  s as (
    select q.id, min(q.at) filter (where q.what = 'places') as at, min(q.rk) filter (where q.what = 'places') as rk,
           jsonb_agg(q.p order by q.at, q.place, q.rk) filter (where q.what = 'places') as places,
           coalesce(jsonb_agg(q.p order by q.at, q.place, q.rk) filter (where q.what = 'evidence'), '[]'::jsonb) as evidence
      from q group by q.id
  ),
  latest as (select r.id from impact_runs r where r.change_id = p_change order by r.started_at desc, r.id limit 1)
  select h.id, case when h.is_back then 'open' else h.status end, h.is_back, h.run_id = (select l.id from latest l), h.net::int, h.layer::int, h.kind, h.arc_id, a.title, s.places, s.evidence, h.says, h.question, h.options,
         h.unsure, h.model, h.reason, h.decided_at, h.going_ahead_at, h.going_ahead_reason, h.created_at, (count(*) filter (where h.status = 'open' or h.is_back) over ())::int, (count(*) over ())::int
    from h join s on s.id = h.id left join arcs a on a.id = h.arc_id
   order by (h.status <> 'open' and not h.is_back), h.layer, s.at, s.rk, h.net, h.id limit 1000 offset greatest(p_offset, 0)
$$;

-- The writer's word on a flag: 'dismiss' (it is fine), 'resolve' (dealt with), 'go_ahead' (I am doing it anyway: it stays
-- open) or 'reopen'. The triggers hold the rules; this only says it.
create or replace function public.decide_flag(p_project_id uuid, p_flag uuid, p_to text, p_reason text default '')
returns void language plpgsql set search_path = public as $$
declare h impact_hits;
begin
  select * into h from impact_hits where id = p_flag and project_id = p_project_id for update;
  if h.id is null then raise exception 'That flag is not in this project.'; end if;
  if p_to not in ('dismiss', 'resolve', 'go_ahead', 'reopen') then raise exception 'Say dismiss, resolve, go_ahead or reopen.'; end if;
  if p_to <> 'reopen' and btrim(coalesce(p_reason, '')) = '' then raise exception 'Say why, in your own words.'; end if;
  if p_to = 'go_ahead' then update impact_hits set going_ahead_at = clock_timestamp(), going_ahead_reason = btrim(p_reason), updated_at = now() where id = h.id; return; end if;
  -- One that came back is opened first, so that closing it again is a decision of its own.
  if h.status <> 'open' then update impact_hits set status = 'open', reason = '', updated_at = now() where id = h.id; end if;
  if p_to <> 'reopen' then update impact_hits set status = case p_to when 'dismiss' then 'dismissed' else 'resolved' end, reason = btrim(p_reason), updated_at = now() where id = h.id; end if;
end $$;

-- ---------------------------------------------------------------- signed-in accounts only, as themselves
do $$
declare fn text;
begin
  foreach fn in array array['check_texts(uuid)', 'words_around(text, text)', 'change_names(uuid, uuid, text, int)', 'change_scenes(uuid, uuid, uuid[], numeric, uuid, int)', 'change_lessons(uuid, uuid, uuid[], numeric, uuid, int)',
                            'change_terms(uuid, uuid, text[], numeric, uuid, int)', 'change_texts(uuid, uuid[], numeric, uuid, int)', 'change_purposes(uuid, uuid, uuid[], int)', 'change_coverage(uuid, uuid, numeric, uuid)', 'save_change(jsonb)',
                            'put_impact_hits(uuid, jsonb, text)', 'start_impact_run(jsonb)', 'claim_impact_piece(uuid)', 'end_impact_piece(jsonb)', 'flags_back(uuid, uuid)', 'changes_list(uuid, uuid, int)',
                            'impact_flags(uuid, uuid, uuid, int)', 'decide_flag(uuid, uuid, text, text)'] loop
    execute format('revoke all on function public.%s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon', fn); end if;
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end $$;

-- The API learns the new tables and functions at once.
notify pgrst, 'reload schema';
