-- Run AFTER 20261220_query_layer.sql. READ ONLY: it changes nothing. Paste it into the SQL Editor and look at the
-- "ok" column: every row should say true. It shows counts, never your text.
select 'the nine lookups are there' as what, count(*)::text as found, count(*) = 9 as ok
  from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('story_order', 'story_side', 'record_nodes', 'record_edges', 'record_entity', 'entity_scenes', 'knowledge_as_of', 'entity_timeline', 'terms_scenes')
union all
select 'a scene can say when it happens', count(*)::text, count(*) = 1
  from information_schema.columns where table_schema = 'public' and table_name = 'treatments' and column_name = 'story_time'
union all
select 'the index for searching by meaning', count(*)::text, count(*) >= 1
  from pg_indexes where schemaname = 'public' and tablename = 'content_chunks' and indexdef ilike '%using hnsw%'
union all
select 'nobody signed out may call them', count(*)::text, count(*) = 0
  from pg_proc where pronamespace = 'public'::regnamespace and proname in ('story_order', 'entity_scenes', 'knowledge_as_of', 'entity_timeline', 'terms_scenes')
   and has_function_privilege('anon', oid, 'execute')
union all
select 'scene_reads has its trial column (from R3)', count(*)::text, count(*) = 1
  from information_schema.columns where table_schema = 'public' and table_name = 'scene_reads' and column_name = 'trial';
