# R4 migration: after-check read by the reviewer (not a stage verdict)

Date: 2026-12-20, about 15:50 IST. The writer pasted `20261220_query_layer.sql` ("Success. No rows returned") and ran `supabase/checks/20261220_after.sql`. Five rows, all ok:

- the nine lookups are there: 9
- a scene can say when it happens (`treatments.story_time`): 1
- the index for searching by meaning: 1
- nobody signed out may call them: 0 (nothing callable by anonymous)
- `scene_reads` has its trial column (from R3): 1

This closes the two points left open in `R4_REVIEW.md` note 4: the live database has `scene_reads.trial` and has the meaning index. Not checked by me: the functions' answers on the writer's own record (nothing has been read into it yet).
