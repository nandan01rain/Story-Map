VERDICT: PASS WITH FIXES
RE-REVIEW: no

# R6 review: the change check

Reviewer: Claude (chat). Date: 2026-12-20, about 20:30 IST. Audit read: `audits/R6_AUDIT.md` (as it stood at 20:05 IST, file untracked); commits `95dd43e`, `ab519a3`, `c8fafc9`, `9884ed8`, `45a2ee2`.

## Go for the migration
**Go: the writer may paste `supabase/migrations/20261220c_change_check.sql`**, then run `supabase/checks/20261220c_after.sql` (six rows, read only) and send the rows to the reviewer, then redeploy the function (`npx.cmd supabase functions deploy assistant`). From reading the file in full: three new tables (`changes`, `impact_runs`, `impact_hits`) and eighteen functions; no existing table or row is changed; it stops before anything if R5's or the decision record's migration is missing; row-level security, own rows only; insert is checked against a project the account owns; **no delete policy and no delete grant**; anonymous access revoked; no `security definer` anywhere, so everything runs as the caller. Three guards in the database itself: a change cannot be rewritten once made (a new one is written instead); what a flag says cannot be edited, only closed with a non-empty reason; every close, reopen and "I am doing it anyway" is written to `decisions` by a trigger, so no app can forget to. "Go ahead" leaves the flag open. The reverse script refuses while any change or decision of the writer's is in there.

## Fix required (before R7 starts)
1. **The audit is unfinished and some of it is not committed.** As filed, `audits/R6_AUDIT.md` still has blanks where the figures belong: the total of `run-all-tests.mjs`, the counts for `r6_changes`, `r6_check`, `r6_screens`, `r6_chat`, the result of the 32 planted faults, and the timings table (`@@TOTAL@@`, `@@CH@@`, `@@CK@@`, `@@SC@@`, `@@CT@@`, `@@FAULTS@@`, `@@TABLE@@`). The audit, `scripts/r6-planted-faults.mjs`, `scripts/r6-timings.mjs` and the handoff, `CLAUDE.md` and readme edits were also uncommitted. Fill the blanks from real runs, commit all of it, and update `BUILD_STATE.md`. I will read the figures against my own runs below; I do not need a second review.

## What I checked
- Read the audit against the repo: the commit list and what each commit contains match. The departures from the brief (a change is its own table, not a ruling; "dealt with" logged under the existing kind so the installed phone app does not stop; the meaning search never raises a flag alone; code flags a scene itself only when somebody is gone or words no longer hold) each have a reason, and I accept them.
- Re-ran from a clean `git archive` copy with `@electric-sql/pglite` 0.2.17: `r6_changes.mjs` **79 passed, 0 failed**; `r6_check.mjs` **84 passed, 0 failed** (twice, same lines); `r6_screens.mjs` **38 passed, 0 failed**; `r6_chat.ts` (Deno 2.9.6) **17 passed, 0 failed**.
- Planted faults: the script's own "unchanged" lines pass (79, 83, 38, 44, 17) and the first fault is caught. The full 32 take longer than one call allows, so faults 2 to 32 are Claude Code's figure and UNVERIFIED by me.
- Read the three triggers and `decide_flag` for the three things this stage is about: a flag closes only with a reason; a chat reply cannot close one (no function in the chat path writes `impact_hits`, and `r6_chat.ts` passes); "go ahead" keeps the flag open and is logged.
- No real saga names or scene text in the R6 files I opened.

## Not verified by me (UNVERIFIED)
- Any real model; the search by meaning with real vectors (cut-off 0.35 and 20 looked at are guesses, as the audit says); the live database; the phone screens; the timings (in-memory Postgres); the full `run-all-tests.mjs` total; planted faults 2 to 32.
- The statement "0 false flags of 12 and 0 of 31". The audit itself says the record was perfect and the model a stand-in. I agree it proves the machinery, not the quality.

## Notes (not blockers)
1. **One count differs.** `r6_check.mjs` gives 84 in the full tree (twice) but 83 in the planted-faults script's temporary copy. One check does not run there. Say which, and why, in the audit.
2. **Zero false flags is the made-up story's number.** On the writer's real record, expect wrong flags wherever a kept item is wrong. R6 is only as good as R3's confirmed record; today nothing real has been read and confirmed.
3. **The wording check is a list** (audit section 6). A verdict phrased in words not on it gets through. If the writer ever sees one in a flag, send it to Claude Code to add.
4. **Timings.** One change touching about 1,300 scenes took 12.4 seconds for its first step (in-memory database, half R5's largest size). A change like "this character is gone" can do that. R9 must measure it on the real server.
5. **The meaning search stays off** until Voyage's terms are recorded in the studio. The check works without it and says so each time.
6. **Real value test:** the writer can put two or three changes whose effects he already knows into `audits-private/` so the check can be scored on his own story. That is the one number that says whether R6 is any good.

Review done from the repo and a scratch copy; scratch deleted afterwards.
