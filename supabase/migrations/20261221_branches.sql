-- 20261221_branches.sql -- branches: another way the story could go, beside the main one (impact build R7, handoff §72)
--
-- NOT APPLIED until the writer pastes it. Safe to run twice. Needs 20261220c_change_check.sql, and stops before changing
-- anything if that is missing. To back it out: supabase/reverse/20261221_branches_reverse.sql.
--
-- Do not paste an older one again after this (20261219 to 20261220c): it would put older functions back, which do not
-- know about branches. If that has happened, paste this one again.
--
-- What it does:
--   1. branches       a branch: its name, what it tries, the change it came from, and whether it is active, shelved or
--                     adopted.
--   2. base           one new column on the six tables a branch can differ in (graph_nodes, graph_edges, arcs, arc_beats,
--                     arc_links, intent_notes). On a branch's row: what the main row said when the branch took its copy, so
--                     that a later change to the main one is seen. Always null on main. No row that exists is touched.
--                     project_settings gets branch_offer: how many arcs or scenes a change may touch before a branch is
--                     offered. Null until the writer says.
--   3. The functions of R4, R5 and R6 that read or write "as one branch sees it", again, with these differences:
--        * A thing has ONE id everywhere: a branch's version of an arc, a line or a name is known by the main one's id.
--          (Before, it had an id of its own. Nothing has ever been written on a branch, so nothing has to be moved.)
--        * A change made inside a branch to something of the main story is made on a copy, the first time it is changed.
--        * With no branch given, every one of them answers as it did before. That is proved in supabase/tests/r7_branches.mjs.
--   4. Functions to begin a branch, compare two, see where one collides with the main story, adopt, shelve and reopen.
--
-- What a branch sees: the main story, less what it has replaced, plus its own. What it does not hold: the text of scenes
-- and chapters, which is the same in every branch.
--
-- Rules the database holds, whoever calls:
--   * Nothing done in a branch changes a row of the main story. Only adopting one does.
--   * Adopting swaps: each main row takes the branch's version, and what it said before is kept, on the branch's row. What
--     only the branch had moves across. Taking it back swaps again, so nothing is lost either way.
--   * Adopting, shelving and reopening are each written to the decision record, with the writer's reason.
--   * Nothing is deleted: there is no delete policy.

do $$
begin
  if to_regprocedure('public.impact_flags(uuid, uuid, uuid, int)') is null then
    raise exception 'Run 20261220c_change_check.sql first. Nothing was changed.';
  end if;
end $$;

-- ---------------------------------------------------------------- the table
create table if not exists public.branches (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id             uuid not null references public.projects (id) on delete cascade,
  parent_branch_id       uuid check (parent_branch_id is null),  -- null = the main story: every branch starts from it, for now
  name                   text not null check (btrim(name) <> ''),
  description            text not null default '',
  status                 text not null default 'active' check (status in ('active', 'shelved', 'adopted')),
  created_from_change_id uuid,
  moved                  jsonb not null default '{}'::jsonb,     -- while adopted: which rows came across from it, by table
  reason                 text not null default '',               -- why it last changed its state, in the writer's words
  adopted_at             timestamptz,
  shelved_at             timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create unique index if not exists branches_name on public.branches (project_id, lower(btrim(name)));

alter table public.graph_nodes  add column if not exists base jsonb;
alter table public.graph_edges  add column if not exists base jsonb;
alter table public.arcs         add column if not exists base jsonb;
alter table public.arc_beats    add column if not exists base jsonb;
alter table public.arc_links    add column if not exists base jsonb;
alter table public.intent_notes add column if not exists base jsonb;
comment on column public.arcs.base is
  'On a branch''s row that replaces a main one: what the main one said when it was copied. {"let_go": id} on a copy the branch no longer uses.';
-- One copy of a thing in a branch, never two.
create unique index if not exists graph_nodes_one_copy on public.graph_nodes (branch_id, supersedes_id) where supersedes_id is not null;
create unique index if not exists graph_edges_one_copy on public.graph_edges (branch_id, supersedes_id) where supersedes_id is not null;
create unique index if not exists arcs_one_copy on public.arcs (branch_id, supersedes_id) where supersedes_id is not null;
create unique index if not exists arc_beats_one_copy on public.arc_beats (branch_id, supersedes_id) where supersedes_id is not null;
create unique index if not exists arc_links_one_copy on public.arc_links (branch_id, supersedes_id) where supersedes_id is not null;
create unique index if not exists intent_notes_one_copy on public.intent_notes (branch_id, supersedes_id) where supersedes_id is not null;

-- When a change is too big: the writer's own numbers, {"arcs": n, "scenes": m}. Null, and it is, until they say: nothing
-- is offered by itself then.
alter table public.project_settings add column if not exists branch_offer jsonb;
comment on column public.project_settings.branch_offer is
  'Offer to branch a change that touches more than this many arcs or scenes. Set by the writer; null = never offered by itself.';

do $$
begin
  alter table public.branches enable row level security;
  drop policy if exists "own rows read" on public.branches;
  create policy "own rows read" on public.branches for select to authenticated using (user_id = auth.uid());
  drop policy if exists "own rows add" on public.branches;
  create policy "own rows add" on public.branches for insert to authenticated with check (user_id = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid()));
  drop policy if exists "own rows change" on public.branches;
  create policy "own rows change" on public.branches for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
  grant select, insert, update on table public.branches to authenticated;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on table public.branches from anon; end if;
end $$;

-- ---------------------------------------------------------------- the pieces the rest stand on
-- The branch a question is about: itself while it is active or shelved, and the main story once it has been adopted (a
-- device that has not heard yet must not be shown what was replaced).
create or replace function public.branch_here(p_project_id uuid, p_branch_id uuid) returns uuid
language sql stable set search_path = public as $$
  select case when not exists (select 1 from branches b where b.id = p_branch_id and b.project_id = p_project_id and b.status = 'adopted') then p_branch_id end
$$;

-- Something is about to be written there. The main story is always open.
create or replace function public.branch_open(p_project_id uuid, p_branch_id uuid) returns void
language plpgsql set search_path = public as $$
declare v_status text;
begin
  if p_branch_id is null then return; end if;
  select b.status into v_status from branches b where b.id = p_branch_id and b.project_id = p_project_id for share;
  if v_status is null then raise exception 'That branch is not in this project.'; end if;
  if v_status <> 'active' then raise exception 'That branch is %. Reopen it before changing anything in it.', v_status; end if;
end $$;

-- True only inside the functions below that carry rows between a branch and the main story.
create or replace function public.branch_moving() returns boolean
language sql stable set search_path = public as $$ select coalesce(current_setting('storymap.branch_moving', true), '') = 'on' $$;

-- What a row says, leaving out how it is kept: the same words for the same thing, so two can be compared.
-- gone: set aside, dismissed or superseded. kept: the writer has confirmed it.
create or replace function public.row_says(p_table text, r jsonb) returns jsonb
language sql immutable strict set search_path = public as $$
  select case p_table
    when 'graph_nodes' then jsonb_build_object('label', r -> 'label', 'type', r -> 'node_type', 'description', r #> '{properties,description}', 'aliases', coalesce(r #> '{properties,aliases}', '[]'::jsonb),
           'kept', r ->> 'status' = 'confirmed', 'gone', r ->> 'status' in ('dismissed', 'superseded'))
    when 'graph_edges' then jsonb_build_object('type', r -> 'edge_type', 'from', r -> 'from_node_id', 'to', r -> 'to_node_id', 'event', r -> 'event_id', 'quote', r -> 'quote', 'description', r #> '{properties,description}',
           'how', r #> '{properties,interaction_type}', 'certainty', r #> '{properties,certainty}', 'kept', r ->> 'status' = 'confirmed', 'gone', r ->> 'status' in ('dismissed', 'superseded'))
    when 'arcs' then jsonb_build_object('kind', r -> 'kind', 'title', r -> 'title', 'owner_id', r -> 'owner_id', 'status', r -> 'status', 'books', r -> 'books', 'kept', r -> 'confirmed', 'gone', r ->> 'retired_at' is not null)
    when 'arc_beats' then jsonb_build_object('arc_id', r -> 'arc_id', 'role', r -> 'role', 'quote', r -> 'quote', 'note', r -> 'note', 'kept', r -> 'confirmed', 'gone', r ->> 'retired_at' is not null)
    when 'arc_links' then jsonb_build_object('kind', r -> 'kind', 'from', r -> 'from_arc', 'to', r -> 'to_arc', 'note', r -> 'note', 'gone', r ->> 'retired_at' is not null)
    when 'intent_notes' then jsonb_build_object('about', r -> 'about_id', 'question', r -> 'question', 'text', r -> 'text', 'status', r -> 'status', 'gone', false)
  end
$$;

-- One row takes what another says: every column but whose it is, where it belongs and when it was made.
create or replace function public.row_put(p_table text, p_id uuid, p_from jsonb) returns void
language plpgsql set search_path = public as $$
declare v_cols text;
begin
  if p_table is null or p_table <> all (array['graph_nodes', 'graph_edges', 'arcs', 'arc_beats', 'arc_links', 'intent_notes']) then raise exception 'A branch cannot differ in that.'; end if;
  select string_agg(format('%I', a.attname), ', ' order by a.attnum) into v_cols from pg_attribute a
   where a.attrelid = format('public.%I', p_table)::regclass and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
     and a.attname not in ('id', 'user_id', 'project_id', 'branch_id', 'supersedes_id', 'base', 'created_at', 'updated_at');
  execute format('update public.%1$I t set (%2$s) = (select %2$s from jsonb_populate_record(null::public.%1$I, $1)), updated_at = clock_timestamp() where t.id = $2', p_table, v_cols) using p_from, p_id;
end $$;

-- The row to write on when something is changed: in the main story, itself; in a branch, the branch's own copy, made now
-- if there is none. Null when there is no such thing there.
create or replace function public.branch_row(p_table text, p_project_id uuid, p_branch_id uuid, p_id uuid) returns uuid
language plpgsql set search_path = public as $$
declare v_id uuid; v_main jsonb;
begin
  if p_table <> all (array['graph_nodes', 'graph_edges', 'arcs', 'arc_beats', 'arc_links', 'intent_notes']) then raise exception 'A branch cannot differ in that.'; end if;
  if p_branch_id is not null then
    execute format('select t.id from public.%I t where t.project_id = $1 and t.branch_id = $2 and (t.supersedes_id = $3 or (t.id = $3 and t.supersedes_id is null and not coalesce(t.base ? ''let_go'', false))) limit 1', p_table)
      into v_id using p_project_id, p_branch_id, p_id;
    if v_id is not null then return v_id; end if;
  end if;
  execute format('select to_jsonb(t) from public.%I t where t.project_id = $1 and t.id = $2 and t.branch_id is null', p_table) into v_main using p_project_id, p_id;
  if v_main is null or p_branch_id is null then return (v_main ->> 'id')::uuid; end if;
  perform set_config('storymap.branch_moving', 'on', true);
  -- A copy let go before is taken up again, as the main one is now.
  execute format('update public.%I t set supersedes_id = $3, base = $4 where t.project_id = $1 and t.branch_id = $2 and t.base ->> ''let_go'' = $3::text returning t.id', p_table)
    into v_id using p_project_id, p_branch_id, p_id, row_says(p_table, v_main);
  if v_id is not null then
    perform row_put(p_table, v_id, v_main);
  else
    v_id := gen_random_uuid();
    execute format('insert into public.%1$I select r.* from jsonb_populate_record(null::public.%1$I, $1) r', p_table)
      using v_main || jsonb_build_object('id', v_id, 'branch_id', p_branch_id, 'supersedes_id', p_id, 'base', row_says(p_table, v_main), 'updated_at', clock_timestamp());
  end if;
  perform set_config('storymap.branch_moving', 'off', true);
  return v_id;
end $$;

-- ---------------------------------------------------------------- guards, with the one door they needed
create or replace function public.graph_node_key() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(new.base ? 'let_go', false) then new.item_key := 'let_go:' || new.id; return new; end if; -- a copy no longer used holds no name
  if branch_moving() then return new; end if;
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
    when new.node_type in ('event', 'fact') then new.node_type || ':' || coalesce(new.supersedes_id, new.id)
    else new.node_type || ':' || lower(new.label) end;
  return new;
end $$;

create or replace function public.graph_edge_key() returns trigger
language plpgsql set search_path = public as $$
begin
  if branch_moving() then return new; end if;
  if new.status is null then
    new.status := case when new.source = 'extracted' then 'candidate' else 'confirmed' end;
  elsif tg_op = 'UPDATE' and new.status = 'candidate' and old.source = 'extracted' and new.source = 'manual_override' then
    new.status := 'confirmed';
  end if;
  new.item_key := new.edge_type || ':' || new.from_node_id || ':' || new.to_node_id || ':' || coalesce(new.event_id::text, '');
  return new;
end $$;

create or replace function public.arc_key() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(new.base ? 'let_go', false) then new.item_key := 'let_go:' || new.id; return new; end if; -- a copy no longer used holds no name
  if branch_moving() then return new; end if;
  new.title := btrim(new.title);
  new.item_key := new.kind || ':' || lower(new.title);
  if tg_op = 'UPDATE' and old.item_key <> new.item_key then
    new.former_keys := array_remove(new.former_keys, old.item_key) || old.item_key;
  end if;
  new.former_keys := array_remove(new.former_keys, new.item_key);
  return new;
end $$;

create or replace function public.change_stands() returns trigger
language plpgsql set search_path = public as $$
begin
  if branch_moving() and (to_jsonb(new) - array['branch_id', 'updated_at']) = (to_jsonb(old) - array['branch_id', 'updated_at']) then return new; end if;
  if (to_jsonb(new) - array['retired_at', 'updated_at']) is distinct from (to_jsonb(old) - array['retired_at', 'updated_at']) then
    raise exception 'A change is kept as you wrote it, because checks were made on those words. Write a new one instead.';
  end if;
  return new;
end $$;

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
  if branch_moving() then may := may || array['branch_id']; end if;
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

-- ---------------------------------------------------------------- the record as one branch sees it
-- Main rows the branch has not replaced, and the branch's own; one that replaces a main row goes by the main one's id.
create or replace function public.record_nodes(p_project_id uuid, p_branch_id uuid)
returns setof public.graph_nodes
language sql stable set search_path = public as $$
  select n.* from graph_nodes n
   where n.project_id = p_project_id and n.status in ('candidate', 'confirmed') and n.branch_id is null
     and not exists (select 1 from graph_nodes b where b.project_id = p_project_id and b.branch_id = branch_here(p_project_id, p_branch_id) and b.supersedes_id = n.id)
  union all
  select r.* from graph_nodes b cross join lateral jsonb_populate_record(b, jsonb_build_object('id', coalesce(b.supersedes_id, b.id))) r
   where b.project_id = p_project_id and b.branch_id = branch_here(p_project_id, p_branch_id) and b.status in ('candidate', 'confirmed') and not coalesce(b.base ? 'let_go', false)
$$;

-- What the branch calls the names it has replaced, for the lookups that go to one name by its id.
create or replace function public.branch_nodes(p_project_id uuid, p_branch_id uuid)
returns table (id uuid, label text, node_type text, properties jsonb)
language sql stable set search_path = public as $$
  select b.supersedes_id, b.label, b.node_type, b.properties from graph_nodes b where b.project_id = p_project_id and b.branch_id = branch_here(p_project_id, p_branch_id) and b.supersedes_id is not null
$$;

-- A relation whose two ends (and scene) are still there. With p_entity, only its own, found through the indexes.
create or replace function public.record_edges(p_project_id uuid, p_branch_id uuid, p_entity uuid default null)
returns table (id uuid, edge_type text, from_id uuid, to_id uuid, event_id uuid, status text, quote text, properties jsonb, source_type text, source_id uuid, model text, needs_review boolean)
language sql stable set search_path = public as $$
  with here as materialized (select branch_here(p_project_id, p_branch_id) as id),
  n as materialized (select r.id, r.status, r.source_type, r.source_id from record_nodes(p_project_id, p_branch_id) r),
  pick as (
    select e.id from graph_edges e where p_entity is null and e.project_id = p_project_id
    union select e.id from n join graph_edges e on e.from_node_id = n.id where n.id = p_entity
    union select e.id from n join graph_edges e on e.to_node_id = n.id where n.id = p_entity
  )
  select coalesce(e.supersedes_id, e.id), e.edge_type, f.id, t.id, ev.id,
         case when e.status = 'confirmed' and f.status = 'confirmed' and t.status = 'confirmed' then 'confirmed' else 'candidate' end,
         e.quote, e.properties, coalesce(ev.source_type, e.source_type), coalesce(ev.source_id, e.source_id), e.model, e.needs_review
    from pick
    join graph_edges e on e.id = pick.id
    join n f on f.id = e.from_node_id
    join n t on t.id = e.to_node_id
    left join n ev on ev.id = e.event_id
   where e.project_id = p_project_id and e.status in ('candidate', 'confirmed')
     and (e.event_id is null or ev.id is not null)
     and ((e.branch_id is null and not exists (select 1 from graph_edges b where b.project_id = p_project_id and b.branch_id = (select here.id from here) and b.supersedes_id = e.id))
          or (e.branch_id = (select here.id from here) and not coalesce(e.base ? 'let_go', false)))
$$;

-- The node an id stands for: a node, one folded into another ("the same as..."), or one of the writer's own characters
-- by its Characters id. Null if this project and branch do not have it.
create or replace function public.record_entity(p_project_id uuid, p_branch_id uuid, p_entity uuid)
returns uuid
language sql stable set search_path = public as $$
  with recursive chain (id, depth) as (
    select coalesce(g.supersedes_id, g.id), 0 from graph_nodes g where g.project_id = p_project_id and (g.id = p_entity or g.cast_id = p_entity) and (g.branch_id is null or g.branch_id = p_branch_id)
    union
    select g.id, c.depth + 1 from chain c join graph_nodes was on was.id = c.id
      join graph_nodes g on g.project_id = p_project_id and c.depth < 20 and g.id::text = was.properties ->> 'merged_into'
  )
  select c.id from chain c join record_nodes(p_project_id, p_branch_id) n on n.id = c.id order by c.depth desc, (n.branch_id is not null) desc limit 1
$$;

-- The lookups of 20261220_query_layer.sql, taking what a branch calls things from the branch.
create or replace function public.entity_scenes(p_project_id uuid, p_branch_id uuid, p_entity uuid, p_time numeric default null, p_source uuid default null, p_include_unconfirmed boolean default false)
returns table (source_type text, source_id uuid, event_id uuid, title text, book int, reading_rank int, story_time numeric, time_basis text, flashback boolean, side int, how text[], edge_ids uuid[], quotes text[], confirmed boolean)
language sql stable set search_path = public as $$
  with me as materialized (select record_entity(p_project_id, p_branch_id, p_entity) as id),
  hits as (
    select e.source_type, e.source_id, e.event_id,
           array_agg(distinct case e.edge_type when 'PRESENT_AT' then 'present' when 'INTERACTS_WITH' then 'acts' when 'KNOWS_ABOUT' then 'learns' else lower(e.edge_type) end) as how,
           array_agg(e.id order by e.id) as edge_ids, array_remove(array_agg(distinct e.quote), null) as quotes, bool_or(e.status = 'confirmed') as confirmed
      from me cross join lateral record_edges(p_project_id, p_branch_id, me.id) e
     where me.id is not null and (e.event_id is not null or e.source_id is not null) and (p_include_unconfirmed or e.status = 'confirmed')
     group by 1, 2, 3
  )
  select h.source_type, h.source_id, h.event_id, coalesce(nullif(s.title, ''), w.label, ev.label, ''), s.book, s.reading_rank, s.story_time, coalesce(s.time_basis, 'not placed'), coalesce(s.flashback, false),
         case when p_time is null and p_source is null then 1 else s.side end, h.how, h.edge_ids, h.quotes, h.confirmed
    from hits h
    left join story_side(p_project_id, p_time, p_source) s on s.source_type = h.source_type and s.source_id = h.source_id
    left join graph_nodes ev on ev.id = h.event_id
    left join branch_nodes(p_project_id, p_branch_id) w on w.id = h.event_id
   -- A scene that has gone from the project, or a sketch no longer in use, is not in the story.
   where (h.source_id is null or (s.source_id is not null and s.left_out is null)) and coalesce(s.side, 0) >= 0
   order by s.story_time nulls last, s.place, s.reading_rank, h.event_id
$$;

create or replace function public.knowledge_as_of(p_project_id uuid, p_branch_id uuid, p_character uuid, p_time numeric default null, p_source uuid default null, p_include_unconfirmed boolean default false)
returns table (fact_id uuid, description text, kind text, certainty text, quote text, edge_id uuid, event_id uuid, source_type text, source_id uuid, title text, reading_rank int, story_time numeric, time_basis text, flashback boolean, side int, confirmed boolean)
language sql stable set search_path = public as $$
  with me as materialized (select record_entity(p_project_id, p_branch_id, p_character) as id)
  select f.id, coalesce(coalesce(w.properties, f.properties) ->> 'description', w.label, f.label), coalesce(w.properties, f.properties) ->> 'kind', e.properties ->> 'certainty', e.quote, e.id, e.event_id,
         e.source_type, e.source_id, coalesce(s.title, ''), s.reading_rank, s.story_time, coalesce(s.time_basis, 'not placed'), coalesce(s.flashback, false), s.side, e.status = 'confirmed'
    from me cross join lateral record_edges(p_project_id, p_branch_id, me.id) e
    join graph_nodes f on f.id = e.to_id and f.project_id = p_project_id
    left join branch_nodes(p_project_id, p_branch_id) w on w.id = f.id
    left join story_side(p_project_id, p_time, p_source) s on s.source_type = e.source_type and s.source_id = e.source_id
   where me.id is not null and e.from_id = me.id and e.edge_type = 'KNOWS_ABOUT' and (p_include_unconfirmed or e.status = 'confirmed')
     and (e.source_id is null or (s.source_id is not null and s.left_out is null))
     and ((p_time is null and p_source is null) or coalesce(s.side, 0) <= 0)
   order by s.story_time nulls last, s.place, s.reading_rank, f.id
$$;

create or replace function public.entity_timeline(p_project_id uuid, p_branch_id uuid, p_entity uuid, p_include_unconfirmed boolean default false)
returns table (what text, with_id uuid, with_label text, with_type text, outgoing boolean, detail text, quote text, edge_id uuid, event_id uuid, source_type text, source_id uuid, title text, book int, reading_rank int, story_time numeric, time_basis text, flashback boolean, confirmed boolean)
language sql stable set search_path = public as $$
  with me as materialized (select record_entity(p_project_id, p_branch_id, p_entity) as id)
  select case e.edge_type when 'PRESENT_AT' then 'present' when 'INTERACTS_WITH' then 'acts' when 'KNOWS_ABOUT' then 'learns' else lower(e.edge_type) end,
         case when e.edge_type <> 'PRESENT_AT' then o.id end, case when e.edge_type <> 'PRESENT_AT' then coalesce(w.label, o.label) end, case when e.edge_type <> 'PRESENT_AT' then coalesce(w.node_type, o.node_type) end, e.from_id = me.id,
         coalesce(e.properties ->> 'description', case when e.edge_type = 'KNOWS_ABOUT' then coalesce(w.properties, o.properties) ->> 'description' end, e.properties ->> 'interaction_type'),
         e.quote, e.id, e.event_id, e.source_type, e.source_id, coalesce(nullif(s.title, ''), we.label, ev.label, ''), s.book, s.reading_rank, s.story_time, coalesce(s.time_basis, 'not placed'), coalesce(s.flashback, false), e.status = 'confirmed'
    from me cross join lateral record_edges(p_project_id, p_branch_id, me.id) e
    join graph_nodes o on o.id = case when e.from_id = me.id then e.to_id else e.from_id end
    left join branch_nodes(p_project_id, p_branch_id) w on w.id = o.id
    left join graph_nodes ev on ev.id = e.event_id
    left join branch_nodes(p_project_id, p_branch_id) we on we.id = ev.id
    left join story_order(p_project_id) s on s.source_type = e.source_type and s.source_id = e.source_id
   where me.id is not null and (p_include_unconfirmed or e.status = 'confirmed') and (e.source_id is null or (s.source_id is not null and s.left_out is null))
   order by s.story_time nulls last, s.place, s.reading_rank, (e.edge_type <> 'PRESENT_AT'), e.id
$$;

-- ---------------------------------------------------------------- arcs as one branch sees them
create or replace function public.branch_arcs(p_project_id uuid, p_branch_id uuid)
returns setof public.arcs
language sql stable set search_path = public as $$
  select a.* from arcs a
   where a.project_id = p_project_id and a.branch_id is null
     and not exists (select 1 from arcs b where b.project_id = p_project_id and b.branch_id = branch_here(p_project_id, p_branch_id) and b.supersedes_id = a.id)
  union all
  select r.* from arcs b cross join lateral jsonb_populate_record(b, jsonb_build_object('id', coalesce(b.supersedes_id, b.id))) r
   where b.project_id = p_project_id and b.branch_id = branch_here(p_project_id, p_branch_id) and not coalesce(b.base ? 'let_go', false)
$$;

-- The lines of every arc, or of one.
create or replace function public.branch_beats(p_project_id uuid, p_branch_id uuid, p_arc uuid default null)
returns table (id uuid, arc_id uuid, role text, source_type text, source_id uuid, quote text, note text, confirmed boolean, retired_at timestamptz, source text, model text, branch_id uuid)
language sql stable set search_path = public as $$
  with here as materialized (select branch_here(p_project_id, p_branch_id) as id),
  a as materialized (select x.id from branch_arcs(p_project_id, p_branch_id) x)
  select coalesce(b.supersedes_id, b.id), b.arc_id, b.role, b.source_type, b.source_id, b.quote, b.note, b.confirmed, b.retired_at, b.source, b.model, b.branch_id
    from arc_beats b join a on a.id = b.arc_id
   where b.project_id = p_project_id and (p_arc is null or b.arc_id = p_arc)
     and ((b.branch_id is null and not exists (select 1 from arc_beats o where o.project_id = p_project_id and o.branch_id = (select here.id from here) and o.supersedes_id = b.id))
          or (b.branch_id = (select here.id from here) and not coalesce(b.base ? 'let_go', false)))
$$;

create or replace function public.branch_links(p_project_id uuid, p_branch_id uuid)
returns table (id uuid, from_arc uuid, to_arc uuid, kind text, note text, branch_id uuid)
language sql stable set search_path = public as $$
  with here as materialized (select branch_here(p_project_id, p_branch_id) as id),
  a as materialized (select x.id from branch_arcs(p_project_id, p_branch_id) x where x.retired_at is null)
  select coalesce(l.supersedes_id, l.id), l.from_arc, l.to_arc, l.kind, l.note, l.branch_id
    from arc_links l join a f on f.id = l.from_arc join a t on t.id = l.to_arc
   where l.project_id = p_project_id and l.retired_at is null
     and ((l.branch_id is null and not exists (select 1 from arc_links o where o.project_id = p_project_id and o.branch_id = (select here.id from here) and o.supersedes_id = l.id))
          or (l.branch_id = (select here.id from here) and not coalesce(l.base ? 'let_go', false)))
$$;

-- What many ids stand for at once: record_entity's rule.
create or replace function public.record_names(p_project_id uuid, p_branch_id uuid, p_ids uuid[])
returns table (asked uuid, id uuid, label text, node_type text, confirmed boolean)
language sql stable set search_path = public as $$
  with recursive chain (asked, id, depth) as (
    select x.x, coalesce(g.supersedes_id, g.id), 0 from unnest(p_ids) x join graph_nodes g on g.project_id = p_project_id and (g.id = x.x or g.cast_id = x.x) and (g.branch_id is null or g.branch_id = p_branch_id)
    union
    select c.asked, g.id, c.depth + 1 from chain c join graph_nodes was on was.id = c.id
      join graph_nodes g on g.project_id = p_project_id and c.depth < 20
       and g.id = (was.properties ->> 'merged_into')::uuid
  ),
  n as materialized (select r.id, r.label, r.node_type, r.status, r.branch_id from record_nodes(p_project_id, p_branch_id) r),
  found as (
    select distinct on (c.asked) c.asked, n.id, n.label, n.node_type, n.status = 'confirmed' as confirmed
      from chain c join n on n.id = c.id order by c.asked, c.depth desc, (n.branch_id is not null) desc
  )
  select * from found
  union all
  select c.id, c.id, c.name, 'character', true from storyboard_cast c
   where c.project_id = p_project_id and c.id = any (p_ids) and not exists (select 1 from found f where f.asked = c.id)
$$;

create or replace function public.arcs_for_check(p_project_id uuid, p_branch_id uuid, p_entity uuid default null, p_time numeric default null, p_source uuid default null,
                                                 p_include_unconfirmed boolean default false, p_offset int default 0)
returns table (arc_id uuid, kind text, title text, status text, owner_id uuid, owner_label text, via text, arc_confirmed boolean, beat_id uuid, role text, quote text, note text,
               source_type text, source_id uuid, scene_title text, part text, reading_rank int, story_time numeric, time_basis text, flashback boolean, side int, left_out text,
               quote_there boolean, confirmed boolean, total int)
language sql stable set search_path = public as $$
  with a as materialized (select x.* from branch_arcs(p_project_id, p_branch_id) x where x.retired_at is null and (p_include_unconfirmed or x.confirmed)),
  b as materialized (select x.* from branch_beats(p_project_id, p_branch_id) x join a on a.id = x.arc_id where x.retired_at is null and (p_include_unconfirmed or x.confirmed)),
  w as materialized (select * from record_names(p_project_id, p_branch_id, array(select distinct a.owner_id from a where a.owner_id is not null) || p_entity)),
  me as materialized (
    select w.id, array(select retired_term_pattern(t.t) from (select w.label union select jsonb_array_elements_text(coalesce(coalesce(v.properties, g.properties) -> 'aliases', '[]'::jsonb))) t(t) where btrim(coalesce(t.t, '')) <> '') as pats
      from w left join graph_nodes g on g.id = w.id left join branch_nodes(p_project_id, p_branch_id) v on v.id = w.id where w.asked = p_entity
  ),
  direct as materialized (
    select a.id, 1 as ord from a join w on w.asked = a.owner_id join me on me.id = w.id
    union all
    select b.arc_id, 2 from b join me on b.quote ~* any (me.pats)
  ),
  hit as (
    select d.id, d.ord from direct d
    union all
    select case when l.from_arc = d.id then l.to_arc else l.from_arc end, 3 from direct d join branch_links(p_project_id, p_branch_id) l on d.id in (l.from_arc, l.to_arc)
    union all
    select a.id, 4 from a where p_entity is null
  ),
  pick as (select h.id, min(h.ord) as ord from hit h group by h.id),
  texts as materialized (select r.source_type, r.source_id, r.body from reading_sources(p_project_id) r)
  select a.id, a.kind, a.title, a.status, w.id, w.label, (array['owner', 'named', 'linked', 'all'])[p.ord], a.confirmed, b.id, b.role, b.quote, b.note,
         b.source_type, b.source_id, o.title, case when o.source_id is not null then source_part(o.book, o.title) end, o.reading_rank, o.story_time,
         case when b.id is not null then coalesce(o.time_basis, 'not placed') end, coalesce(o.flashback, false), o.side,
         case when b.id is not null and o.source_id is null then 'gone from the project' else o.left_out end,
         case when b.id is not null then coalesce(strpos(x.body, b.quote) > 0, false) end, a.confirmed and coalesce(b.confirmed, true), (count(*) over ())::int
    from pick p join a on a.id = p.id
    left join w on w.asked = a.owner_id
    left join b on b.arc_id = a.id
    left join story_side(p_project_id, p_time, p_source) o on o.source_type = b.source_type and o.source_id = b.source_id
    left join texts x on x.source_type = b.source_type and x.source_id = b.source_id
   order by p.ord, a.created_at, a.id, o.story_time nulls last, o.place, o.reading_rank, b.id limit 1000 offset greatest(p_offset, 0)
$$;

create or replace function public.claim_arc_pass(p_project_id uuid, p_branch_id uuid, p_part text, p_model text, p_scenes jsonb, p_chars int)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  if p_branch_id is not null then raise exception 'Arcs are proposed in the main story, where every branch sees them. The scenes are the same in all of them.'; end if;
  update arc_passes set status = 'waiting', finished_at = now(), error = 'Cut off.'
   where project_id = p_project_id and branch_id is not distinct from p_branch_id and status = 'reading' and started_at <= now() - interval '5 minutes';
  insert into arc_passes (project_id, branch_id, part, model, scenes, chars) values (p_project_id, p_branch_id, p_part, p_model, p_scenes, p_chars)
  on conflict do nothing returning id into v_id;
  return v_id;
end $$;

-- Which scenes have been asked about: in a branch, what the main story asked counts, for the texts are the same.
create or replace function public.arc_sources(p_project_id uuid, p_branch_id uuid, p_model text, p_offset int default 0)
returns table (source_type text, source_id uuid, title text, part text, chars int, source_hash text, state text, tries int, total int)
language sql stable set search_path = public as $$
  with ready as materialized (
    select e.source_type, e.source_id from record_edges(p_project_id, p_branch_id) e where e.status = 'confirmed' and e.source_id is not null
    union
    select n.source_type, n.source_id from record_nodes(p_project_id, p_branch_id) n where n.status = 'confirmed' and n.node_type = 'fact' and n.source_id is not null
  ),
  asked as materialized (
    select s.value ->> 'type' as source_type, (s.value ->> 'id')::uuid as source_id, s.value ->> 'hash' as source_hash, p.status
      from arc_passes p cross join lateral jsonb_array_elements(p.scenes) s
     where p.project_id = p_project_id and (p.branch_id is null or p.branch_id = p_branch_id) and p.model = p_model and p.status in ('read', 'failed')
  ),
  k as (select a.source_type, a.source_id, a.source_hash, bool_or(a.status = 'read') as done, count(*) filter (where a.status = 'failed') as tries from asked a group by 1, 2, 3),
  before as (select distinct a.source_type, a.source_id from asked a where a.status = 'read')
  select r.source_type, r.source_id, r.title, source_part(o.book, r.title), length(r.body), r.source_hash,
         case when y.source_id is null then 'not_ready' when k.done then 'read' when z.source_id is not null then 'changed' else 'due' end,
         coalesce(k.tries, 0)::int, (count(*) over ())::int
    from reading_sources(p_project_id) r
    join story_order(p_project_id) o on o.source_type = r.source_type and o.source_id = r.source_id
    left join ready y on y.source_type = r.source_type and y.source_id = r.source_id
    left join k on k.source_type = r.source_type and k.source_id = r.source_id and k.source_hash = r.source_hash
    left join before z on z.source_type = r.source_type and z.source_id = r.source_id
   where r.why_not is null
   order by o.place, o.reading_rank limit 1000 offset greatest(p_offset, 0)
$$;

-- ---------------------------------------------------------------- deciding about arcs, in the main story or a branch
-- One arc to another, new or brought back.
create or replace function public.put_arc_link(p_project_id uuid, p_branch_id uuid, p_from uuid, p_to uuid, p_kind text, p_note text)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid; v_row uuid; a uuid := case when p_kind = 'mirrors' then least(p_from, p_to) else p_from end; z uuid := case when p_kind = 'mirrors' then greatest(p_from, p_to) else p_to end;
begin
  if p_branch_id is not null then
    select l.id into v_id from arc_links l where l.project_id = p_project_id and l.branch_id is null and l.kind = p_kind and l.from_arc = a and l.to_arc = z;
    if v_id is not null then
      v_row := branch_row('arc_links', p_project_id, p_branch_id, v_id);
      update arc_links l set retired_at = null, note = case when p_note <> '' then p_note else l.note end, updated_at = now() where l.id = v_row;
      return v_id;
    end if;
  end if;
  insert into arc_links as l (project_id, branch_id, from_arc, to_arc, kind, note) values (p_project_id, p_branch_id, a, z, p_kind, p_note)
  on conflict (project_id, branch_id, kind, from_arc, to_arc) do update set retired_at = null, note = case when excluded.note <> '' then excluded.note else l.note end, updated_at = now()
  returning l.id into v_id;
  return v_id;
end $$;

-- Each item as in 20261220b_arcs.sql. In a branch, what is changed is the branch's copy; the main row is not touched.
create or replace function public.decide_arcs(p_project_id uuid, p_branch_id uuid, p_items jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  x jsonb; w jsonb; v_to text; v_id uuid; v_arc arcs; v_beat arc_beats; v_body text; v_hash text; v_other arcs; n int := 0; v_made uuid[] := '{}'; v_row uuid;
begin
  perform branch_open(p_project_id, p_branch_id);
  for x in select value from jsonb_array_elements(p_items) loop
    v_to := x ->> 'decision'; v_id := (x ->> 'id')::uuid;
    w := case when jsonb_typeof(x -> 'new') = 'object' then x -> 'new' end;
    if w is null and (v_id is null or v_to is null or v_to not in ('confirm', 'retire', 'restore', 'edit')) then raise exception 'Not a decision this understands.'; end if;

    if x ->> 'table' = 'arc' then
      if w is not null then
        select * into v_other from branch_arcs(p_project_id, p_branch_id) a where a.item_key = (w ->> 'kind') || ':' || lower(btrim(w ->> 'title'));
        if v_other.id is not null then raise exception '% is already on the list%.', v_other.title, case when v_other.merged_into is not null then ', folded into another' when v_other.retired_at is not null then ', set aside: bring it back instead' else '' end; end if;
        insert into arcs (project_id, branch_id, kind, title, owner_id, source, confirmed, confirmed_at)
        values (p_project_id, p_branch_id, w ->> 'kind', w ->> 'title', (w ->> 'owner_id')::uuid, 'manual', true, now()) returning id into v_id;
        v_made := v_made || v_id;
      else
        v_row := branch_row('arcs', p_project_id, p_branch_id, v_id);
        select * into v_arc from arcs a where a.id = v_row for update;
        if v_arc.id is null then raise exception 'That arc is not in this project.'; end if;
        if v_to <> 'edit' and v_arc.merged_into is not null then raise exception '% was folded into another arc, where its lines are now.', v_arc.title; end if;
        w := coalesce(nullif(x -> 'edit', 'null'::jsonb), '{}'::jsonb);
        begin
          update arcs set
            title = coalesce(nullif(btrim(w ->> 'title'), ''), title), kind = coalesce(w ->> 'kind', kind), status = coalesce(w ->> 'status', status),
            owner_id = case when w ? 'owner_id' then (w ->> 'owner_id')::uuid else owner_id end,
            books = case when not w ? 'books' then books when jsonb_typeof(w -> 'books') = 'array' and jsonb_array_length(w -> 'books') > 0 then array(select jsonb_array_elements_text(w -> 'books')) end,
            confirmed = confirmed or v_to = 'confirm', confirmed_at = case when v_to = 'confirm' then coalesce(confirmed_at, now()) else confirmed_at end,
            retired_at = case v_to when 'retire' then coalesce(retired_at, now()) when 'edit' then retired_at end, updated_at = now()
          where id = v_row;
          -- In a branch the index sees only the branch's own rows.
          if p_branch_id is not null and (select count(*) from branch_arcs(p_project_id, p_branch_id) a where a.item_key = (select m.item_key from arcs m where m.id = v_row)) > 1 then raise unique_violation; end if;
        exception when unique_violation then raise exception 'Another arc already has that name. Merge the two instead.'; end;
      end if;

    elsif x ->> 'table' = 'beat' then
      if w is not null then
        select * into v_arc from branch_arcs(p_project_id, p_branch_id) a where a.id = (w ->> 'arc_id')::uuid;
        if v_arc.id is null then raise exception 'That arc is not in this project.'; end if;
        select r.body, r.source_hash into v_body, v_hash from reading_sources(p_project_id, (w ->> 'source_id')::uuid) r where r.source_type = w ->> 'source_type';
        if v_body is null or btrim(coalesce(w ->> 'quote', '')) = '' or strpos(v_body, w ->> 'quote') = 0 then raise exception 'Those words are not in that scene. Choose the line as it stands there.'; end if;
        -- A line the main story has already is changed on the branch's copy of it, not added a second time.
        select o.id into v_id from arc_beats o where p_branch_id is not null and o.project_id = p_project_id and o.branch_id is null and o.arc_id = v_arc.id and o.source_type = w ->> 'source_type'
           and o.source_id = (w ->> 'source_id')::uuid and o.quote_key = md5(btrim(lower(regexp_replace(w ->> 'quote', '[^[:alnum:]]+', ' ', 'g'))));
        if v_id is not null then
          v_row := branch_row('arc_beats', p_project_id, p_branch_id, v_id);
          update arc_beats o set role = w ->> 'role', note = coalesce(nullif(w ->> 'note', ''), o.note), confirmed = true, confirmed_at = coalesce(o.confirmed_at, now()), retired_at = null, updated_at = now()
           where o.id = v_row;
        else
        insert into arc_beats as o (project_id, branch_id, arc_id, role, source_type, source_id, source_hash, quote, note, source, confirmed, confirmed_at)
        values (p_project_id, p_branch_id, v_arc.id, w ->> 'role', w ->> 'source_type', (w ->> 'source_id')::uuid, v_hash, w ->> 'quote', coalesce(w ->> 'note', ''), 'manual', true, now())
        on conflict (project_id, branch_id, arc_id, source_type, source_id, quote_key) do update
          set role = excluded.role, note = case when excluded.note <> '' then excluded.note else o.note end, confirmed = true, confirmed_at = coalesce(o.confirmed_at, now()), retired_at = null, updated_at = now()
        returning o.id into v_id;
        end if;
        v_made := v_made || v_id;
      else
        v_row := branch_row('arc_beats', p_project_id, p_branch_id, v_id);
        select * into v_beat from arc_beats b where b.id = v_row for update;
        if v_beat.id is null then raise exception 'That line is not in this project.'; end if;
        w := coalesce(nullif(x -> 'edit', 'null'::jsonb), '{}'::jsonb);
        update arc_beats set role = coalesce(w ->> 'role', role), note = coalesce(w ->> 'note', note),
               confirmed = confirmed or v_to = 'confirm', confirmed_at = case when v_to = 'confirm' then coalesce(confirmed_at, now()) else confirmed_at end,
               retired_at = case v_to when 'retire' then coalesce(retired_at, now()) when 'edit' then retired_at end, updated_at = now()
         where id = v_row;
      end if;

    elsif x ->> 'table' = 'link' then
      if w is not null then
        if (select count(*) from branch_arcs(p_project_id, p_branch_id) a where a.retired_at is null and a.confirmed and a.id in ((w ->> 'from_arc')::uuid, (w ->> 'to_arc')::uuid)) <> 2 then
          raise exception 'A link joins two arcs you have kept.';
        end if;
        v_id := put_arc_link(p_project_id, p_branch_id, (w ->> 'from_arc')::uuid, (w ->> 'to_arc')::uuid, w ->> 'kind', coalesce(w ->> 'note', ''));
        v_made := v_made || v_id;
      else
        v_row := branch_row('arc_links', p_project_id, p_branch_id, v_id);
        update arc_links set retired_at = case when v_to = 'restore' then null else coalesce(retired_at, now()) end, updated_at = now()
         where id = v_row;
        if not found then raise exception 'That link is not in this project.'; end if;
      end if;
    else raise exception 'Not a decision this understands.';
    end if;
    n := n + 1;
  end loop;
  return jsonb_build_object('done', n, 'made', to_jsonb(v_made));
end $$;

-- "The same as...": as in 20261220b_arcs.sql, on the branch's copies when in a branch.
create or replace function public.merge_arcs(p_project_id uuid, p_branch_id uuid, p_from uuid, p_into uuid)
returns uuid language plpgsql set search_path = public as $$
declare f arcs; t arcs; r record; v_f uuid; v_t uuid; k uuid; v_row uuid; v_k uuid;
begin
  perform branch_open(p_project_id, p_branch_id);
  select * into f from branch_arcs(p_project_id, p_branch_id) a where a.id = p_from;
  select * into t from branch_arcs(p_project_id, p_branch_id) a where a.id = p_into;
  if f.id is null or t.id is null or f.id = t.id or t.retired_at is not null or f.merged_into is not null then raise exception 'Choose two different arcs that are both in use here.'; end if;
  v_f := branch_row('arcs', p_project_id, p_branch_id, f.id); v_t := branch_row('arcs', p_project_id, p_branch_id, t.id);
  perform 1 from arcs a where a.id in (v_f, v_t) for update;
  for r in select b.* from branch_beats(p_project_id, p_branch_id, f.id) b loop
    select b.id into k from branch_beats(p_project_id, p_branch_id, t.id) b where b.source_type = r.source_type and b.source_id = r.source_id
       and md5(btrim(lower(regexp_replace(b.quote, '[^[:alnum:]]+', ' ', 'g')))) = md5(btrim(lower(regexp_replace(r.quote, '[^[:alnum:]]+', ' ', 'g'))));
    v_row := branch_row('arc_beats', p_project_id, p_branch_id, r.id);
    if k is not null then
      v_k := branch_row('arc_beats', p_project_id, p_branch_id, k);
      -- The same line on both: the one kept wins, and the other stays behind, set aside.
      update arc_beats o set confirmed = o.confirmed or d.confirmed, confirmed_at = coalesce(o.confirmed_at, d.confirmed_at), updated_at = now(),
             retired_at = case when d.confirmed and d.retired_at is null then null else o.retired_at end
        from arc_beats d where o.id = v_k and d.id = v_row;
      update arc_beats o set retired_at = coalesce(o.retired_at, now()), updated_at = now() where o.id = v_row;
    else
      update arc_beats o set arc_id = t.id, updated_at = now() where o.id = v_row;
    end if;
  end loop;
  -- Links: set aside the old, and make each again from the other arc where that says something new.
  for r in select l.id, l.kind, l.note, case when l.from_arc = f.id then t.id else l.from_arc end as a, case when l.to_arc = f.id then t.id else l.to_arc end as z
             from arc_links l where l.project_id = p_project_id and l.retired_at is null and f.id in (l.from_arc, l.to_arc)
              and ((l.branch_id is null and not exists (select 1 from arc_links o where o.project_id = p_project_id and o.branch_id = p_branch_id and o.supersedes_id = l.id)) or (l.branch_id = p_branch_id and not coalesce(l.base ? 'let_go', false))) loop
    if r.a <> r.z then perform put_arc_link(p_project_id, p_branch_id, r.a, r.z, r.kind, r.note); end if;
    select coalesce(l.supersedes_id, l.id) into k from arc_links l where l.id = r.id;
    v_row := branch_row('arc_links', p_project_id, p_branch_id, k);
    update arc_links l set retired_at = now(), updated_at = now() where l.id = v_row;
  end loop;
  for r in select i.id from intent_for(p_project_id, p_branch_id, 'arc', f.id) i loop
    v_row := branch_row('intent_notes', p_project_id, p_branch_id, r.id);
    update intent_notes i set about_id = t.id, updated_at = now() where i.id = v_row;
  end loop;
  update arcs set former_keys = array(select distinct k.k from unnest(t.former_keys || f.former_keys || f.item_key) k(k)), owner_id = coalesce(t.owner_id, f.owner_id),
         confirmed = t.confirmed or f.confirmed, confirmed_at = coalesce(t.confirmed_at, f.confirmed_at), updated_at = now() where id = v_t;
  update arcs set retired_at = coalesce(retired_at, now()), merged_into = t.id, updated_at = now() where id = v_f;
  return t.id;
end $$;

create or replace function public.intent_for(p_project_id uuid, p_branch_id uuid, p_about_type text, p_about_id uuid)
returns table (id uuid, question text, text text, status text, said_at timestamptz, superseded_at timestamptz)
language sql stable set search_path = public as $$
  with here as materialized (select branch_here(p_project_id, p_branch_id) as id)
  select coalesce(n.supersedes_id, n.id), n.question, n.text, n.status, n.said_at, n.superseded_at from intent_notes n
   where n.project_id = p_project_id and n.about_type = p_about_type and n.about_id = p_about_id
     and ((n.branch_id is null and not exists (select 1 from intent_notes b where b.project_id = p_project_id and b.branch_id = (select here.id from here) and b.supersedes_id = n.id))
          or (n.branch_id = (select here.id from here) and not coalesce(n.base ? 'let_go', false)))
   order by (n.status = 'current') desc, n.said_at desc, 1
$$;

create or replace function public.save_intent(p_project_id uuid, p_branch_id uuid, p_about_type text, p_about_id uuid, p_text text, p_keep text default null, p_question text default null)
returns jsonb language plpgsql set search_path = public as $$
declare v_now jsonb; v_id uuid; v_old uuid; v_question text := coalesce(nullif(btrim(p_question), ''), 'What is this for?');
begin
  perform branch_open(p_project_id, p_branch_id);
  if not (case p_about_type when 'arc' then exists (select 1 from arcs where id = p_about_id and project_id = p_project_id)
       when 'chapter' then exists (select 1 from chapters where id = p_about_id and project_id = p_project_id)
       when 'treatment' then exists (select 1 from treatments where id = p_about_id and project_id = p_project_id) else false end) then
    raise exception 'That is not in this project.';
  end if;
  if p_keep is not null and p_keep not in ('new', 'old', 'both') then raise exception 'Say which is current: new, old or both.'; end if;
  if btrim(coalesce(p_text, '')) = '' then
    select i.id into v_id from intent_for(p_project_id, p_branch_id, p_about_type, p_about_id) i where lower(i.question) = lower(v_question) limit 1;
    if v_id is not null then return jsonb_build_object('same', v_id); end if;
    insert into intent_notes (project_id, branch_id, about_type, about_id, question, text, status) values (p_project_id, p_branch_id, p_about_type, p_about_id, v_question, '', 'not_answered') returning id into v_id;
    return jsonb_build_object('saved', v_id);
  end if;
  select i.id into v_id from intent_for(p_project_id, p_branch_id, p_about_type, p_about_id) i
   where i.status = 'current' and lower(regexp_replace(btrim(i.text), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(p_text), '\s+', ' ', 'g')) limit 1;
  if v_id is not null then return jsonb_build_object('same', v_id); end if;
  select jsonb_agg(jsonb_build_object('id', i.id, 'text', i.text, 'said_at', i.said_at) order by i.said_at desc), (array_agg(i.id order by i.said_at desc))[1] into v_now, v_old
    from intent_for(p_project_id, p_branch_id, p_about_type, p_about_id) i where i.status = 'current';
  if v_now is not null and p_keep is null then return jsonb_build_object('ask', v_now); end if;
  insert into intent_notes (project_id, branch_id, about_type, about_id, question, text, status, superseded_by, superseded_at)
  values (p_project_id, p_branch_id, p_about_type, p_about_id, v_question, p_text, case when p_keep = 'old' and v_now is not null then 'superseded' else 'current' end,
          case when p_keep = 'old' then v_old end, case when p_keep = 'old' and v_now is not null then now() end)
  returning id into v_id;
  if p_keep = 'new' then
    for v_old in select i.id from intent_for(p_project_id, p_branch_id, p_about_type, p_about_id) i where i.status = 'current' and i.id <> v_id loop
      v_old := branch_row('intent_notes', p_project_id, p_branch_id, v_old);
      update intent_notes set status = 'superseded', superseded_by = v_id, superseded_at = now(), updated_at = now() where id = v_old;
    end loop;
  end if;
  return jsonb_build_object('saved', v_id);
end $$;

-- The change check of 20261220c_change_check.sql, in a branch.
create or replace function public.change_lessons(p_project_id uuid, p_branch_id uuid, p_entities uuid[], p_time numeric default null, p_source uuid default null, p_offset int default 0)
returns table (entity uuid, knower uuid, knower_label text, knower_names text[], what text, quote text, source_type text, source_id uuid, title text, part text, reading_rank int, story_time numeric,
               side int, known_otherwise boolean, total int)
language sql stable set search_path = public as $$
  with v as materialized (select * from branch_nodes(p_project_id, p_branch_id)),
  e as materialized (
    select x.id, x.from_id, x.quote, x.source_type, x.source_id, lower(coalesce(coalesce(v.properties, f.properties) ->> 'description', v.label, f.label)) as same, coalesce(coalesce(v.properties, f.properties) ->> 'description', v.label, f.label) as what
      from record_edges(p_project_id, p_branch_id) x join graph_nodes f on f.id = x.to_id left join v on v.id = f.id where x.edge_type = 'KNOWS_ABOUT' and x.status = 'confirmed' and x.source_id is not null),
  me as materialized (
    select w.asked, w.id, array(select retired_term_pattern(t.t) from (select w.label union select jsonb_array_elements_text(coalesce(coalesce(v.properties, g.properties) -> 'aliases', '[]'::jsonb))) t(t) where btrim(coalesce(t.t, '')) <> '') as pats
      from record_names(p_project_id, p_branch_id, p_entities) w left join graph_nodes g on g.id = w.id left join v on v.id = w.id
  ),
  o as materialized (select * from story_side(p_project_id, p_time, p_source)),
  hit as materialized (select me.asked, me.pats, e.* from e join me on e.from_id <> me.id and e.quote ~* any (me.pats))
  select h.asked, k.id, coalesce(v.label, k.label), array_append(array(select jsonb_array_elements_text(coalesce(coalesce(v.properties, k.properties) -> 'aliases', '[]'::jsonb))), coalesce(v.label, k.label)), h.what, h.quote,
         h.source_type, h.source_id, o.title, source_part(o.book, o.title), o.reading_rank, o.story_time, o.side,
         exists (select 1 from e x where x.from_id = h.from_id and x.same = h.same and x.id <> h.id and not (x.quote ~* any (h.pats))),
         (count(*) over ())::int
    from hit h join graph_nodes k on k.id = h.from_id left join v on v.id = k.id
    join o on o.source_type = h.source_type and o.source_id = h.source_id and o.left_out is null
   where coalesce(o.side, 0) >= 0
   order by o.story_time nulls last, o.place, o.reading_rank, h.id, h.asked limit 1000 offset greatest(p_offset, 0)
$$;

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
      from arc_passes p cross join lateral jsonb_array_elements(p.scenes) s where p.project_id = p_project_id and (p.branch_id is null or p.branch_id = p_branch_id) and p.status = 'read'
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

create or replace function public.save_change(p jsonb)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid; v_project uuid := (p ->> 'project_id')::uuid; v_branch uuid := (p ->> 'branch_id')::uuid;
begin
  perform branch_open(v_project, v_branch);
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

create or replace function public.start_impact_run(p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare c changes; v_run uuid; n int; v_open boolean := jsonb_array_length(p -> 'work') > 0;
begin
  perform branch_open((p ->> 'project_id')::uuid, (p ->> 'branch_id')::uuid);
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
   where c.project_id = p_project_id and c.branch_id is not distinct from branch_here(p_project_id, p_branch_id)
   order by c.said_at desc, c.id limit 1000 offset greatest(p_offset, 0)
$$;

create or replace function public.impact_flags(p_project_id uuid, p_branch_id uuid, p_change uuid, p_offset int default 0)
returns table (id uuid, stands text, back boolean, last boolean, net int, layer int, kind text, arc_id uuid, arc_title text, places jsonb, evidence jsonb, says text, question text, options text[],
               unsure text, model text, reason text, decided_at timestamptz, going_ahead_at timestamptz, going_ahead_reason text, created_at timestamptz, open_total int, total int)
language sql stable set search_path = public as $$
  with h as materialized (select x.*, b.id is not null as is_back from impact_hits x left join flags_back(p_project_id, p_change) b on b.id = x.id
                           where x.project_id = p_project_id and x.branch_id is not distinct from branch_here(p_project_id, p_branch_id) and x.change_id = p_change),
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
  select h.id, case when h.is_back then 'open' else h.status end, h.is_back, h.run_id = (select l.id from latest l), h.net::int, h.layer::int, h.kind, h.arc_id, coalesce(v.title, a.title), s.places, s.evidence, h.says, h.question, h.options,
         h.unsure, h.model, h.reason, h.decided_at, h.going_ahead_at, h.going_ahead_reason, h.created_at, (count(*) filter (where h.status = 'open' or h.is_back) over ())::int, (count(*) over ())::int
    from h join s on s.id = h.id left join arcs a on a.id = h.arc_id left join branch_arcs(p_project_id, p_branch_id) v on v.id = h.arc_id
   order by (h.status <> 'open' and not h.is_back), h.layer, s.at, s.rk, h.net, h.id limit 1000 offset greatest(p_offset, 0)
$$;

create or replace function public.decide_flag(p_project_id uuid, p_flag uuid, p_to text, p_reason text default '')
returns void language plpgsql set search_path = public as $$
declare h impact_hits;
begin
  select * into h from impact_hits where id = p_flag and project_id = p_project_id for update;
  if h.id is null then raise exception 'That flag is not in this project.'; end if;
  perform branch_open(p_project_id, h.branch_id);
  if p_to not in ('dismiss', 'resolve', 'go_ahead', 'reopen') then raise exception 'Say dismiss, resolve, go_ahead or reopen.'; end if;
  if p_to <> 'reopen' and btrim(coalesce(p_reason, '')) = '' then raise exception 'Say why, in your own words.'; end if;
  if p_to = 'go_ahead' then update impact_hits set going_ahead_at = clock_timestamp(), going_ahead_reason = btrim(p_reason), updated_at = now() where id = h.id; return; end if;
  -- One that came back is opened first, so that closing it again is a decision of its own.
  if h.status <> 'open' then update impact_hits set status = 'open', reason = '', updated_at = now() where id = h.id; end if;
  if p_to <> 'reopen' then update impact_hits set status = case p_to when 'dismiss' then 'dismissed' else 'resolved' end, reason = btrim(p_reason), updated_at = now() where id = h.id; end if;
end $$;

-- ---------------------------------------------------------------- the branches themselves
-- How a branch stands is changed only by set_branch, which carries the rows with it.
create or replace function public.branch_stands() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.status, new.moved, new.reason, new.adopted_at, new.shelved_at, new.created_from_change_id) is distinct from (old.status, old.moved, old.reason, old.adopted_at, old.shelved_at, old.created_from_change_id) and not branch_moving() then
    raise exception 'A branch is adopted, shelved or reopened with set_branch.';
  end if;
  return new;
end $$;
drop trigger if exists branches_stand on public.branches;
create trigger branches_stand before update on public.branches for each row execute function public.branch_stands();

-- Adopting, shelving and reopening are decisions: the database writes them down. Under a kind that already exists,
-- 'ruling', told apart by source_kind: the installed phone app stops on a kind it does not know.
create or replace function public.branch_log() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = old.status then return new; end if;
  insert into decisions (user_id, project_id, kind, subject, reason, source_kind, source_id, detail)
  values (new.user_id, new.project_id, 'ruling',
          case when new.status = 'adopted' then format('The branch “%s” is now the main story', new.name)
               when old.status = 'adopted' then format('The branch “%s” is no longer the main story', new.name)
               when new.status = 'shelved' then format('The branch “%s” is shelved', new.name) else format('The branch “%s” is open again', new.name) end,
          new.reason, 'branch', new.id, jsonb_build_object('from', old.status, 'to', new.status, 'branch', new.name));
  return new;
end $$;
drop trigger if exists branches_log on public.branches;
create trigger branches_log after update on public.branches for each row execute function public.branch_log();

-- Begin one. With a change: that change goes into it, with its checks and its flags, and leaves the main story.
create or replace function public.start_branch(p_project_id uuid, p_name text, p_description text default '', p_change uuid default null)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  if btrim(coalesce(p_name, '')) = '' then raise exception 'Give the branch a name.'; end if;
  if exists (select 1 from branches b where b.project_id = p_project_id and lower(btrim(b.name)) = lower(btrim(p_name))) then raise exception 'There is already a branch called “%”.', btrim(p_name); end if;
  if p_change is not null then
    perform 1 from changes c where c.id = p_change and c.project_id = p_project_id and c.branch_id is null and c.retired_at is null for update;
    if not found then raise exception 'That change is not in the main story, or is set aside.'; end if;
  end if;
  insert into branches (project_id, name, description, created_from_change_id) values (p_project_id, btrim(p_name), btrim(coalesce(p_description, '')), p_change) returning id into v_id;
  if p_change is not null then
    perform set_config('storymap.branch_moving', 'on', true);
    update changes set branch_id = v_id, updated_at = now() where id = p_change;
    update impact_runs set branch_id = v_id where change_id = p_change;
    update impact_hits set branch_id = v_id where change_id = p_change;
    perform set_config('storymap.branch_moving', 'off', true);
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------- what differs
-- Every row a branch has of its own, with what the main story says of the same thing now, and what it said when the
-- branch took its copy. id is the one it goes by everywhere.
create or replace function public.branch_rows(p_project_id uuid, p_branch_id uuid)
returns table (kind text, id uuid, row_id uuid, replaces boolean, base jsonb, main jsonb, here jsonb, source_type text, source_id uuid)
language sql stable set search_path = public as $$
  with b as materialized (select branch_here(p_project_id, p_branch_id) as id),
  r as (
    select 'graph_nodes' as kind, x.id, x.supersedes_id, x.base, to_jsonb(m) as main, to_jsonb(x) as here, x.source_type, x.source_id
      from b join graph_nodes x on x.branch_id = b.id and x.project_id = p_project_id left join graph_nodes m on m.id = x.supersedes_id and m.branch_id is null
    union all select 'graph_edges', x.id, x.supersedes_id, x.base, to_jsonb(m), to_jsonb(x), x.source_type, x.source_id
      from b join graph_edges x on x.branch_id = b.id and x.project_id = p_project_id left join graph_edges m on m.id = x.supersedes_id and m.branch_id is null
    union all select 'arcs', x.id, x.supersedes_id, x.base, to_jsonb(m), to_jsonb(x), null, null
      from b join arcs x on x.branch_id = b.id and x.project_id = p_project_id left join arcs m on m.id = x.supersedes_id and m.branch_id is null
    union all select 'arc_beats', x.id, x.supersedes_id, x.base, to_jsonb(m), to_jsonb(x), x.source_type, x.source_id
      from b join arc_beats x on x.branch_id = b.id and x.project_id = p_project_id left join arc_beats m on m.id = x.supersedes_id and m.branch_id is null
    union all select 'arc_links', x.id, x.supersedes_id, x.base, to_jsonb(m), to_jsonb(x), null, null
      from b join arc_links x on x.branch_id = b.id and x.project_id = p_project_id left join arc_links m on m.id = x.supersedes_id and m.branch_id is null
    union all select 'intent_notes', x.id, x.supersedes_id, x.base, to_jsonb(m), to_jsonb(x), case when x.about_type <> 'arc' then x.about_type end, case when x.about_type <> 'arc' then x.about_id end
      from b join intent_notes x on x.branch_id = b.id and x.project_id = p_project_id left join intent_notes m on m.id = x.supersedes_id and m.branch_id is null
  )
  select r.kind, coalesce(r.supersedes_id, r.id), r.id, r.supersedes_id is not null, r.base, row_says(r.kind, r.main), row_says(r.kind, r.here), r.source_type, r.source_id
    from r where not coalesce(r.base ? 'let_go', false)
$$;

-- Two sides, side by side: a and b are each a branch, or null for the main story. Only what differs. a or b null: that
-- side does not have it. arcs and people: which arcs and which of the writer's names it is about, so that one can be
-- picked out (p_arc, p_entity). title: what it is called.
create or replace function public.branch_compare(p_project_id uuid, p_a uuid, p_b uuid, p_arc uuid default null, p_entity uuid default null, p_offset int default 0)
returns table (kind text, id uuid, title text, from_label text, to_label text, scene_type text, scene_id uuid, scene_title text, a jsonb, b jsonb, arcs uuid[], people uuid[], total int)
language sql stable set search_path = public as $$
  with ra as materialized (select * from branch_rows(p_project_id, p_a)), rb as materialized (select * from branch_rows(p_project_id, p_b)),
  k as (select ra.kind, ra.id from ra union select rb.kind, rb.id from rb),
  x as (
    select k.kind, k.id, coalesce(ra.source_type, rb.source_type) as st, coalesce(ra.source_id, rb.source_id) as sid,
           case when ra.id is not null then ra.here else rb.main end as a, case when rb.id is not null then rb.here else ra.main end as b
      from k left join ra on ra.kind = k.kind and ra.id = k.id left join rb on rb.kind = k.kind and rb.id = k.id
  ),
  -- Set aside on a side the other never shared it with is the same as not being there.
  y as (
    select x.kind, x.id, x.st, x.sid, case when (x.a ->> 'gone')::boolean and x.b is null then null else x.a end as a, case when (x.b ->> 'gone')::boolean and x.a is null then null else x.b end as b from x
  ),
  d as materialized (
    select y.*, coalesce(case when (y.b ->> 'gone')::boolean then null else y.b end, y.a, y.b) as says from y
     where y.a is distinct from y.b and not (coalesce((y.a ->> 'gone')::boolean, true) and coalesce((y.b ->> 'gone')::boolean, true))
  ),
  arc as materialized (select distinct on (z.id) z.id, z.title, z.owner_id from (select v.id, v.title, v.owner_id, 1 as n from branch_arcs(p_project_id, p_b) v union all select v.id, v.title, v.owner_id, 2 from branch_arcs(p_project_id, p_a) v) z order by z.id, z.n),
  name as materialized (select distinct on (z.id) z.id, z.label from (select v.id, v.label, 1 as n from record_nodes(p_project_id, p_b) v union all select v.id, v.label, 2 from record_nodes(p_project_id, p_a) v
                                                                    union all select v.id, v.label, 3 from graph_nodes v where v.project_id = p_project_id and v.branch_id is null) z order by z.id, z.n),
  note as materialized (select n.id, n.about_type, n.about_id from intent_notes n where n.project_id = p_project_id and n.id in (select d.id from d where d.kind = 'intent_notes')),
  own as materialized (select w.asked, w.id, w.label from record_names(p_project_id, p_b, array(select distinct a.owner_id from arc a where a.owner_id is not null) || p_entity
                          || array(select distinct (s.v ->> 'owner_id')::uuid from d cross join lateral (values (d.a), (d.b)) s(v) where s.v ->> 'owner_id' is not null)) w),
  f as (
    select d.*, case d.kind when 'arcs' then array[d.id] when 'arc_beats' then array[(d.says ->> 'arc_id')::uuid] when 'arc_links' then array[(d.says ->> 'from')::uuid, (d.says ->> 'to')::uuid]
                  when 'intent_notes' then (select case when n.about_type = 'arc' then array[n.about_id] end from note n where n.id = d.id) end as in_arcs,
           case d.kind when 'graph_nodes' then array[d.id] when 'graph_edges' then array[(d.says ->> 'from')::uuid, (d.says ->> 'to')::uuid] end as names
      from d
  ),
  g as (
    select f.*, coalesce(f.names, array(select o.id from arc a join own o on o.asked = a.owner_id where a.id = any (f.in_arcs))
                                  || array(select o.id from own o where f.kind = 'arcs' and o.asked in ((f.a ->> 'owner_id')::uuid, (f.b ->> 'owner_id')::uuid))) as who from f
  )
  select g.kind, g.id,
         case g.kind when 'graph_nodes' then g.says ->> 'label' when 'arcs' then g.says ->> 'title' else (select a.title from arc a where a.id = g.in_arcs[1]) end,
         (select n.label from name n where g.kind = 'graph_edges' and n.id = g.names[1]), case when g.kind = 'arc_links' then (select a.title from arc a where a.id = g.in_arcs[2]) else (select n.label from name n where g.kind = 'graph_edges' and n.id = g.names[2]) end,
         g.st, g.sid, coalesce(o.title, ''),
         g.a || case when g.kind = 'arcs' then jsonb_build_object('owner', (select w.label from own w where w.asked = (g.a ->> 'owner_id')::uuid)) else '{}'::jsonb end,
         g.b || case when g.kind = 'arcs' then jsonb_build_object('owner', (select w.label from own w where w.asked = (g.b ->> 'owner_id')::uuid)) else '{}'::jsonb end,
         coalesce(g.in_arcs, '{}'), array(select distinct w from unnest(g.who) w where w is not null), (count(*) over ())::int
    from g left join story_order(p_project_id) o on o.source_type = g.st and o.source_id = g.sid
   where (p_arc is null or p_arc = any (g.in_arcs)) and (p_entity is null or (select w.id from own w where w.asked = p_entity) = any (g.who))
   order by array_position(array['arcs', 'arc_beats', 'arc_links', 'intent_notes', 'graph_nodes', 'graph_edges'], g.kind), 3, o.story_time nulls last, o.place, o.reading_rank, g.id limit 1000 offset greatest(p_offset, 0)
$$;

-- Where a branch and the main story have come apart since it began. why:
--   main_changed  the branch replaced it, and the main one has been changed since (was: what the branch copied)
--   main_gone     the branch replaced it, and the main one has been set aside since
--   same_name     both have an arc or a name called this, and they are not the same one: it stops an adoption
--   both_added    the same line or link was added on both sides
--   touches       added or changed in the main story since, and about somebody the branch's change is about
create or replace function public.branch_clashes(p_project_id uuid, p_branch_id uuid, p_offset int default 0)
returns table (why text, kind text, id uuid, title text, scene_type text, scene_id uuid, scene_title text, was jsonb, main jsonb, here jsonb, total int)
language sql stable set search_path = public as $$
  with b as materialized (select x.* from branches x where x.id = p_branch_id and x.project_id = p_project_id and x.status <> 'adopted'),
  r as materialized (select * from branch_rows(p_project_id, p_branch_id)),
  own as (
    select 'same_name' as why, 'arcs' as kind, m.id, m.title, null::text as st, null::uuid as sid, null::jsonb as was, row_says('arcs', to_jsonb(m)) as main, r.here
      from r join arcs n on r.kind = 'arcs' and n.id = r.row_id join arcs m on m.project_id = p_project_id and m.branch_id is null and m.item_key = n.item_key and m.id <> r.id
     where (r.replaces or not (r.here ->> 'gone')::boolean) and not exists (select 1 from r y where y.kind = 'arcs' and y.replaces and y.id = m.id)
    union all
    select 'same_name', 'graph_nodes', m.id, m.label, null, null, null, row_says('graph_nodes', to_jsonb(m)), r.here
      from r join graph_nodes n on r.kind = 'graph_nodes' and n.id = r.row_id join graph_nodes m on m.project_id = p_project_id and m.branch_id is null and m.item_key = n.item_key and m.id <> r.id
     where (r.replaces or not (r.here ->> 'gone')::boolean) and not exists (select 1 from r y where y.kind = 'graph_nodes' and y.replaces and y.id = m.id)
    union all
    select 'both_added', 'arc_beats', m.id, a.title, m.source_type, m.source_id, null, row_says('arc_beats', to_jsonb(m)), r.here
      from r join arc_beats n on r.kind = 'arc_beats' and not r.replaces and n.id = r.row_id
      join arc_beats m on m.project_id = p_project_id and m.branch_id is null and m.arc_id = n.arc_id and m.source_type = n.source_type and m.source_id = n.source_id and m.quote_key = n.quote_key
      join arcs a on a.id = m.arc_id where not (r.here ->> 'gone')::boolean and m.retired_at is null
    union all
    select 'both_added', 'arc_links', m.id, a.title, null, null, null, row_says('arc_links', to_jsonb(m)), r.here
      from r join arc_links n on r.kind = 'arc_links' and not r.replaces and n.id = r.row_id
      join arc_links m on m.project_id = p_project_id and m.branch_id is null and m.kind = n.kind and m.from_arc = n.from_arc and m.to_arc = n.to_arc
      join arcs a on a.id = m.from_arc where not (r.here ->> 'gone')::boolean and m.retired_at is null
    union all
    select case when (r.main ->> 'gone')::boolean then 'main_gone' else 'main_changed' end, r.kind, r.id,
           case r.kind when 'arcs' then r.main ->> 'title' when 'graph_nodes' then r.main ->> 'label' when 'arc_beats' then (select a.title from arcs a where a.id = (r.main ->> 'arc_id')::uuid)
                       when 'arc_links' then (select a.title from arcs a where a.id = (r.main ->> 'from')::uuid) when 'graph_edges' then (select n.label from graph_nodes n where n.id = (r.main ->> 'from')::uuid) else r.main ->> 'text' end,
           r.source_type, r.source_id, r.base, r.main, r.here
      from r where r.replaces and r.main is not null and r.main <> r.base and r.main <> r.here
  ),
  -- Who the branch's changes are about, and from where each holds.
  c as materialized (select distinct (n.value ->> 'id')::uuid as who, x.applies_from_story_time as t, x.applies_source_id as s from b join changes x on x.branch_id = b.id and x.retired_at is null cross join lateral jsonb_array_elements(x.names) n),
  w as materialized (
    select n.asked, n.id, array(select retired_term_pattern(t.t) from (select n.label union select jsonb_array_elements_text(coalesce(g.properties -> 'aliases', '[]'::jsonb))) t(t) where btrim(coalesce(t.t, '')) <> '') as pats
      from record_names(p_project_id, p_branch_id, array(select c.who from c) || array(select distinct a.owner_id from arcs a where a.project_id = p_project_id and a.owner_id is not null)) n left join graph_nodes g on g.id = n.id
  ),
  since as (
    select distinct on (e.id) 'touches' as why, 'graph_edges' as kind, e.id, f.label as title, e.source_type as st, e.source_id as sid, null::jsonb as was, row_says('graph_edges', to_jsonb(m)) as main, null::jsonb as here
      from b cross join c join w on w.asked = c.who cross join lateral record_edges(p_project_id, p_branch_id, w.id) e
      join graph_edges m on m.id = e.id and m.branch_id is null and m.updated_at > b.created_at
      join graph_nodes f on f.id = e.from_id
      left join story_side(p_project_id, c.t, c.s) o on o.source_type = e.source_type and o.source_id = e.source_id
     where e.status = 'confirmed' and coalesce(o.side, 0) >= 0 and not exists (select 1 from r where r.id = e.id)
    union all
    select distinct on (m.id) 'touches', 'arc_beats', m.id, a.title, m.source_type, m.source_id, null, row_says('arc_beats', to_jsonb(m)), null
      from b join arc_beats m on m.project_id = p_project_id and m.branch_id is null and m.confirmed and m.retired_at is null and m.updated_at > b.created_at
      join arcs a on a.id = m.arc_id and a.confirmed and a.retired_at is null
      cross join c join w on w.asked = c.who left join w o on o.asked = a.owner_id
      left join story_side(p_project_id, c.t, c.s) s on s.source_type = m.source_type and s.source_id = m.source_id
     where (o.id = w.id or m.quote ~* any (w.pats)) and coalesce(s.side, 0) >= 0 and not exists (select 1 from r where r.id = m.id)
  ),
  z as (select * from own union all select * from since)
  select z.why, z.kind, z.id, z.title, z.st, z.sid, coalesce(o.title, ''), z.was, z.main, z.here, (count(*) over ())::int
    from z left join story_order(p_project_id) o on o.source_type = z.st and o.source_id = z.sid
   order by array_position(array['same_name', 'main_changed', 'main_gone', 'both_added', 'touches'], z.why), z.title, z.id limit 1000 offset greatest(p_offset, 0)
$$;

-- The branches, active first, each with how much it differs and what is still open in it. latest: the one adopted last,
-- which is the only one that can be taken back.
create or replace function public.branches_list(p_project_id uuid, p_offset int default 0)
returns table (id uuid, name text, description text, status text, reason text, change_words text, differences int, changes int, open_flags int, latest boolean, created_at timestamptz, adopted_at timestamptz, shelved_at timestamptz, total int)
language sql stable set search_path = public as $$
  select b.id, b.name, b.description, b.status, b.reason, (select c.words from changes c where c.id = b.created_from_change_id),
         (select count(*) from branch_rows(p_project_id, b.id) r where r.here is distinct from r.main and not (coalesce((r.main ->> 'gone')::boolean, true) and (r.here ->> 'gone')::boolean))::int,
         coalesce(f.n, 0), coalesce(f.open, 0), b.status = 'adopted' and b.adopted_at = max(b.adopted_at) over (), b.created_at, b.adopted_at, b.shelved_at, (count(*) over ())::int
    from branches b left join lateral (select max(l.total) as n, sum(l.open_flags)::int as open from changes_list(p_project_id, b.id) l where b.status <> 'adopted') f on true
   where b.project_id = p_project_id
   order by array_position(array['active', 'adopted', 'shelved'], b.status), b.created_at desc, b.id limit 1000 offset greatest(p_offset, 0)
$$;

-- ---------------------------------------------------------------- the record in a branch
-- What the main story has happening in one scene, and whether it holds in this branch.
create or replace function public.branch_scene(p_project_id uuid, p_branch_id uuid, p_type text, p_source uuid)
returns table (id uuid, type text, from_id uuid, from_label text, to_id uuid, to_label text, about text, quote text, here boolean)
language sql stable set search_path = public as $$
  with n as materialized (select v.id, v.label from record_nodes(p_project_id, p_branch_id) v),
  h as materialized (select e.id from record_edges(p_project_id, p_branch_id) e where e.source_type = p_type and e.source_id = p_source)
  select e.id, e.edge_type, fm.id, coalesce(f.label, fm.label), tm.id, coalesce(t.label, tm.label), coalesce(e.properties ->> 'description', tm.properties ->> 'description', ''), coalesce(e.quote, ''), h.id is not null
    from graph_edges e join graph_nodes fm on fm.id = e.from_node_id join graph_nodes tm on tm.id = e.to_node_id
    left join n f on f.id = fm.id left join n t on t.id = tm.id left join h on h.id = e.id
   where e.project_id = p_project_id and e.branch_id is null and e.status = 'confirmed' and e.source_type = p_type and e.source_id = p_source
   order by array_position(array['PRESENT_AT', 'INTERACTS_WITH', 'KNOWS_ABOUT'], e.edge_type), 4, e.id limit 1000
$$;

-- "As in the main story": the branch stops differing in this, and follows the main one again. Its copy stays, unused.
-- An arc, line or link only the branch has is set aside instead, where it can be brought back.
create or replace function public.branch_let_go(p_project_id uuid, p_branch_id uuid, p_table text, p_id uuid)
returns void language plpgsql set search_path = public as $$
declare v_row uuid; v_main jsonb;
begin
  perform branch_open(p_project_id, p_branch_id);
  if p_branch_id is null or p_table is null or p_table <> all (array['graph_nodes', 'graph_edges', 'arcs', 'arc_beats', 'arc_links', 'intent_notes']) then raise exception 'A branch cannot differ in that.'; end if;
  execute format('select t.id, (select to_jsonb(m) from public.%1$I m where m.id = t.supersedes_id and m.branch_id is null) from public.%1$I t where t.project_id = $1 and t.branch_id = $2 and t.supersedes_id = $3', p_table)
    into v_row, v_main using p_project_id, p_branch_id, p_id;
  if v_main is not null then
    perform set_config('storymap.branch_moving', 'on', true);
    execute format('update public.%I set supersedes_id = null, base = jsonb_build_object(''let_go'', $2) where id = $1', p_table) using v_row, p_id;
    perform set_config('storymap.branch_moving', 'off', true);
  elsif p_table in ('arcs', 'arc_beats', 'arc_links') then
    execute format('update public.%I set retired_at = coalesce(retired_at, now()), updated_at = now() where id = $1 and project_id = $2 and branch_id = $3', p_table) using coalesce(v_row, p_id), p_project_id, p_branch_id;
  end if;
end $$;

-- "Not so in this branch", and back. Each item is {"id": a relation, "here": true | false}, or, for everything one of
-- them does in a scene, {"entity", "source_type", "source_id", "here"}. Only in a branch: the main record has its own.
create or replace function public.set_in_branch(p_project_id uuid, p_branch_id uuid, p_items jsonb)
returns int language plpgsql set search_path = public as $$
declare x jsonb; v_id uuid; v_row uuid; n int := 0;
begin
  if p_branch_id is null then raise exception 'That is for a branch. In the main story, change it on the scene itself.'; end if;
  perform branch_open(p_project_id, p_branch_id);
  for x in select value from jsonb_array_elements(p_items) loop
    if x ->> 'here' is null or (x ->> 'id' is null and (x ->> 'entity' is null or x ->> 'source_id' is null)) then raise exception 'Not a decision this understands.'; end if;
    for v_id in select e.id from graph_edges e where e.project_id = p_project_id and e.branch_id is null and e.status = 'confirmed'
                 and case when x ->> 'id' is not null then e.id = (x ->> 'id')::uuid
                          else e.source_type = x ->> 'source_type' and e.source_id = (x ->> 'source_id')::uuid and (x ->> 'entity')::uuid in (e.from_node_id, e.to_node_id) end loop
      if (x ->> 'here')::boolean then
        perform branch_let_go(p_project_id, p_branch_id, 'graph_edges', v_id);
      else
        v_row := branch_row('graph_edges', p_project_id, p_branch_id, v_id);
        update graph_edges set status = 'dismissed', updated_at = now() where id = v_row;
      end if;
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------- adopt, shelve, reopen
-- p_to: 'adopted' (from active), 'shelved' or 'active'. A reason is needed to adopt and to take back. p_seen: how many
-- places the writer was shown where the branch and the main story collide; if it is another number now, nothing is done.
create or replace function public.set_branch(p_project_id uuid, p_branch_id uuid, p_to text, p_reason text default '', p_seen int default null)
returns void language plpgsql set search_path = public as $$
declare
  b branches; t text; r record; v_moved jsonb := '{}'::jsonb; v_ids uuid[]; v_n int; v_last branches; v_reason text := btrim(coalesce(p_reason, '')); v_changes uuid[]; v_pairs jsonb := '[]'::jsonb; v_part jsonb;
  tables constant text[] := array['graph_nodes', 'graph_edges', 'arcs', 'arc_beats', 'arc_links', 'intent_notes'];
begin
  perform 1 from branches x where x.project_id = p_project_id order by x.id for update; -- one at a time
  select * into b from branches x where x.id = p_branch_id and x.project_id = p_project_id;
  if b.id is null then raise exception 'That branch is not in this project.'; end if;
  if p_to is null or p_to not in ('active', 'shelved', 'adopted') then raise exception 'Say active, shelved or adopted.'; end if;
  if b.status = p_to then return; end if;
  if 'adopted' in (p_to, b.status) and v_reason = '' then raise exception 'Say why, in your own words.'; end if;
  if p_to = 'adopted' and b.status <> 'active' then raise exception 'Reopen the branch first.'; end if;

  if p_to = 'adopted' then
    select coalesce(max(x.total), 0) into v_n from branch_clashes(p_project_id, p_branch_id) x;
    if p_seen is distinct from v_n then raise exception 'There are now % places where this branch and the main story collide. Look at them first.', v_n; end if;
    select x.title into t from branch_clashes(p_project_id, p_branch_id) x where x.why = 'same_name' limit 1;
    if t is not null then raise exception 'Both have something called “%”. Rename one of them first.', t; end if;
  elsif b.status = 'adopted' then
    select * into v_last from branches x where x.project_id = p_project_id and x.status = 'adopted' order by x.adopted_at desc limit 1;
    if v_last.id <> b.id then raise exception 'Take back “%” first: it was adopted after this one.', v_last.name; end if;
  end if;

  if 'adopted' in (p_to, b.status) then
    perform set_config('storymap.branch_moving', 'on', true);
    begin
      -- 1. Both sides of everything the branch replaces are read, and the names they go by are lifted off, so that two
      --    of them can change names with each other.
      foreach t in array tables loop
        execute format('select coalesce(jsonb_agg(jsonb_build_object(''t'', $3, ''id'', x.supersedes_id, ''row'', x.id, ''main'', to_jsonb(m), ''here'', to_jsonb(x))), ''[]''::jsonb)
                          from public.%1$I x left join public.%1$I m on m.id = x.supersedes_id and m.branch_id is null
                         where x.project_id = $1 and x.branch_id = $2 and x.supersedes_id is not null', t) into v_part using p_project_id, b.id, t;
        v_pairs := v_pairs || v_part;
      end loop;
      for r in select p.value as p from jsonb_array_elements(v_pairs) p where jsonb_typeof(p.value -> 'main') is distinct from 'object' loop
        if not (row_says(r.p ->> 't', r.p -> 'here') ->> 'gone')::boolean then
          raise exception 'This branch changes something that has since left the main story (%). Take it back there first.', coalesce(r.p #>> '{here,title}', r.p #>> '{here,label}', r.p #>> '{here,quote}', r.p #>> '{here,text}', 'a link');
        end if;
      end loop;
      foreach t in array array['graph_nodes', 'arcs'] loop
        execute format('update public.%I x set item_key = ''moving:'' || x.id from jsonb_array_elements($1) p where p.value ->> ''t'' = $2 and jsonb_typeof(p.value -> ''main'') = ''object'' and x.id in ((p.value ->> ''id'')::uuid, (p.value ->> ''row'')::uuid)', t) using v_pairs, t;
      end loop;

      -- 2. What only the branch has goes across, or comes back.
      if p_to = 'adopted' then
        foreach t in array tables loop
          v_ids := '{}';
          for r in execute format('select x.id, (row_says($3, to_jsonb(x)) ->> ''gone'')::boolean as gone from public.%I x where x.project_id = $1 and x.branch_id = $2 and x.supersedes_id is null and not coalesce(x.base ? ''let_go'', false) order by x.id', t) using p_project_id, b.id, t loop
            if t in ('graph_nodes', 'arcs') then
              if r.gone then continue; end if;
              execute format('update public.%I set branch_id = null, updated_at = clock_timestamp() where id = $1', t) using r.id;
              v_ids := v_ids || r.id;
            else
              -- What hangs on an arc that stays behind stays with it.
              if (t = 'arc_beats' and exists (select 1 from arc_beats x join arcs a on a.id = x.arc_id where x.id = r.id and a.branch_id = b.id))
                 or (t = 'arc_links' and exists (select 1 from arc_links x join arcs a on a.id in (x.from_arc, x.to_arc) where x.id = r.id and a.branch_id = b.id))
                 or (t = 'intent_notes' and exists (select 1 from intent_notes x join arcs a on x.about_type = 'arc' and a.id = x.about_id where x.id = r.id and a.branch_id = b.id)) then continue; end if;
              begin -- a line or link the main story has as well stays behind too: the main one stands
                execute format('update public.%I set branch_id = null, updated_at = clock_timestamp() where id = $1', t) using r.id;
                v_ids := v_ids || r.id;
              exception when unique_violation then null; end;
            end if;
          end loop;
          v_moved := v_moved || jsonb_build_object(t, to_jsonb(v_ids));
        end loop;
        select coalesce(array_agg(c.id), '{}') into v_changes from changes c where c.project_id = p_project_id and c.branch_id = b.id;
        v_moved := v_moved || jsonb_build_object('changes', to_jsonb(v_changes));
      else
        select coalesce(array_agg((v #>> '{}')::uuid), '{}') into v_ids from jsonb_array_elements(coalesce(b.moved -> 'arcs', '[]'::jsonb)) v;
        foreach t in array tables loop
          execute format('update public.%I x set branch_id = $1, updated_at = clock_timestamp() where x.project_id = $2 and x.branch_id is null and (x.id in (select (v #>> ''{}'')::uuid from jsonb_array_elements($3) v) %s)', t,
              -- and what has been added since to an arc that goes back: the main story would have no arc for it
              case t when 'arc_beats' then 'or x.arc_id = any ($4)' when 'arc_links' then 'or x.from_arc = any ($4) or x.to_arc = any ($4)' when 'intent_notes' then 'or (x.about_type = ''arc'' and x.about_id = any ($4))' else 'and $4 is not null' end)
            using b.id, p_project_id, coalesce(b.moved -> t, '[]'::jsonb), v_ids;
        end loop;
        select coalesce(array_agg((v #>> '{}')::uuid), '{}') into v_changes from jsonb_array_elements(coalesce(b.moved -> 'changes', '[]'::jsonb)) v;
      end if;
      update changes set branch_id = case when p_to <> 'adopted' then b.id end, updated_at = now() where id = any (v_changes) and project_id = p_project_id;
      update impact_runs set branch_id = case when p_to <> 'adopted' then b.id end where change_id = any (v_changes) and project_id = p_project_id;
      update impact_hits set branch_id = case when p_to <> 'adopted' then b.id end where change_id = any (v_changes) and project_id = p_project_id;

      -- 3. The two sides change places.
      for r in select p.value as p from jsonb_array_elements(v_pairs) p where jsonb_typeof(p.value -> 'main') = 'object' loop
        perform row_put(r.p ->> 't', (r.p ->> 'id')::uuid, r.p -> 'here');
        perform row_put(r.p ->> 't', (r.p ->> 'row')::uuid, r.p -> 'main');
      end loop;
    exception when unique_violation then
      raise exception 'Something in the main story now has a name that this would give to another. Rename it first. Nothing was changed.';
    end;
  end if;
  perform set_config('storymap.branch_moving', 'on', true);
  update branches set status = p_to, reason = v_reason, moved = v_moved, adopted_at = case when p_to = 'adopted' then clock_timestamp() end, shelved_at = case when p_to = 'shelved' then clock_timestamp() end, updated_at = now() where id = b.id;
  perform set_config('storymap.branch_moving', 'off', true);
end $$;

-- ---------------------------------------------------------------- signed-in accounts only, as themselves
-- (The functions written again above keep the permissions they had.)
do $$
declare fn text;
begin
  foreach fn in array array['branch_here(uuid, uuid)', 'branch_open(uuid, uuid)', 'branch_moving()', 'row_says(text, jsonb)', 'row_put(text, uuid, jsonb)',
                            'branch_row(text, uuid, uuid, uuid)', 'branch_nodes(uuid, uuid)', 'put_arc_link(uuid, uuid, uuid, uuid, text, text)',
                            'start_branch(uuid, text, text, uuid)', 'branch_rows(uuid, uuid)', 'branch_compare(uuid, uuid, uuid, uuid, uuid, int)',
                            'branch_clashes(uuid, uuid, int)', 'branches_list(uuid, int)', 'branch_scene(uuid, uuid, text, uuid)', 'branch_let_go(uuid, uuid, text, uuid)',
                            'set_in_branch(uuid, uuid, jsonb)', 'set_branch(uuid, uuid, text, text, int)'] loop
    execute format('revoke all on function public.%s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon', fn); end if;
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end $$;

-- The API learns the new table and functions at once.
notify pgrst, 'reload schema';
