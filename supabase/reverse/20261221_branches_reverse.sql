-- Undo 20261221_branches.sql. NOT a migration: run by hand, only if that one has to be backed out.
-- One transaction: it lands complete or changes nothing. Tested in supabase/tests/r7_branches.mjs.
--
-- It puts every function back as it was and takes away the branches table and the two columns. It refuses while there is
-- any branch, or any row on one: an older database cannot say what those are. What was written in decisions stays.

begin;

do $$
declare n int;
begin
  select (select count(*) from public.branches) + (select count(*) from public.graph_nodes where branch_id is not null) + (select count(*) from public.graph_edges where branch_id is not null) + (select count(*) from public.arcs where branch_id is not null) + (select count(*) from public.arc_beats where branch_id is not null) + (select count(*) from public.arc_links where branch_id is not null) + (select count(*) from public.intent_notes where branch_id is not null) + (select count(*) from public.changes where branch_id is not null) into n;
  if n > 0 then raise exception 'There are branches, or rows in one (%). An older database cannot say what they are. Nothing was changed.', n; end if;
end $$;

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

create or replace function public.record_nodes(p_project_id uuid, p_branch_id uuid)
returns setof public.graph_nodes
language sql stable set search_path = public as $$
  select n.* from graph_nodes n
   where n.project_id = p_project_id and n.status in ('candidate', 'confirmed')
     and (n.branch_id is not distinct from p_branch_id
          or (n.branch_id is null and not exists (select 1 from graph_nodes b where b.project_id = p_project_id and b.branch_id = p_branch_id and b.supersedes_id = n.id)))
$$;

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

create or replace function public.arc_key() returns trigger
language plpgsql set search_path = public as $$
begin
  new.title := btrim(new.title);
  new.item_key := new.kind || ':' || lower(new.title);
  if tg_op = 'UPDATE' and old.item_key <> new.item_key then
    new.former_keys := array_remove(new.former_keys, old.item_key) || old.item_key;
  end if;
  new.former_keys := array_remove(new.former_keys, new.item_key);
  return new;
end $$;

create or replace function public.branch_arcs(p_project_id uuid, p_branch_id uuid)
returns setof public.arcs
language sql stable set search_path = public as $$
  select a.* from arcs a
   where a.project_id = p_project_id
     and (a.branch_id is not distinct from p_branch_id
          or (a.branch_id is null and not exists (select 1 from arcs b where b.project_id = p_project_id and b.branch_id = p_branch_id and b.supersedes_id = a.id)))
$$;

create or replace function public.branch_beats(p_project_id uuid, p_branch_id uuid, p_arc uuid default null)
returns table (id uuid, arc_id uuid, role text, source_type text, source_id uuid, quote text, note text, confirmed boolean, retired_at timestamptz, source text, model text, branch_id uuid)
language sql stable set search_path = public as $$
  with a as materialized (select x.id, x.branch_id, x.supersedes_id from branch_arcs(p_project_id, p_branch_id) x),
  stands as (select a.id as was, a.id from a union all select a.supersedes_id, a.id from a where a.supersedes_id is not null and a.branch_id = p_branch_id)
  select b.id, s.id, b.role, b.source_type, b.source_id, b.quote, b.note, b.confirmed, b.retired_at, b.source, b.model, b.branch_id
    from arc_beats b join stands s on s.was = b.arc_id
   where b.project_id = p_project_id and (p_arc is null or s.id = p_arc or s.was = p_arc)
     and (b.branch_id is not distinct from p_branch_id
          or (b.branch_id is null and not exists (select 1 from arc_beats o where o.project_id = p_project_id and o.branch_id = p_branch_id and o.supersedes_id = b.id)))
$$;

create or replace function public.branch_links(p_project_id uuid, p_branch_id uuid)
returns table (id uuid, from_arc uuid, to_arc uuid, kind text, note text, branch_id uuid)
language sql stable set search_path = public as $$
  with a as materialized (select x.id, x.branch_id, x.supersedes_id from branch_arcs(p_project_id, p_branch_id) x where x.retired_at is null),
  stands as materialized (select a.id as was, a.id from a union all select a.supersedes_id, a.id from a where a.supersedes_id is not null and a.branch_id = p_branch_id)
  select l.id, f.id, t.id, l.kind, l.note, l.branch_id
    from arc_links l join stands f on f.was = l.from_arc join stands t on t.was = l.to_arc
   where l.project_id = p_project_id and l.retired_at is null
     and (l.branch_id is not distinct from p_branch_id
          or (l.branch_id is null and not exists (select 1 from arc_links o where o.project_id = p_project_id and o.branch_id = p_branch_id and o.supersedes_id = l.id)))
$$;

create or replace function public.record_names(p_project_id uuid, p_branch_id uuid, p_ids uuid[])
returns table (asked uuid, id uuid, label text, node_type text, confirmed boolean)
language sql stable set search_path = public as $$
  with recursive chain (asked, id, depth) as (
    select x.x, g.id, 0 from unnest(p_ids) x join graph_nodes g on g.project_id = p_project_id and (g.id = x.x or g.cast_id = x.x)
    union
    select c.asked, g.id, c.depth + 1 from chain c join graph_nodes was on was.id = c.id
      join graph_nodes g on g.project_id = p_project_id and c.depth < 20
       and g.id = coalesce((was.properties ->> 'merged_into')::uuid, (select r.id from graph_nodes r where r.project_id = p_project_id and r.branch_id = p_branch_id and r.supersedes_id = was.id limit 1))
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
    select w.id, array(select retired_term_pattern(t.t) from (select w.label union select jsonb_array_elements_text(coalesce(g.properties -> 'aliases', '[]'::jsonb))) t(t) where btrim(coalesce(t.t, '')) <> '') as pats
      from w left join graph_nodes g on g.id = w.id where w.asked = p_entity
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
  update arc_passes set status = 'waiting', finished_at = now(), error = 'Cut off.'
   where project_id = p_project_id and branch_id is not distinct from p_branch_id and status = 'reading' and started_at <= now() - interval '5 minutes';
  insert into arc_passes (project_id, branch_id, part, model, scenes, chars) values (p_project_id, p_branch_id, p_part, p_model, p_scenes, p_chars)
  on conflict do nothing returning id into v_id;
  return v_id;
end $$;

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
     where p.project_id = p_project_id and p.branch_id is not distinct from p_branch_id and p.model = p_model and p.status in ('read', 'failed')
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

create or replace function public.intent_for(p_project_id uuid, p_branch_id uuid, p_about_type text, p_about_id uuid)
returns table (id uuid, question text, text text, status text, said_at timestamptz, superseded_at timestamptz)
language sql stable set search_path = public as $$
  select n.id, n.question, n.text, n.status, n.said_at, n.superseded_at from intent_notes n
   where n.project_id = p_project_id and n.about_type = p_about_type and n.about_id = p_about_id
     and (n.branch_id is not distinct from p_branch_id
          or (n.branch_id is null and not exists (select 1 from intent_notes b where b.project_id = p_project_id and b.branch_id = p_branch_id and b.supersedes_id = n.id)))
   order by (n.status = 'current') desc, n.said_at desc, n.id
$$;

create or replace function public.decide_arcs(p_project_id uuid, p_branch_id uuid, p_items jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  x jsonb; w jsonb; v_to text; v_id uuid; v_arc arcs; v_beat arc_beats; v_body text; v_hash text; v_other arcs; n int := 0; v_made uuid[] := '{}';
begin
  for x in select value from jsonb_array_elements(p_items) loop
    v_to := x ->> 'decision'; v_id := (x ->> 'id')::uuid;
    w := case when jsonb_typeof(x -> 'new') = 'object' then x -> 'new' end;
    if w is null and (v_id is null or v_to is null or v_to not in ('confirm', 'retire', 'restore', 'edit')) then raise exception 'Not a decision this understands.'; end if;

    if x ->> 'table' = 'arc' then
      if w is not null then
        select * into v_other from arcs a where a.project_id = p_project_id and a.branch_id is not distinct from p_branch_id and a.item_key = (w ->> 'kind') || ':' || lower(btrim(w ->> 'title'));
        if v_other.id is not null then raise exception '% is already on the list%.', v_other.title, case when v_other.merged_into is not null then ', folded into another' when v_other.retired_at is not null then ', set aside: bring it back instead' else '' end; end if;
        insert into arcs (project_id, branch_id, kind, title, owner_id, source, confirmed, confirmed_at)
        values (p_project_id, p_branch_id, w ->> 'kind', w ->> 'title', (w ->> 'owner_id')::uuid, 'manual', true, now()) returning id into v_id;
        v_made := v_made || v_id;
      else
        select * into v_arc from arcs a where a.id = v_id and a.project_id = p_project_id for update;
        if v_arc.id is null then raise exception 'That arc is not in this project.'; end if;
        if v_arc.branch_id is distinct from p_branch_id then raise exception 'That arc belongs to the main story. Changing it inside a branch comes with branches.'; end if;
        if v_to <> 'edit' and v_arc.merged_into is not null then raise exception '% was folded into another arc, where its lines are now.', v_arc.title; end if;
        w := coalesce(nullif(x -> 'edit', 'null'::jsonb), '{}'::jsonb);
        begin
          update arcs set
            title = coalesce(nullif(btrim(w ->> 'title'), ''), title), kind = coalesce(w ->> 'kind', kind), status = coalesce(w ->> 'status', status),
            owner_id = case when w ? 'owner_id' then (w ->> 'owner_id')::uuid else owner_id end,
            books = case when not w ? 'books' then books when jsonb_typeof(w -> 'books') = 'array' and jsonb_array_length(w -> 'books') > 0 then array(select jsonb_array_elements_text(w -> 'books')) end,
            confirmed = confirmed or v_to = 'confirm', confirmed_at = case when v_to = 'confirm' then coalesce(confirmed_at, now()) else confirmed_at end,
            retired_at = case v_to when 'retire' then coalesce(retired_at, now()) when 'edit' then retired_at end, updated_at = now()
          where id = v_id;
        exception when unique_violation then raise exception 'Another arc already has that name. Merge the two instead.'; end;
      end if;

    elsif x ->> 'table' = 'beat' then
      if w is not null then
        select * into v_arc from arcs a where a.id = (w ->> 'arc_id')::uuid and a.project_id = p_project_id;
        if v_arc.id is null then raise exception 'That arc is not in this project.'; end if;
        if v_arc.branch_id is distinct from p_branch_id then raise exception 'That arc belongs to the main story. Changing it inside a branch comes with branches.'; end if;
        select r.body, r.source_hash into v_body, v_hash from reading_sources(p_project_id, (w ->> 'source_id')::uuid) r where r.source_type = w ->> 'source_type';
        if v_body is null or btrim(coalesce(w ->> 'quote', '')) = '' or strpos(v_body, w ->> 'quote') = 0 then raise exception 'Those words are not in that scene. Choose the line as it stands there.'; end if;
        insert into arc_beats as o (project_id, branch_id, arc_id, role, source_type, source_id, source_hash, quote, note, source, confirmed, confirmed_at)
        values (p_project_id, p_branch_id, v_arc.id, w ->> 'role', w ->> 'source_type', (w ->> 'source_id')::uuid, v_hash, w ->> 'quote', coalesce(w ->> 'note', ''), 'manual', true, now())
        on conflict (project_id, branch_id, arc_id, source_type, source_id, quote_key) do update
          set role = excluded.role, note = case when excluded.note <> '' then excluded.note else o.note end, confirmed = true, confirmed_at = coalesce(o.confirmed_at, now()), retired_at = null, updated_at = now()
        returning o.id into v_id;
        v_made := v_made || v_id;
      else
        select * into v_beat from arc_beats b where b.id = v_id and b.project_id = p_project_id for update;
        if v_beat.id is null then raise exception 'That line is not in this project.'; end if;
        if v_beat.branch_id is distinct from p_branch_id then raise exception 'That line belongs to the main story. Changing it inside a branch comes with branches.'; end if;
        w := coalesce(nullif(x -> 'edit', 'null'::jsonb), '{}'::jsonb);
        update arc_beats set role = coalesce(w ->> 'role', role), note = coalesce(w ->> 'note', note),
               confirmed = confirmed or v_to = 'confirm', confirmed_at = case when v_to = 'confirm' then coalesce(confirmed_at, now()) else confirmed_at end,
               retired_at = case v_to when 'retire' then coalesce(retired_at, now()) when 'edit' then retired_at end, updated_at = now()
         where id = v_id;
      end if;

    elsif x ->> 'table' = 'link' then
      if w is not null then
        if (select count(*) from arcs a where a.project_id = p_project_id and a.branch_id is not distinct from p_branch_id and a.retired_at is null and a.confirmed and a.id in ((w ->> 'from_arc')::uuid, (w ->> 'to_arc')::uuid)) <> 2 then
          raise exception 'A link joins two arcs you have kept.';
        end if;
        select case when w ->> 'kind' = 'mirrors' then least((w ->> 'from_arc')::uuid, (w ->> 'to_arc')::uuid) else (w ->> 'from_arc')::uuid end into v_id;
        insert into arc_links as l (project_id, branch_id, from_arc, to_arc, kind, note)
        values (p_project_id, p_branch_id, v_id, case when v_id = (w ->> 'from_arc')::uuid then (w ->> 'to_arc')::uuid else (w ->> 'from_arc')::uuid end, w ->> 'kind', coalesce(w ->> 'note', ''))
        on conflict (project_id, branch_id, kind, from_arc, to_arc) do update set retired_at = null, note = case when excluded.note <> '' then excluded.note else l.note end, updated_at = now()
        returning l.id into v_id;
        v_made := v_made || v_id;
      else
        update arc_links set retired_at = case when v_to = 'restore' then null else coalesce(retired_at, now()) end, updated_at = now()
         where id = v_id and project_id = p_project_id and branch_id is not distinct from p_branch_id;
        if not found then raise exception 'That link is not in this project.'; end if;
      end if;
    else raise exception 'Not a decision this understands.';
    end if;
    n := n + 1;
  end loop;
  return jsonb_build_object('done', n, 'made', to_jsonb(v_made));
end $$;

create or replace function public.merge_arcs(p_project_id uuid, p_branch_id uuid, p_from uuid, p_into uuid)
returns uuid language plpgsql set search_path = public as $$
declare f arcs; t arcs;
begin
  select * into f from arcs a where a.id = p_from and a.project_id = p_project_id and a.branch_id is not distinct from p_branch_id for update;
  select * into t from arcs a where a.id = p_into and a.project_id = p_project_id and a.branch_id is not distinct from p_branch_id for update;
  if f.id is null or t.id is null or f.id = t.id or t.retired_at is not null or f.merged_into is not null then raise exception 'Choose two different arcs that are both in use here.'; end if;
  -- The same line on both: the one kept wins, and the other stays behind, set aside.
  update arc_beats k set confirmed = k.confirmed or d.confirmed, confirmed_at = coalesce(k.confirmed_at, d.confirmed_at), updated_at = now(),
         retired_at = case when d.confirmed and d.retired_at is null then null else k.retired_at end
    from arc_beats d where d.arc_id = f.id and k.arc_id = t.id and k.project_id = p_project_id and d.source_type = k.source_type and d.source_id = k.source_id and d.quote_key = k.quote_key;
  update arc_beats d set arc_id = t.id, updated_at = now() where d.arc_id = f.id and d.project_id = p_project_id
     and not exists (select 1 from arc_beats k where k.arc_id = t.id and k.branch_id is not distinct from d.branch_id and k.source_type = d.source_type and k.source_id = d.source_id and k.quote_key = d.quote_key);
  update arc_beats set retired_at = coalesce(retired_at, now()), updated_at = now() where arc_id = f.id and project_id = p_project_id;
  -- Links: set aside the old, and make each again from the other arc where that says something new.
  insert into arc_links (project_id, branch_id, from_arc, to_arc, kind, note)
  select p_project_id, p_branch_id, case when z.kind = 'mirrors' then least(z.a, z.b) else z.a end, case when z.kind = 'mirrors' then greatest(z.a, z.b) else z.b end, z.kind, z.note
    from (select case when l.from_arc = f.id then t.id else l.from_arc end as a, case when l.to_arc = f.id then t.id else l.to_arc end as b, l.kind, l.note
            from arc_links l where l.project_id = p_project_id and l.branch_id is not distinct from p_branch_id and l.retired_at is null and f.id in (l.from_arc, l.to_arc)) z
   where z.a <> z.b
  on conflict (project_id, branch_id, kind, from_arc, to_arc) do update set retired_at = null, updated_at = now();
  update arc_links set retired_at = now(), updated_at = now() where project_id = p_project_id and retired_at is null and f.id in (from_arc, to_arc);
  update intent_notes set about_id = t.id, updated_at = now() where project_id = p_project_id and about_type = 'arc' and about_id = f.id and branch_id is not distinct from p_branch_id;
  update arcs set former_keys = array(select distinct k from unnest(t.former_keys || f.former_keys || f.item_key) k), owner_id = coalesce(t.owner_id, f.owner_id),
         confirmed = t.confirmed or f.confirmed, confirmed_at = coalesce(t.confirmed_at, f.confirmed_at), updated_at = now() where id = t.id;
  update arcs set retired_at = coalesce(retired_at, now()), merged_into = t.id, updated_at = now() where id = f.id;
  return t.id;
end $$;

create or replace function public.save_intent(p_project_id uuid, p_branch_id uuid, p_about_type text, p_about_id uuid, p_text text, p_keep text default null, p_question text default null)
returns jsonb language plpgsql set search_path = public as $$
declare v_now jsonb; v_id uuid; v_old uuid; v_question text := coalesce(nullif(btrim(p_question), ''), 'What is this for?');
begin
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
    update intent_notes set status = 'superseded', superseded_by = v_id, superseded_at = now(), updated_at = now()
     where project_id = p_project_id and branch_id is not distinct from p_branch_id and about_type = p_about_type and about_id = p_about_id and status = 'current' and id <> v_id;
  end if;
  return jsonb_build_object('saved', v_id);
end $$;

create or replace function public.change_stands() returns trigger
language plpgsql set search_path = public as $$
begin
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

drop table if exists public.branches;
drop function if exists public.branch_stands();
drop function if exists public.branch_log();
drop function if exists public.set_branch(uuid, uuid, text, text, int);
drop function if exists public.set_in_branch(uuid, uuid, jsonb);
drop function if exists public.branch_let_go(uuid, uuid, text, uuid);
drop function if exists public.branch_scene(uuid, uuid, text, uuid);
drop function if exists public.branches_list(uuid, int);
drop function if exists public.branch_clashes(uuid, uuid, int);
drop function if exists public.branch_compare(uuid, uuid, uuid, uuid, uuid, int);
drop function if exists public.branch_rows(uuid, uuid);
drop function if exists public.start_branch(uuid, text, text, uuid);
drop function if exists public.put_arc_link(uuid, uuid, uuid, uuid, text, text);
drop function if exists public.branch_nodes(uuid, uuid);
drop function if exists public.branch_row(text, uuid, uuid, uuid);
drop function if exists public.row_put(text, uuid, jsonb);
drop function if exists public.row_says(text, jsonb);
drop function if exists public.branch_moving();
drop function if exists public.branch_open(uuid, uuid);
drop function if exists public.branch_here(uuid, uuid);
drop index if exists public.graph_nodes_one_copy;
drop index if exists public.graph_edges_one_copy;
drop index if exists public.arcs_one_copy;
drop index if exists public.arc_beats_one_copy;
drop index if exists public.arc_links_one_copy;
drop index if exists public.intent_notes_one_copy;
alter table public.graph_nodes drop column if exists base;
alter table public.graph_edges drop column if exists base;
alter table public.arcs drop column if exists base;
alter table public.arc_beats drop column if exists base;
alter table public.arc_links drop column if exists base;
alter table public.intent_notes drop column if exists base;
alter table public.project_settings drop column if exists branch_offer;

commit;
notify pgrst, 'reload schema';
