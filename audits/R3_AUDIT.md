# R3 AUDIT — Reading pass into the record

Branch `impact-build`. Written 2026-12-19. **Status: built and proven on stand-ins; not done.** The five-scene trial
and the full read need a real model, the writer's keys, and the writer's judgement. Built ahead of R2's re-review, as
R2 review fix 2 allows.

## 0. Plain summary

- There is a new Reading screen in both apps. It shows how many scenes there are to read, and roughly what that takes
  in time and money, before anything is sent.
- You pick up to five scenes as a trial, then see each one beside what was taken from it, with your own words as proof.
- You keep, change or drop each item. Nothing counts until you keep it, and nothing else is read until you say go.
- Anything the model cannot back with words that are really in the scene is thrown away and counted.
- You can stop at any time and carry on later. An edited scene is read again; an unchanged one never is.
- So far only made-up scenes and a pretend model have been used. No real scene has been read.
- What I need from you is in section 8: one database paste, then the steps already on the R2 checklist, then your trial.

## 1. What was built

| Commit | What | Lines |
|---|---|---|
| `e656da8` | Step 2. Migration, pre-check, reverse script, `r3_db.mjs`, `r3_record.mjs`; phone backup v8 (`scene_reads`) that pages past 1,000 rows | +1520 −9 |
| `50e5ddd` | Steps 3–5. `reading.ts` (queue, gate, claim, save), `extract.ts` (what is asked, the quote check), `pace.ts` (limits, estimates); `extract-graph.ts` removed; routes `reading-plan`, `reading-next`; `r3_reading.mjs` | +1013 −601 |
| `5b76251` | Steps 4, 6, 7 screens. Phone `ReadingScreen`, `SceneRecordScreen`, `readingStore`, `lib/readingRecord.ts`; web Reading tab; `reading-kit.js` generated from the phone's file; `reading-harness.mjs`; `GraphReviewScreen` removed | +1612 −528 |
| `002b809` | `r3-estimate.mjs`, `r3-planted-faults.mjs`, one missing test | +65 −2 |
| (next) | this audit, handoff §68, READMEs, state | — |

**Pushes in R3** (all to `impact-build`): `9300278` (the R2 review's state), `e656da8`, `50e5ddd`, `5b76251`,
`002b809`, and the audit commit. `main` not pushed. Nothing deployed. No over-the-air update published.

**Which parts ran on stand-ins: all of them.** The database is an in-memory Postgres running the real migration files.
The model is `supabase/tests/r3_standin.mjs`, which reads the synthetic generator's fixed sentences and plants three
faults in every answer. Everything between is the real function code.

## 2. Proof

`node scripts/run-all-tests.mjs`, three runs in a row on the committed code: `TOTAL 656 passed, 0 failed` each time,
with `deno check index.ts` exit 0 and `tsc --noEmit` exit 0.

| Suite | Result | What it holds |
|---|---|---|
| `r3_record.mjs` | 61 passed, 0 failed | the migration, twice; one key on main and branch; recording; decisions; accounts and projects; the reverse script |
| `r3_reading.mjs` | 75 passed, 0 failed | the whole pass, 42 synthetic scenes, 8,545 words, in two projects |
| `r3_screens.mjs` | 28 passed, 0 failed | what both screens show and send; the read loop; the web copy equals the phone's file |
| `r1_backup_tables.mjs` | 36 passed, 0 failed | `scene_reads` is backed up and restored; tables over 1,000 rows come back whole |
| `r1_privacy_gate.ts` | 51 passed, 0 failed | was 60: the old extractor's cases moved to `r3_reading.mjs` section E, where they run for real |

`node scripts/r3-planted-faults.mjs` takes out one rule at a time, in a copy outside the repo, and checks that a suite
notices: `all 10 caught`. The ten: quotes not checked; new names not looked for; no pacing; no go-ahead needed; known
names not gated; failures retried for ever; read scenes due again; a reading confirming what it finds; a rename
forgetting the old name; a dropped item keeping its edits. The first is caught by the suite stopping with an error, the
rest by named failures. (On its first run the copy could not start, so every line said "caught" for the wrong reason.
The script now refuses to judge unless the unchanged copy passes. The next run showed one real miss, since covered.)

**In the browser**, `scripts/reading-harness.mjs` serves the committed `studio.html` on the real migration and real
reading code. Done there: pick five (a sixth is refused), read them, open a scene, mark its words in the text, keep,
drop, refuse a name, rename, fold one name into another, go-ahead, pause after 9 of 19, carry on to 19, no console
errors from the page. Pictures, synthetic text only:
[plan and trial](r3/plan-and-trial-night.jpg), [side by side](r3/side-by-side-night.jpg),
[narrow window, day](r3/side-by-side-narrow-day.jpg). (The pane enlarges; the page itself does not overflow: measured
0 px at 700 wide.)

**Phone:** `npx expo export --platform android` to a temporary folder built the whole bundle (6.1 MB). Not published.

## 3. Not verified

- **No real model has read anything.** The discard rates below are the stand-in's planted faults, not a forecast.
- **The five-scene trial has not happened.** It is the writer's.
- **The phone screens have not been seen on a device.** They are typechecked and bundled; their logic is the tested
  shared file. Layout, the keyboard and scrolling to the marked words are unseen.
- **Providers' real limits.** The starting figures are unconfirmed published ones, set low, and the app says so.
- **How long the server function may run.** A long chapter read in parts waits at most 90 seconds inside one request
  before giving up with a reason. The hosting limit was not measured. Scene sketches are always one request.
- **One unexplained result.** The first full run after the reader was written printed `628 passed, 0 failed -- SOMETHING
  FAILED`: some suite passed every check but ended with an error code. Every suite run alone ended cleanly, and it has
  not recurred in six full runs. Cause unknown. The runner now names the suite if it does.

## 4. Database

One migration, **written, not applied**: `supabase/migrations/20261219_reading_record.sql` (one transaction, safe to run
twice). It adds the record's columns to `graph_nodes` and `graph_edges`, the table `scene_reads`, and nine functions
the apps and the assistant call, all run as the signed-in account, so row-level security still decides. It also adds
three triggers' functions and a small helper, and replaces `character_graph` (what the braid draws).

- **Pre-check** (reads only): `supabase/checks/20261219_precheck.sql`. Five rows; every `ok` must be true.
- **Undo**: `supabase/reverse/20261219_reading_record_reverse.sql`, tested: old indexes back, and what was read is
  folded into each row's `properties`, so nothing is lost. It refuses if branch rows exist.

Read-only probe of the live project, 2026-12-19, with the public key:

```
graph_nodes?select=status      -> 42703  column graph_nodes.status does not exist
graph_edges?select=quote       -> 42703  column graph_edges.quote does not exist
scene_reads?select=id          -> PGRST205  not found
chapters?select=story_time     -> []     (present, as the migration expects)
graph_nodes?select=confidence  -> []     (present)
```

## 5. Departures from this brief, and the design note (step 1)

**Design note: what is stored where.** R0's overlap table said reuse the graph, and nothing since has argued otherwise.

| What the record needs | Where it is |
|---|---|
| Who, where, which side | `graph_nodes` (character, location, faction). One list of people: a name resolves to the writer's Characters first, then to names already in the record. An unmatched name is a candidate and never creates a character by itself. |
| Who is in a scene | `PRESENT_AT` edge to the scene's `event` node |
| What passes between two people | `INTERACTS_WITH` edge, one each way per scene |
| What happens; what somebody learns | `fact` node (`properties.kind`); `KNOWS_ABOUT` edges say who learnt it |
| `status` | candidate, confirmed, dismissed, and **superseded** (a later reading no longer says it) |
| `quote`, `source_type` + `source_id` (the brief's `source_ref`), `source_hash`, `model`, `story_time`, `branch_id` | new columns on both tables; `confidence` existed |
| The same thing read twice | `item_key`, set by a trigger, unique per (project, branch, key). For a fact: the scene, the kind and the quoted words, so rewording the description is not a new fact. |
| The scene as a place in the story | an `event` node, confirmed, because the scene is the writer's and was not "read" |
| What has been read | `scene_reads`: one row per scene text and model, with status, counts, reasons and tokens. No text. |

Rules held in the database rather than in the caller: a reading adds, refreshes or supersedes **candidates** only.
Confirmed, dismissed and hand-made items are never changed. If a kept item's line leaves the scene, it is marked for the
writer to look at. Candidates from scene sketches stay off the braid until kept.

**Departures:**

1. **Reading no longer starts by itself.** The phone used to call the extractor on leaving a chapter. Nobody saw the cost
   or the result. Now an edited scene shows as "edited since it was read", and the writer presses *Read what changed*.
   Same in both apps. An older phone app still calls the old route, which now sends nothing without a go-ahead.
2. **The go-ahead is enforced by the server, not only the screen.** It is per project and per model, for a number of
   scenes. If more become due than that, it asks again. The full read is refused until five scenes are read on that model.
3. **The old "Confirm extractions" screen is gone.** Its merge deleted the duplicate; the new one keeps it, dismissed,
   pointing at the survivor.
4. **A scene is tried three times, then set down** with its reason. "Try again" covers one request.
5. **Long chapters are cut into parts** of 12,000 characters at paragraph breaks and kept all or nothing. One scene is
   still one request.
6. **A renamed character keeps the old name as an alias**, or the next reading would offer it as somebody new.
7. **A scene with several live versions:** the newest is read and the rest are listed as not read (R0 review rule 6).
8. **Found on the way:** the phone's backup read each table in one request, which the database service cuts off at 1,000
   rows without saying. A record of 300 scenes passes that. It now pages, and reports an error if it comes up short.

## 6. Risks and limits

- **A true quote can still carry a wrong reading.** The check proves the words are in the scene, not that they mean what
  the item says. The confirmation step is what catches that. *Mark the other N as kept* makes it easy to skip looking.
- **The check is strict.** A model that changes one word, or cuts "Lamplighter's" to "Lamplighter", loses the item. That
  costs recall, and the trial should be judged for what is missing as well as what is wrong.
- **Keeping a relation, or a fact somebody learnt, also keeps the new names in it.** It follows, but it is not said on screen.
- **The writer's Characters list goes with every scene**, so nicknames can be matched. The gate counts it as the writer's text.
- **Paste the migration and deploy the function in the same sitting.** In between, the live (old) extractor expects
  indexes the migration replaces. It has no model set, so nothing should call it.
- **Limits are counted from StoryMap's own log.** Another app on the same key is not seen. The provider's refusal is
  then handled: wait a minute, and stop after five in a row.
- **Confirming 300 scenes by hand is a lot of work.** R6 should work from partly confirmed records and say so.

## 7. Numbers measured

- **Reading all 300 scene sketches**, by `scripts/r3-estimate.mjs`, from R0's measured 375,281 characters. 4 characters a
  token and 800 tokens back per scene are **assumptions** until five scenes are read; then the app uses the real figures.

| Model | Sent | Back | Time at the starting limits | Cost |
|---|---|---|---|---|
| Gemini (free tier) | 392,621 | 240,000 | 1.2 days | no price recorded |
| Groq, gpt-oss-120b (free tier) | 392,621 | 240,000 | 3.2 days | no price recorded |
| Mistral | 392,621 | 240,000 | 13 minutes | no price recorded |
| Claude Haiku 5.5 | 510,407 | 312,000 | 28 minutes | $0.21 |
| Claude Sonnet 5.5 | 510,407 | 312,000 | 28 minutes | $4.14 |

  Claude prices as read 2026-12-18 (R0). Free tiers are refused for the manuscript unless the writer records terms that
  say it is not trained on, or overrides by name.
- **Estimate against outcome, on stand-ins:** after the five-scene trial, the guess for the rest was within a quarter of
  what it took (a test).
- **Pacing:** at 10 requests and 24,000 tokens a minute, the busiest minute had 10 requests and 18,383 tokens. No refusal.
- **Discards, stand-in only:** 127 of 822 (15.5%): 126 planted, and one synthetic scene where somebody meets themselves.
- **Found, against the generator's own answers:** all 68 names in exactly the scenes they were put in; all 22 lessons, with
  who learnt them.

## 8. Questions for the writer, and what needs the writer

No question blocks me from writing code, but R3 cannot finish without these, in order:

1. Run the pre-check in the SQL Editor (it only reads). If every `ok` is true, paste `20261219_reading_record.sql`.
2. Deploy the function, then keys, terms and test calls: `audits/R2_WRITER_CHECKLIST.md`. Same sitting as step 1.
3. In the web app: ✦ Assistant, then **Reading**. Pick five scenes you know well and read them. (The phone gets the screen
   with the next update, which is held until a backup has been test-restored.)
4. Look at each one beside what was taken. Tell me what is wrong and what is missing. Then decide on the go-ahead.

## 9. Done-when checklist

| Item | State | Evidence |
|---|---|---|
| Five-scene trial shown to the writer | **Waiting on the writer** | the path works on synthetic scenes (section 2, browser) |
| No kept item has a quote missing from its scene | Proven on stand-ins | `r3_reading.mjs` C: all 785 kept items; fault 1 |
| Unchanged scene sends nothing; editing one re-reads only it | Proven on stand-ins | `r3_reading.mjs` D; fault "read scenes due again" |
| An interrupted run resumes without duplicates | Proven on stand-ins | `r3_reading.mjs` B and D: 656 relations, identical to an uninterrupted read |
| Project isolation | Proven on stand-ins | `r3_reading.mjs` D; `r3_record.mjs` F |
| Free tier refused unless overridden | Proven on stand-ins | `r3_reading.mjs` E |
| (Step 8) Full run | **Waiting on the writer** | — |

---

## Fixes after review (R3_REVIEW.md: PASS WITH FIXES, re-review yes; written 2026-12-20)

Where this section and the audit above disagree, this section is right. R3 is still **not done**: the trial waits on the
writer, and `R3_AUDIT_2.md` follows it.

| Fix | Commit | What | Lines |
|---|---|---|---|
| 1 | `8552e91` | `audits-private/` git-ignored, checked with `git check-ignore`; the review committed | +75 |
| 2 | `ac09615`, `16c225f` | the runner keeps a bad suite's output and starts Deno directly; `--repeat`, `--only`; `stress-suites.mjs` | +126 −46 |
| 3 | `01b999d` | `R3_WRITER_CHECKLIST.md`; the R2 checklist points to it | +70 |
| 4 | `35931ff` | the trial keeps what was thrown away; the writer marks what should have been kept; one private file | +283 −54 |
| 5 | `a33abd2` | marking many as kept asks first, with the count | +30 −10 |
| 6 | `45ba6ff` | `r3_old_app.ts` | +77 −1 |
| — | `c6e64c9` | found on the way: the studio page was 11px too tall when its tabs overflow, so its foot was cut | +2 −1 |

All pushed to `impact-build`. After them: `node scripts/run-all-tests.mjs` → `TOTAL 676 passed, 0 failed`, deno check and
tsc exit 0. `node scripts/r3-planted-faults.mjs` → `all 13 caught` (three new).

**Fix 1: the repository is public.** An anonymous request to GitHub's API for it answers 200. Nothing under
`canon-import/` is tracked. `Demo/Prose/Full_Manuscript.md` is tracked; it is the invented demo project, and none of the
eleven character names this repo's notes list appear in it. The notes themselves (`CLAUDE.md`, the handoff) do name the
saga and those characters, and are public.

**Fix 2: not reproduced, cause not found.** What I can say, and how:

- The failing run printed every suite as passed and both typechecks as exit 0. So one suite passed every check and its
  process then ended with something other than 0. The runner did not say which.
- I ran the old runner 20 times on the commit you reviewed: `20 of 20 runs clean`. `stress-suites.mjs` ran suites side by
  side, four at once, on the same commit: 225 endings (nine suites, 25 each) and 780 (thirteen suites, 60 each), all clean.
- It was not a crash that Windows recorded: the Application log has no `node` or `deno` entry from that morning.
- **It was not `r3_reading.mjs` hiding a leftover timer or request.** That suite ends with `process.exit(0)`, so unfinished
  work cannot change its result. `reading.ts` sets a timer in one place, between parts of a long chapter, and awaits it.
- Suspected, not shown: `npx`. Every Deno suite was started through it, so its own ending counted as the suite's. Deno is
  now found once and started directly. If that was not it, the next bad ending leaves its whole output in `test-output/`.

**Fix 4: how discards are kept.** `scene_reads` gained one column, `trial`. **This changes the migration after your
review**: one nullable `jsonb` column and two comments, nothing else (`git diff 77ec14c HEAD -- supabase/migrations`). The
pre-check is unaffected. The column is filled only for scenes read before the go-ahead: the model's raw answers, and each
thrown-away item with its reason. It is written before the scene is marked read, because a read scene is never sent again.
Every other read keeps numbers only (tested, and a planted fault). Backups made by the phone will include it.

Each trial scene now ends with *Thrown away*, with *Should have been kept* on every item, in both apps. The web's *Save the
trial's private file* writes the text, answers, decisions and discards to one file for `audits-private/`. Its `counts` hold no
text (tested) and are all the next audit will quote. Over a quarter of real items lost to the word check is said on screen.

- It also lists one kind of loss the discard rate never counted: a second relation between the same two people in a scene.
  The record holds one each way, so the rest were dropped without a word.
- The file is web only. The phone shows and marks the same items.

**Fix 5:** the confirmation gives the count, says nobody has looked at each, and starts on Cancel. Seen working in the
browser on the web; on the phone it is typechecked and checked by text only.

**Fix 6:** the test runs the real `index.ts` handler with the old app's own request. No go-ahead, a go-ahead for another
model, an unfinished trial, or no model at all: nothing leaves and nothing is written. With the go-ahead the same call is
seen to leave, so the silence is not an accident of the test.

**One correction to the review.** It says only the names that appear in a scene are sent. The writer's own Characters go with
**every** scene, whether or not they appear, so that a nickname can be matched (`namesFor` keeps anything with a `cast_id`);
only names learnt from reading are limited to the scene. The privacy gate counts the list as the writer's text.

**Still not verified:** any real model or scene; the phone screens on a device; the migration on the live database.
