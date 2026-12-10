-- The decision record (2026-12-11, handoff §60). Safe to run twice. Paste into the Supabase SQL
-- editor once.
--
-- WHAT IT CHANGES
--   1. decisions -- one table for every decision the writer makes in the app, in the writer's
--      words: what it is about, the reason, the date, and what it refers to (a ruling, chapter,
--      scene sketch, character, document...) with the quoted text where there is some. Kinds:
--        ruling, ruling_wording, ruling_status, term_retired, term_withdrawn, marked_fine
--          -- written by the database itself (below), whatever app makes the change;
--        undecided, settled, correction
--          -- written by the writer: an open question, its settling, a correction to an entry;
--        flag_dismissed, flag_overridden
--          -- reserved for the cue checks and the questioner (Stages 5 and 6).
--   2. Triggers on rulings, retired_terms and sweep_dismissals log each change as it happens.
--      If the log cannot be written, the change fails with it: nothing is half-recorded.
--   3. A one-time copy of what is already there: every ruling, its earlier wording, its status if
--      no longer active, its terms, and every place already marked fine. Running this file again
--      copies nothing twice.
--
--   NOTHING IS DELETED OR REWRITTEN, by the database's own rule. There is no delete policy. An
--   entry's words can never be changed; the one change allowed is an open question becoming
--   settled, and only by a "settled" entry that names it. A mistake is answered by a correction
--   entry pointing at it; both stay.
--
-- WHEN TO PASTE: after 20261210b_rulings.sql.
--
-- RISK: low to medium. A new table is low. The triggers on the three rulings tables are the medium
-- part: a fault in them would stop rulings, terms or "fine" marks from saving -- loudly, with the
-- database's message, never silently. They are proven in supabase/tests/stage3_decisions.mjs.
-- Deleting a whole project still removes its decisions, as it does its rulings.

create table if not exists public.decisions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  project_id   uuid not null references public.projects (id) on delete cascade,
  kind         text not null check (kind in (
                 'ruling', 'ruling_wording', 'ruling_status', 'term_retired', 'term_withdrawn', 'marked_fine',
                 'undecided', 'settled', 'correction', 'flag_dismissed', 'flag_overridden')),
  -- What it is about, in the writer's words (a ruling's label; an open question itself).
  subject      text not null default '',
  -- Why, in the writer's words (a ruling's statement; the reason something is fine).
  reason       text not null default '',
  decided_on   date not null default current_date,
  -- What it refers to. Plain ids, no foreign keys: an entry outlives what it points at.
  source_kind  text,
  source_id    uuid,
  ruling_id    uuid,
  -- The writer's own text the decision concerns, quoted (a sweep snippet, for instance).
  quote        text not null default '',
  -- Anything else worth keeping: old and new wording, a status change, the term, the check.
  detail       jsonb not null default '{}'::jsonb,
  -- 'recorded' for everything except a question: 'open' until a 'settled' entry names it.
  status       text not null default 'recorded' check (status in ('recorded', 'open', 'settled')),
  -- A 'settled' entry names the question it settles; a 'correction' names the entry it corrects.
  refers_to    uuid,
  settled_by   uuid,
  settled_on   timestamptz,
  -- For entries the database writes: what made it, so the one-time copy never doubles up.
  origin       text,
  created_at   timestamptz not null default now()
);
create index if not exists decisions_project_idx on public.decisions (project_id, decided_on desc, created_at desc);
create index if not exists decisions_ruling_idx on public.decisions (ruling_id) where ruling_id is not null;
create index if not exists decisions_source_idx on public.decisions (source_id) where source_id is not null;
create index if not exists decisions_refers_idx on public.decisions (refers_to) where refers_to is not null;
create unique index if not exists decisions_origin_idx on public.decisions (origin) where origin is not null;

alter table public.decisions enable row level security;
drop policy if exists "own rows read" on public.decisions;
drop policy if exists "own rows add" on public.decisions;
drop policy if exists "own rows change" on public.decisions;
create policy "own rows read" on public.decisions for select using (auth.uid() = user_id);
create policy "own rows add" on public.decisions for insert with check (auth.uid() = user_id);
-- Change is allowed by policy only so a question can be settled; the guard below refuses the rest.
create policy "own rows change" on public.decisions for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- New entries: a question starts open, everything else is recorded. A settling entry must name
-- one of the writer's open questions (checked after insert, below).
create or replace function public.decisions_before_insert()
returns trigger
language plpgsql
as $fn$
begin
  new.status := case when new.kind = 'undecided' then 'open' else 'recorded' end;
  new.settled_by := null;
  new.settled_on := null;
  if new.kind in ('settled', 'correction') and new.refers_to is null then
    raise exception 'A % entry must name the entry it refers to.', new.kind;
  end if;
  return new;
end
$fn$;

drop trigger if exists decisions_before_insert on public.decisions;
create trigger decisions_before_insert
  before insert on public.decisions
  for each row execute function public.decisions_before_insert();

-- The record cannot be rewritten. The only change: an open question becoming settled, pointing at
-- the entry that settled it.
create or replace function public.decisions_guard()
returns trigger
language plpgsql
as $fn$
begin
  -- Writing back exactly what is there (a restore into the same project) changes nothing.
  if to_jsonb(new) = to_jsonb(old) then return new; end if;
  if old.kind = 'undecided' and old.status = 'open' and new.status = 'settled' and new.settled_by is not null
     and (to_jsonb(new) - array['status', 'settled_by', 'settled_on']) = (to_jsonb(old) - array['status', 'settled_by', 'settled_on']) then
    return new;
  end if;
  raise exception 'A decision is a record and is not changed. Add a correction that points at it instead.';
end
$fn$;

drop trigger if exists decisions_guard on public.decisions;
create trigger decisions_guard
  before update on public.decisions
  for each row execute function public.decisions_guard();

-- Settling: the question it names is marked settled, by this entry. Settling something that is not
-- one of the writer's open questions fails, and so does the settling entry with it.
create or replace function public.decisions_settle()
returns trigger
language plpgsql
as $fn$
declare n int;
begin
  if new.kind <> 'settled' then return new; end if;
  update public.decisions
     set status = 'settled', settled_by = new.id, settled_on = now()
   where id = new.refers_to and user_id = new.user_id and kind = 'undecided' and status = 'open';
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'Only an open question can be settled, and this one is not open.';
  end if;
  return new;
end
$fn$;

drop trigger if exists decisions_settle on public.decisions;
create trigger decisions_settle
  after insert on public.decisions
  for each row execute function public.decisions_settle();

-- ---------------------------------------------------------------- logging, by the database itself

create or replace function public.decisions_log_ruling()
returns trigger
language plpgsql
as $fn$
begin
  if tg_op = 'INSERT' then
    insert into public.decisions (user_id, project_id, kind, subject, reason, decided_on, source_kind, source_id, ruling_id, detail, origin)
    values (new.user_id, new.project_id, 'ruling', new.label, new.statement, new.ruled_on, 'ruling', new.id, new.id,
            jsonb_build_object('replaces_text', new.replaces_text, 'replaces_refs', new.replaces_refs,
                               'applies_from', new.applies_from, 'applies_chapter_id', new.applies_chapter_id),
            'ruling:' || new.id)
    -- Already recorded (a restore brings the record back before the rulings): keep that one.
    on conflict do nothing;
    return new;
  end if;
  if new.label is distinct from old.label or new.statement is distinct from old.statement
     or new.replaces_text is distinct from old.replaces_text then
    insert into public.decisions (user_id, project_id, kind, subject, reason, source_kind, source_id, ruling_id, detail)
    values (new.user_id, new.project_id, 'ruling_wording', new.label, new.statement, 'ruling', new.id, new.id,
            jsonb_build_object('from', jsonb_build_object('label', old.label, 'statement', old.statement, 'replaces_text', old.replaces_text),
                               'to', jsonb_build_object('label', new.label, 'statement', new.statement, 'replaces_text', new.replaces_text)));
  end if;
  if new.status is distinct from old.status then
    insert into public.decisions (user_id, project_id, kind, subject, source_kind, source_id, ruling_id, detail)
    values (new.user_id, new.project_id, 'ruling_status', new.label, 'ruling', new.id, new.id,
            jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  return new;
end
$fn$;

drop trigger if exists decisions_log_ruling on public.rulings;
create trigger decisions_log_ruling
  after insert or update on public.rulings
  for each row execute function public.decisions_log_ruling();

create or replace function public.decisions_log_term()
returns trigger
language plpgsql
as $fn$
begin
  if tg_op = 'INSERT' then
    insert into public.decisions (user_id, project_id, kind, subject, reason, source_kind, source_id, ruling_id, detail, origin)
    values (new.user_id, new.project_id, 'term_retired', new.term, new.note, 'ruling', new.ruling_id, new.ruling_id,
            jsonb_build_object('term_id', new.id, 'term', new.term), 'term:' || new.id)
    on conflict do nothing;
  elsif new.status = 'withdrawn' and old.status is distinct from 'withdrawn' then
    insert into public.decisions (user_id, project_id, kind, subject, source_kind, source_id, ruling_id, detail, origin)
    values (new.user_id, new.project_id, 'term_withdrawn', new.term, 'ruling', new.ruling_id, new.ruling_id,
            jsonb_build_object('term_id', new.id, 'term', new.term), 'term_withdrawn:' || new.id)
    on conflict do nothing;
  end if;
  return new;
end
$fn$;

drop trigger if exists decisions_log_term on public.retired_terms;
create trigger decisions_log_term
  after insert or update on public.retired_terms
  for each row execute function public.decisions_log_term();

create or replace function public.decisions_log_fine()
returns trigger
language plpgsql
as $fn$
begin
  insert into public.decisions (user_id, project_id, kind, subject, reason, decided_on, source_kind, source_id, ruling_id, quote, detail, origin)
  values (new.user_id, new.project_id, 'marked_fine', new.term, new.reason, (new.dismissed_at at time zone 'utc')::date,
          new.source_kind, new.source_id, new.ruling_id, new.snippet,
          jsonb_build_object('hit_key', new.hit_key, 'term', new.term), 'fine:' || new.id)
  on conflict do nothing;
  return new;
end
$fn$;

drop trigger if exists decisions_log_fine on public.sweep_dismissals;
create trigger decisions_log_fine
  after insert on public.sweep_dismissals
  for each row execute function public.decisions_log_fine();

-- ---------------------------------------------------------------- the one-time copy
-- The ruling entry carries the wording as first made (the oldest in history); each later change is
-- its own ruling_wording entry, dated when it was replaced.

insert into public.decisions (user_id, project_id, kind, subject, reason, decided_on, source_kind, source_id, ruling_id, detail, origin, created_at)
select r.user_id, r.project_id, 'ruling', coalesce(r.history -> 0 ->> 'label', r.label), coalesce(r.history -> 0 ->> 'statement', r.statement), r.ruled_on, 'ruling', r.id, r.id,
       jsonb_build_object('replaces_text', coalesce(r.history -> 0 ->> 'replaces_text', r.replaces_text), 'replaces_refs', r.replaces_refs,
                          'applies_from', r.applies_from, 'applies_chapter_id', r.applies_chapter_id),
       'ruling:' || r.id, r.created_at
  from public.rulings r
on conflict (origin) where origin is not null do nothing;

-- Each earlier wording: the change from it to the next one (or to the present wording).
insert into public.decisions (user_id, project_id, kind, subject, reason, decided_on, source_kind, source_id, ruling_id, detail, origin, created_at)
select r.user_id, r.project_id, 'ruling_wording', nxt.label, nxt.statement, (h.e ->> 'replaced_at')::timestamptz::date, 'ruling', r.id, r.id,
       jsonb_build_object('from', jsonb_build_object('label', h.e ->> 'label', 'statement', h.e ->> 'statement', 'replaces_text', h.e ->> 'replaces_text'),
                          'to', jsonb_build_object('label', nxt.label, 'statement', nxt.statement, 'replaces_text', nxt.replaces_text)),
       'wording:' || r.id || ':' || h.i, (h.e ->> 'replaced_at')::timestamptz
  from public.rulings r
  cross join lateral jsonb_array_elements(r.history) with ordinality as h(e, i)
  cross join lateral (
    select coalesce(r.history -> (h.i::int) ->> 'label', r.label) as label,
           coalesce(r.history -> (h.i::int) ->> 'statement', r.statement) as statement,
           coalesce(r.history -> (h.i::int) ->> 'replaces_text', r.replaces_text) as replaces_text
  ) nxt
on conflict (origin) where origin is not null do nothing;

insert into public.decisions (user_id, project_id, kind, subject, decided_on, source_kind, source_id, ruling_id, detail, origin, created_at)
select r.user_id, r.project_id, 'ruling_status', r.label, r.updated_at::date, 'ruling', r.id, r.id,
       jsonb_build_object('from', 'active', 'to', r.status), 'status:' || r.id || ':' || r.status, r.updated_at
  from public.rulings r
 where r.status <> 'active'
on conflict (origin) where origin is not null do nothing;

insert into public.decisions (user_id, project_id, kind, subject, reason, source_kind, source_id, ruling_id, detail, origin, created_at, decided_on)
select t.user_id, t.project_id, 'term_retired', t.term, t.note, 'ruling', t.ruling_id, t.ruling_id,
       jsonb_build_object('term_id', t.id, 'term', t.term), 'term:' || t.id, t.created_at, t.created_at::date
  from public.retired_terms t
on conflict (origin) where origin is not null do nothing;

insert into public.decisions (user_id, project_id, kind, subject, source_kind, source_id, ruling_id, detail, origin, created_at, decided_on)
select t.user_id, t.project_id, 'term_withdrawn', t.term, 'ruling', t.ruling_id, t.ruling_id,
       jsonb_build_object('term_id', t.id, 'term', t.term), 'term_withdrawn:' || t.id, t.created_at, t.created_at::date
  from public.retired_terms t
 where t.status = 'withdrawn'
on conflict (origin) where origin is not null do nothing;

insert into public.decisions (user_id, project_id, kind, subject, reason, decided_on, source_kind, source_id, ruling_id, quote, detail, origin, created_at)
select d.user_id, d.project_id, 'marked_fine', d.term, d.reason, d.dismissed_at::date, d.source_kind, d.source_id, d.ruling_id, d.snippet,
       jsonb_build_object('hit_key', d.hit_key, 'term', d.term), 'fine:' || d.id, d.dismissed_at
  from public.sweep_dismissals d
on conflict (origin) where origin is not null do nothing;
