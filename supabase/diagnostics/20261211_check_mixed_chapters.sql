-- READ-ONLY CHECK (2026-12-11, handoff §61). Changes nothing: three SELECTs. Paste into the Supabase
-- SQL editor and run; each result appears as its own table. Send back what they show.
--
-- The question: are another project's chapters really IN Saga-01 in the database, or did the phone
-- only show them there?
--   * The phone could only SHOW them (a display fault, fixed in code). It never changes which project
--     a chapter belongs to.
--   * The web app could MOVE them: a save made just after opening Saga-01, before its own chapters
--     had loaded, wrote the previous project's chapters under Saga-01's id. Fixed in code; this check
--     says whether it ever happened.

-- 1. Every project, with how much it holds. A trial project that now holds no chapters, while
--    Saga-01 holds more than expected, points at the web move.
select p.name as project, p.id as project_id,
       (select count(*) from public.chapters c where c.project_id = p.id) as chapters,
       (select count(*) from public.scenes s where s.project_id = p.id) as chapter_scenes,
       (select count(*) from public.documents d where d.project_id = p.id) as documents,
       (select count(*) from public.sticky_notes n where n.project_id = p.id) as pages
  from public.projects p
 order by p.name;

-- 2. Saga-01's chapters, in reading order. `demo_title` is yes when the title is one of the demo
--    pack's ("The Southern Wing"), the old trial project.
select c.book, c.act, c."order", c.title, c.status,
       coalesce(array_length(regexp_split_to_array(nullif(trim(c.content), ''), '\s+'), 1), 0) as words,
       c.updated_at,
       case when lower(c.title) similar to '%(what the court remembers|the house that keeps its doors locked|far-away moods|the key|the eyes that follow|what the puja couldn''t fix|the man from america|midnight in the thekkini|locked in her own room|what evoor remembers|the diagnosis|what sridevi knew|two traditions, one plan|the night before|durgashtami|the swap|what ganga remembers)%'
            then 'yes' else '' end as demo_title,
       c.id
  from public.chapters c
  join public.projects p on p.id = c.project_id
 where p.name ilike 'saga%01%' or p.name ilike 'saga-01%' or p.name ilike 'saga 01%'
 order by c.book, c.act, c."order";

-- 3. Any chapter title that appears in more than one project: a chapter that was copied, rather
--    than moved, shows up here.
select lower(c.title) as title, string_agg(distinct p.name, ' · ') as projects, count(*) as copies
  from public.chapters c
  join public.projects p on p.id = c.project_id
 group by lower(c.title)
having count(distinct c.project_id) > 1
 order by 1;
