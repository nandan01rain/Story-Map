-- Run before 20261219_reading_record.sql. READ ONLY: it changes nothing. Paste it into the SQL Editor and look
-- at the "ok" column: every row should say true. It shows counts, never your text.
select 'Postgres is 15 or later' as what, current_setting('server_version') as found, current_setting('server_version_num')::int >= 150000 as ok
union all
select 'the same character, place or faction twice in one project', count(*)::text, count(*) = 0 from (
  select 1 from public.graph_nodes where node_type in ('character', 'location', 'faction')
   group by project_id, node_type, lower(label) having count(*) > 1) d
union all
select 'the same chapter''s event twice', count(*)::text, count(*) = 0 from (
  select 1 from public.graph_nodes where node_type = 'event' and properties ->> 'chapter_id' is not null
   group by project_id, properties ->> 'chapter_id', coalesce(properties ->> 'scene_id', '') having count(*) > 1) d
union all
select 'the same relation twice', count(*)::text, count(*) = 0 from (
  select 1 from public.graph_edges group by project_id, from_node_id, to_node_id, edge_type, coalesce(event_id::text, '') having count(*) > 1) d
union all
select 'rows there now (for the record)',
       (select count(*) from public.graph_nodes)::text || ' nodes, ' || (select count(*) from public.graph_edges)::text || ' edges', true;
