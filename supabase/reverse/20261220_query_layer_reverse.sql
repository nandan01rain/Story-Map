-- Undo 20261220_query_layer.sql. NOT a migration: run by hand, only if that one has to be backed out.
-- One transaction: it lands complete or changes nothing. Tested in supabase/tests/r4_queries.mjs.
--
-- It takes the lookups away and the two supersedes_id columns. treatments.story_time STAYS: it holds what the writer
-- typed, and nothing older minds it. Rows on a branch that replace a main row are refused, not guessed.

begin;

do $$
declare n int;
begin
  select (select count(*) from public.graph_nodes where supersedes_id is not null) + (select count(*) from public.graph_edges where supersedes_id is not null) into n;
  if n > 0 then raise exception '% row(s) in a branch replace a main row, which the older database cannot say. Nothing was changed.', n; end if;
end $$;

drop function if exists public.terms_scenes(uuid, uuid, text[], numeric, uuid);
drop function if exists public.entity_timeline(uuid, uuid, uuid, boolean);
drop function if exists public.knowledge_as_of(uuid, uuid, uuid, numeric, uuid, boolean);
drop function if exists public.entity_scenes(uuid, uuid, uuid, numeric, uuid, boolean);
drop function if exists public.record_entity(uuid, uuid, uuid);
drop function if exists public.record_edges(uuid, uuid, uuid);
drop function if exists public.record_nodes(uuid, uuid);
drop function if exists public.story_side(uuid, numeric, uuid);
drop function if exists public.story_order(uuid);
alter table public.graph_nodes drop column if exists supersedes_id;
alter table public.graph_edges drop column if exists supersedes_id;

commit;
notify pgrst, 'reload schema';
