-- Run AFTER 20261220b_arcs.sql. READ ONLY: it changes nothing. Paste it into the SQL Editor and look at the
-- "ok" column: every row should say true. It shows counts, never your text.
select 'the five tables are there' as what, count(*)::text as found, count(*) = 5 as ok
  from information_schema.tables where table_schema = 'public' and table_name in ('arcs', 'arc_beats', 'arc_links', 'intent_notes', 'arc_passes')
union all
select 'each is for its own account only', count(*)::text, count(*) = 5
  from pg_class where relnamespace = 'public'::regnamespace and relname in ('arcs', 'arc_beats', 'arc_links', 'intent_notes', 'arc_passes') and relrowsecurity
union all
select 'nothing in them can be deleted', count(*)::text, count(*) = 0
  from pg_policies where schemaname = 'public' and tablename in ('arcs', 'arc_beats', 'arc_links', 'intent_notes', 'arc_passes') and cmd in ('DELETE', 'ALL')
union all
select 'the eighteen functions are there', count(*)::text, count(*) = 18
  from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('source_part', 'branch_arcs', 'branch_beats', 'branch_links', 'record_names', 'arcs_list', 'arc_timeline', 'arcs_for_check', 'arc_counts', 'arc_sources',
                   'arc_scene_cards', 'claim_arc_pass', 'record_arcs', 'arc_totals', 'decide_arcs', 'merge_arcs', 'intent_for', 'save_intent')
union all
select 'nobody signed out may call them', count(*)::text, count(*) = 0
  from pg_proc where pronamespace = 'public'::regnamespace and proname in ('arcs_list', 'arc_timeline', 'arcs_for_check', 'record_arcs', 'decide_arcs', 'merge_arcs', 'save_intent')
   and has_function_privilege('anon', oid, 'execute');
