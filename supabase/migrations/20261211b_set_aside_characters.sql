-- Characters and wheel segments are set aside, never deleted (2026-12-11, handoff §62). Safe to run
-- twice. Paste into the Supabase SQL editor once.
--
-- WHAT IT CHANGES
--   1. storyboard_cast.set_aside_at and character_fields.set_aside_at: when a character or a wheel
--      segment was set aside. Null means in use. A set-aside row is hidden in both apps and can be
--      restored from Characters → Set aside; everything written in it is kept.
--   2. Both tables lose the database's permission to delete: their single "for all" policy becomes
--      read, add and change. Deleting a whole project still removes them, as before.
--
-- WHEN TO PASTE: any time after 20261011c_characters.sql (applied).
--
-- RISK: low. Two new empty columns; nothing existing is changed. The policy swap means a delete
-- from an app still running older code removes nothing (and says nothing) -- the row stays, which is
-- the point. Proven in supabase/tests/set_aside_characters.mjs.

alter table public.storyboard_cast add column if not exists set_aside_at timestamptz;
alter table public.character_fields add column if not exists set_aside_at timestamptz;

drop policy if exists "own storyboard cast" on public.storyboard_cast;
drop policy if exists "own rows read" on public.storyboard_cast;
drop policy if exists "own rows add" on public.storyboard_cast;
drop policy if exists "own rows change" on public.storyboard_cast;
create policy "own rows read" on public.storyboard_cast for select using (auth.uid() = user_id);
create policy "own rows add" on public.storyboard_cast for insert with check (auth.uid() = user_id);
create policy "own rows change" on public.storyboard_cast for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "own character fields" on public.character_fields;
drop policy if exists "own rows read" on public.character_fields;
drop policy if exists "own rows add" on public.character_fields;
drop policy if exists "own rows change" on public.character_fields;
create policy "own rows read" on public.character_fields for select using (auth.uid() = user_id);
create policy "own rows add" on public.character_fields for insert with check (auth.uid() = user_id);
create policy "own rows change" on public.character_fields for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
