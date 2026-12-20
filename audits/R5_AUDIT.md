# R5 AUDIT — Arcs, themes and symbols

Branch `impact-build`. Written 2026-12-20. **Status: built in both apps and proven on the synthetic saga with a stand-in
model. No real model has been asked, the migration has not been run, nothing is deployed.**

## 0. Plain summary

- The app can now hold what your story means: a character's arc, a thread, a theme, a symbol, a myth echo. Each is made
  of lines from your scenes, word for word, with what each line does for it (sets it up, pays it off, and so on).
- A model can suggest these, one book at a time, after showing you the cost. Nothing it suggests counts until you keep it.
  Anything it quotes that is not in your scene is thrown away and counted.
- Both apps have an Arcs list and a timeline for each arc, where you keep, change, join, fold together or set aside. Nothing is deleted.
- You can say what a scene or an arc is for, in your own words. It asks once. If you later say something different, it
  asks which one stands.
- All tested on a made-up saga, with a pretend model that answers well on purpose. How well a real model finds arcs in
  your story is not known yet.
- From you: one database paste after the reviewer's go, one deploy, and one choice about the model (section 8).

## 1. What was built

| Commit | What | Lines |
|---|---|---|
| `29ac29c` | R4's migration recorded as applied; the writer's go for R5 | +20 −8 |
| `5426ff8` | `20261220b_arcs.sql` (five tables, eighteen functions), its reverse, the check to run after pasting; the four tables that hold the writer's work and `arc_passes` in backup **and** restore; `r5_arcs.mjs` | +1,163 −9 |
| `5d3cc40` | the proposal pass: `arc-pass.ts`, `arcs.ts`, routes `arcs-plan` and `arcs-next`; `r5_pass.mjs`, `r5_standin.mjs` | +621 −4 |
| `2120d3e` | the screens in both apps from one shared file (`arcRecord.ts` → `arc-kit.js`); "What is this for?" on an arc and on a scene's record page; `r5_screens.mjs`; service worker cache v24 | +1,636 −44 |
| (next) | this audit, handoff §70, `CLAUDE.md`, the readmes, the planted faults and the timings script | — |

**Pushes in R5** (all to `impact-build`): `5426ff8` (carrying `29ac29c`), `5d3cc40`, `2120d3e`, then this one. `main` not
pushed. Nothing deployed, no over-the-air update. No new native module, so no rebuild.

## 2. Proof

`node scripts/run-all-tests.mjs` → `TOTAL 912 passed, 0 failed`; deno check and tsc exit 0. New in it: `r5_arcs.mjs` 88,
`r5_pass.mjs` 44, `r5_screens.mjs` 44. The phone app also bundles for Android (made, not published).

**The "done when", one by one:**

| Asked | Shown by |
|---|---|
| planted arcs proposed with real quotes | 18 planted arcs, 13 of them running across two books: all 18 proposed, once each, with exactly their planted lines. All 28 lines kept are in their scene, word for word, and none is confirmed |
| the rest discarded and counted | the stand-in plants four faults in every answer (an invented quote, a scene it was not given, an arc it was not told of, an arc with no name): all thrown away, counted by reason |
| confirmed arcs on the timeline in both apps | web: in the browser (below). Phone: the same shared code and words, run against the real database functions; **not seen on a device** |
| an unconfirmed arc is left out of a check | one arc kept with one line kept: `arcs_for_check` gives that line and nothing else. Asked for hints, the rest come, each marked unconfirmed |
| a retired arc stays visible | listed under "Set aside", with where it went if it was folded into another. Brought back, it is unconfirmed again |

**Nothing leaves without the writer:** the estimate sends nothing; no go-ahead, one for another book, another model or
fewer scenes is refused by the server; the privacy gate covers the scenes **and** the names, arcs and lines sent with them.
Asking twice sends nothing. An edited scene, alone, is due again. What the writer set aside is told to the model, and if
it is proposed all the same it stays set aside.

**The two things the R4 review asked for:**
- *Past 1,000 rows.* Every list carries the true total and is read to its end. 1,250 scenes: all in the plan, the last 250
  among them. 2,300 rows: all read. A list that stops short is an error on the screen, never a short list (planted twice).
- *How sure the order is.* Each line on a timeline says if its story time was given by the writer, taken from the scene
  before, or is missing. The timeline counts them; the list counts them over all scenes. A test checks the counts.

**Apart:** branches (a branch's changes show there only), projects (one saga in two projects, nothing crosses), accounts.
Backup and restore: put back twice, and put back under new ids with every link between rows intact.

`node scripts/r5-planted-faults.mjs` takes out 23 rules one at a time: `all 23 caught`. On its first run one was missed. That
was a badly made fault, not a gap: it removed a check that the same text also passed through elsewhere. It was replaced by
one that asks the real question, whether what goes with the scenes is gated. `r3-planted-faults.mjs` still catches all 13.

**In the browser** (harness, synthetic scenes, day and night, wide and 375 px): estimate, asking about two books, keep and
set aside in one go, timeline, change a line's role and note, add a line, a line that is not in the scene (refused), join,
fold together, set aside, the purpose question and its "which is current?", and the purpose box on a scene's record page.

## 3. Not verified

- **UNVERIFIED: any real model.** The stand-in finds what was planted because it is built to. It proves the plumbing and
  the checks, and says **nothing** about how many of a real story's arcs a real model would find, or how many it would imagine.
- **UNVERIFIED: the live database and any real scene.**
- The phone screens on a device. Typechecked, bundled, and sharing the tested code, but nobody has looked at them.
- Not tried in the browser: pausing a run midway; the "both stand" and "the earlier one" answers (tested below the screen).

## 4. Database

- **Pending: `20261220b_arcs.sql`.** Five new tables and eighteen functions. It changes no existing table and no row,
  stops before doing anything if R4's migration is missing, and is safe to run twice. Not run by me.
- After it: `supabase/checks/20261220b_after.sql`, read only, five rows, each should say true.
- Undo: `supabase/reverse/20261220b_arcs_reverse.sql`. It takes away everything R5 added, but refuses, changing
  nothing, while any of the writer's own decisions or words are in there.
- Until it runs, both apps say what to paste in place of the arcs, and nothing else changes.
- **Deploy the function again after it.** Until then the list, the timeline and arcs made by hand work; asking a model does not.

## 5. Departures from this brief

- **Story time is not stored on a line.** It is read from the story each time, with how it is known. A copy would go stale
  the moment a scene moved, and could not say whether it was given or carried.
- **`arc_links` has no `confirmed`, `model` or `status`.** No model ever proposes one, so there is nothing to confirm.
- **"Retired" is "Set aside" in the apps**, the word they already use.
- **Added:** `arc_passes` (what has been asked, so nothing is paid for twice), `merged_into` and earlier names (so a later
  pass finds an arc that was folded or renamed). A scene counts for a pass only if something in it has been confirmed:
  the brief says "from the confirmed record".
- **Book scope** is worked out from where an arc's lines are, unless the writer sets it.

## 6. Risks and limits, stated plainly

- **It needs R3 done first.** Scenes with nothing confirmed in them are left out. On the real project today that is all of
  them, so there is nothing to ask a model about until scenes have been read and confirmed.
- **A setup only recognisable later can be missed.** A book goes in pieces; later pieces are told of the arcs found so far,
  not of every earlier sentence. The writer can add such a line by hand. A better answer would be a second look; not built.
- **A quote in the scene is not proof that the model is right about what it means.** The check stops inventions, not bad
  readings. That is what keeping and setting aside is for.
- Folding one arc into another cannot be undone in the apps. It asks first and says so.
- Keeping everything unmarked at once is possible, as in R3. It asks first. It is also the easiest way to let a poor proposal through.
- At ten times today's size, most lookups take one to five seconds (section 7). A real server may stop a question that takes too long.

## 7. Numbers measured

Milliseconds, median (worst), this machine, Postgres compiled to run inside Node, through row-level security, after the
database's own housekeeping has run (`scripts/r5-timings.mjs`). Not measured on the real server.

| | 64,669 words, 288 scenes | 129,314 words, 581 scenes | 646,357 words, 2,921 scenes |
|---|---|---|---|
| arcs / lines | 27 / 87 | 45 / 144 | 203 / 615 |
| `arcs_list` | 54 (63) | 120 (158) | **1,354 (1,375)** |
| `arc_counts` | 14 (32) | 19 (23) | 59 (60) |
| `arc_timeline`, one arc | 42 (45) | 99 (117) | **1,271 (1,381)** |
| `arcs_for_check`, one character at a time | 23 (24) | 123 (138) | **1,583 (1,649)** |
| `arcs_for_check`, everything | 66 (72) | 158 (164) | **1,596 (1,752)** |
| `arc_sources` (the plan) | 163 (183) | 380 (401) | **4,706 (4,816)** |
| `arc_scene_cards`, 25 scenes | 173 (198) | 337 (359) | **2,755 (2,935)** |
| claiming and saving 40 scenes | 88 (128) | 175 (210) | **2,662 (3,445)** |

Over one second, so flagged: those in bold. Before the housekeeping has run, the smallest size took up to 1.3 s. I did
not chase these: today's size is the left column, and no limit has been set. They belong with the large-size test.

Estimate on the stand-in: 27 scenes in two requests, about 13,000 tokens in.

## 8. Questions for the writer

None blocks R6, which waits for the writer's word anyway.

1. After the reviewer's go: paste `supabase/migrations/20261220b_arcs.sql`, then `supabase/checks/20261220b_after.sql` and
   send its five rows to the reviewer. Then deploy the function again (the same command as for R3).
2. **[DECIDE] which model proposes arcs.** For now it is whatever is set for "Questions and checks". This step needs the
   strongest one you can afford. Best decided after the model test set has scored them.
3. Once some real scenes are confirmed: try one book, and look at how much was thrown away before doing the rest.

## 9. Done-when checklist

- [x] A synthetic project with planted arcs gets them proposed with real quotes (section 2, stand-in model)
- [x] Confirmed arcs appear on the timeline: web, seen. Phone: built on the same tested code, **not seen on a device**
- [x] An unconfirmed arc is left out of a check
- [x] A retired arc stays visible, under "Set aside"
- [ ] UNVERIFIED: the same with a real model on the writer's own scenes
