-- Run AFTER 20261222_summaries.sql. READ ONLY: it changes nothing. Paste it into the SQL Editor and look at the
-- "ok" column: every row should say true. It shows counts, never your text.
select 'the two new tables are there, for their own account only' as what, count(*)::text as found, count(*) = 2 as ok
  from pg_class where relnamespace = 'public'::regnamespace and relname in ('summaries', 'handoff_notes') and relrowsecurity
union all
select 'nothing in them can be deleted', count(*)::text, count(*) = 0
  from pg_policies where schemaname = 'public' and tablename in ('summaries', 'handoff_notes') and cmd in ('DELETE', 'ALL')
union all
select 'the version of the instructions is kept', count(*)::text, count(*) = 2
  from information_schema.columns where table_schema = 'public' and column_name = 'prompt_version' and table_name in ('scene_reads', 'arc_passes')
union all
select 'the ten functions are there, once each', count(*)::text, count(*) = 10 and count(distinct proname) = 10
  from pg_proc where pronamespace = 'public'::regnamespace and proname in ('reading_queue', 'claim_reading', 'claim_arc_pass', 'arc_sources', 'summary_nodes', 'summary_tree', 'save_summaries', 'made_by_model', 'changes_by_model', 'usage_since')
union all
select 'a reading is finished under its version', count(*)::text, count(*) = 1
  from pg_proc where pronamespace = 'public'::regnamespace and proname = 'record_reading' and prosrc like '%prompt_version%'
union all
select 'one reading for each text, model and version', count(*)::text, count(*) = 1
  from pg_indexes where schemaname = 'public' and tablename = 'scene_reads' and indexname in ('scene_reads_once', 'scene_reads_key') and indexdef like '%prompt_version%'
union all
select 'nobody signed out may call them', count(*)::text, count(*) = 0
  from pg_proc where pronamespace = 'public'::regnamespace and proname in ('reading_queue', 'claim_reading', 'claim_arc_pass', 'arc_sources', 'summary_nodes', 'summary_tree', 'save_summaries', 'made_by_model', 'changes_by_model', 'usage_since')
   and has_function_privilege('anon', oid, 'execute')
union all
select 'every reading made before is version 1', count(*)::text, count(*) = 0 from public.scene_reads where prompt_version <> 1;
