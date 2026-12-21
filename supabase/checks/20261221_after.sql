-- Run AFTER 20261221_branches.sql. READ ONLY: it changes nothing. Paste it into the SQL Editor and look at the
-- "ok" column: every row should say true. It shows counts, never your text.
select 'the branches table is there, for its own account only' as what, count(*)::text as found, count(*) = 1 as ok
  from pg_class where relnamespace = 'public'::regnamespace and relname = 'branches' and relrowsecurity
union all
select 'nothing in it can be deleted', count(*)::text, count(*) = 0
  from pg_policies where schemaname = 'public' and tablename = 'branches' and cmd in ('DELETE', 'ALL')
union all
select 'its two guards are on', count(*)::text, count(*) = 2 from pg_trigger where tgname in ('branches_stand', 'branches_log') and tgenabled <> 'D'
union all
select 'the new columns are there', count(*)::text, count(*) = 7
  from information_schema.columns where table_schema = 'public' and ((column_name = 'base' and table_name in ('graph_nodes', 'graph_edges', 'arcs', 'arc_beats', 'arc_links', 'intent_notes')) or (table_name = 'project_settings' and column_name = 'branch_offer'))
union all
select 'the 17 new functions are there', count(*)::text, count(*) = 17
  from pg_proc where pronamespace = 'public'::regnamespace and proname in ('branch_here', 'branch_open', 'branch_moving', 'row_says', 'row_put', 'branch_row', 'branch_nodes', 'put_arc_link', 'start_branch', 'branch_rows', 'branch_compare', 'branch_clashes', 'branches_list', 'branch_scene', 'branch_let_go', 'set_in_branch', 'set_branch')
union all
select 'the older ones know about branches', count(*)::text, count(*) = 9
  from pg_proc where pronamespace = 'public'::regnamespace and proname in ('record_nodes', 'record_edges', 'branch_arcs', 'branch_beats', 'branch_links', 'intent_for', 'changes_list', 'impact_flags', 'decide_arcs')
   and (prosrc like '%branch_here(%' or prosrc like '%branch_open(%')
union all
select 'nobody signed out may call them', count(*)::text, count(*) = 0
  from pg_proc where pronamespace = 'public'::regnamespace and proname in ('branch_here', 'branch_open', 'branch_moving', 'row_says', 'row_put', 'branch_row', 'branch_nodes', 'put_arc_link', 'start_branch', 'branch_rows', 'branch_compare', 'branch_clashes', 'branches_list', 'branch_scene', 'branch_let_go', 'set_in_branch', 'set_branch')
   and has_function_privilege('anon', oid, 'execute')
union all
select 'the main story is untouched', count(*)::text, count(*) = 0
  from (select 1 from public.arcs where branch_id is null and base is not null union all select 1 from public.graph_nodes where branch_id is null and base is not null) x;
