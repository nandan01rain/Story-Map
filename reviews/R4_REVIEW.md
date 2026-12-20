VERDICT: PASS
RE-REVIEW: no

# R4 review: query layer

Reviewer: Claude (chat). Date: 2026-12-20, about 15:10 IST. Audit read: `audits/R4_AUDIT.md`, commits `aad4c03`, `d3f0e52`, `3f8a1d3`.

## Go for the migration
**Go: the writer may paste `supabase/migrations/20261220_query_layer.sql`**, then run `supabase/checks/20261220_after.sql` and send its five rows to the reviewer. Reasons: it only adds columns (`story_time` on three tables, `supersedes_id` on two) and nine read-only functions; its first step stops it before any change if R3's migration or the rulings are missing; every statement after that can be run twice; the functions run as the caller, so row-level security still decides; public and anonymous access are revoked and only signed-in accounts may call them. The reverse script is one transaction, refuses if a branch row replaces a main row, and keeps `story_time`.

## What I checked
- Read the whole audit against the repo: the commit list and line counts match; the three departures from the brief (story time on sketches in both apps, a scene as a point in the story, `supersedes_id` now) are stated in section 5 and each has a reason. I accept all three.
- Read the migration and the reverse script in full for what they change. Nothing writes rows, drops a table or touches data.
- Read the app change (`d3f0e52`): when the column is missing the phone falls back to the old read and the field hides; the web button shows only when the column is there. A word instead of a number is refused.
- Re-ran from a clean `git archive` copy with `@electric-sql/pglite` 0.2.17: `r4_queries.mjs` at the **current and 2x sizes: every line PASS, no FAIL**. Planted faults: "unchanged: 55 passed, 0 failed" and the first three faults caught.

## Not verified by me (UNVERIFIED)
- The 10x size, and faults 4 to 15 of the planted-faults run. The sandbox killed my background runs, and the faults run alone takes about four minutes, over the limit for one call. Claude Code reports 79 passed and 15 of 15 caught; I have not reproduced those two figures.
- The full `run-all-tests.mjs` total (731) and the Deno and tsc checks.
- The phone field on a real device, and everything on the writer's own record.

## Notes for later stages (not blockers)
1. **R6 must page.** The API cuts any function's answer at 1,000 rows. A check that calls these without paging will silently miss scenes. The R6 audit has to show the paging and test it past 1,000 rows.
2. **R6's coverage report must count scenes whose time is carried or unknown** (`time_basis` is not `marked`). A scene told right after a flashback inherits the flashback's time (audit section 6); every story-time answer about such a scene is only as good as the previous scene's mark. Report the count, and name how many scenes the writer has marked.
3. **Timings.** Two lookups pass one second at 10x (one at 1,043 ms, twelve-word search at 1,236 ms), in an in-memory database. Flagged as the brief asks; the limit is the writer's to set. I would not set one until it is measured on the real server.
4. **After pasting:** the check file also settles two open points: whether `scene_reads.trial` exists, and whether the meaning index is in the live database. If either answer is no, tell the reviewer before R6.

Review done from the repo and a scratch copy; scratch deleted afterwards.
