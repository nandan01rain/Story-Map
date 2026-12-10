-- Stage 7, the authorship line: where the text came from (2026-12-12, handoff §63). Safe to run
-- twice. Paste into the Supabase SQL editor once.
--
-- WHAT IT CHANGES (all new; nothing existing is touched)
--   1. assistant_output_hashes: the FINGERPRINT of every assistant reply -- a list of 53-bit hashes,
--      one per run of eight words -- never the reply itself. Written by the assistant's Edge
--      Function; read by the apps when the writer pastes a large passage.
--   2. text_provenance: one row per chapter or scene: characters typed, pasted (source unknown),
--      pasted from an assistant reply, and changed by an accepted polish edit; plus "marks", the
--      large pastes themselves with when and what they matched. A record to help the writer keep
--      his own rule. It blocks nothing.
--   3. add_provenance(): adds to a row in one statement, so the phone and the web counting at the
--      same time add up instead of overwriting each other.
--   Neither table can be deleted from by the apps (no delete policy). Deleting a project removes
--   its rows, as for everything else.
--
-- WHEN TO PASTE: any time. Nothing depends on an unrun migration. Until it runs the apps still show
-- the note on a large paste and say it could not be kept.
--
-- RISK: low. Two new tables and a function. The apps write to them only while the writer types
-- or pastes, a few small requests a minute at most.
--
-- Proven in supabase/tests/stage7_provenance.mjs.

create table if not exists public.assistant_output_hashes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id  uuid not null references public.projects (id) on delete cascade,
  agent       text,
  hashes      bigint[] not null default '{}',
  chars       integer not null default 0,
  created_at  timestamptz not null default now()
);
create index if not exists assistant_output_hashes_recent on public.assistant_output_hashes (project_id, created_at desc);
alter table public.assistant_output_hashes enable row level security;
drop policy if exists "own rows read" on public.assistant_output_hashes;
drop policy if exists "own rows add" on public.assistant_output_hashes;
create policy "own rows read" on public.assistant_output_hashes for select using (auth.uid() = user_id);
create policy "own rows add" on public.assistant_output_hashes for insert with check (auth.uid() = user_id);

create table if not exists public.text_provenance (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id   uuid not null references public.projects (id) on delete cascade,
  target_type  text not null check (target_type in ('chapter', 'scene')),
  target_id    uuid not null,
  typed        integer not null default 0,
  pasted       integer not null default 0,
  ai_pasted    integer not null default 0,
  polished     integer not null default 0,
  marks        jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (target_type, target_id)
);
alter table public.text_provenance enable row level security;
drop policy if exists "own rows read" on public.text_provenance;
drop policy if exists "own rows add" on public.text_provenance;
drop policy if exists "own rows change" on public.text_provenance;
create policy "own rows read" on public.text_provenance for select using (auth.uid() = user_id);
create policy "own rows add" on public.text_provenance for insert with check (auth.uid() = user_id);
create policy "own rows change" on public.text_provenance for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Adds counts (never subtracts: a negative is taken as 0) and appends marks. Runs as the caller,
-- so the policies above apply: nobody adds to another account's record.
create or replace function public.add_provenance(
  p_project uuid, p_type text, p_target uuid,
  p_typed integer default 0, p_pasted integer default 0, p_ai integer default 0, p_polished integer default 0,
  p_marks jsonb default '[]'::jsonb
) returns public.text_provenance
language sql security invoker set search_path = public as $$
  insert into public.text_provenance as t (user_id, project_id, target_type, target_id, typed, pasted, ai_pasted, polished, marks)
  values (auth.uid(), p_project, p_type, p_target,
          greatest(coalesce(p_typed, 0), 0), greatest(coalesce(p_pasted, 0), 0),
          greatest(coalesce(p_ai, 0), 0), greatest(coalesce(p_polished, 0), 0),
          case when jsonb_typeof(p_marks) = 'array' then p_marks else '[]'::jsonb end)
  on conflict (target_type, target_id) do update set
    typed = t.typed + excluded.typed,
    pasted = t.pasted + excluded.pasted,
    ai_pasted = t.ai_pasted + excluded.ai_pasted,
    polished = t.polished + excluded.polished,
    marks = t.marks || excluded.marks,
    updated_at = now()
  returning t.*;
$$;
grant execute on function public.add_provenance(uuid, text, uuid, integer, integer, integer, integer, jsonb) to authenticated;
