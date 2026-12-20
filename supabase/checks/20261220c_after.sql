-- Run AFTER 20261220c_change_check.sql. READ ONLY: it changes nothing. Paste it into the SQL Editor and look at the
-- "ok" column: every row should say true. It shows counts, never your text.
select 'the three tables are there' as what, count(*)::text as found, count(*) = 3 as ok
  from information_schema.tables where table_schema = 'public' and table_name in ('changes', 'impact_runs', 'impact_hits')
union all
select 'each is for its own account only', count(*)::text, count(*) = 3
  from pg_class where relnamespace = 'public'::regnamespace and relname in ('changes', 'impact_runs', 'impact_hits') and relrowsecurity
union all
select 'nothing in them can be deleted', count(*)::text, count(*) = 0
  from pg_policies where schemaname = 'public' and tablename in ('changes', 'impact_runs', 'impact_hits') and cmd in ('DELETE', 'ALL')
union all
select 'the three guards are on', count(*)::text, count(*) = 3
  from pg_trigger where tgname in ('changes_stand', 'impact_hits_stand', 'impact_hits_log') and tgenabled <> 'D'
union all
select 'the eighteen functions are there', count(*)::text, count(*) = 18
  from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('check_texts', 'words_around', 'change_names', 'change_scenes', 'change_lessons', 'change_terms', 'change_texts', 'change_purposes', 'change_coverage', 'save_change', 'put_impact_hits', 'start_impact_run',
                   'claim_impact_piece', 'end_impact_piece', 'flags_back', 'changes_list', 'impact_flags', 'decide_flag')
union all
select 'nobody signed out may call them', count(*)::text, count(*) = 0
  from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('check_texts', 'change_names', 'change_scenes', 'change_lessons', 'change_terms', 'change_texts', 'change_purposes', 'change_coverage', 'save_change', 'put_impact_hits', 'start_impact_run',
                   'claim_impact_piece', 'end_impact_piece', 'flags_back', 'changes_list', 'impact_flags', 'decide_flag')
   and has_function_privilege('anon', oid, 'execute');
