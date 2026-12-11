-- Stage A of the assistant build (handoff §65): the writer's own keys, and the run log.
-- Re-runnable: every statement checks before it creates.
--
-- assistant_keys -- one row per account and provider slot, holding ONLY a sealed key (AES-GCM,
--   sealed inside the Edge Function under a secret that never leaves the server). No client role
--   can read, write or even see a row: RLS is on with no policies, and every privilege is revoked
--   from anon and authenticated. Only the function, with the service role, touches it, and only
--   for the account a request was verified as. Removing a key overwrites it with nothing.
--
-- assistant_key_status() -- the one thing the apps may know: which slots are set, and since when.
--   Never the key, never the sealed text.
--
-- assistant_runs -- the run log, numbers only: which model, which job, how many requests, how
--   many waits on a 429, tokens, whether the answer fitted its shape, how passages were found, and
--   a scrubbed error. Never the question, the answer, or any of the writer's text. The account
--   reads and adds its own rows; nothing updates or deletes them.

create table if not exists public.assistant_keys (
  user_id uuid not null references auth.users (id) on delete cascade,
  slot text not null check (slot in ('gemini', 'groq', 'openrouter', 'mistral', 'anthropic', 'custom', 'voyage')),
  ciphertext text,
  iv text,
  set_at timestamptz,
  cleared_at timestamptz,
  primary key (user_id, slot),
  -- Sealed text and its nonce travel together, or neither is there.
  constraint assistant_keys_sealed_whole check ((ciphertext is null) = (iv is null))
);

alter table public.assistant_keys enable row level security;
-- No policies, on purpose: with RLS on and none defined, a client role sees and changes nothing.
revoke all on table public.assistant_keys from anon, authenticated;
grant all on table public.assistant_keys to service_role;

create or replace function public.assistant_key_status()
returns table (slot text, set_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select k.slot, k.set_at
    from public.assistant_keys k
   where k.user_id = auth.uid()
     and k.ciphertext is not null
   order by k.slot
$$;

revoke all on function public.assistant_key_status() from public, anon;
grant execute on function public.assistant_key_status() to authenticated;

create table if not exists public.assistant_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid,
  job text not null check (job in ('reading', 'questions', 'test')),
  route text not null,
  provider text not null,
  model text not null,
  started_at timestamptz not null default now(),
  ms integer not null default 0,
  requests integer not null default 0,
  rate_limited integer not null default 0,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  format text check (format in ('ok', 'retried_ok', 'failed')),
  retrieval text check (retrieval in ('meaning', 'words', 'none')),
  outcome text not null check (outcome in ('ok', 'error', 'rate_limited')),
  error text check (error is null or length(error) <= 300)
);

create index if not exists assistant_runs_user_day on public.assistant_runs (user_id, started_at desc);

alter table public.assistant_runs enable row level security;

drop policy if exists assistant_runs_read_own on public.assistant_runs;
create policy assistant_runs_read_own on public.assistant_runs
  for select to authenticated using (user_id = auth.uid());

drop policy if exists assistant_runs_add_own on public.assistant_runs;
create policy assistant_runs_add_own on public.assistant_runs
  for insert to authenticated with check (user_id = auth.uid());

-- Read and add only: the log is not rewritten.
revoke all on table public.assistant_runs from anon;
revoke update, delete, truncate on table public.assistant_runs from authenticated;
grant select, insert on table public.assistant_runs to authenticated;
