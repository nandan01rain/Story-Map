-- 20261222_summaries.sql -- summaries, handoff notes, what each model made, and what a day has taken (impact build R8, handoff §73)
--
-- NOT APPLIED until the writer pastes it. Safe to run twice. Needs 20261221_branches.sql, and stops before changing
-- anything if that is missing. To back it out: supabase/reverse/20261222_summaries_reverse.sql.
--
-- Do not paste an older one again after this (20261219 to 20261221): it would put older functions back. If that has
-- happened, paste this one again.
--
-- What it does:
--   1. summaries      what a model says a scene, a chapter, a stretch of about sixteen of them, a book, or the saga is about.
--                     Each is kept with the hash of what it was made from, the model and the version of the instructions.
--                     A summary is never part of the story record, and nothing in the record is ever taken from one.
--   2. handoff_notes  the project's working notes for the assistant, a line at a time, each with the day the writer last
--                     confirmed it. Only the writer writes them. They are never evidence for anything in the story.
--   3. prompt_version one new column on scene_reads and arc_passes: which version of the instructions was used. Every row
--                     that exists is version 1.
--   4. The two queues (reading_queue, arc_sources) and the two claims, again, with this difference: a scene read at its
--      present words counts as read WHICHEVER model read it. Choosing another model no longer makes every scene due. Who
--      read it is given beside it, so that the writer can choose to have it read again.
--   5. Functions: the summaries as a tree with what is out of date, saving them, what each model has made, and what has
--      been sent since a moment (for the day's counter).
--   6. The run log may also say 'search': the texts sent for the meaning search were not counted before.
--
-- Which summaries are out of date is never written down: it is worked out each time from the words as they are, so it
-- cannot be wrong. Change one scene, and that scene, its stretch, its book and the saga are out of date, and nothing else.
-- Nothing is deleted: a summary that is out of date stays, and is current again if the words go back to what they were.

do $$
begin
  if to_regprocedure('public.branch_here(uuid, uuid)') is null then
    raise exception 'Run 20261221_branches.sql first. Nothing was changed.';
  end if;
end $$;

-- ---------------------------------------------------------------- 1 and 2. the tables
create table if not exists public.summaries (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id     uuid not null references public.projects (id) on delete cascade,
  branch_id      uuid,                   -- null: a branch holds no words of its own, so what is said of them holds in every branch
  level          text not null check (level in ('scene', 'chapter', 'stretch', 'book', 'saga')),
  -- What it is of. A scene or a chapter: that one. A stretch: the first one in it. A book: its part (B1, Backstory...).
  source_type    text check (source_type in ('treatment', 'chapter')),
  source_id      uuid,
  part           text not null default '',
  source_hash    text not null,          -- of the words it was made from; above a scene, of all their hashes in order
  text           text not null check (btrim(text) <> '' and length(text) <= 4000),
  model          text not null,          -- provider:model
  prompt_version integer not null default 1,
  chars          integer not null default 0,   -- how much it was made from
  created_at     timestamptz not null default now(),
  check ((level in ('book', 'saga')) = (source_id is null)),
  check ((level = 'saga') = (part = ''))
);
create unique index if not exists summaries_key on public.summaries (project_id, branch_id, level, source_type, source_id, part, source_hash, model, prompt_version) nulls not distinct;

create table if not exists public.handoff_notes (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id   uuid not null references public.projects (id) on delete cascade,
  branch_id    uuid,                     -- null = the whole project; no screen writes one for a branch
  text         text not null check (btrim(text) <> '' and length(text) <= 500),
  confirmed_on date not null default current_date,
  status       text not null default 'current' check (status in ('current', 'set_aside')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists handoff_notes_project on public.handoff_notes (project_id, status);

-- Read, add, change. No delete policy, so no one can delete.
do $$
declare t text;
begin
  foreach t in array array['summaries', 'handoff_notes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "own rows read" on public.%I', t);
    execute format('create policy "own rows read" on public.%I for select to authenticated using (user_id = auth.uid())', t);
    execute format('drop policy if exists "own rows add" on public.%I', t);
    execute format('create policy "own rows add" on public.%I for insert to authenticated with check (user_id = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid()))', t);
    execute format('drop policy if exists "own rows change" on public.%I', t);
    execute format('create policy "own rows change" on public.%I for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid()))', t);
    execute format('grant select, insert, update on table public.%I to authenticated', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on table public.%I from anon', t); end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- 3. which instructions
alter table public.scene_reads add column if not exists prompt_version integer not null default 1;
alter table public.arc_passes  add column if not exists prompt_version integer not null default 1;
drop index if exists public.scene_reads_key;
create unique index if not exists scene_reads_once on public.scene_reads (project_id, branch_id, source_type, source_id, source_hash, model, prompt_version) nulls not distinct;

alter table public.assistant_runs drop constraint if exists assistant_runs_job_check;
alter table public.assistant_runs add constraint assistant_runs_job_check check (job in ('reading', 'questions', 'test', 'search'));

-- ---------------------------------------------------------------- 4. the queues: read is read, whoever read it
-- (With one more argument each is another function to Postgres, so the older ones go first.)
drop function if exists public.reading_queue(uuid, uuid, text, int);
drop function if exists public.claim_reading(uuid, uuid, text, uuid, text, text);
drop function if exists public.arc_sources(uuid, uuid, text, int);
drop function if exists public.claim_arc_pass(uuid, uuid, text, text, jsonb, int);

-- state is about the scene: read once any model has read these words. mine is about this model with these instructions:
-- null, reading, waiting, read or failed; attempts and error are its own. read_by: every model that has read these words.
-- tried: this model has read this scene, whatever it said then (for the trial).
create or replace function public.reading_queue(p_project_id uuid, p_branch_id uuid, p_model text, p_offset int default 0, p_prompt int default 1)
returns table (source_type text, source_id uuid, title text, chars int, source_hash text, place int, seq numeric, other_live int, why_not text,
               state text, attempts int, error text, found int, kept int, discarded int, mine text, read_by text[], tried boolean)
language sql stable set search_path = public as $$
  with reads as materialized (select r.* from scene_reads r where r.project_id = p_project_id and r.branch_id is not distinct from p_branch_id),
  stands as (
    select distinct on (r.source_type, r.source_id, r.source_hash) r.source_type, r.source_id, r.source_hash, r.found, r.kept, r.discarded
      from reads r where r.status = 'read' order by r.source_type, r.source_id, r.source_hash, (r.model = p_model and r.prompt_version = p_prompt) desc, r.finished_at desc nulls last
  ),
  who as (select r.source_type, r.source_id, r.source_hash, array_agg(distinct r.model order by r.model) as models from reads r where r.status = 'read' group by 1, 2, 3),
  before as (select r.source_type, r.source_id, bool_or(r.model = p_model) as tried from reads r where r.status = 'read' group by 1, 2)
  select s.source_type, s.source_id, s.title, length(s.body), s.source_hash, s.place, s.seq, s.other_live, s.why_not,
         case when s.why_not is not null then 'not_read'
              when t.source_id is not null then 'read'
              when m.status = 'failed' then 'failed'
              when m.status = 'reading' and m.started_at > now() - interval '5 minutes' then 'reading'
              when b.source_id is not null then 'changed'
              else 'unread' end,
         coalesce(m.attempts, 0), m.error, coalesce(t.found, 0), coalesce(t.kept, 0), coalesce(t.discarded, 0),
         case when m.status = 'reading' and m.started_at <= now() - interval '5 minutes' then 'waiting' else m.status end, coalesce(w.models, '{}'), coalesce(b.tried, false)
    from reading_sources(p_project_id) s
    left join reads m on m.source_type = s.source_type and m.source_id = s.source_id and m.source_hash = s.source_hash and m.model = p_model and m.prompt_version = p_prompt
    left join stands t on t.source_type = s.source_type and t.source_id = s.source_id and t.source_hash = s.source_hash
    left join who w on w.source_type = s.source_type and w.source_id = s.source_id and w.source_hash = s.source_hash
    left join before b on b.source_type = s.source_type and b.source_id = s.source_id
   order by s.place, s.seq, s.source_id
   limit 1000 offset greatest(p_offset, 0)
$$;

create or replace function public.claim_reading(p_project_id uuid, p_branch_id uuid, p_source_type text, p_source_id uuid, p_hash text, p_model text, p_prompt int default 1)
returns boolean language plpgsql set search_path = public as $$
declare took int;
begin
  insert into scene_reads as r (project_id, branch_id, source_type, source_id, source_hash, model, prompt_version, status, attempts, started_at)
  values (p_project_id, p_branch_id, p_source_type, p_source_id, p_hash, p_model, p_prompt, 'reading', 1, now())
  on conflict (project_id, branch_id, source_type, source_id, source_hash, model, prompt_version) do update
     set status = 'reading', attempts = r.attempts + 1, started_at = now(), finished_at = null, error = null
   where r.status in ('failed', 'waiting') or (r.status = 'reading' and r.started_at <= now() - interval '5 minutes');
  get diagnostics took = row_count;
  return took = 1;
end $$;

-- record_reading says which reading it finished; that reading now has a version too. Nothing else in it changes, so it is
-- edited in place rather than written out again.
do $$
declare
  v_def text := pg_get_functiondef('public.record_reading(jsonb)'::regprocedure);
  c_old constant text := 'and source_hash = v_hash and model = v_model';
  c_new constant text := ' and prompt_version = coalesce((p ->> ''prompt_version'')::int, 1)';
begin
  if position(c_new in v_def) > 0 then return; end if;
  if (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 2 then raise exception 'record_reading is not the one from 20261219_reading_record.sql. Nothing was changed.'; end if;
  execute replace(v_def, c_old, c_old || c_new);
end $$;

create or replace function public.claim_arc_pass(p_project_id uuid, p_branch_id uuid, p_part text, p_model text, p_scenes jsonb, p_chars int, p_prompt int default 1)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  if p_branch_id is not null then raise exception 'Arcs are proposed in the main story, where every branch sees them. The scenes are the same in all of them.'; end if;
  update arc_passes set status = 'waiting', finished_at = now(), error = 'Cut off.'
   where project_id = p_project_id and branch_id is not distinct from p_branch_id and status = 'reading' and started_at <= now() - interval '5 minutes';
  insert into arc_passes (project_id, branch_id, part, model, prompt_version, scenes, chars) values (p_project_id, p_branch_id, p_part, p_model, p_prompt, p_scenes, p_chars)
  on conflict do nothing returning id into v_id;
  return v_id;
end $$;

-- As the reading queue: asked is asked, whoever was asked. mine: asked of this model with these instructions. tries: its own.
create or replace function public.arc_sources(p_project_id uuid, p_branch_id uuid, p_model text, p_offset int default 0, p_prompt int default 1)
returns table (source_type text, source_id uuid, title text, part text, chars int, source_hash text, state text, tries int, total int, mine boolean, read_by text[])
language sql stable set search_path = public as $$
  with ready as materialized (
    select e.source_type, e.source_id from record_edges(p_project_id, p_branch_id) e where e.status = 'confirmed' and e.source_id is not null
    union
    select n.source_type, n.source_id from record_nodes(p_project_id, p_branch_id) n where n.status = 'confirmed' and n.node_type = 'fact' and n.source_id is not null
  ),
  asked as materialized (
    select s.value ->> 'type' as source_type, (s.value ->> 'id')::uuid as source_id, s.value ->> 'hash' as source_hash, p.status, p.model, p.model = p_model and p.prompt_version = p_prompt as mine
      from arc_passes p cross join lateral jsonb_array_elements(p.scenes) s
     where p.project_id = p_project_id and (p.branch_id is null or p.branch_id = p_branch_id) and p.status in ('read', 'failed')
  ),
  k as (
    select a.source_type, a.source_id, a.source_hash, bool_or(a.status = 'read') as done, bool_or(a.status = 'read' and a.mine) as mine, count(*) filter (where a.status = 'failed' and a.mine) as tries,
           array_agg(distinct a.model order by a.model) filter (where a.status = 'read') as models
      from asked a group by 1, 2, 3
  ),
  before as (select distinct a.source_type, a.source_id from asked a where a.status = 'read')
  select r.source_type, r.source_id, r.title, source_part(o.book, r.title), length(r.body), r.source_hash,
         case when y.source_id is null then 'not_ready' when k.done then 'read' when z.source_id is not null then 'changed' else 'due' end,
         coalesce(k.tries, 0)::int, (count(*) over ())::int, coalesce(k.mine, false), coalesce(k.models, '{}')
    from reading_sources(p_project_id) r
    join story_order(p_project_id) o on o.source_type = r.source_type and o.source_id = r.source_id
    left join ready y on y.source_type = r.source_type and y.source_id = r.source_id
    left join k on k.source_type = r.source_type and k.source_id = r.source_id and k.source_hash = r.source_hash
    left join before z on z.source_type = r.source_type and z.source_id = r.source_id
   where r.why_not is null
   order by o.place, o.reading_rank limit 1000 offset greatest(p_offset, 0)
$$;

-- ---------------------------------------------------------------- 5. summaries
-- Everything there can be a summary of, in story order, with the newest one that fits the words as they are.
--   state: current | stale (there is one, of other words) | missing
--   stretch: for a scene or chapter, the first one of the stretch it is in; null where its part is one stretch, and the
--   book is made straight from the scenes.
-- A stretch opens where a scene's own id says so (one in sixteen), so adding, moving or removing a scene changes the stretch
-- it is in and no other. The hash of a stretch or a part is of its scenes' hashes, in order; the saga's, of its parts'.
-- (Not of the stretches': in a copy of the project the scenes have other ids, so other stretches, and the same words.)
create or replace function public.summary_nodes(p_project_id uuid)
returns table (n bigint, level text, source_type text, source_id uuid, part text, title text, source_hash text, chars int, things int, stretch uuid, state text,
               id uuid, "text" text, model text, prompt_version int, made_at timestamptz)
language sql stable set search_path = public as $$
  with t as (
    select r.source_type, r.source_id, r.title, source_part(o.book, r.title) as part, length(r.body) as chars, r.source_hash, o.place, o.reading_rank
      from reading_sources(p_project_id) r join story_order(p_project_id) o on o.source_type = r.source_type and o.source_id = r.source_id
     where r.why_not is null
  ),
  n as (select t.*, row_number() over (partition by t.part order by t.place, t.reading_rank) as n from t),
  g as (select n.*, sum((n.n = 1 or get_byte(decode(md5(n.source_id::text), 'hex'), 0) % 16 = 0)::int) over (partition by n.part order by n.n) as s from n),
  things as materialized (
    select g.*, first_value(g.source_id) over w as first_id, first_value(g.source_type) over w as first_type, max(g.s) over (partition by g.part) as stretches,
           min(g.place * 1000000000::bigint + g.reading_rank) over (partition by g.part) as part_at
      from g window w as (partition by g.part, g.s order by g.n)
  ),
  st as (select x.part, x.s, x.first_id, x.first_type, x.stretches, x.part_at, md5(string_agg(x.source_hash, ',' order by x.n)) as h, sum(x.chars)::int as chars, count(*)::int as things, (array_agg(x.title order by x.n))[1] as title
           from things x group by x.part, x.s, x.first_id, x.first_type, x.stretches, x.part_at),
  bk as (select x.part, x.part_at, md5(string_agg(x.source_hash, ',' order by x.n)) as h, sum(x.chars)::int as chars, count(*)::int as things from things x group by x.part, x.part_at),
  nodes as (
    select case x.source_type when 'chapter' then 'chapter' else 'scene' end as level, x.source_type, x.source_id, x.part, x.title, x.source_hash as h, x.chars, 1 as things,
           case when x.stretches > 1 then x.first_id end as stretch, 0 as up, x.part_at as at, x.n as at2 from things x
    union all select 'stretch', y.first_type, y.first_id, y.part, y.title, y.h, y.chars, y.things, null, 1, y.part_at, y.s from st y where y.stretches > 1
    union all select 'book', null, null, b.part, b.part, b.h, b.chars, b.things, null, 2, b.part_at, 0 from bk b
    union all select 'saga', null, null, '', 'The whole saga', md5(string_agg(b.h, ',' order by b.part)), sum(b.chars)::int, sum(b.things)::int, null, 3, 0, 0 from bk b having count(*) > 1
  ),
  have as materialized (select m.* from summaries m where m.project_id = p_project_id and m.branch_id is null),
  fits as (select distinct on (h.level, h.source_type, h.source_id, h.part, h.source_hash) h.* from have h order by h.level, h.source_type, h.source_id, h.part, h.source_hash, h.created_at desc, h.id),
  other as (select distinct h.level, h.source_type, h.source_id, h.part from have h)
  select row_number() over (order by d.up desc, d.at, d.at2, d.source_id), d.level, d.source_type, d.source_id, d.part, d.title, d.h, d.chars, d.things, d.stretch,
         case when f.id is not null then 'current' when o.level is not null then 'stale' else 'missing' end,
         f.id, f.text, f.model, f.prompt_version, f.created_at
    from nodes d
    left join fits f on f.level = d.level and f.source_type is not distinct from d.source_type and f.source_id is not distinct from d.source_id and f.part = d.part and f.source_hash = d.h
    -- (a scene that has moved to another part still has one of its own)
    left join (select distinct x.level, x.source_type, x.source_id, case when x.source_id is null then x.part end as part from other x) o
      on o.level = d.level and o.source_type is not distinct from d.source_type and o.source_id is not distinct from d.source_id and (o.part is null or o.part = d.part)
$$;

-- The same for the apps: 1,000 rows at a time, each with how many there are.
create or replace function public.summary_tree(p_project_id uuid, p_offset int default 0)
returns table (level text, source_type text, source_id uuid, part text, title text, source_hash text, chars int, things int, stretch uuid, state text,
               id uuid, "text" text, model text, prompt_version int, made_at timestamptz, total int)
language sql stable set search_path = public as $$
  select s.level, s.source_type, s.source_id, s.part, s.title, s.source_hash, s.chars, s.things, s.stretch, s.state, s.id, s.text, s.model, s.prompt_version, s.made_at, (count(*) over ())::int
    from summary_nodes(p_project_id) s order by s.n limit 1000 offset greatest(p_offset, 0)
$$;

-- Save what came back, all or none. One made from words that have changed since is not saved, and is counted.
--   p: {"project_id", "model", "prompt_version", "items": [{"level", "source_type", "source_id", "part", "source_hash", "text", "chars"}]}
create or replace function public.save_summaries(p jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_project uuid := (p ->> 'project_id')::uuid;
  v_nodes   jsonb;
  v_saved   int := 0;
  v_stale   int := 0;
  k         text;
  x         jsonb;
begin
  if not exists (select 1 from projects pr where pr.id = v_project and pr.user_id = auth.uid()) then raise exception 'That project is not this account''s.'; end if;
  select coalesce(jsonb_object_agg(concat_ws('|', t.level, coalesce(t.source_type, ''), coalesce(t.source_id::text, ''), t.part), t.source_hash), '{}'::jsonb) into v_nodes from summary_nodes(v_project) t;
  for x in select value from jsonb_array_elements(coalesce(p -> 'items', '[]'::jsonb)) loop
    k := concat_ws('|', x ->> 'level', coalesce(x ->> 'source_type', ''), coalesce(x ->> 'source_id', ''), coalesce(x ->> 'part', ''));
    if v_nodes ->> k is distinct from x ->> 'source_hash' then v_stale := v_stale + 1; continue; end if;
    insert into summaries as s (project_id, level, source_type, source_id, part, source_hash, text, model, prompt_version, chars)
    values (v_project, x ->> 'level', x ->> 'source_type', (x ->> 'source_id')::uuid, coalesce(x ->> 'part', ''), x ->> 'source_hash', btrim(x ->> 'text'), p ->> 'model', coalesce((p ->> 'prompt_version')::int, 1), coalesce((x ->> 'chars')::int, 0))
    on conflict (project_id, branch_id, level, source_type, source_id, part, source_hash, model, prompt_version) do update set text = excluded.text, chars = excluded.chars, created_at = now();
    v_saved := v_saved + 1;
  end loop;
  return jsonb_build_object('saved', v_saved, 'changed_underneath', v_stale);
end $$;

-- ---------------------------------------------------------------- what each model made
-- Counts only. Scenes themselves (which are the writer's own) are not entries. 'not recorded': made before models were noted.
create or replace function public.made_by_model(p_project_id uuid, p_branch_id uuid)
returns table (model text, scenes_read int, items_waiting int, items_kept int, arcs_waiting int, arcs_kept int, lines_waiting int, lines_kept int, flags_open int, flags_closed int, summaries int)
language sql stable set search_path = public as $$
  with x as (
    select r.model, 'read' as k, 1 as n from scene_reads r where r.project_id = p_project_id and r.branch_id is null and r.status = 'read'
    union all select n.model, 'item ' || n.status, 1 from record_nodes(p_project_id, p_branch_id) n where n.source = 'extracted' and n.node_type <> 'event'
    union all select e.model, 'item ' || e.status, 1 from record_edges(p_project_id, p_branch_id) e join graph_edges g on g.id = e.id where g.source = 'extracted'
    union all select a.model, case when a.confirmed then 'arc kept' else 'arc waiting' end, 1 from branch_arcs(p_project_id, p_branch_id) a where a.source = 'proposed' and a.retired_at is null and a.merged_into is null
    union all select b.model, case when b.confirmed then 'line kept' else 'line waiting' end, 1 from branch_beats(p_project_id, p_branch_id) b where b.source = 'proposed' and b.retired_at is null
    union all select h.model, case when h.status = 'open' then 'flag open' else 'flag closed' end, 1 from impact_hits h
               where h.project_id = p_project_id and h.branch_id is not distinct from branch_here(p_project_id, p_branch_id) and h.model is not null
    union all select s.model, 'summary', 1 from summary_nodes(p_project_id) s where s.model is not null
  )
  select coalesce(x.model, 'not recorded'), count(*) filter (where k = 'read')::int, count(*) filter (where k = 'item candidate')::int, count(*) filter (where k = 'item confirmed')::int,
         count(*) filter (where k = 'arc waiting')::int, count(*) filter (where k = 'arc kept')::int, count(*) filter (where k = 'line waiting')::int, count(*) filter (where k = 'line kept')::int,
         count(*) filter (where k = 'flag open')::int, count(*) filter (where k = 'flag closed')::int, count(*) filter (where k = 'summary')::int
    from x group by 1 order by 1
$$;

-- The checks with a flag this model raised that is still open: where to look at them again.
create or replace function public.changes_by_model(p_project_id uuid, p_branch_id uuid, p_model text)
returns table (change_id uuid, words text, flags int)
language sql stable set search_path = public as $$
  select c.id, c.words, count(*)::int from impact_hits h join changes c on c.id = h.change_id
   where h.project_id = p_project_id and h.branch_id is not distinct from branch_here(p_project_id, p_branch_id) and h.model = p_model and h.status = 'open' and c.retired_at is null
   group by c.id, c.words, c.said_at order by c.said_at desc limit 1000
$$;

-- ---------------------------------------------------------------- 6. what has been sent since a moment
create or replace function public.usage_since(p_since timestamptz)
returns table (provider text, model text, job text, runs int, requests int, rate_limited int, input_tokens bigint, output_tokens bigint, shape_failed int, errors int)
language sql stable set search_path = public as $$
  select r.provider, r.model, r.job, count(*)::int, sum(r.requests)::int, sum(r.rate_limited)::int, sum(r.input_tokens), sum(r.output_tokens),
         count(*) filter (where r.format = 'failed')::int, count(*) filter (where r.outcome <> 'ok')::int
    from assistant_runs r where r.user_id = auth.uid() and r.started_at >= p_since group by 1, 2, 3 order by 1, 2, 3
$$;

-- ---------------------------------------------------------------- signed-in accounts only, as themselves
do $$
declare fn text;
begin
  foreach fn in array array['reading_queue(uuid, uuid, text, int, int)', 'claim_reading(uuid, uuid, text, uuid, text, text, int)', 'claim_arc_pass(uuid, uuid, text, text, jsonb, int, int)',
                            'arc_sources(uuid, uuid, text, int, int)', 'summary_nodes(uuid)', 'summary_tree(uuid, int)', 'save_summaries(jsonb)', 'made_by_model(uuid, uuid)', 'changes_by_model(uuid, uuid, text)', 'usage_since(timestamptz)'] loop
    execute format('revoke all on function public.%s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon', fn); end if;
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end $$;

-- The API learns the new tables and functions at once.
notify pgrst, 'reload schema';
