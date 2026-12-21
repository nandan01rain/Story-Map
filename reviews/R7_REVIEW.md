VERDICT: PASS WITH FIXES
RE-REVIEW: no

# R7 review: branches

Reviewed 2026-12-21 against `6be0b83` (the commit that files the audit), from a clean `git archive` copy. The audit had no blanks.

## 1. What I checked, and what I found

**The migration, read in full** (`20261221_branches.sql`, 1,267 lines; its reverse and its after-check read too).
- No `security definer` anywhere. Every function runs as the caller, so row-level security still decides what a caller sees.
- One new table, `branches`, own rows only. It has select, insert and update, and **no delete policy and no delete grant**. The only `delete` in the file is `on delete cascade` from the project and the account, which is the same as every other table.
- The six `base` columns and `project_settings.branch_offer` are added empty. No existing row is touched.
- All 17 new callable functions are revoked from `public` and `anon` and granted to `authenticated`. The nine older functions that were rewritten keep the signatures they had (I compared R4, R5 and R6 against this file), so no new signature slipped in with default open grants. The trigger functions are not callable by a client.
- Adopting needs a reason. It needs the writer to have seen the exact number of collisions (`p_seen`), and refuses if the number has changed. It refuses while both sides hold the same name. Taking back is last-in, first-out. Shelved branches cannot be written in. Adopting, shelving and reopening each write to the decision record through a trigger, so there is no way to change a branch's state without it being logged.
- "Retire, never delete" holds: a branch-only arc, beat or link that is let go gets `retired_at`. A copy no longer used is kept with `base.let_go`. Adopting swaps the wording in place and keeps what the main story said on the branch's row, so every link by id still holds.

**Re-run from a clean copy, foreground, on top of the new migration:**

| Suite | Result |
|---|---|
| `r7_main` | 12 passed, 0 failed |
| `r7_branches` | 43 passed, 0 failed |
| `r7_adopt` | 47 passed, 0 failed |
| `r7_screens` | 52 passed, 0 failed |
| `r6_changes` | 80 passed, 0 failed |
| `r6_check` | 85 passed, 0 failed |
| `r6_chat` (Deno) | 22 passed, 0 failed |

These match the audit's figures.

**Planted faults, sampled (2 of 29 run by me):** "offered before the writer has said a size" was caught (1 failed, as it should). "A branch writes on the main story's own row" was caught (3 failed). "The main story's old wording is lost" did not finish inside my time limit, so I have no result for it.

**The size limit.** `overLimit` returns nothing when no limit is set. The only place a number is written is the writer's own "Say when" form. No default exists in the page code or the migration. This is what I asked for.

**The audit's claims** about what is built, the test counts, the departures (swap rather than retire, a branch of a branch refused, a branched change moves, no renames inside a branch) and the "not verified" list all match the repo. The audit says plainly that nothing has run on the live database or on the phone.

## 2. Fix (one, small, before the migration is pasted)

**Fix 1. Give `row_put` the same table list that `branch_row` and `branch_let_go` already have.**
`row_put(p_table, p_id, p_from)` takes a table name from the caller and builds an update on it, and it is granted to `authenticated`, so a signed-in client can call it directly. It is safe today: it runs as the caller, so it cannot do anything the caller's own table rights and row-level security do not already allow, and the guard triggers still fire because it never sets the "moving" flag. But the other two functions that take a table name refuse anything outside the six branch tables, and this one should too. A function that rewrites whole rows from a JSON the caller supplies should not rely on the grants of whatever table it is pointed at.
- Add the check at the top of `row_put` (same wording as `branch_row`), and the same for `row_says` if it can be given another name.
- Add one test: calling `row_put` with another table's name is refused and changes nothing.
- Because the migration has not been run, change it in place, run `r7_main`, `r7_branches` and `r7_adopt` again, commit, and say so in the audit. No second paste is needed.
- Once that is committed, **the writer may paste `20261221_branches.sql`**, then `supabase/checks/20261221_after.sql` (eight rows, all `true`), then deploy the function again. If the writer has already pasted it by then, pasting the fixed file again is safe: the file says it can be run twice.

## 3. Notes (nothing to do now)

1. **Branch moves are logged as `ruling`, and the chat assistant lists them.** `listDecisions` returns every decision, and a "shelved" or "open again" line goes to the model with the same weight as the writer's rulings about the story. The wording is clear ("The branch ... is shelved"), so nothing is wrong, but the model could read a shelved alternative as something decided. In R8, when the assistant's context is built, either leave out entries whose `source_kind` is `branch`, or label them as branch moves. The installed phone app needs the kind to stay `ruling`, so the kind itself should not change.
2. **The "moving" switch is a transaction setting the functions turn on and off.** Only the database functions set it, and a client cannot call `set_config` through the API, so I found no way in. Say so in the R9 whole-system checks, and look at it again before any release with more than one writer.
3. **Real timings.** All times in section 7 of the audit are from in-memory Postgres, and nothing is over a second. R9 measures a branch compare and an adopt on the real server, and at the larger size.
4. **A branch holds almost nothing on your real story today** because nothing real has been read and confirmed. The audit says this. R7's value on real text depends on R3's read being done.
5. The writer's two [DECIDE] items stay open: how big is too big, and how rewritten scenes are handled in a branch. Nothing was invented for either.

## 4. Not verified by me

- **The live database.** The migration has only run in memory.
- **The phone's pages on a device.** Typechecked only.
- **Any real model inside a branch.**
- **The full `run-all-tests` total (1,478).** I ran the R7 suites and R6's three, not the whole runner.
- **27 of the 29 planted faults.** I ran two.
- **The web pages in a browser.** I read the page code and ran the screen tests. I did not look at the pages.

## 5. Go

Fix 1, then paste. R8 may start now: the audit's note that summaries belong to a branch (`branch_id`, null for main), are read through `branch_here` and written through `branch_open`, and go stale when what they were made from changes in that branch, is the right design, and note 1 above belongs in the same stage.
