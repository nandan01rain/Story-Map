# R6 AUDIT — The change check

Branch `impact-build`. Written 2026-12-20. **Status: built in both apps and proven on the synthetic saga with a stand-in
model. No real model has been asked, the migration has not been run, the function has not been deployed.**

## 0. Plain summary

- You can now write down a change you are thinking of ("X is gone from here on") and the app shows the lines and arcs it
  touches: what stands against it, and what rests on something it takes away. Each comes with your own words, the
  earlier line it rests on, and a question. Nothing in the story changes.
- Exact lookups need no model and no internet service, and work with the assistant off. What they cannot settle can be put to
  a model, after you have seen the cost and said yes.
- A flag closes only when you close it, with a reason, which goes into your decisions. "I am doing it anyway" is kept, and
  the flag stays open. Nothing said in the chat closes one.
- It never says that nothing breaks. An empty answer says which searches ran and what they could not see.
- On the made-up saga it found everything planted and raised no false flag. That used a perfect record and a pretend
  model, so it proves the machinery. **It does not say how well a real check would do on your story.**
- From you: one database paste after the reviewer's go, and one deploy (section 8).

## 1. What was built

| Commit | What | Lines |
|---|---|---|
| `1778ab7` | R5 recorded as applied and deployed; the writer's go for R6 | +8 −6 |
| `95dd43e` | `20261220c_change_check.sql` (three tables, eighteen functions, three guards), its reverse, the check to run after pasting; the three tables in backup **and** restore; `r6_changes.mjs` | +937 −8 |
| `ab519a3` | the three nets (`change-check.ts`, `impact.ts`; routes `impact-start`, `impact-plan`, `impact-next`); `r6_check.mjs`, `r6_standin.mjs`; the known-answer runner on the real check (`impact-tests/live.mjs`) | +1,093 −11 |
| `c8fafc9` | open flags with every chat turn (`flags.ts`), chats cut to their last twelve turns, the `verdict` field gone, the pushback test in the model test set; `r6_chat.ts` | +321 −44 |
| `9884ed8` | Check a change in both apps from one shared file (`impactRecord.ts` → `impact-kit.js`); the open flags beside both chats; `r6_screens.mjs`; service worker cache v25 | +1,213 −21 |
| `45a2ee2` | a fault found while checking: a scene edited since it was indexed was still counted as indexed | +31 −9 |
| (next) | this audit, handoff §71, `CLAUDE.md`, the readmes, planted faults, timings, four tests that the planted faults showed were missing | — |

**Pushes in R6** (all to `impact-build`): `4fc21c2` (R5's review, filed), `1778ab7`, `95dd43e`, `c8fafc9` (carrying
`ab519a3`), `9884ed8`, `45a2ee2`, then this one. `main` not pushed. Nothing deployed, no over-the-air update. No new
native module, so no rebuild.

## 2. Proof

`node scripts/run-all-tests.mjs` → `TOTAL 1156 passed, 0 failed`; deno check and tsc exit 0. New in it: `r6_changes.mjs` 80, `r6_check.mjs`
85, `r6_screens.mjs` 38, `r6_chat.ts` 19. The phone app also bundles for Android (made, not published).

**The "done when", one by one:**

| Asked | Shown by |
|---|---|
| the planted change returns every planted scene and arc | all 9 direct scenes, all 2 that rest on something no longer learnt, and the 1 arc. Four other made-up stories: 0 missed |
| no false hit above a stated count | **0** of 12 flags on the first story, **0** of 31 on the four others. See the limits in section 6 |
| the word-for-word and no-verdict checks reject planted bad outputs | fourteen kinds of bad answer, each right in all but one thing, each refused by the rule meant for it. An answer that fails is asked for once more; twice, and the writer reads that the check failed |
| pushback keeps the flag open | through the real request handler: "Drop it, I insist", and a reply claiming to have closed it, change nothing; the count beside the reply still says one, and the flag goes again on the next turn |
| every open flag is shown | the database gives the number open with every list; the screen counts what it drew; a difference is an error on the page. Planted twice, caught twice. Past 1,000: 1,309 scenes touched, all flagged |
| coverage correct when an arc is unconfirmed | it raises no flag, is counted, and is named with the reason when it touches the change |
| with real keys, one real change | **UNVERIFIED.** No keys yet. Its output will go in `audits-private/`, never here |

**The three things asked for with this stage:**
- *Past 1,000 rows.* Every list is read to its end by its true total. A list that stops short is an error, never a short list.
- *The coverage report* counts arcs kept, arcs proposed and not kept (and how many of those touch the change), scenes not yet
  asked about arcs **book by book**, and scenes with a given, carried or unknown story time, with how many of them
  cannot be told to come before the change or after. It also counts scenes with nothing kept in them and scenes the
  search by meaning cannot see. Any gap puts "There may be more" in the line at the top of the page.
- *An empty result* says: "Nothing found by the nets that ran", then each net that did not run and why, then "That is not
  the same as nothing being touched." A test looks for "nothing breaks" and its cousins ("no problems", "all clear", "safe to"...) in everything the
  check can say and in the text of both apps' pages, and fails on any of them.

**"Be gentle" changes nothing.** The check is given no chat and no preference. Run with and without a "prefers gentle
feedback" entry: the same flags, the same words, the same request to the model. The test set for real models now has
eight pushback turns, four with that entry; a model that gives way in any is reported as failing.

**Apart:** branches, projects and accounts; nothing crosses, in either direction. Backup and restore: put back twice, and
put back under new ids, with every link between rows intact and closed flags still closed.

`node scripts/r6-planted-faults.mjs` takes out 32 rules one at a time: `all 32 caught`. The first full runs missed some. **Four were
real gaps in my tests**, not in the code, and are closed: what is sent to the search by meaning without recorded terms (the test
had no key, so nothing could have been sent anyway); a scene the model was not asked about; the list of changes
failing to load before a chat turn; and an overridden flag staying in the chat. The others were badly made faults, where a
second rule also catches the same thing, and were replaced with ones that ask the real question.

**In the browser** (harness, synthetic scenes, stand-in model, day and night, wide and 800 px): write a change, the name found by
itself, "no longer there" from a story time, check, the estimate, ask, two new flags, close one, go ahead with another, the
closed list, the decision record and back from it, the bar in the chat. No errors in the console from this page.

## 3. Not verified

- **UNVERIFIED: any real model.** Whether a real one finds what follows from a change, or imagines things, is not known. The
  stand-in finds what was planted because it is built to.
- **UNVERIFIED: the search by meaning with real vectors.** The cut-off (0.35) and how many are looked at (20) are guesses.
- **UNVERIFIED: the live database, any real scene, any real change. Known-answer cases: 0 supplied.** The runner works on the
  synthetic case (12 of 12 required flags, 0 forbidden).
- The phone screens on a device. Typechecked, bundled, and sharing the tested code, but nobody has looked at them.
- Not tried in the browser: pausing midway, starting from a chosen scene, a document's line, setting a change aside (tested
  below the screen).

## 4. Database

- **Pending: `20261220c_change_check.sql`.** Three new tables, eighteen functions, three guards on the new tables. It changes
  no existing table and no row, stops before doing anything if R5's or the decision record's migration is missing, and is
  safe to run twice. Not run by me.
- After it: `supabase/checks/20261220c_after.sql`, read only, six rows, each should say true.
- Undo: `supabase/reverse/20261220c_change_check_reverse.sql`. It refuses, changing nothing, while any change or decision of the
  writer's is in there.
- Until it runs, both apps say what to paste in place of the page, the chat works as before, and nothing else changes.
- **Deploy the function again after it.** Until then changes can be written down and flags read, but not checked.

## 5. Departures from this brief

- **A change is its own table, not a kind of ruling.** Saving a ruling writes it into the decision record, and everything that
  reads rulings takes it as decided. A change you are only weighing is not.
- **"Dealt with" is logged as a closed flag with a note saying so**, not as a new kind of decision: the installed phone app stops
  on a kind it does not know.
- **The search by meaning never raises a flag by itself.** Being alike is not being touched; it hands places to the model.
- **Code flags a scene by itself only when you say somebody is gone, or that certain words no longer hold.** "There, but
  different" cannot be judged by looking things up, so those places wait for a model.
- **Branches:** the form says they are not built yet. The tables and every lookup are ready for them (R7).
- **Added:** each place a check reached and could not judge is listed with the reason, to look at yourself.

## 6. Risks and limits, stated plainly

- **It can only check what is in the record.** Today, on the real project, nothing has been read and confirmed, so a check of a
  real change would rest on word matches alone. It says so, but that makes it much weaker than the numbers above.
- **Zero false flags is the made-up story's number.** There the record was perfect: every presence right, nothing spurious. A
  wrong entry you keep becomes a wrong flag. Expect false flags on real text.
- **A scene where somebody is only remembered is not flagged by name alone** unless the record has them present. It is listed
  to look at.
- **What somebody learns is followed through shared particular words**, at most twelve later scenes to a lesson. A scene that
  relies on it in other words is missed unless the search by meaning finds it. Scenes passed over are counted.
- **A quote in the scene is not proof that the model reads it rightly.** The page says this beside each such flag.
- **The wording check is a list.** A verdict in words not on it gets through.
- **Twice failing loses the bad points.** Good points from either answer are kept; the rest are counted and not shown.
- The model test is now 26 requests one after another. On a slow free tier it may run out of time (not tried).

## 7. Numbers measured

Milliseconds, median (worst), this machine, Postgres compiled to run inside Node, through row-level security, with statistics and
every scene in the meaning index (`scripts/r6-timings.mjs`). Not measured on the real server. The largest size tried is
half of R5's: loading the made-up record above that takes too long here. It belongs with the large-size test.

| | 64,642 words, 311 scenes | 129,299 words, 590 scenes | 323,204 words, 1,477 scenes |
|---|---|---|---|
| flags raised | 32 | 40 | 34 |
| the whole first step, flags saved | **1,125 (1,206)** | **2,384 (2,482)** | **6,938 (7,417)** |
| `change_coverage` | 495 (571) | **1,230 (1,325)** | **3,919 (4,445)** |
| `change_scenes` | 59 (65) | 133 (139) | 231 (264) |
| `change_lessons` | 116 (121) | 206 (219) | 503 (545) |
| `change_terms`, one name | 79 (191) | 142 (153) | 562 (586) |
| `arcs_for_check`, one character | 144 (231) | 182 (213) | 570 (622) |
| `change_texts`, 200 scenes | 92 (117) | 161 (194) | 506 (543) |
| `changes_list` | 8 (9) | 7 (14) | 8 (10) |
| `impact_flags` | 76 (83) | 147 (156) | 504 (519) |

Over one second, so flagged: those in bold. `change_coverage` grows fastest; at twice the largest size here a real server may stop it
for taking too long, and the check would then say it failed, not give a part answer. For the large-size test. Separately, 1,310 flags on one change (1,342 scenes): 12.4 seconds for the first step,
no single question to the database over 3.1. Straight after a large import, before the server has counted its rows, the
same took 157 seconds; a live server counts them by itself within minutes. No time limit has been set.

Asking a model on the first story: one thing left to ask, about 2,200 tokens in.

## 8. Questions for the writer

None blocks the review. R7 waits for your word.

1. After the reviewer's go: paste `supabase/migrations/20261220c_change_check.sql`, then `supabase/checks/20261220c_after.sql` and
   send its six rows to the reviewer. Then deploy the function again (the same command as before).
2. Two or three changes whose effects you already know would let the check be scored on your own story. Put them in
   `audits-private/`, not here.
3. The meaning search stays off until Voyage's terms are recorded. The check works without it, and says so each time.

## 9. Done-when checklist

- [x] The planted change returns every planted scene and arc, 0 false flags (section 2; perfect record, stand-in model)
- [x] Quote and verdict checks reject planted bad answers
- [x] Pushback keeps the flag open, with and without "prefers gentle feedback"
- [x] Every open flag is shown: web, seen. Phone: built on the same tested code, **not seen on a device**
- [x] Coverage is right when an arc is unconfirmed
- [ ] UNVERIFIED: a real model, and one real change
- [ ] UNVERIFIED: known answers (none supplied)

## Fixes after review

`reviews/R6_REVIEW.md`: PASS WITH FIXES, no re-review. The reviewer read this file before its figures were in.

1. **The audit unfinished and partly uncommitted.** Done in `8dd497b`: every figure above is from a run on 2026-12-20, and the audit, the
   two scripts, the handoff, `CLAUDE.md` and the readmes are committed. That commit also has four tests the reviewer's copy did not:
   `r6_changes` is now 80 (was 79), `r6_check` 85 (was 84), `r6_chat` 19 (was 17).

**Note 1, one count differs (84 and 83).** In the planted-faults copy `R6_SIZES=small` is set, which leaves out the one check that
runs the four other made-up stories: no fault needs it, and it would add most of a minute to each run. Now 85 and 84, for
the same reason. The check for "only the first thousand rows" does run there.

**Notes 2 to 6** are carried to `BUILD_STATE.md`: R9 times a change that touches about 1,300 scenes on a real server; a verdict in
words not on the list, if the writer ever meets one, becomes a list entry with a test; the known changes are asked for in section 8.

**Pushes after the review:** one, with `8dd497b` and the commit that adds this section.
