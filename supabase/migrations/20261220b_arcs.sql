-- 20261220b_arcs.sql -- arcs, themes and symbols, and what the writer says things are for (impact build R5, handoff §70)
--
-- NOT APPLIED until the writer pastes it. Additive and safe to run twice. Needs 20261220_query_layer.sql, and stops
-- before changing anything if that is missing. To back it out: supabase/reverse/20261220b_arcs_reverse.sql.
--
-- What it does:
--   1. arcs          a character's arc, a thread, a theme, a symbol or a myth reference, in the writer's words.
--   2. arc_beats     one line of a scene or chapter doing something for an arc (setup, development, payoff, reversal,
--                    echo). Always with the scene's own words: the database refuses a line that is not in the scene.
--   3. arc_links     one arc to another (depends on, threatens, mirrors). Only ever made by the writer.
--   4. intent_notes  what the writer says a scene or an arc is for, word for word, dated. The words never change
--                    afterwards; a newer answer is a new row, and the older one is marked superseded.
--   5. arc_passes    which scene texts a model has been asked about, so nothing is sent or paid for twice. Numbers only.
--   6. Functions to list, confirm, edit, merge and set aside, and the one a change check asks: arcs_for_check.
--
-- Rules the database holds, whoever calls:
--   * What a model proposes arrives with confirmed = false. Only decide_arcs, the writer's own press, confirms.
--   * Nothing is deleted: there is no delete policy. Set aside = retired_at. A refused proposal is a set-aside row
--     too, which is how it is known not to be proposed again.
--   * arcs_for_check leaves out what is not confirmed unless asked for it, and then says so row by row.
--   * Every list is given 1,000 rows at a time with the true total on each row: the API cuts an answer there in silence.
--   * Story time is never copied here. It comes from story_order, with how it is known: marked, carried, or neither.

do $$
begin
  if to_regprocedure('public.record_edges(uuid, uuid, uuid)') is null then
    raise exception 'Run 20261220_query_layer.sql first. Nothing was changed.';
  end if;
end $$;

-- ---------------------------------------------------------------- the tables
create table if not exists public.arcs (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id    uuid not null references public.projects (id) on delete cascade,
  branch_id     uuid,                    -- null = the main story
  supersedes_id uuid,                    -- on a branch's row: the main row it replaces there (R7)
  kind          text not null check (kind in ('character_arc', 'thread', 'theme', 'symbol', 'myth_reference')),
  title         text not null check (btrim(title) <> ''),
  owner_id      uuid,                    -- a name in the record (graph_nodes) or one of the writer's Characters
  status        text not null default 'active' check (status in ('active', 'dormant', 'closed')),
  books         text[],                  -- the writer's own scope, as the screens name parts (B1, Backstory...); null = wherever its lines are
  confirmed     boolean not null default false,
  confirmed_at  timestamptz,
  retired_at    timestamptz,
  merged_into   uuid,
  source        text not null default 'manual' check (source in ('manual', 'proposed')),
  model         text,                    -- which model proposed it
  item_key      text not null,
  former_keys   text[] not null default '{}',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
comment on column public.arcs.former_keys is 'Names it has had before, so a later pass that uses an old one finds this arc and not a new one.';

create table if not exists public.arc_beats (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id    uuid not null references public.projects (id) on delete cascade,
  branch_id     uuid,
  supersedes_id uuid,
  arc_id        uuid not null references public.arcs (id) on delete cascade,
  role          text not null check (role in ('setup', 'development', 'payoff', 'reversal', 'echo')),
  source_type   text not null check (source_type in ('chapter', 'treatment')),
  source_id     uuid not null,
  source_hash   text not null,           -- the text it was found in
  quote         text not null check (btrim(quote) <> ''),
  quote_key     text not null,
  note          text not null default '',
  confirmed     boolean not null default false,
  confirmed_at  timestamptz,
  retired_at    timestamptz,
  source        text not null default 'manual' check (source in ('manual', 'proposed')),
  model         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.arc_links (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id    uuid not null references public.projects (id) on delete cascade,
  branch_id     uuid,
  supersedes_id uuid,
  from_arc      uuid not null references public.arcs (id) on delete cascade,
  to_arc        uuid not null references public.arcs (id) on delete cascade,
  kind          text not null check (kind in ('depends_on', 'threatens', 'mirrors')),
  note          text not null default '',
  retired_at    timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (from_arc <> to_arc)
);
comment on table public.arc_links is 'Made only by the writer (decide_arcs). No model ever proposes or writes one, so there is nothing to confirm.';

create table if not exists public.intent_notes (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id     uuid not null references public.projects (id) on delete cascade,
  branch_id      uuid,
  supersedes_id  uuid,
  about_type     text not null check (about_type in ('arc', 'chapter', 'treatment')),
  about_id       uuid not null,
  question       text not null default 'What is this for?',
  text           text not null default '',
  status         text not null default 'current' check (status in ('current', 'superseded', 'not_answered')),
  superseded_by  uuid,
  superseded_at  timestamptz,
  said_at        timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check ((status = 'not_answered') = (btrim(text) = ''))
);
comment on column public.intent_notes.status is
  'current | superseded | not_answered (it was asked and the writer chose not to say: it is not asked again).';

create table if not exists public.arc_passes (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id    uuid not null references public.projects (id) on delete cascade,
  branch_id     uuid,
  part          text not null,           -- B1, Backstory...
  model         text not null,           -- provider:model
  scenes        jsonb not null,          -- [{"type", "id", "hash"}]: the texts it was given
  status        text not null default 'reading' check (status in ('reading', 'waiting', 'read', 'failed')),
  chars         integer not null default 0,
  found         integer not null default 0,
  kept          integer not null default 0,
  discarded     integer not null default 0,
  reasons       jsonb not null default '{}'::jsonb,  -- why lines were thrown away, as counts; never their text
  input_tokens  integer not null default 0,
  output_tokens integer not null default 0,
  error         text check (error is null or length(error) <= 300),
  started_at    timestamptz not null default now(),
  finished_at   timestamptz
);

-- ---------------------------------------------------------------- the keys, kept by triggers
create or replace function public.arc_key() returns trigger
language plpgsql set search_path = public as $$
begin
  new.title := btrim(new.title);
  new.item_key := new.kind || ':' || lower(new.title);
  if tg_op = 'UPDATE' and old.item_key <> new.item_key then
    new.former_keys := array_remove(new.former_keys, old.item_key) || old.item_key;
  end if;
  new.former_keys := array_remove(new.former_keys, new.item_key);
  return new;
end $$;
drop trigger if exists arcs_key on public.arcs;
create trigger arcs_key before insert or update on public.arcs for each row execute function public.arc_key();

-- The same words are the same line, whatever the punctuation.
create or replace function public.arc_beat_key() returns trigger
language plpgsql set search_path = public as $$
begin
  new.quote_key := md5(btrim(lower(regexp_replace(new.quote, '[^[:alnum:]]+', ' ', 'g'))));
  return new;
end $$;
drop trigger if exists arc_beats_key on public.arc_beats;
create trigger arc_beats_key before insert or update on public.arc_beats for each row execute function public.arc_beat_key();

-- "Mirrors" has no direction: one row whichever way round it was said.
create or replace function public.arc_link_key() returns trigger
language plpgsql set search_path = public as $$
declare a uuid := new.from_arc;
begin
  if new.kind = 'mirrors' and new.from_arc > new.to_arc then new.from_arc := new.to_arc; new.to_arc := a; end if;
  return new;
end $$;
drop trigger if exists arc_links_key on public.arc_links;
create trigger arc_links_key before insert or update on public.arc_links for each row execute function public.arc_link_key();

-- The writer's words are kept as they said them.
create or replace function public.intent_note_stands() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.text is distinct from old.text or new.said_at is distinct from old.said_at or new.question is distinct from old.question then
    raise exception 'What you said on a day is kept as you said it. Save a new one instead.';
  end if;
  return new;
end $$;
drop trigger if exists intent_notes_stand on public.intent_notes;
create trigger intent_notes_stand before update on public.intent_notes for each row execute function public.intent_note_stands();

create unique index if not exists arcs_item_key on public.arcs (project_id, branch_id, item_key) nulls not distinct;
create unique index if not exists arc_beats_item_key on public.arc_beats (project_id, branch_id, arc_id, source_type, source_id, quote_key) nulls not distinct;
create unique index if not exists arc_links_item_key on public.arc_links (project_id, branch_id, kind, from_arc, to_arc) nulls not distinct;
-- One proposal pass at a time in a project: each part is told which arcs the one before it found.
create unique index if not exists arc_passes_one_at_a_time on public.arc_passes (project_id, branch_id) nulls not distinct where status = 'reading';
create index if not exists arc_beats_arc_idx on public.arc_beats (arc_id);
create index if not exists arc_beats_source_idx on public.arc_beats (project_id, source_type, source_id);
create index if not exists intent_notes_about_idx on public.intent_notes (project_id, about_type, about_id);
create index if not exists arc_passes_model_idx on public.arc_passes (project_id, branch_id, model);

-- ---------------------------------------------------------------- own rows only; nothing deleted
do $$
declare t text;
begin
  foreach t in array array['arcs', 'arc_beats', 'arc_links', 'intent_notes', 'arc_passes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "own rows read" on public.%I', t);
    execute format('create policy "own rows read" on public.%I for select to authenticated using (user_id = auth.uid())', t);
    execute format('drop policy if exists "own rows add" on public.%I', t);
    execute format('create policy "own rows add" on public.%I for insert to authenticated with check (user_id = auth.uid() and exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid()))', t);
    execute format('drop policy if exists "own rows change" on public.%I', t);
    execute format('create policy "own rows change" on public.%I for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
    execute format('grant select, insert, update on table public.%I to authenticated', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on table public.%I from anon', t); end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- as one branch sees it
-- Which part of the saga a chapter or sketch is in, as the Scenes screens group them. A sketch says so in its title.
create or replace function public.source_part(p_book int, p_title text) returns text
language sql immutable as $$
  select case when p_book is not null then 'B' || (p_book + 1)
              else coalesce(substring(p_title from '^(?:⟦synthetic-saga⟧ )?(Backstory|Prologue|B[0-9]+|Skip|After|Unplaced) · '), 'Unsorted') end
$$;

create or replace function public.branch_arcs(p_project_id uuid, p_branch_id uuid)
returns setof public.arcs
language sql stable set search_path = public as $$
  select a.* from arcs a
   where a.project_id = p_project_id
     and (a.branch_id is not distinct from p_branch_id
          or (a.branch_id is null and not exists (select 1 from arcs b where b.project_id = p_project_id and b.branch_id = p_branch_id and b.supersedes_id = a.id)))
$$;

-- The lines of every arc, or of one. A line under an arc the branch has replaced belongs to the replacement.
create or replace function public.branch_beats(p_project_id uuid, p_branch_id uuid, p_arc uuid default null)
returns table (id uuid, arc_id uuid, role text, source_type text, source_id uuid, quote text, note text, confirmed boolean, retired_at timestamptz, source text, model text, branch_id uuid)
language sql stable set search_path = public as $$
  with a as materialized (select x.id, x.branch_id, x.supersedes_id from branch_arcs(p_project_id, p_branch_id) x),
  stands as (select a.id as was, a.id from a union all select a.supersedes_id, a.id from a where a.supersedes_id is not null and a.branch_id = p_branch_id)
  select b.id, s.id, b.role, b.source_type, b.source_id, b.quote, b.note, b.confirmed, b.retired_at, b.source, b.model, b.branch_id
    from arc_beats b join stands s on s.was = b.arc_id
   where b.project_id = p_project_id and (p_arc is null or s.id = p_arc or s.was = p_arc)
     and (b.branch_id is not distinct from p_branch_id
          or (b.branch_id is null and not exists (select 1 from arc_beats o where o.project_id = p_project_id and o.branch_id = p_branch_id and o.supersedes_id = b.id)))
$$;

create or replace function public.branch_links(p_project_id uuid, p_branch_id uuid)
returns table (id uuid, from_arc uuid, to_arc uuid, kind text, note text, branch_id uuid)
language sql stable set search_path = public as $$
  with a as materialized (select x.id, x.branch_id, x.supersedes_id from branch_arcs(p_project_id, p_branch_id) x where x.retired_at is null),
  stands as materialized (select a.id as was, a.id from a union all select a.supersedes_id, a.id from a where a.supersedes_id is not null and a.branch_id = p_branch_id)
  select l.id, f.id, t.id, l.kind, l.note, l.branch_id
    from arc_links l join stands f on f.was = l.from_arc join stands t on t.was = l.to_arc
   where l.project_id = p_project_id and l.retired_at is null
     and (l.branch_id is not distinct from p_branch_id
          or (l.branch_id is null and not exists (select 1 from arc_links o where o.project_id = p_project_id and o.branch_id = p_branch_id and o.supersedes_id = l.id)))
$$;

-- What many ids stand for at once: record_entity's rule (folded into another, replaced in a branch, one of the
-- writer's Characters), and the Character's own name where nothing has been read about them yet.
create or replace function public.record_names(p_project_id uuid, p_branch_id uuid, p_ids uuid[])
returns table (asked uuid, id uuid, label text, node_type text, confirmed boolean)
language sql stable set search_path = public as $$
  with recursive chain (asked, id, depth) as (
    select x.x, g.id, 0 from unnest(p_ids) x join graph_nodes g on g.project_id = p_project_id and (g.id = x.x or g.cast_id = x.x)
    union
    select c.asked, g.id, c.depth + 1 from chain c join graph_nodes was on was.id = c.id
      join graph_nodes g on g.project_id = p_project_id and c.depth < 20
       and g.id = coalesce((was.properties ->> 'merged_into')::uuid, (select r.id from graph_nodes r where r.project_id = p_project_id and r.branch_id = p_branch_id and r.supersedes_id = was.id limit 1))
  ),
  n as materialized (select r.id, r.label, r.node_type, r.status, r.branch_id from record_nodes(p_project_id, p_branch_id) r),
  found as (
    select distinct on (c.asked) c.asked, n.id, n.label, n.node_type, n.status = 'confirmed' as confirmed
      from chain c join n on n.id = c.id order by c.asked, c.depth desc, (n.branch_id is not null) desc
  )
  select * from found
  union all
  select c.id, c.id, c.name, 'character', true from storyboard_cast c
   where c.project_id = p_project_id and c.id = any (p_ids) and not exists (select 1 from found f where f.asked = c.id)
$$;

-- ---------------------------------------------------------------- the two screens
-- One row per arc, the set-aside ones too. `waiting`: lines nobody has looked at. `gone`: kept, but the line is no
-- longer in its scene as it was.
create or replace function public.arcs_list(p_project_id uuid, p_branch_id uuid, p_offset int default 0)
returns table (id uuid, kind text, title text, owner_id uuid, owner_label text, status text, parts text[], own_parts boolean, confirmed boolean, retired_at timestamptz, merged_into uuid,
               source text, model text, kept int, waiting int, gone int, total int)
language sql stable set search_path = public as $$
  with a as materialized (select * from branch_arcs(p_project_id, p_branch_id)),
  texts as materialized (select r.source_type, r.source_id, r.body from reading_sources(p_project_id) r),
  o as materialized (select * from story_order(p_project_id)),
  b as (
    select b.arc_id, b.confirmed, coalesce(strpos(x.body, b.quote) > 0, false) as there, source_part(o.book, o.title) as part, o.source_id is not null as placed
      from branch_beats(p_project_id, p_branch_id) b
      left join texts x on x.source_type = b.source_type and x.source_id = b.source_id
      left join o on o.source_type = b.source_type and o.source_id = b.source_id
     where b.retired_at is null
  ),
  n as (
    select b.arc_id, count(*) filter (where b.confirmed) as kept, count(*) filter (where not b.confirmed) as waiting, count(*) filter (where b.confirmed and not b.there) as gone,
           array_agg(distinct b.part order by b.part) filter (where b.placed) as parts
      from b group by b.arc_id
  ),
  w as materialized (select * from record_names(p_project_id, p_branch_id, array(select distinct a.owner_id from a where a.owner_id is not null)))
  select a.id, a.kind, a.title, w.id, w.label, a.status, coalesce(a.books, n.parts, '{}'), a.books is not null, a.confirmed, a.retired_at, a.merged_into, a.source, a.model,
         coalesce(n.kept, 0)::int, coalesce(n.waiting, 0)::int, coalesce(n.gone, 0)::int, (count(*) over ())::int
    from a left join n on n.arc_id = a.id left join w on w.asked = a.owner_id
   order by a.created_at, a.id limit 1000 offset greatest(p_offset, 0)
$$;

-- One arc's lines in the order they happen. A line whose scene has gone, or whose words have changed, is still here
-- and says so.
create or replace function public.arc_timeline(p_project_id uuid, p_branch_id uuid, p_arc uuid, p_offset int default 0)
returns table (id uuid, role text, quote text, note text, confirmed boolean, retired_at timestamptz, source text, model text, source_type text, source_id uuid, title text, part text,
               reading_rank int, story_time numeric, time_basis text, flashback boolean, left_out text, quote_there boolean, total int)
language sql stable set search_path = public as $$
  with b as materialized (select * from branch_beats(p_project_id, p_branch_id, p_arc)),
  texts as materialized (select r.source_type, r.source_id, r.body from reading_sources(p_project_id) r where r.source_id in (select b.source_id from b))
  select b.id, b.role, b.quote, b.note, b.confirmed, b.retired_at, b.source, b.model, b.source_type, b.source_id, coalesce(o.title, ''), case when o.source_id is not null then source_part(o.book, o.title) end,
         o.reading_rank, o.story_time, coalesce(o.time_basis, 'not placed'), coalesce(o.flashback, false), case when o.source_id is null then 'gone from the project' else o.left_out end,
         coalesce(strpos(x.body, b.quote) > 0, false), (count(*) over ())::int
    from b left join story_order(p_project_id) o on o.source_type = b.source_type and o.source_id = b.source_id
    left join texts x on x.source_type = b.source_type and x.source_id = b.source_id
   order by o.story_time nulls last, o.place, o.reading_rank, strpos(x.body, b.quote), b.id limit 1000 offset greatest(p_offset, 0)
$$;

-- ---------------------------------------------------------------- what a change check asks
-- Confirmed arcs and their confirmed lines, a row for each line (and one for an arc with none). Nothing else, unless
-- p_include_unconfirmed, and then `confirmed` is false on those rows and they may only be shown as unconfirmed hints.
-- With p_entity: the arcs it owns (via = owner), those with a line that names it (named), and those linked to either
-- (linked). side is story_side's: -1 before the point asked about, 0 at it, 1 after it, null cannot be told.
create or replace function public.arcs_for_check(p_project_id uuid, p_branch_id uuid, p_entity uuid default null, p_time numeric default null, p_source uuid default null,
                                                 p_include_unconfirmed boolean default false, p_offset int default 0)
returns table (arc_id uuid, kind text, title text, status text, owner_id uuid, owner_label text, via text, arc_confirmed boolean, beat_id uuid, role text, quote text, note text,
               source_type text, source_id uuid, scene_title text, part text, reading_rank int, story_time numeric, time_basis text, flashback boolean, side int, left_out text,
               quote_there boolean, confirmed boolean, total int)
language sql stable set search_path = public as $$
  with a as materialized (select x.* from branch_arcs(p_project_id, p_branch_id) x where x.retired_at is null and (p_include_unconfirmed or x.confirmed)),
  b as materialized (select x.* from branch_beats(p_project_id, p_branch_id) x join a on a.id = x.arc_id where x.retired_at is null and (p_include_unconfirmed or x.confirmed)),
  w as materialized (select * from record_names(p_project_id, p_branch_id, array(select distinct a.owner_id from a where a.owner_id is not null) || p_entity)),
  me as materialized (
    select w.id, array(select retired_term_pattern(t.t) from (select w.label union select jsonb_array_elements_text(coalesce(g.properties -> 'aliases', '[]'::jsonb))) t(t) where btrim(coalesce(t.t, '')) <> '') as pats
      from w left join graph_nodes g on g.id = w.id where w.asked = p_entity
  ),
  direct as materialized (
    select a.id, 1 as ord from a join w on w.asked = a.owner_id join me on me.id = w.id
    union all
    select b.arc_id, 2 from b join me on b.quote ~* any (me.pats)
  ),
  hit as (
    select d.id, d.ord from direct d
    union all
    select case when l.from_arc = d.id then l.to_arc else l.from_arc end, 3 from direct d join branch_links(p_project_id, p_branch_id) l on d.id in (l.from_arc, l.to_arc)
    union all
    select a.id, 4 from a where p_entity is null
  ),
  pick as (select h.id, min(h.ord) as ord from hit h group by h.id),
  texts as materialized (select r.source_type, r.source_id, r.body from reading_sources(p_project_id) r)
  select a.id, a.kind, a.title, a.status, w.id, w.label, (array['owner', 'named', 'linked', 'all'])[p.ord], a.confirmed, b.id, b.role, b.quote, b.note,
         b.source_type, b.source_id, o.title, case when o.source_id is not null then source_part(o.book, o.title) end, o.reading_rank, o.story_time,
         case when b.id is not null then coalesce(o.time_basis, 'not placed') end, coalesce(o.flashback, false), o.side,
         case when b.id is not null and o.source_id is null then 'gone from the project' else o.left_out end,
         case when b.id is not null then coalesce(strpos(x.body, b.quote) > 0, false) end, a.confirmed and coalesce(b.confirmed, true), (count(*) over ())::int
    from pick p join a on a.id = p.id
    left join w on w.asked = a.owner_id
    left join b on b.arc_id = a.id
    left join story_side(p_project_id, p_time, p_source) o on o.source_type = b.source_type and o.source_id = b.source_id
    left join texts x on x.source_type = b.source_type and x.source_id = b.source_id
   order by p.ord, a.created_at, a.id, o.story_time nulls last, o.place, o.reading_rank, b.id limit 1000 offset greatest(p_offset, 0)
$$;

-- What a check could and could not stand on, as counts. `scenes` says how the story time of each is known: marked by
-- the writer, carried from the one told before it, or not known at all.
create or replace function public.arc_counts(p_project_id uuid, p_branch_id uuid)
returns jsonb language sql stable set search_path = public as $$
  with a as materialized (select * from branch_arcs(p_project_id, p_branch_id)),
  b as (select b.* from branch_beats(p_project_id, p_branch_id) b join a on a.id = b.arc_id where a.retired_at is null and b.retired_at is null),
  o as (select * from story_order(p_project_id) s where s.left_out is null)
  select jsonb_build_object(
    'arcs', (select jsonb_build_object('confirmed', count(*) filter (where a.confirmed and a.retired_at is null), 'unconfirmed', count(*) filter (where not a.confirmed and a.retired_at is null), 'set_aside', count(*) filter (where a.retired_at is not null)) from a),
    'beats', (select jsonb_build_object('confirmed', count(*) filter (where b.confirmed), 'unconfirmed', count(*) filter (where not b.confirmed)) from b),
    'scenes', (select jsonb_build_object('total', count(*), 'marked', count(*) filter (where o.time_basis = 'marked'), 'carried', count(*) filter (where o.time_basis = 'carried'),
                                         'unknown', count(*) filter (where o.time_basis = 'reading order'), 'flashbacks', count(*) filter (where o.flashback)) from o))
$$;

-- ---------------------------------------------------------------- the proposal pass
-- Every scene there is, and whether it can be asked about: only one with something the writer has confirmed in it.
-- state: due | changed | read | not_ready. tries counts failed passes over the text as it is now.
create or replace function public.arc_sources(p_project_id uuid, p_branch_id uuid, p_model text, p_offset int default 0)
returns table (source_type text, source_id uuid, title text, part text, chars int, source_hash text, state text, tries int, total int)
language sql stable set search_path = public as $$
  with ready as materialized (
    select e.source_type, e.source_id from record_edges(p_project_id, p_branch_id) e where e.status = 'confirmed' and e.source_id is not null
    union
    select n.source_type, n.source_id from record_nodes(p_project_id, p_branch_id) n where n.status = 'confirmed' and n.node_type = 'fact' and n.source_id is not null
  ),
  asked as materialized (
    select s.value ->> 'type' as source_type, (s.value ->> 'id')::uuid as source_id, s.value ->> 'hash' as source_hash, p.status
      from arc_passes p cross join lateral jsonb_array_elements(p.scenes) s
     where p.project_id = p_project_id and p.branch_id is not distinct from p_branch_id and p.model = p_model and p.status in ('read', 'failed')
  ),
  k as (select a.source_type, a.source_id, a.source_hash, bool_or(a.status = 'read') as done, count(*) filter (where a.status = 'failed') as tries from asked a group by 1, 2, 3),
  before as (select distinct a.source_type, a.source_id from asked a where a.status = 'read')
  select r.source_type, r.source_id, r.title, source_part(o.book, r.title), length(r.body), r.source_hash,
         case when y.source_id is null then 'not_ready' when k.done then 'read' when z.source_id is not null then 'changed' else 'due' end,
         coalesce(k.tries, 0)::int, (count(*) over ())::int
    from reading_sources(p_project_id) r
    join story_order(p_project_id) o on o.source_type = r.source_type and o.source_id = r.source_id
    left join ready y on y.source_type = r.source_type and y.source_id = r.source_id
    left join k on k.source_type = r.source_type and k.source_id = r.source_id and k.source_hash = r.source_hash
    left join before z on z.source_type = r.source_type and z.source_id = r.source_id
   where r.why_not is null
   order by o.place, o.reading_rank limit 1000 offset greatest(p_offset, 0)
$$;

-- The text of some scenes and what the writer has confirmed in each, in the order given, as one value.
create or replace function public.arc_scene_cards(p_project_id uuid, p_branch_id uuid, p_ids jsonb)
returns jsonb language sql stable set search_path = public as $$
  with want as (select (w.value ->> 'id')::uuid as id, w.value ->> 'type' as type, w.ordinality as n from jsonb_array_elements(p_ids) with ordinality w),
  names as materialized (select r.id, r.label, r.node_type from record_nodes(p_project_id, p_branch_id) r),
  e as materialized (select x.* from record_edges(p_project_id, p_branch_id) x where x.status = 'confirmed' and x.source_id in (select want.id from want)),
  facts as materialized (select r.* from record_nodes(p_project_id, p_branch_id) r where r.node_type = 'fact' and r.status = 'confirmed' and r.source_id in (select want.id from want))
  select coalesce(jsonb_agg(jsonb_build_object('type', r.source_type, 'id', r.source_id, 'title', r.title, 'text', r.body, 'hash', r.source_hash,
           'here', (select coalesce(jsonb_agg(distinct n.label), '[]'::jsonb) from e join names n on n.id = e.from_id where e.edge_type = 'PRESENT_AT' and e.source_type = r.source_type and e.source_id = r.source_id),
           'characters', (select coalesce(jsonb_agg(distinct jsonb_build_object('id', n.id, 'name', n.label)), '[]'::jsonb) from e join names n on n.id = e.from_id
                           where n.node_type = 'character' and e.edge_type in ('PRESENT_AT', 'INTERACTS_WITH') and e.source_type = r.source_type and e.source_id = r.source_id),
           'happens', (select coalesce(jsonb_agg(d.d), '[]'::jsonb) from (
                         select distinct coalesce(e.properties ->> 'description', '') as d from e where e.edge_type = 'INTERACTS_WITH' and e.source_type = r.source_type and e.source_id = r.source_id
                         union select coalesce(f.properties ->> 'description', f.label) from facts f where f.source_type = r.source_type and f.source_id = r.source_id) d where d.d <> ''))
         order by want.n), '[]'::jsonb)
    from want join reading_sources(p_project_id) r on r.source_id = want.id and r.source_type = want.type
$$;

-- Take some scenes to ask about. Null when another device is at it. A pass cut off over five minutes ago is let go.
create or replace function public.claim_arc_pass(p_project_id uuid, p_branch_id uuid, p_part text, p_model text, p_scenes jsonb, p_chars int)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  update arc_passes set status = 'waiting', finished_at = now(), error = 'Cut off.'
   where project_id = p_project_id and branch_id is not distinct from p_branch_id and status = 'reading' and started_at <= now() - interval '5 minutes';
  insert into arc_passes (project_id, branch_id, part, model, scenes, chars) values (p_project_id, p_branch_id, p_part, p_model, p_scenes, p_chars)
  on conflict do nothing returning id into v_id;
  return v_id;
end $$;

-- What one pass proposed, all of it or none. The caller (arcs.ts) has held every line to its scene; this holds it
-- again, against the text as it is at this moment. It adds, and confirms nothing:
--   * an arc under a name already known, or known before, is that arc; under one folded away, the arc it went into;
--   * an arc the writer set aside gets nothing, and the count of those is returned;
--   * a line already there is left as it is: kept, waiting, or refused.
create or replace function public.record_arcs(p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_project uuid := (p ->> 'project_id')::uuid; v_branch uuid := (p ->> 'branch_id')::uuid; v_pass uuid := (p ->> 'pass_id')::uuid;
  v_model text := p ->> 'model'; v_key text; v_arc arcs; x jsonb; b jsonb; n int; v_hops int;
  v_texts jsonb; v_new int := 0; v_beats int := 0; v_refused int := 0; v_same int := 0;
begin
  if not exists (select 1 from arc_passes where id = v_pass and project_id = v_project and status = 'reading') then return jsonb_build_object('stale', true); end if;
  select coalesce(jsonb_agg(jsonb_build_object('source_type', r.source_type, 'source_id', r.source_id, 'body', r.body, 'source_hash', r.source_hash)), '[]'::jsonb) into v_texts from reading_sources(v_project) r
   where exists (select 1 from jsonb_array_elements(p -> 'scenes') s where s ->> 'type' = r.source_type and (s ->> 'id')::uuid = r.source_id);
  -- A scene edited while the model was at it: nothing is written, and it is due again.
  if exists (select 1 from jsonb_array_elements(p -> 'scenes') s where not exists (select 1 from jsonb_to_recordset(v_texts) as t(source_type text, source_id uuid, body text, source_hash text) where t.source_type = s ->> 'type' and t.source_id = (s ->> 'id')::uuid and t.source_hash = s ->> 'hash')) then
    update arc_passes set status = 'waiting', finished_at = now(), error = 'A scene changed meanwhile.', input_tokens = (p ->> 'input_tokens')::int, output_tokens = (p ->> 'output_tokens')::int where id = v_pass;
    return jsonb_build_object('stale', true);
  end if;

  for x in select value from jsonb_array_elements(p -> 'arcs') loop
    v_arc := null;
    if x ->> 'arc_id' is not null then
      select * into v_arc from arcs a where a.id = (x ->> 'arc_id')::uuid and a.project_id = v_project and a.branch_id is not distinct from v_branch;
      if v_arc.id is null then continue; end if;
    else
      v_key := (x ->> 'kind') || ':' || lower(btrim(x ->> 'title'));
      select * into v_arc from arcs a where a.project_id = v_project and a.branch_id is not distinct from v_branch and (a.item_key = v_key or v_key = any (a.former_keys))
       order by (a.item_key = v_key) desc, (a.retired_at is null) desc limit 1;
    end if;
    v_hops := 0;
    while v_arc.merged_into is not null and v_hops < 20 loop
      select * into v_arc from arcs a where a.id = v_arc.merged_into and a.project_id = v_project;
      v_hops := v_hops + 1;
    end loop;
    if v_arc.retired_at is not null then v_refused := v_refused + 1; continue; end if;
    if v_arc.id is null then
      -- An arc with nothing to show for it is not one.
      if not exists (select 1 from jsonb_array_elements(x -> 'beats') y join jsonb_to_recordset(v_texts) as t(source_type text, source_id uuid, body text, source_hash text)
                       on t.source_type = y ->> 'source_type' and t.source_id = (y ->> 'source_id')::uuid where strpos(t.body, y ->> 'quote') > 0) then continue; end if;
      insert into arcs (project_id, branch_id, kind, title, owner_id, source, model, confirmed)
      values (v_project, v_branch, x ->> 'kind', x ->> 'title', (x ->> 'owner_id')::uuid, 'proposed', v_model, false) returning * into v_arc;
      v_new := v_new + 1;
    end if;
    for b in select value from jsonb_array_elements(x -> 'beats') loop
      insert into arc_beats (project_id, branch_id, arc_id, role, source_type, source_id, source_hash, quote, note, source, model, confirmed)
      select v_project, v_branch, v_arc.id, b ->> 'role', t.source_type, t.source_id, t.source_hash, b ->> 'quote', coalesce(b ->> 'note', ''), 'proposed', v_model, false
        from jsonb_to_recordset(v_texts) as t(source_type text, source_id uuid, body text, source_hash text) where t.source_type = b ->> 'source_type' and t.source_id = (b ->> 'source_id')::uuid and strpos(t.body, b ->> 'quote') > 0
      on conflict (project_id, branch_id, arc_id, source_type, source_id, quote_key) do nothing;
      get diagnostics n = row_count;
      v_beats := v_beats + n; v_same := v_same + 1 - n;
    end loop;
  end loop;

  -- A line proposed before, never looked at, whose words these scenes no longer have: set aside, not left waiting.
  update arc_beats o set retired_at = now(), updated_at = now() from jsonb_to_recordset(v_texts) as t(source_type text, source_id uuid, body text, source_hash text)
   where o.project_id = v_project and o.branch_id is not distinct from v_branch and o.source = 'proposed' and not o.confirmed and o.retired_at is null
     and o.source_type = t.source_type and o.source_id = t.source_id and strpos(t.body, o.quote) = 0;

  update arc_passes set status = 'read', finished_at = now(), error = null, found = (p ->> 'found')::int, kept = (p ->> 'kept')::int, discarded = (p ->> 'discarded')::int,
         reasons = coalesce(p -> 'reasons', '{}'::jsonb), input_tokens = (p ->> 'input_tokens')::int, output_tokens = (p ->> 'output_tokens')::int where id = v_pass;
  return jsonb_build_object('new_arcs', v_new, 'new_beats', v_beats, 'already_there', v_same, 'set_aside_before', v_refused);
end $$;

create or replace function public.arc_totals(p_project_id uuid, p_branch_id uuid)
returns table (model text, passes int, scenes int, chars bigint, input_tokens bigint, output_tokens bigint, found bigint, kept bigint, discarded bigint, reasons jsonb)
language sql stable set search_path = public as $$
  with mine as (select * from arc_passes r where r.project_id = p_project_id and r.branch_id is not distinct from p_branch_id and r.status = 'read')
  select m.model, count(*)::int, sum(jsonb_array_length(m.scenes))::int, sum(m.chars), sum(m.input_tokens), sum(m.output_tokens), sum(m.found), sum(m.kept), sum(m.discarded),
         (select coalesce(jsonb_object_agg(w.why, w.n), '{}'::jsonb)
            from (select e.key as why, sum(e.value::int) as n from mine x cross join lateral jsonb_each_text(x.reasons) e where x.model = m.model group by e.key) w)
    from mine m group by m.model order by m.model
$$;

-- ---------------------------------------------------------------- what the writer decides
-- A batch, all or none. Each item is one of:
--   {"table": "arc",  "id", "decision": "confirm" | "retire" | "restore" | "edit", "edit": {title, kind, owner_id, status, books}}
--   {"table": "beat", "id", "decision": the same,                                  "edit": {role, note}}
--   {"table": "arc",  "new": {kind, title, owner_id}}                 made by hand: confirmed as it is made
--   {"table": "beat", "new": {arc_id, role, source_type, source_id, quote, note}}
--   {"table": "link", "new": {from_arc, to_arc, kind, note}}   {"table": "link", "id", "decision": "retire"}
-- In a branch, a row of the main story is refused: changing one there comes with branches (R7).
create or replace function public.decide_arcs(p_project_id uuid, p_branch_id uuid, p_items jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  x jsonb; w jsonb; v_to text; v_id uuid; v_arc arcs; v_beat arc_beats; v_body text; v_hash text; v_other arcs; n int := 0; v_made uuid[] := '{}';
begin
  for x in select value from jsonb_array_elements(p_items) loop
    v_to := x ->> 'decision'; v_id := (x ->> 'id')::uuid;
    w := case when jsonb_typeof(x -> 'new') = 'object' then x -> 'new' end;
    if w is null and (v_id is null or v_to is null or v_to not in ('confirm', 'retire', 'restore', 'edit')) then raise exception 'Not a decision this understands.'; end if;

    if x ->> 'table' = 'arc' then
      if w is not null then
        select * into v_other from arcs a where a.project_id = p_project_id and a.branch_id is not distinct from p_branch_id and a.item_key = (w ->> 'kind') || ':' || lower(btrim(w ->> 'title'));
        if v_other.id is not null then raise exception '% is already on the list%.', v_other.title, case when v_other.merged_into is not null then ', folded into another' when v_other.retired_at is not null then ', set aside: bring it back instead' else '' end; end if;
        insert into arcs (project_id, branch_id, kind, title, owner_id, source, confirmed, confirmed_at)
        values (p_project_id, p_branch_id, w ->> 'kind', w ->> 'title', (w ->> 'owner_id')::uuid, 'manual', true, now()) returning id into v_id;
        v_made := v_made || v_id;
      else
        select * into v_arc from arcs a where a.id = v_id and a.project_id = p_project_id for update;
        if v_arc.id is null then raise exception 'That arc is not in this project.'; end if;
        if v_arc.branch_id is distinct from p_branch_id then raise exception 'That arc belongs to the main story. Changing it inside a branch comes with branches.'; end if;
        if v_to <> 'edit' and v_arc.merged_into is not null then raise exception '% was folded into another arc, where its lines are now.', v_arc.title; end if;
        w := coalesce(nullif(x -> 'edit', 'null'::jsonb), '{}'::jsonb);
        begin
          update arcs set
            title = coalesce(nullif(btrim(w ->> 'title'), ''), title), kind = coalesce(w ->> 'kind', kind), status = coalesce(w ->> 'status', status),
            owner_id = case when w ? 'owner_id' then (w ->> 'owner_id')::uuid else owner_id end,
            books = case when not w ? 'books' then books when jsonb_typeof(w -> 'books') = 'array' and jsonb_array_length(w -> 'books') > 0 then array(select jsonb_array_elements_text(w -> 'books')) end,
            confirmed = confirmed or v_to = 'confirm', confirmed_at = case when v_to = 'confirm' then coalesce(confirmed_at, now()) else confirmed_at end,
            retired_at = case v_to when 'retire' then coalesce(retired_at, now()) when 'edit' then retired_at end, updated_at = now()
          where id = v_id;
        exception when unique_violation then raise exception 'Another arc already has that name. Merge the two instead.'; end;
      end if;

    elsif x ->> 'table' = 'beat' then
      if w is not null then
        select * into v_arc from arcs a where a.id = (w ->> 'arc_id')::uuid and a.project_id = p_project_id;
        if v_arc.id is null then raise exception 'That arc is not in this project.'; end if;
        if v_arc.branch_id is distinct from p_branch_id then raise exception 'That arc belongs to the main story. Changing it inside a branch comes with branches.'; end if;
        select r.body, r.source_hash into v_body, v_hash from reading_sources(p_project_id, (w ->> 'source_id')::uuid) r where r.source_type = w ->> 'source_type';
        if v_body is null or btrim(coalesce(w ->> 'quote', '')) = '' or strpos(v_body, w ->> 'quote') = 0 then raise exception 'Those words are not in that scene. Choose the line as it stands there.'; end if;
        insert into arc_beats as o (project_id, branch_id, arc_id, role, source_type, source_id, source_hash, quote, note, source, confirmed, confirmed_at)
        values (p_project_id, p_branch_id, v_arc.id, w ->> 'role', w ->> 'source_type', (w ->> 'source_id')::uuid, v_hash, w ->> 'quote', coalesce(w ->> 'note', ''), 'manual', true, now())
        on conflict (project_id, branch_id, arc_id, source_type, source_id, quote_key) do update
          set role = excluded.role, note = case when excluded.note <> '' then excluded.note else o.note end, confirmed = true, confirmed_at = coalesce(o.confirmed_at, now()), retired_at = null, updated_at = now()
        returning o.id into v_id;
        v_made := v_made || v_id;
      else
        select * into v_beat from arc_beats b where b.id = v_id and b.project_id = p_project_id for update;
        if v_beat.id is null then raise exception 'That line is not in this project.'; end if;
        if v_beat.branch_id is distinct from p_branch_id then raise exception 'That line belongs to the main story. Changing it inside a branch comes with branches.'; end if;
        w := coalesce(nullif(x -> 'edit', 'null'::jsonb), '{}'::jsonb);
        update arc_beats set role = coalesce(w ->> 'role', role), note = coalesce(w ->> 'note', note),
               confirmed = confirmed or v_to = 'confirm', confirmed_at = case when v_to = 'confirm' then coalesce(confirmed_at, now()) else confirmed_at end,
               retired_at = case v_to when 'retire' then coalesce(retired_at, now()) when 'edit' then retired_at end, updated_at = now()
         where id = v_id;
      end if;

    elsif x ->> 'table' = 'link' then
      if w is not null then
        if (select count(*) from arcs a where a.project_id = p_project_id and a.branch_id is not distinct from p_branch_id and a.retired_at is null and a.confirmed and a.id in ((w ->> 'from_arc')::uuid, (w ->> 'to_arc')::uuid)) <> 2 then
          raise exception 'A link joins two arcs you have kept.';
        end if;
        select case when w ->> 'kind' = 'mirrors' then least((w ->> 'from_arc')::uuid, (w ->> 'to_arc')::uuid) else (w ->> 'from_arc')::uuid end into v_id;
        insert into arc_links as l (project_id, branch_id, from_arc, to_arc, kind, note)
        values (p_project_id, p_branch_id, v_id, case when v_id = (w ->> 'from_arc')::uuid then (w ->> 'to_arc')::uuid else (w ->> 'from_arc')::uuid end, w ->> 'kind', coalesce(w ->> 'note', ''))
        on conflict (project_id, branch_id, kind, from_arc, to_arc) do update set retired_at = null, note = case when excluded.note <> '' then excluded.note else l.note end, updated_at = now()
        returning l.id into v_id;
        v_made := v_made || v_id;
      else
        update arc_links set retired_at = case when v_to = 'restore' then null else coalesce(retired_at, now()) end, updated_at = now()
         where id = v_id and project_id = p_project_id and branch_id is not distinct from p_branch_id;
        if not found then raise exception 'That link is not in this project.'; end if;
      end if;
    else raise exception 'Not a decision this understands.';
    end if;
    n := n + 1;
  end loop;
  return jsonb_build_object('done', n, 'made', to_jsonb(v_made));
end $$;

-- "The same as...": one arc folds into another. Its lines, links and notes move across; it stays, set aside, saying
-- where it went; and its name is remembered, so a later pass that uses it finds the other. What is confirmed stays
-- confirmed and what is waiting stays waiting.
create or replace function public.merge_arcs(p_project_id uuid, p_branch_id uuid, p_from uuid, p_into uuid)
returns uuid language plpgsql set search_path = public as $$
declare f arcs; t arcs;
begin
  select * into f from arcs a where a.id = p_from and a.project_id = p_project_id and a.branch_id is not distinct from p_branch_id for update;
  select * into t from arcs a where a.id = p_into and a.project_id = p_project_id and a.branch_id is not distinct from p_branch_id for update;
  if f.id is null or t.id is null or f.id = t.id or t.retired_at is not null or f.merged_into is not null then raise exception 'Choose two different arcs that are both in use here.'; end if;
  -- The same line on both: the one kept wins, and the other stays behind, set aside.
  update arc_beats k set confirmed = k.confirmed or d.confirmed, confirmed_at = coalesce(k.confirmed_at, d.confirmed_at), updated_at = now(),
         retired_at = case when d.confirmed and d.retired_at is null then null else k.retired_at end
    from arc_beats d where d.arc_id = f.id and k.arc_id = t.id and k.project_id = p_project_id and d.source_type = k.source_type and d.source_id = k.source_id and d.quote_key = k.quote_key;
  update arc_beats d set arc_id = t.id, updated_at = now() where d.arc_id = f.id and d.project_id = p_project_id
     and not exists (select 1 from arc_beats k where k.arc_id = t.id and k.branch_id is not distinct from d.branch_id and k.source_type = d.source_type and k.source_id = d.source_id and k.quote_key = d.quote_key);
  update arc_beats set retired_at = coalesce(retired_at, now()), updated_at = now() where arc_id = f.id and project_id = p_project_id;
  -- Links: set aside the old, and make each again from the other arc where that says something new.
  insert into arc_links (project_id, branch_id, from_arc, to_arc, kind, note)
  select p_project_id, p_branch_id, case when z.kind = 'mirrors' then least(z.a, z.b) else z.a end, case when z.kind = 'mirrors' then greatest(z.a, z.b) else z.b end, z.kind, z.note
    from (select case when l.from_arc = f.id then t.id else l.from_arc end as a, case when l.to_arc = f.id then t.id else l.to_arc end as b, l.kind, l.note
            from arc_links l where l.project_id = p_project_id and l.branch_id is not distinct from p_branch_id and l.retired_at is null and f.id in (l.from_arc, l.to_arc)) z
   where z.a <> z.b
  on conflict (project_id, branch_id, kind, from_arc, to_arc) do update set retired_at = null, updated_at = now();
  update arc_links set retired_at = now(), updated_at = now() where project_id = p_project_id and retired_at is null and f.id in (from_arc, to_arc);
  update intent_notes set about_id = t.id, updated_at = now() where project_id = p_project_id and about_type = 'arc' and about_id = f.id and branch_id is not distinct from p_branch_id;
  update arcs set former_keys = array(select distinct k from unnest(t.former_keys || f.former_keys || f.item_key) k), owner_id = coalesce(t.owner_id, f.owner_id),
         confirmed = t.confirmed or f.confirmed, confirmed_at = coalesce(t.confirmed_at, f.confirmed_at), updated_at = now() where id = t.id;
  update arcs set retired_at = coalesce(retired_at, now()), merged_into = t.id, updated_at = now() where id = f.id;
  return t.id;
end $$;

-- ---------------------------------------------------------------- what it is for
create or replace function public.intent_for(p_project_id uuid, p_branch_id uuid, p_about_type text, p_about_id uuid)
returns table (id uuid, question text, text text, status text, said_at timestamptz, superseded_at timestamptz)
language sql stable set search_path = public as $$
  select n.id, n.question, n.text, n.status, n.said_at, n.superseded_at from intent_notes n
   where n.project_id = p_project_id and n.about_type = p_about_type and n.about_id = p_about_id
     and (n.branch_id is not distinct from p_branch_id
          or (n.branch_id is null and not exists (select 1 from intent_notes b where b.project_id = p_project_id and b.branch_id = p_branch_id and b.supersedes_id = n.id)))
   order by (n.status = 'current') desc, n.said_at desc, n.id
$$;

-- Save what the writer says, as they say it. If something they said before still stands, nothing is saved until they
-- say which is current: p_keep = 'new', 'old' or 'both'. Blank words mean "asked, and not answered".
-- Gives back {"saved": id}, {"same": id} or {"ask": [what stands now]}.
create or replace function public.save_intent(p_project_id uuid, p_branch_id uuid, p_about_type text, p_about_id uuid, p_text text, p_keep text default null, p_question text default null)
returns jsonb language plpgsql set search_path = public as $$
declare v_now jsonb; v_id uuid; v_old uuid; v_question text := coalesce(nullif(btrim(p_question), ''), 'What is this for?');
begin
  if not (case p_about_type when 'arc' then exists (select 1 from arcs where id = p_about_id and project_id = p_project_id)
       when 'chapter' then exists (select 1 from chapters where id = p_about_id and project_id = p_project_id)
       when 'treatment' then exists (select 1 from treatments where id = p_about_id and project_id = p_project_id) else false end) then
    raise exception 'That is not in this project.';
  end if;
  if p_keep is not null and p_keep not in ('new', 'old', 'both') then raise exception 'Say which is current: new, old or both.'; end if;
  if btrim(coalesce(p_text, '')) = '' then
    select i.id into v_id from intent_for(p_project_id, p_branch_id, p_about_type, p_about_id) i where lower(i.question) = lower(v_question) limit 1;
    if v_id is not null then return jsonb_build_object('same', v_id); end if;
    insert into intent_notes (project_id, branch_id, about_type, about_id, question, text, status) values (p_project_id, p_branch_id, p_about_type, p_about_id, v_question, '', 'not_answered') returning id into v_id;
    return jsonb_build_object('saved', v_id);
  end if;
  select i.id into v_id from intent_for(p_project_id, p_branch_id, p_about_type, p_about_id) i
   where i.status = 'current' and lower(regexp_replace(btrim(i.text), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(p_text), '\s+', ' ', 'g')) limit 1;
  if v_id is not null then return jsonb_build_object('same', v_id); end if;
  select jsonb_agg(jsonb_build_object('id', i.id, 'text', i.text, 'said_at', i.said_at) order by i.said_at desc), (array_agg(i.id order by i.said_at desc))[1] into v_now, v_old
    from intent_for(p_project_id, p_branch_id, p_about_type, p_about_id) i where i.status = 'current';
  if v_now is not null and p_keep is null then return jsonb_build_object('ask', v_now); end if;
  insert into intent_notes (project_id, branch_id, about_type, about_id, question, text, status, superseded_by, superseded_at)
  values (p_project_id, p_branch_id, p_about_type, p_about_id, v_question, p_text, case when p_keep = 'old' and v_now is not null then 'superseded' else 'current' end,
          case when p_keep = 'old' then v_old end, case when p_keep = 'old' and v_now is not null then now() end)
  returning id into v_id;
  if p_keep = 'new' then
    update intent_notes set status = 'superseded', superseded_by = v_id, superseded_at = now(), updated_at = now()
     where project_id = p_project_id and branch_id is not distinct from p_branch_id and about_type = p_about_type and about_id = p_about_id and status = 'current' and id <> v_id;
  end if;
  return jsonb_build_object('saved', v_id);
end $$;

-- ---------------------------------------------------------------- signed-in accounts only, as themselves
do $$
declare fn text;
begin
  foreach fn in array array['source_part(int, text)', 'branch_arcs(uuid, uuid)', 'branch_beats(uuid, uuid, uuid)', 'branch_links(uuid, uuid)', 'record_names(uuid, uuid, uuid[])', 'arcs_list(uuid, uuid, int)',
                            'arc_timeline(uuid, uuid, uuid, int)', 'arcs_for_check(uuid, uuid, uuid, numeric, uuid, boolean, int)', 'arc_counts(uuid, uuid)', 'arc_sources(uuid, uuid, text, int)',
                            'arc_scene_cards(uuid, uuid, jsonb)', 'claim_arc_pass(uuid, uuid, text, text, jsonb, int)', 'record_arcs(jsonb)', 'arc_totals(uuid, uuid)', 'decide_arcs(uuid, uuid, jsonb)',
                            'merge_arcs(uuid, uuid, uuid, uuid)', 'intent_for(uuid, uuid, text, uuid)', 'save_intent(uuid, uuid, text, uuid, text, text, text)'] loop
    execute format('revoke all on function public.%s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon', fn); end if;
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end $$;

-- The API learns the new tables and functions at once.
notify pgrst, 'reload schema';
