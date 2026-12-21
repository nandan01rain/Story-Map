# R6 fix check (not a stage verdict)

Date: 2026-12-20, about 21:00 IST. Commits read: `8dd497b`, `41077c7`.

- **Fix 1 (the audit's blanks): done.** `audits/R6_AUDIT.md` has no `@@` left. The audit, the planted-faults script, the timings script, the handoff section 71 and four tests the faults showed were missing are committed.
- **Figures now in the audit:** full run 1,156 passed, 0 failed; `r6_changes` 80, `r6_check` 85, `r6_screens` 38, `r6_chat` 19; planted faults "all 32 caught"; timings table filled (three sizes; the first step passes one second at all three, 6.9 s at the largest; `change_coverage` grows fastest).
- **Reading them against my own runs:** mine were 79, 84, 38 and 17 on the earlier commit. The differences (+1, +1, 0, +2) match the four tests added since, so they are plausible. I have **not** re-run the suites on `8dd497b`, the full total, or the 32 faults, so those stay Claude Code's figures.
- **Still not answered:** my note 1 asked which check does not run inside the planted-faults copy (84 in the full tree, 83 there). I did not find the answer in the audit.
- Nothing in these commits changes the migration, so my go for `20261220c_change_check.sql` stands.
