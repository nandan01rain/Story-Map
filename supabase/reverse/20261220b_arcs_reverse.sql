-- Undo 20261220b_arcs.sql. NOT a migration: run by hand, only if that one has to be backed out.
-- One transaction: it lands complete or changes nothing. Tested in supabase/tests/r5_arcs.mjs.
--
-- It REFUSES if the writer has kept an arc or a line, made a link, or said what something is for: those words are
-- theirs and the older database has nowhere to put them. What a model proposed and nobody looked at goes with the tables.

begin;

do $$
declare n int;
begin
  select (select count(*) from public.arcs where confirmed) + (select count(*) from public.arc_beats where confirmed)
       + (select count(*) from public.arc_links) + (select count(*) from public.intent_notes) into n;
  if n > 0 then raise exception '% row(s) hold the writer''s own decisions or words. Nothing was changed. Back up first, and ask.', n; end if;
end $$;

drop function if exists public.save_intent(uuid, uuid, text, uuid, text, text, text);
drop function if exists public.intent_for(uuid, uuid, text, uuid);
drop function if exists public.merge_arcs(uuid, uuid, uuid, uuid);
drop function if exists public.decide_arcs(uuid, uuid, jsonb);
drop function if exists public.arc_totals(uuid, uuid);
drop function if exists public.record_arcs(jsonb);
drop function if exists public.claim_arc_pass(uuid, uuid, text, text, jsonb, int);
drop function if exists public.arc_scene_cards(uuid, uuid, jsonb);
drop function if exists public.arc_sources(uuid, uuid, text, int);
drop function if exists public.arc_counts(uuid, uuid);
drop function if exists public.arcs_for_check(uuid, uuid, uuid, numeric, uuid, boolean, int);
drop function if exists public.arc_timeline(uuid, uuid, uuid, int);
drop function if exists public.arcs_list(uuid, uuid, int);
drop function if exists public.record_names(uuid, uuid, uuid[]);
drop function if exists public.branch_links(uuid, uuid);
drop function if exists public.branch_beats(uuid, uuid, uuid);
drop function if exists public.branch_arcs(uuid, uuid);
drop function if exists public.source_part(int, text);
drop table if exists public.arc_passes;
drop table if exists public.intent_notes;
drop table if exists public.arc_links;
drop table if exists public.arc_beats;
drop table if exists public.arcs;
drop function if exists public.arc_key();
drop function if exists public.arc_beat_key();
drop function if exists public.arc_link_key();
drop function if exists public.intent_note_stands();

commit;
notify pgrst, 'reload schema';
