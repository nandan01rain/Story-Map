VERDICT: PASS
RE-REVIEW: no

# R5 review: arcs, themes and symbols

Reviewer: Claude (chat). Date: 2026-12-20, about 18:00 IST. Audit read: `audits/R5_AUDIT.md`; commits `5426ff8`, `5d3cc40`, `2120d3e`, `852667a`.

## Go for the migration
**Go: the writer may paste `supabase/migrations/20261220b_arcs.sql`**, then run `supabase/checks/20261220b_after.sql` (five rows, read only) and send the rows to the reviewer, then deploy the function again (same command as for R3: `npx.cmd supabase functions deploy assistant`). Reasons, from reading the file in full: it creates five new tables and eighteen functions and changes no existing table or row; it stops before anything if R4's migration is missing; each table has row-level security with own rows only; insert is checked against a project the account owns; **there is no delete grant on any of the five tables**, so nothing can be deleted through the API; anonymous access is revoked; no function is `security definer`, so every one runs as the caller; one trigger refuses any rewrite of what the writer said on a day. The reverse script is one transaction and refuses, changing nothing, while the writer's own kept arcs, lines, links or notes are in there.

## What I checked
- Read the audit against the repo: the commit list matches; the departures from the brief (story time read from the story, not copied onto a line; `arc_links` without confirmed/model/status; "retired" shown as "Set aside"; `arc_passes` and `merged_into` added; a scene counts for a pass only once something in it is confirmed) are each stated with a reason. I accept them.
- Re-ran from a clean `git archive` copy with `@electric-sql/pglite` 0.2.17: `r5_arcs.mjs` **88 passed, 0 failed**; `r5_pass.mjs` **44 passed, 0 failed**; `r5_screens.mjs` **44 passed, 0 failed**. These match the audit.
- Privacy: read the arc pass. The gate runs on everything the request carries (scene text, titles, what was confirmed, the arc names and lines sent with them) before any model call; the go-ahead is checked on the server per project, model, part and number of scenes. No `console.log` in the new function files.
- No real saga names or real scene text appear in the R5 changes (searched the added lines for the names in the project's own documents).

## Not verified by me (UNVERIFIED)
- `r5-planted-faults.mjs`: I saw the three unchanged suites pass and the first two of 23 faults caught; the run is longer than one call allows, so faults 3 to 23 are Claude Code's figure.
- The full `run-all-tests.mjs` total (912), deno check and tsc.
- Any real model. The stand-in finds what was planted because it is built to; the audit says so itself and I agree it proves plumbing and checks only.
- The live database, the phone screens on a device, the timings (in-memory Postgres).

## Notes for later stages (not blockers)
1. **R5 does nothing on your real project until scenes are read and confirmed** (R3's full run). A scene with nothing confirmed is left out of the arc pass. So the arc proposal on real text needs the R3 full run first. Until then, R6 can only be proven on the made-up corpus.
2. **R6's coverage report must say how many arcs exist, how many are confirmed, and which books have had an arc pass.** An arc nobody confirmed is not used by a check (labelled hint only); an arc the pass missed is not there at all. A later setup that is only recognisable after the fact can be missed (audit section 6); R6 must not read an empty answer as "nothing breaks".
3. **Timings at 10x.** Seven lookups pass one second; the arc plan (`arc_sources`) takes about 4.7 seconds. No limit is set and these are in-memory numbers, so I would not fix them now. They belong with R9's scale test, which must measure them on a real server.
4. **Choice of model for arcs** (the writer's decision in section 8): decide it after the R2 test set has scored the models, as the audit suggests. Do not pick on price alone; this is the step that most needs the strongest one.
5. **Folding one arc into another cannot be undone in the apps.** The rows are kept (`merged_into`), so no data is lost and it fits "retire, never delete"; the app asks first. Fine.

Review done from the repo and a scratch copy; scratch deleted afterwards.
