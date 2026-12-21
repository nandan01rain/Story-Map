-- Undo 20261222_summaries.sql. NOT a migration: run by hand, only if that one has to be backed out.
-- One transaction: it lands complete or changes nothing. Tested in supabase/tests/r8_memory.mjs.
--
-- It puts the two queues and the two claims back as they were, and takes the new functions away. The two new tables and
-- what is in them STAY (nothing the writer wrote is deleted): an older app does not look at them. So does the column
-- prompt_version, unused. It refuses if one model has read the same words twice with different instructions, or if the
-- meaning search has been counted: an older database has no place for either.

begin;

do $$
declare n int;
begin
  select count(*) into n from (select 1 from public.scene_reads group by project_id, branch_id, source_type, source_id, source_hash, model having count(*) > 1) x;
  if n > 0 then raise exception '% scenes were read twice by one model with different instructions. An older database can hold one of them. Nothing was changed.', n; end if;
  select count(*) into n from public.assistant_runs where job = 'search';
  if n > 0 then raise exception 'The run log has % lines about the meaning search, which an older database refuses. Nothing was changed.', n; end if;
end $$;

drop function if exists public.reading_queue(uuid, uuid, text, int, int);
drop function if exists public.claim_reading(uuid, uuid, text, uuid, text, text, int);
drop function if exists public.arc_sources(uuid, uuid, text, int, int);
drop function if exists public.claim_arc_pass(uuid, uuid, text, text, jsonb, int, int);
drop function if exists public.usage_since(timestamptz);
drop function if exists public.changes_by_model(uuid, uuid, text);
drop function if exists public.made_by_model(uuid, uuid);
drop function if exists public.save_summaries(jsonb);
drop function if exists public.summary_tree(uuid, int);
drop function if exists public.summary_nodes(uuid);

drop index if exists public.scene_reads_once;
create unique index if not exists scene_reads_key on public.scene_reads (project_id, branch_id, source_type, source_id, source_hash, model) nulls not distinct;
alter table public.assistant_runs drop constraint if exists assistant_runs_job_check;
alter table public.assistant_runs add constraint assistant_runs_job_check check (job in ('reading', 'questions', 'test'));

do $$
begin
  execute replace(pg_get_functiondef('public.record_reading(jsonb)'::regprocedure), ' and prompt_version = coalesce((p ->> ''prompt_version'')::int, 1)', '');
end $$;

create or replace function public.reading_queue(p_project_id uuid, p_branch_id uuid, p_model text, p_offset int default 0)
returns table (source_type text, source_id uuid, title text, chars int, source_hash text, place int, seq numeric, other_live int, why_not text,
               state text, attempts int, error text, found int, kept int, discarded int)
language sql stable set search_path = public as $$
  select s.source_type, s.source_id, s.title, length(s.body), s.source_hash, s.place, s.seq, s.other_live, s.why_not,
         case when s.why_not is not null then 'not_read'
              when r.status in ('read', 'failed') then r.status
              when r.status = 'reading' and r.started_at > now() - interval '5 minutes' then 'reading'
              when exists (select 1 from scene_reads o where o.project_id = p_project_id and o.branch_id is not distinct from p_branch_id
                             and o.source_type = s.source_type and o.source_id = s.source_id and o.model = p_model
                             and o.status = 'read' and o.source_hash <> s.source_hash) then 'changed'
              else 'unread' end,
         coalesce(r.attempts, 0), r.error, coalesce(r.found, 0), coalesce(r.kept, 0), coalesce(r.discarded, 0)
    from reading_sources(p_project_id) s
    left join scene_reads r on r.project_id = p_project_id and r.branch_id is not distinct from p_branch_id
     and r.source_type = s.source_type and r.source_id = s.source_id and r.source_hash = s.source_hash and r.model = p_model
   order by s.place, s.seq, s.source_id
   limit 1000 offset greatest(p_offset, 0)
$$;

create or replace function public.claim_reading(p_project_id uuid, p_branch_id uuid, p_source_type text, p_source_id uuid, p_hash text, p_model text)
returns boolean language plpgsql set search_path = public as $$
declare took int;
begin
  insert into scene_reads as r (project_id, branch_id, source_type, source_id, source_hash, model, status, attempts, started_at)
  values (p_project_id, p_branch_id, p_source_type, p_source_id, p_hash, p_model, 'reading', 1, now())
  on conflict (project_id, branch_id, source_type, source_id, source_hash, model) do update
     set status = 'reading', attempts = r.attempts + 1, started_at = now(), finished_at = null, error = null
   where r.status in ('failed', 'waiting') or (r.status = 'reading' and r.started_at <= now() - interval '5 minutes');
  get diagnostics took = row_count;
  return took = 1;
end $$;

create or replace function public.claim_arc_pass(p_project_id uuid, p_branch_id uuid, p_part text, p_model text, p_scenes jsonb, p_chars int)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  if p_branch_id is not null then raise exception 'Arcs are proposed in the main story, where every branch sees them. The scenes are the same in all of them.'; end if;
  update arc_passes set status = 'waiting', finished_at = now(), error = 'Cut off.'
   where project_id = p_project_id and branch_id is not distinct from p_branch_id and status = 'reading' and started_at <= now() - interval '5 minutes';
  insert into arc_passes (project_id, branch_id, part, model, scenes, chars) values (p_project_id, p_branch_id, p_part, p_model, p_scenes, p_chars)
  on conflict do nothing returning id into v_id;
  return v_id;
end $$;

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
     where p.project_id = p_project_id and (p.branch_id is null or p.branch_id = p_branch_id) and p.model = p_model and p.status in ('read', 'failed')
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

do $$
declare fn text;
begin
  foreach fn in array array['reading_queue(uuid, uuid, text, int)', 'claim_reading(uuid, uuid, text, uuid, text, text)', 'claim_arc_pass(uuid, uuid, text, text, jsonb, int)', 'arc_sources(uuid, uuid, text, int)'] loop
    execute format('revoke all on function public.%s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon', fn); end if;
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';
