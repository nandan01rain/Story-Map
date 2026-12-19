VERDICT: PASS WITH FIXES
RE-REVIEW: yes

# R3 review (written 2026-12-19, reviewer: Claude in chat)

## In plain words

This is a big stage, and what is built holds up. The reading pass, the migration, the reverse script and both Reading screens all work on made-up scenes with a pretend model. The design keeps your rule that a reading never confirms anything, and every item must come with words that really appear in the scene.

R3 is not finished: it needs a real model and your five-scene trial. So the verdict is "PASS WITH FIXES, re-review yes". I review again after the trial.

Three things need your attention first:

1. **Do not paste the migration yet.** First run the read-only pre-check and send me its five result rows. I will say go or stop. That keeps me in the loop for the one step that changes your live database.
2. **Real scene text must never go into the repo.** The trial will produce replies that quote your real scenes. Everything in `audits/` is committed and pushed to GitHub. Fix 1 below keeps the trial's real output in a folder git ignores.
3. **One test failure is unexplained.** Fix 2.

## 1. What I checked myself

From a clean copy of the branch (not your working folder), with the same flags the repo's own runner uses:

| Suite | Audit says | I got |
|---|---|---|
| `r3_record.mjs` | 61 | 61 passed, 0 failed |
| `r3_reading.mjs` | 75 | 75 passed, 0 failed. I ran it **seven times** and it ended cleanly every time. |
| `r3_screens.mjs` | 28 | 28 passed |
| `r1_backup_tables.mjs` | 36 | 36 passed |

From the code:

- **The migration** (`20261219_reading_record.sql`, 867 lines) is one transaction. It stops early with a plain message if Postgres is older than 15 (the key it adds needs 15) or if an earlier migration is missing, and it checks for duplicates that would not fit the new keys before it changes anything. Its functions have no `security definer`, so they run as the signed-in account and row-level security still decides. `scene_reads` has a policy that limits each row to its owner, and anon access is revoked.
- **The backfill** gives old rows a status: rows the old extractor made become `candidate`, and everything else (including hand-made rows) becomes `confirmed`. Old facts get a key unique to their own id, so none of them can collide.
- **The pre-check** (`20261219_precheck.sql`) only reads. It covers Postgres version, duplicate characters, places and factions, duplicate events, and duplicate relations. Duplicate facts cannot block the migration, so it is right not to check them.
- **The privacy gate on the reading route** covers the title, the scene text, and every character name sent with it. A placeholder-only roster keeps the synthetic exemption, and any real name removes it. That is the fix from R1, applied to the new route.
- **Only the names that appear in the scene are sent** (`namesFor`), not your whole Characters list.
- **The quote check** compares words only (it ignores case and punctuation), requires a minimum length, and stores the quote as the scene has it. It proves the words are in the scene. It does not prove the item means what the model says, and the audit says so.
- **The go-ahead** is checked by the server (`goAheadProblem`), not only by the screen.
- **Backup paging:** `backup.ts` now reads tables in pages of 1,000 rows and reports an error if a table comes up short.
- `extract-graph.ts` is deleted, and its privacy and extraction cases moved to `r3_reading.mjs`.

## 2. Not verified by me (UNVERIFIED)

- Any real model or real scene. Nothing has run on your project.
- The migration against your live database. I ran it only in the test database (a newer Postgres than yours may be). The guard protects you from running it on a Postgres older than 15.
- The phone and web screens in a real browser or on a device. I did not see the pictures' pages run.
- The 656 total and the Expo bundle.
- The size of the 90-second wait the audit mentions, and the hosting time limit.

## 3. Fixes

1. **(Important) Keep real output out of git.** Add `audits-private/` to `.gitignore` now, in its own commit. Everything that contains your real scene text goes there and never into `audits/`, `reviews/`, the handoff or a commit message. That means the trial's raw model replies, every discarded item with its quote, and the side-by-side checks. The audit in `audits/` carries only counts and ids. I will read `audits-private/` through the device. Also, do not push anything that contains real text. I do not know whether your GitHub repository is public.
2. **(Important) The unexplained failure.** One full run printed "628 passed, 0 failed -- SOMETHING FAILED": every check passed but a suite ended with an error code. It has not recurred (I saw none in seven runs), but "cause unknown" is not acceptable in the code that decides what gets recorded. Find it. Run the full suite 20 times, keep the output of any bad run in a file, and report the cause. A likely place is an unfinished timer or a request still in flight when the process ends. If the cause is in `reading.ts` rather than the tests, fix it.
3. **A combined writer checklist.** Add `audits/R3_WRITER_CHECKLIST.md` with one order for everything, because the R2 checklist and the R3 audit disagree about when to deploy. The order should be:
   1. pre-check in the SQL editor, and paste its five rows to the reviewer;
   2. on the reviewer's go, paste the migration;
   3. deploy the function (the audit says the same sitting);
   4. keys, terms, test calls and the R2 test set;
   5. the five-scene trial.
4. **Check that discards are not hiding good items.** The check is strict by design (one changed word loses the item). In the trial's private output, list every discarded item with its reason and let the writer mark which ones should have been kept. If more than about a quarter of the real items are lost to wording, say so in the audit as a recall problem and propose a fix, rather than loosening the check.
5. **Bulk keep.** "Mark the other N as kept" must show the count first and must never be the default action. A short confirmation line is enough.
6. **Keep the old-app warning.** An older phone app still calls the removed route. The audit says it now sends nothing without a go-ahead. Add one test that proves it (the old route name, no go-ahead, no model call).

## 4. About the earlier advice on the phone update

I told you to hold the over-the-air update until a restore was tested. I'd now refine it. The new backup code is better than the old one: the old backup stopped at 1,000 rows per table without saying, so **any backup made from the phone before now may be missing rows** in tables that grew past that. Making backups with the new code is safe. What is untested is a **restore** of a version 7 or 8 backup. So the update is reasonable, as long as you do not restore from a backup until a restore has been tested in a throwaway project. This is your call.

## 5. Going ahead

- **For you now:** run `supabase/checks/20261219_precheck.sql` in the Supabase SQL editor (it only reads) and paste the five rows here. I will tell you whether to paste the migration.
- **For Claude Code:** fixes 1 to 6, in that order. Then wait for the writer's keys and the R2 re-review.
- When the trial is done, Claude Code writes `audits/R3_AUDIT_2.md` (counts only) and `audits-private/` holds the real output. It runs `node scripts/wait-for-review.mjs R3 9 REVIEW_2`.
