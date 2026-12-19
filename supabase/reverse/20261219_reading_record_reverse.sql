-- Undo 20261219_reading_record.sql. NOT a migration: run by hand, only if that one has to be backed out.
-- One transaction: it lands complete or changes nothing. Tested in supabase/tests/r3_record.mjs.
--
-- Nothing read or decided is lost: each row's new fields are folded into its properties under "r3", and running
-- the migration again picks them back up. scene_reads is left in place (nothing else uses it). What the older
-- database cannot hold is refused rather than guessed: rows on a branch.
--
-- If scenes have been read by then: the older braid does not know "dismissed", so candidate and dismissed items
-- can show in it until the migration is run again.

begin;

do $$
declare n int;
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'graph_nodes' and column_name = 'item_key') then
    raise exception '20261219_reading_record.sql is not in place, so there is nothing to undo.';
  end if;
  select (select count(*) from public.graph_nodes where branch_id is not null) + (select count(*) from public.graph_edges where branch_id is not null) into n;
  if n > 0 then raise exception '% row(s) belong to a branch, which the older database cannot hold. Nothing was changed.', n; end if;
end $$;

drop trigger if exists chapters_graph_story_time on public.chapters;
drop function if exists public.graph_follow_story_time();
drop trigger if exists graph_nodes_key on public.graph_nodes;
drop trigger if exists graph_edges_key on public.graph_edges;
drop function if exists public.graph_node_key();
drop function if exists public.graph_edge_key();

-- The graph view and function, word for word as before (20260821b and 20260825).
create or replace view public.character_pair_edges as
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
      ) as degree
    from public.graph_nodes n
    where n.project_id = p_project_id
      and n.node_type in ('character', 'faction', 'location')
  ),
  event_nodes as (
    select
      n.id, n.label, n.properties, n.needs_review,
      count(distinct e.from_node_id) as participants
    from public.graph_nodes n
    join public.graph_edges e
      on e.event_id = n.id and e.edge_type = 'PRESENT_AT'
    where n.project_id = p_project_id and n.node_type = 'event'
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
    ), '[]'::jsonb),
    'presence', coalesce((
      select jsonb_agg(jsonb_build_object(
        'character', e.from_node_id,
        'event', e.event_id,
        'isPov', (ev.properties ->> 'pov_character_id') = e.from_node_id::text
      ))
      from public.graph_edges e
      join event_nodes ev on ev.id = e.event_id
      where e.project_id = p_project_id and e.edge_type = 'PRESENT_AT'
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

drop function if exists public.merge_graph_entity(uuid, uuid, uuid, uuid);
drop function if exists public.decide_reading(uuid, jsonb);
drop function if exists public.record_reading(jsonb);
drop function if exists public.claim_reading(uuid, uuid, text, uuid, text, text);
drop function if exists public.reading_totals(uuid, uuid);
drop function if exists public.reading_queue(uuid, uuid, text, int);
drop function if exists public.reading_waiting(uuid, uuid);
drop function if exists public.reading_roster(uuid, uuid);
drop function if exists public.reading_sources(uuid, uuid);
drop function if exists public.graph_on_braid(text, uuid, text);

update public.graph_nodes set properties = properties || jsonb_build_object('r3', jsonb_strip_nulls(jsonb_build_object(
  'status', status, 'quote', quote, 'source_type', source_type, 'source_id', source_id, 'source_hash', source_hash, 'model', model, 'story_time', story_time, 'cast_id', cast_id)));
update public.graph_edges set properties = properties || jsonb_build_object('r3', jsonb_strip_nulls(jsonb_build_object(
  'status', status, 'quote', quote, 'source_type', source_type, 'source_id', source_id, 'source_hash', source_hash, 'model', model, 'story_time', story_time)));

-- Dropping a column drops the constraints and indexes that use it.
alter table public.graph_nodes drop column branch_id, drop column status, drop column quote, drop column source_type, drop column source_id,
  drop column source_hash, drop column model, drop column story_time, drop column cast_id, drop column item_key;
alter table public.graph_edges drop column branch_id, drop column status, drop column quote, drop column source_type, drop column source_id,
  drop column source_hash, drop column model, drop column story_time, drop column item_key;

create unique index if not exists graph_nodes_character_label_idx on public.graph_nodes (project_id, lower(label)) where node_type = 'character';
create unique index if not exists graph_nodes_event_scope_idx on public.graph_nodes (project_id, (properties ->> 'chapter_id'), (properties ->> 'scene_id')) where node_type = 'event';
create unique index if not exists graph_edges_scoped_key_idx on public.graph_edges (from_node_id, to_node_id, edge_type, event_id) where event_id is not null;
create unique index if not exists graph_edges_unscoped_key_idx on public.graph_edges (from_node_id, to_node_id, edge_type) where event_id is null;

commit;

notify pgrst, 'reload schema';
