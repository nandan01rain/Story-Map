-- 20261220_query_layer.sql -- exact lookups over the record, with no model (impact build R4, handoff §69)
--
-- NOT APPLIED until the writer pastes it. Additive and safe to run twice. Needs 20261219_reading_record.sql and
-- 20261210b_rulings.sql, and stops before changing anything if either is missing.
-- To back it out: supabase/reverse/20261220_query_layer_reverse.sql (tested; no row is lost).
--
-- What it does:
--   1. treatments.story_time: a scene sketch can say when it happens, as a chapter already can. Null until the
--      writer sets it. The same column on chapters and scenes is added if 20260825 has not been run.
--   2. graph_nodes.supersedes_id, graph_edges.supersedes_id: "in this branch, this row replaces that main row".
--      Always null on main. Nothing writes them before R7; the lookups below already obey them.
--   3. Read-only functions, every one of them given a project and a branch (null = the main story):
--        story_order       every chapter and sketch, where it stands in reading order and in story time
--        entity_scenes     the scenes a character, place or faction is in, from a point in the story onward
--        knowledge_as_of   what a character has learnt by a point in the story
--        entity_timeline   everything the record says about one of them, in the order it happens
--        terms_scenes      the scenes whose current text uses any of these words (the sweep's own matching)
--
-- The ordering rule, in one place (story_order), the same as the Chronology screen and the braid:
--   * A chapter or sketch with a story time happens then. One without it carries the last one before it in
--     reading order. Before the first marked one there is no story time at all.
--   * Happening earlier than what was told just before it is a flashback. It is reported, never an error.
--   * Where the question and a scene cannot be compared (a story time asked for and none known; a sketch
--     against a chapter with no times), the scene comes back with side = null. It is never left out in silence.
--
-- "Where in the story" is a story time (p_time) or a chapter or sketch (p_source); p_source wins if both are given.
-- side: -1 before it, 0 at it, 1 after it, null cannot be told.

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'graph_nodes' and column_name = 'item_key') then
    raise exception 'Run 20261219_reading_record.sql first. Nothing was changed.';
  end if;
  if to_regprocedure('public.retired_term_pattern(text)') is null then
    raise exception 'Run 20261210b_rulings.sql first. Nothing was changed.';
  end if;
end $$;

alter table public.chapters   add column if not exists story_time numeric;
alter table public.scenes     add column if not exists story_time numeric;
alter table public.treatments add column if not exists story_time numeric;
comment on column public.treatments.story_time is
  'When this scene happens on the story''s own timeline, in the writer''s own units, as chapters.story_time. '
  'Null means "wherever the last marked sketch before it put us".';

-- No foreign key on purpose: a restore writes rows in batches, and a replacement may arrive before what it replaces.
alter table public.graph_nodes add column if not exists supersedes_id uuid;
alter table public.graph_edges add column if not exists supersedes_id uuid;
comment on column public.graph_nodes.supersedes_id is 'On a branch''s row: the main row it replaces in that branch. Null on main.';
comment on column public.graph_edges.supersedes_id is 'On a branch''s row: the main row it replaces in that branch. Null on main.';
create index if not exists graph_nodes_supersedes_idx on public.graph_nodes (branch_id, supersedes_id) where supersedes_id is not null;
create index if not exists graph_edges_supersedes_idx on public.graph_edges (branch_id, supersedes_id) where supersedes_id is not null;

-- ---------------------------------------------------------------- the order of things
create or replace function public.story_order(p_project_id uuid)
returns table (source_type text, source_id uuid, title text, book int, place int, reading_rank int, story_time numeric, time_basis text, flashback boolean, left_out text)
language sql stable set search_path = public as $$
  with src as (
    select 'treatment'::text as source_type, t.id as source_id, coalesce(btrim(t.title), '') as title, null::int as book, 0 as place,
           (row_number() over (order by t."position", t.id))::int as rk, t.story_time as marked,
           case when not exists (select 1 from treatment_versions v where v.treatment_id = t.id and v.status = 'live') then 'set aside'
                -- its chapter speaks for it, once that chapter is in the record
                when t.became_type = 'chapter' and exists (select 1 from graph_nodes g where g.project_id = p_project_id and g.node_type = 'event'
                       and g.status = 'confirmed' and g.source_type = 'chapter' and g.source_id = t.became_id) then 'became a chapter' end as left_out
      from treatments t where t.project_id = p_project_id
    union all
    select 'chapter', c.id, coalesce(c.title, ''), c.book, 1, (row_number() over (order by c.book, c.act, c."order", c.id))::int, c.story_time, null
      from chapters c where c.project_id = p_project_id
  ),
  runs as (select s.*, count(s.marked) over (partition by s.place order by s.rk) as run from src s),
  timed as (select r.*, max(r.marked) over (partition by r.place, r.run) as happens from runs r)
  select t.source_type, t.source_id, t.title, t.book, t.place, t.rk, t.happens,
         case when t.marked is not null then 'marked' when t.happens is not null then 'carried' else 'reading order' end,
         coalesce(t.marked < lag(t.happens) over (partition by t.place order by t.rk), false),
         t.left_out
    from timed t
$$;

-- The same, against a point in the story.
create or replace function public.story_side(p_project_id uuid, p_time numeric, p_source uuid)
returns table (source_type text, source_id uuid, title text, book int, place int, reading_rank int, story_time numeric, time_basis text, flashback boolean, left_out text, side int)
language sql stable set search_path = public as $$
  with o as materialized (select * from story_order(p_project_id)),
       a as materialized (select * from o where o.source_id = p_source)
  select o.*, (case
      when p_time is null and p_source is null then 1
      when p_source is not null then case
        when o.story_time <> a.story_time then sign(o.story_time - a.story_time)
        when o.place = a.place then sign(o.reading_rank - a.reading_rank)
        when o.story_time = a.story_time then 0 end
      else sign(o.story_time - p_time) end)::int
    from o left join a on true
$$;

-- ---------------------------------------------------------------- the record as one branch sees it
-- Main rows this branch has not replaced, and the branch's own. Only what is kept or still waiting: what was
-- dismissed or superseded is not in the story. Every lookup reads the record through these two.
create or replace function public.record_nodes(p_project_id uuid, p_branch_id uuid)
returns setof public.graph_nodes
language sql stable set search_path = public as $$
  select n.* from graph_nodes n
   where n.project_id = p_project_id and n.status in ('candidate', 'confirmed')
     and (n.branch_id is not distinct from p_branch_id
          or (n.branch_id is null and not exists (select 1 from graph_nodes b where b.project_id = p_project_id and b.branch_id = p_branch_id and b.supersedes_id = n.id)))
$$;

-- A relation whose two ends (and scene) are still there. An end the branch has replaced reads as its replacement.
-- With p_entity, only its own relations, found through the indexes on the two ends and not by reading them all.
create or replace function public.record_edges(p_project_id uuid, p_branch_id uuid, p_entity uuid default null)
returns table (id uuid, edge_type text, from_id uuid, to_id uuid, event_id uuid, status text, quote text, properties jsonb, source_type text, source_id uuid, model text, needs_review boolean)
language sql stable set search_path = public as $$
  with n as materialized (select r.id, r.status, r.source_type, r.source_id from record_nodes(p_project_id, p_branch_id) r),
  -- every id a relation may carry -> the row it stands for here
  stands as materialized (
    select n.id as was, n.id, n.status, n.source_type, n.source_id from n
    union all
    select b.supersedes_id, n.id, n.status, n.source_type, n.source_id
      from graph_nodes b join n on n.id = b.id where b.project_id = p_project_id and b.branch_id = p_branch_id and b.supersedes_id is not null
  ),
  pick as (
    select e.id from graph_edges e where p_entity is null and e.project_id = p_project_id
    union select e.id from stands s join graph_edges e on e.from_node_id = s.was where s.id = p_entity
    union select e.id from stands s join graph_edges e on e.to_node_id = s.was where s.id = p_entity
  )
  select e.id, e.edge_type, f.id, t.id, ev.id,
         case when e.status = 'confirmed' and f.status = 'confirmed' and t.status = 'confirmed' then 'confirmed' else 'candidate' end,
         e.quote, e.properties, coalesce(ev.source_type, e.source_type), coalesce(ev.source_id, e.source_id), e.model, e.needs_review
    from pick
    join graph_edges e on e.id = pick.id
    join stands f on f.was = e.from_node_id
    join stands t on t.was = e.to_node_id
    left join stands ev on ev.was = e.event_id
   where e.project_id = p_project_id and e.status in ('candidate', 'confirmed')
     and (e.event_id is null or ev.id is not null)
     and (e.branch_id is not distinct from p_branch_id
          or (e.branch_id is null and not exists (select 1 from graph_edges b where b.project_id = p_project_id and b.branch_id = p_branch_id and b.supersedes_id = e.id)))
$$;

-- The node an id stands for: a node, one folded into another ("the same as..."), one a branch replaced, or one
-- of the writer's own characters by its Characters id. Null if this project and branch do not have it.
create or replace function public.record_entity(p_project_id uuid, p_branch_id uuid, p_entity uuid)
returns uuid
language sql stable set search_path = public as $$
  with recursive chain (id, depth) as (
    select g.id, 0 from graph_nodes g where g.project_id = p_project_id and (g.id = p_entity or g.cast_id = p_entity)
    union
    select g.id, c.depth + 1 from chain c
      join graph_nodes was on was.id = c.id
      join graph_nodes g on g.project_id = p_project_id and c.depth < 20
       and (g.id::text = was.properties ->> 'merged_into' or (g.branch_id = p_branch_id and g.supersedes_id = was.id))
  )
  select c.id from chain c join record_nodes(p_project_id, p_branch_id) n on n.id = c.id order by c.depth desc, (n.branch_id is not null) desc limit 1
$$;

-- ---------------------------------------------------------------- the lookups
-- Only what the writer has kept, unless p_include_unconfirmed; `confirmed` says which is which.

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
  select h.source_type, h.source_id, h.event_id, coalesce(nullif(s.title, ''), ev.label, ''), s.book, s.reading_rank, s.story_time, coalesce(s.time_basis, 'not placed'), coalesce(s.flashback, false),
         case when p_time is null and p_source is null then 1 else s.side end, h.how, h.edge_ids, h.quotes, h.confirmed
    from hits h
    left join story_side(p_project_id, p_time, p_source) s on s.source_type = h.source_type and s.source_id = h.source_id
    left join graph_nodes ev on ev.id = h.event_id
   -- A scene that has gone from the project, or a sketch no longer in use, is not in the story.
   where (h.source_id is null or (s.source_id is not null and s.left_out is null)) and coalesce(s.side, 0) >= 0
   order by s.story_time nulls last, s.place, s.reading_rank, h.event_id
$$;

create or replace function public.knowledge_as_of(p_project_id uuid, p_branch_id uuid, p_character uuid, p_time numeric default null, p_source uuid default null, p_include_unconfirmed boolean default false)
returns table (fact_id uuid, description text, kind text, certainty text, quote text, edge_id uuid, event_id uuid, source_type text, source_id uuid, title text, reading_rank int, story_time numeric, time_basis text, flashback boolean, side int, confirmed boolean)
language sql stable set search_path = public as $$
  with me as materialized (select record_entity(p_project_id, p_branch_id, p_character) as id)
  select f.id, coalesce(f.properties ->> 'description', f.label), f.properties ->> 'kind', e.properties ->> 'certainty', e.quote, e.id, e.event_id,
         e.source_type, e.source_id, coalesce(s.title, ''), s.reading_rank, s.story_time, coalesce(s.time_basis, 'not placed'), coalesce(s.flashback, false), s.side, e.status = 'confirmed'
    from me cross join lateral record_edges(p_project_id, p_branch_id, me.id) e
    join graph_nodes f on f.id = e.to_id and f.project_id = p_project_id
    left join story_side(p_project_id, p_time, p_source) s on s.source_type = e.source_type and s.source_id = e.source_id
   where me.id is not null and e.from_id = me.id and e.edge_type = 'KNOWS_ABOUT' and (p_include_unconfirmed or e.status = 'confirmed')
     and (e.source_id is null or (s.source_id is not null and s.left_out is null))
     and ((p_time is null and p_source is null) or coalesce(s.side, 0) <= 0)
   order by s.story_time nulls last, s.place, s.reading_rank, f.id
$$;

-- what: present | acts | learns. with_*: the other one, or the thing learnt. outgoing: whether it did it, or had it done.
create or replace function public.entity_timeline(p_project_id uuid, p_branch_id uuid, p_entity uuid, p_include_unconfirmed boolean default false)
returns table (what text, with_id uuid, with_label text, with_type text, outgoing boolean, detail text, quote text, edge_id uuid, event_id uuid, source_type text, source_id uuid, title text, book int, reading_rank int, story_time numeric, time_basis text, flashback boolean, confirmed boolean)
language sql stable set search_path = public as $$
  with me as materialized (select record_entity(p_project_id, p_branch_id, p_entity) as id)
  select case e.edge_type when 'PRESENT_AT' then 'present' when 'INTERACTS_WITH' then 'acts' when 'KNOWS_ABOUT' then 'learns' else lower(e.edge_type) end,
         case when e.edge_type <> 'PRESENT_AT' then o.id end, case when e.edge_type <> 'PRESENT_AT' then o.label end, case when e.edge_type <> 'PRESENT_AT' then o.node_type end, e.from_id = me.id,
         coalesce(e.properties ->> 'description', case when e.edge_type = 'KNOWS_ABOUT' then o.properties ->> 'description' end, e.properties ->> 'interaction_type'),
         e.quote, e.id, e.event_id, e.source_type, e.source_id, coalesce(nullif(s.title, ''), ev.label, ''), s.book, s.reading_rank, s.story_time, coalesce(s.time_basis, 'not placed'), coalesce(s.flashback, false), e.status = 'confirmed'
    from me cross join lateral record_edges(p_project_id, p_branch_id, me.id) e
    join graph_nodes o on o.id = case when e.from_id = me.id then e.to_id else e.from_id end
    left join graph_nodes ev on ev.id = e.event_id
    left join story_order(p_project_id) s on s.source_type = e.source_type and s.source_id = e.source_id
   where me.id is not null and (p_include_unconfirmed or e.status = 'confirmed') and (e.source_id is null or (s.source_id is not null and s.left_out is null))
   order by s.story_time nulls last, s.place, s.reading_rank, (e.edge_type <> 'PRESENT_AT'), e.id
$$;

-- Read from the text itself, so it needs no reading and no confirmation. Chapter and sketch text is not branched
-- (R7), so every branch sees the same; the branch is taken so a caller cannot forget it.
create or replace function public.terms_scenes(p_project_id uuid, p_branch_id uuid, p_terms text[], p_time numeric default null, p_source uuid default null)
returns table (source_type text, source_id uuid, title text, book int, reading_rank int, story_time numeric, time_basis text, flashback boolean, side int, term text, hits int, snippet text)
language sql stable set search_path = public as $$
  with terms as (select distinct btrim(t) as term, retired_term_pattern(t) as pat from unnest(p_terms) t where btrim(coalesce(t, '')) <> '')
  select r.source_type, r.source_id, r.title, s.book, s.reading_rank, s.story_time, s.time_basis, s.flashback, s.side, t.term,
         regexp_count(r.body, t.pat, 1, 'i'), substr(r.body, greatest(1, regexp_instr(r.body, t.pat, 1, 1, 0, 'i') - 70), length(t.term) + 140)
    from reading_sources(p_project_id) r
    cross join terms t
    join story_side(p_project_id, p_time, p_source) s on s.source_type = r.source_type and s.source_id = r.source_id
   where r.why_not is null and coalesce(s.side, 0) >= 0 and r.body ~* t.pat
   order by s.story_time nulls last, s.place, s.reading_rank, t.term
$$;

-- Signed-in accounts only, and every function runs as the caller, so row-level security still decides.
do $$
declare fn text;
begin
  foreach fn in array array['story_order(uuid)', 'story_side(uuid, numeric, uuid)', 'record_nodes(uuid, uuid)', 'record_edges(uuid, uuid, uuid)', 'record_entity(uuid, uuid, uuid)',
                            'entity_scenes(uuid, uuid, uuid, numeric, uuid, boolean)', 'knowledge_as_of(uuid, uuid, uuid, numeric, uuid, boolean)',
                            'entity_timeline(uuid, uuid, uuid, boolean)', 'terms_scenes(uuid, uuid, text[], numeric, uuid)'] loop
    execute format('revoke all on function public.%s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon', fn); end if;
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end $$;

-- The API learns the new functions at once.
notify pgrst, 'reload schema';

-- Checks (optional):
--   select proname from pg_proc where proname in ('story_order', 'entity_scenes', 'knowledge_as_of', 'entity_timeline', 'terms_scenes');  -- 5 rows
