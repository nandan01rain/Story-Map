-- Undo 20261220c_change_check.sql. NOT a migration: run by hand, only if that one has to be backed out.
-- One transaction: it lands complete or changes nothing. Tested in supabase/tests/r6_changes.mjs.
--
-- It REFUSES if there is a change written down, or a flag closed or overridden: those words are the writer's and the
-- older database has nowhere to put them. Anything already in the decision record stays there.

begin;

do $$
declare n int;
begin
  select (select count(*) from public.changes) + (select count(*) from public.impact_hits where status <> 'open' or going_ahead_at is not null) into n;
  if n > 0 then raise exception '% row(s) hold the writer''s own words. Nothing was changed. Back up first, and ask.', n; end if;
end $$;

drop function if exists public.decide_flag(uuid, uuid, text, text);
drop function if exists public.impact_flags(uuid, uuid, uuid, int);
drop function if exists public.changes_list(uuid, uuid, int);
drop function if exists public.flags_back(uuid, uuid);
drop function if exists public.end_impact_piece(jsonb);
drop function if exists public.claim_impact_piece(uuid);
drop function if exists public.start_impact_run(jsonb);
drop function if exists public.put_impact_hits(uuid, jsonb, text);
drop function if exists public.save_change(jsonb);
drop function if exists public.change_coverage(uuid, uuid, numeric, uuid);
drop function if exists public.change_purposes(uuid, uuid, uuid[], int);
drop function if exists public.change_texts(uuid, uuid[], numeric, uuid, int);
drop function if exists public.change_terms(uuid, uuid, text[], numeric, uuid, int);
drop function if exists public.change_lessons(uuid, uuid, uuid[], numeric, uuid, int);
drop function if exists public.change_scenes(uuid, uuid, uuid[], numeric, uuid, int);
drop function if exists public.change_names(uuid, uuid, text, int);
drop table if exists public.impact_hits;
drop table if exists public.impact_runs;
drop table if exists public.changes;
drop function if exists public.impact_hit_log();
drop function if exists public.impact_hit_stands();
drop function if exists public.change_stands();
drop function if exists public.words_around(text, text);
drop function if exists public.check_texts(uuid);

commit;
notify pgrst, 'reload schema';
