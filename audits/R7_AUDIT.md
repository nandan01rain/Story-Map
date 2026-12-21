# R7 AUDIT — Branches

Branch `impact-build`. Written 2026-12-21. **Status: built in both apps and proven on the synthetic saga. The migration has not
been run, the function has not been deployed, and nobody has looked at the phone's pages on a device.**

## 0. Plain summary

- When a change is too big to decide now, you can put it in a branch: a version of your story's record beside the main one. The
  main story stays as it is. You decide later.
- In a branch you can change arcs, say what does not happen in a scene, write what things are for, and check changes. You
  can put a branch beside the main story, or beside another branch, and see what differs and what each one's change flagged.
- "Make it the main story" swaps the two and keeps what the main story said. "Shelve it" puts it out of the way. Both can be
  taken back, and each is written in your decisions with your reason.
- **Your prose is not branched.** Scenes and chapters are the same in every branch. How you want rewritten scenes handled is
  yours to say (section 8).
- **No branch is offered by itself until you say how big is too big.** Until then the page only says how many arcs and scenes
  a change touches, with a button if you want a branch anyway.
- From you: one database paste after the reviewer's go, and one deploy (section 8).

## 1. What was built

| Commit | What | Lines |
|---|---|---|
| `442e219` | R5's and R6's migrations recorded as applied on 2026-12-21 (R5's date corrected); the writer's go for R7 and on | +36 −11 |
| `e6c903c` | `20261221_branches.sql` (one table, one new column on six tables and one on the settings, 17 new functions, the older ones taught about branches), its reverse, the check to run after pasting; `branches` in backup **and** restore; `r7_main`, `r7_branches`, `r7_adopt`; the R6 suites able to run on top of it; the test runner side by side | +2,588 −25 |
| `ad0d6dc` | Branches in both apps from one shared file (`branchRecord.ts` → `branch-kit.js`); every read and write of arcs and changes says which branch; a branch's open flags in the chat; `r7_screens`; service worker cache v26 | +1,624 −221 |
| (next) | this audit, handoff §72, `CLAUDE.md`, the readmes, planted faults, timings, and three tests the planted faults showed were missing | — |

**Pushes in R7** (all to `impact-build`): `442e219`, `e6c903c`, `ad0d6dc`, then this one. `main` not pushed. Nothing deployed, no
over-the-air update. No new native module, so no rebuild.

## 2. Proof

`node scripts/run-all-tests.mjs` → `TOTAL 1478 passed, 0 failed`; deno check and tsc exit 0. New in it: `r7_main.mjs` 12, `r7_branches.mjs`
43, `r7_adopt.mjs` 47, `r7_screens.mjs` 52; `r6_chat.ts` now 22 (was 19). R6's `r6_changes` and `r6_check` run twice, before this migration and on top of it.

**The "done when", one by one:**

| Asked | Shown by |
|---|---|
| a branch's effective view equals main with the branch's differences and nothing else | two copies of one story. The same differences are made in a branch of the first and in the main story of the second. Every reading function is then asked about every name, arc and change (406 answers): the two texts are the same, letter for letter |
| changes in a branch never alter main's results | with those differences in, the main story and a second branch answer exactly as before, and not one main row has changed |
| with no branch, nothing has changed at all | the same questions before and after the migration: 406 answers, 2,965 rows, letter for letter |
| adopt then shelve then reopen, nothing lost | adopted, the main story answers exactly as the branch did. Taken back and shelved, every row in the six tables is what it was. Reopened, the branch answers as it did. Also: two adopted one after the other, two arcs that swapped names, and a line added in between |
| project and branch isolation | another project's branch id, change, arc or line changes nothing and shows nothing; another account sees none of it and can begin none; two branches do not see each other |
| compare shows the planted differences | every arc changed, set aside or added, each line and link, each note, each thing that does not happen, and no others; narrowed to one arc or one person; the same from either side |
| 7: collisions with the main story | five kinds, each planted: changed in both, set aside in the main story, the same name twice, the same line added twice, and something added since about whoever the change is about. Doing the same in both is not a collision |
| the check inside a branch | goes by the branch's record: the same change flags one scene fewer in a branch where that character is said not to be in it |

**The size limit.** With none set, a change that touches 999 arcs and 999 scenes is not offered a branch. At the number set: no.
One over: yes, and it says which number was passed.

**Backup and restore:** put back twice changes nothing; put back under new ids, both projects answer alike, and an adopted branch can
still be taken back in the copy.

`node scripts/r7-planted-faults.mjs` takes out 29 rules one at a time. **The first run missed three. All three were real gaps in my
tests**, not in the code, and are closed: a renamed character shown twice; branching a change that belongs to another project; and
a check inside a branch that reads the main story. Planted again after the new tests, all three are caught, so 29 of 29. The
full run takes about ten minutes; the other 26 were not planted a second time.

**In the browser** (harness, synthetic scenes, day and night, wide and 375 px): checked a change, saw no offer; set a size, saw the
offer; branched it; renamed an arc and took somebody out of a scene there; renamed the same arc in the main story and saw the
collision with all three wordings; put the two side by side; adopted with a reason; found it in the decisions and took it back
from there; saw the branch's open flags beside the chat. No errors in the console. Two things were put right on the way: a branch's
own list showed only its side of a difference, and "See them" beside the chat led to the main story when the flags were in a branch.

## 3. Not verified

- **UNVERIFIED: the live database.** The migration has run only in memory.
- **UNVERIFIED: the phone's pages on a device.** Typechecked, and built on the same tested code. Nobody has looked at them.
- **UNVERIFIED: any real model in a branch.** The routes take the branch and the exact part was tried in the browser. The part that
  asks a model ran in the tests with a stand-in only.
- Not tried in the browser: shelving, "As in the main story", beginning a branch without a change (all tested below the screen).

## 4. Database

- **Pending: `20261221_branches.sql`.** It adds one table and seven empty columns, and writes the reading functions of R4 to R6
  again. No row that exists is changed. It stops before doing anything if R6's migration is missing, and is safe to run twice.
  Not run by me.
- **After it, do not paste an older one again** (20261219 to 20261220c): that would put older functions back that do not know about
  branches. If it happens, paste this one again. The file says so at the top.
- After it: `supabase/checks/20261221_after.sql`, read only, eight rows, each should say true.
- Undo: `supabase/reverse/20261221_branches_reverse.sql`. It refuses, changing nothing, while there is a branch. With none, every
  function, column and index is back exactly as it was (tested).
- Until it runs, both apps say what to paste in place of the Branches page. Arcs, Check a change and the chat work as today.
- **Deploy the function again after it**, so that a check can run inside a branch and the chat hears of a branch's flags.

## 5. Departures from this brief

- **Adopting swaps the wording; it does not mark the main rows "retired".** The main row takes what the branch says, and what the
  main row said is kept on the branch's row. Nothing is deleted, and every link to an arc still holds because its id has not
  changed. With retired rows, every line, link and note on an adopted arc would have pointed at a dead one.
- **`parent_branch_id` is there, but only null is accepted.** A branch of a branch is not built; the brief does not ask for one.
- **A change that is branched moves.** It is not copied: it leaves the main story's list with its flags and is checked again.
- **A branch's move is logged as a ruling marked "branch"**, not as a new kind: the installed phone app stops on a kind it does not
  know. Both apps label it "Branch".
- **In a branch the record can be corrected one way only: "not so in this branch".** Names cannot be renamed or added there yet.
- **A model proposes arcs only in the main story.** The scenes are the same in a branch, so there is nothing new to read.

## 6. Risks and limits, stated plainly

- **A branch is only as full as the record.** Nothing real has been read and confirmed yet, so on your story today a branch would hold
  almost nothing but its change and its flags.
- **"No collision" means none in the record.** Two versions can disagree in the prose alone, and this cannot see it. The page says so.
- **A collision about somebody is found by name.** A line added to the main story that means them without naming them is missed.
- **Adopting settles collisions the branch's way.** The page says so and shows each, but it does not ask one at a time.
- **An old backup put back into the same project after adopting** would bring the older wording back while the branch still says
  "adopted". Restore into a new project instead, which is what the app offers first.
- Two adopted branches come back in the opposite order only: the last one first.

## 7. Numbers measured

Milliseconds, median of five (worst), this machine, Postgres compiled to run inside Node, through row-level security, 39,794 words, 157 scenes, 18 arcs
(`scripts/r7-timings.mjs`). The branch differs in 25 things. Not measured on the real server; that belongs with R9.

| | before R7 | main story | in the branch |
|---|---|---|---|
| the whole first step of a check (saved) | 471 (489) | 549 (588) | 520 (526) |
| change_scenes | 32 (33) | 55 (62) | 43 (47) |
| arcs_for_check, one character | 41 (52) | 44 (53) | 58 (70) |
| arcs_list | 37 (39) | 40 (48) | 42 (50) |
| entity_scenes, one character | 32 (36) | 45 (51) | 42 (43) |
| changes_list | 5 (7) | 5 (6) | 6 (8) |
| impact_flags | 38 (42) | 43 (45) | 45 (67) |

| New | |
|---|---|
| branches_list | 22 (36) |
| branch_compare, against the main story | 75 (96) |
| branch_compare, one character | 76 (94) |
| branch_clashes | 88 (103) |
| branch_scene | 45 (55) |
| adopting it, and taking it back (once each) | 271, 103 |

Nothing here is over one second. Larger sizes were not tried for this stage.

## 8. Questions for the writer

None blocks the review, and I am not waiting on them: R8 follows once this passes.

1. After the reviewer's go: paste `supabase/migrations/20261221_branches.sql`, then `supabase/checks/20261221_after.sql` and send its
   eight rows to the reviewer. Then deploy the function again (the same command as before).
2. **[DECIDE] How big is too big?** Say it on the Branches page ("Say when"): a number of arcs, a number of scenes, or both.
   I have not suggested one, because no real change has been measured on your story.
3. **[DECIDE] Rewritten scenes in a branch.** Today a branch has none. One way is a second version of the scene marked with the
   branch, which the main story never shows. The `chapters` table has not been touched and will not be until you say.

## 9. Done-when checklist

- [x] A branch's view is the main story with its differences and nothing else
- [x] Nothing in a branch alters the main story's results
- [x] Adopt, shelve, reopen: nothing lost
- [x] Projects, branches and accounts stay apart
- [x] Compare shows the planted differences, and only those
- [x] Web, seen. Phone: built on the same tested code, **not seen on a device**
- [ ] UNVERIFIED: the live database
- [ ] UNVERIFIED: a real change of the writer's, in a branch

## Fixes after review

`reviews/R7_REVIEW.md`: PASS WITH FIXES, no re-review.

1. **`row_put` takes the six tables a branch can differ in, and no other.** Changed in place in `20261221_branches.sql`, which has not been
   run; no second paste. A test calls it with four other tables' names and with none: refused each time, nothing changed. `row_says` reads
   no table: given any other name it answers nothing, and a test holds that too. Run again after the fix: `r7_main` 12, `r7_branches`
   43, `r7_adopt` 49 (was 47), `r7_screens` 52, none failed.

**Found while doing it:** `r7_adopt` once ran for over ten minutes instead of two. It loads a whole second project at once, and the in-memory
database had not counted the new rows, so it chose slow ways to look things up. The test now tells it to count them; two runs, 131
seconds each. A live server counts by itself within minutes, so expect the first minutes after restoring a large project to be slow. That
is very likely also why the reviewer's third planted fault did not finish.

**Notes.** 1 (branch moves told apart from story rulings when the assistant reads decisions) is done in R8. 2 (the "moving" switch) and 3 (real
timings) are written down for R9.

**Pushes after the review:** one, with the commit that adds this section.
