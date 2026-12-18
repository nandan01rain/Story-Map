# R1 AUDIT — Foundations

Branch `impact-build`. Stage R1 of STORYMAP_IMPACT_BUILD_PROMPT.md, after the R0 review (PASS WITH FIXES,
no re-review). Written 2026-12-18.

## 0. Plain summary

- The 128 files that looked changed were only line endings; a settings file now stops that for good.
- An empty place for your known-answer cases exists, with a runner that says "0 cases" until you add some.
- Phone backups now carry five more kinds of record; the index no longer reads across projects.
- Before any of your text goes to a provider, the terms you recorded for it decide: unrecorded, may train,
  or free with training unknown means your manuscript is not sent, unless you override for that provider.
- A fake saga in placeholder names can be made at three sizes, with its right answers kept separately.
- Nothing was written to the live database and nothing was deployed; the live assistant is still the old one.

## 1. What was built

Commits on `impact-build` since `main` at `63d859e`, R1 only (R0's `963f489`, `9ccfaa5` are in the R0 audit):

| Commit | What | Lines |
|---|---|---|
| `4b78d00` | R1.1: `.gitattributes`; `.gitignore` gains `.claude/settings.local.json`, `.claude/scheduled_tasks.lock`; `scripts/check-line-endings.mjs`; `reviews/README.md`, `reviews/R0_REVIEW.md`, `scripts/wait-for-review.mjs` committed | +171 −0 |
| `d0e09de` | state | +30 −22 |
| `1c8a3d7` | R1.2: `impact-tests/known_answers.json` (no cases), `impact-tests/run.mjs`, `impact-tests/selftest.mjs` | +168 −0 |
| `1a50f76` | state | +4 −4 |
| `a89fb86` | R1.3: phone backup v7 carries `project_settings`, `health_marks`, `text_provenance`, `assistant_output_hashes`, `assistant_proposals`; restore list and rules in `mobile/src/lib/restoreTables.ts`; `chunk-store.ts` scopes the index's `content_chunks` reads/deletes to the project; `supabase/tests/r1_backup_tables.mjs`; `scripts/run-all-tests.mjs` | +393 −48 |
| `0aca3c5` | state | +6 −7 |
| `c205a7f` | R1.4: privacy gate — `privacy.ts` (function), `privacyGate.ts` (phone), `assistant-kit.js` (web); enforced in `engine.ts`, `index.ts` (ask, index, graph; Voyage), `retrieval.ts` (says why meaning search is off); terms panels in `AssistantSettingsScreen.tsx` and `studio.html`; `r1_privacy_gate.ts`; `stageA_provider.ts` updated | +523 −12 |
| `49c65df` | state | +5 −4 |
| `5f61fca` | R1.5: `scripts/make-synthetic-saga.mjs`, `scripts/test-synthetic-saga.mjs`; `synthetic-out/` ignored | +407 −0 |
| `016f6ef` | handoff §66; `supabase/README.md` deploy status; R0's five measurement scripts under `scripts/r0-*.mjs` | +268 −0 |
| (next) | this audit and the state file | — |

**Pushes** (review fix 3), all to `origin/impact-build`, from `git reflog show origin/impact-build`:
`9ccfaa5` 20:38, `d0e09de` 20:55, `1a50f76` 20:56, `0aca3c5` 21:03, `c205a7f` 21:14, `49c65df` 21:14, `5f61fca` 21:19
(all 2026-12-18 +0530), then `016f6ef` and this audit's commit. `main` was not pushed: `origin/main` is still `63d859e`
(last push 2026-12-11 09:06, before this build), and local `main` is the same commit.

## 2. Proof

All run from `E:\StoryMap`. Nothing below touches the live project.

- **Everything:** `node scripts/run-all-tests.mjs` → `TOTAL 452 passed, 0 failed`; `deno check index.ts` exit 0;
  `mobile tsc --noEmit` exit 0. Before R1 the same suites totalled 281 (R0 §2.9).
- **Step 1, line endings.** `node scripts/check-line-endings.mjs` before: 128 files differ from their blob, all 128
  line endings only, 0 content. `git add --renormalize .` staged nothing but files I had edited (`.gitignore` at the
  time; today, re-run before the wrap commit, only `STORYMAP_CODEBASE_HANDOFF.md` and `supabase/README.md`, both
  mine) — no committed blob changed (review fix 5). Negative check: `git --attr-source=HEAD hash-object index.html`
  gives the committed blob `a447a2a…`; with the attributes from `9ccfaa5` (before `.gitattributes`) and the system
  `core.autocrlf` it gives `16303d6…`, i.e. the noise returns without the file. Working copies stay CRLF until their
  next checkout, which rewrites them to LF; an editor may ask once.
- **Step 2.** `node impact-tests/run.mjs` → `checker: stand-in … 0 cases … Nothing to run`, exit 0.
  `node impact-tests/selftest.mjs` → 19/19 (validation, scoring of found/missed/forbidden, exit codes, on placeholder
  cases held in memory; `known_answers.json` itself has no cases).
- **Step 3.** `node supabase/tests/r1_backup_tables.mjs` → 31/31: every table a migration creates is backed up or
  listed with a reason; `backup.ts` reads every table `restore` writes; restore rules run as PostgREST's upsert in
  PGlite against the real migrations (twice is once; an older backup never lowers a count or reopens a decided
  proposal); two planted failures caught; the index's chunk reads and deletes carry the project filter, with a
  wrong project returning nothing, and the source check fails against the pre-R1 `index.ts`.
- **Step 4.** `cd supabase/tests; npx -y deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net r1_privacy_gate.ts`
  → 48/48. The done-when cases: free tier with real-looking (placeholder, unmarked) text refused; the same with the
  override allowed; synthetic text allowed — each through `manuscriptGate` and through `engineFor`. Also: function,
  phone and web copies agree on 90 cases; the phone file equals the function file below its header; ask, index and
  graph gate before anything leaves, Voyage included. **Planted faults:** gate line removed from `engineFor` → 3 fail;
  web override wording changed → 2 fail; both restored, 48/48. `stageA_provider.ts` 62/62 (the gate step added).
  Web, in the studio harness (fake client, `?tab=assistant` → Settings): Voyage panel shows "unconfirmed … not sent";
  record Free / Not sure / "30 days" → "not sent: you recorded a free tier and did not find whether it trains";
  Override → the confirm text is exactly the override sentence → "sent: you overrode … on 2026-12-18"; Withdraw →
  "not sent" again; console: no errors.
- **Step 5.** `node scripts/test-synthetic-saga.mjs` → 72/72: at each size, words within 1% of target, every scene
  marked and passing the gate as synthetic, every word a token or from the fixed vocabulary, appearances equal to a
  scan of the text, every quote verbatim, flashbacks and forward time, arc order, and the change's layers, arcs and
  decoys recomputed from the text; determinism by hash; the saga file carries no answers; four planted faults
  caught; the command line writes `saga.json` and `answers.json` separately.
- **Fix 8.** `node scripts/r0-estimate.mjs` and `node scripts/r0-measure-sketches.mjs canon-import` reproduce R0's
  numbers (728,020 tokens; Haiku 5.5 $0.22 / Sonnet 5.5 $4.39 / Opus 5.5 $8.78; 300 sketches, 64,973 words, median 176,
  p90 414, max 1,195). They print numbers only.

## 3. Not verified

- The phone: the terms panel and the new backup tables are typechecked and tested in code, not run on a device.
  A restore of a v7 backup on the phone has not been done.
- `studio.html` was exercised against the harness's fake client only, not the live project.
- Nothing is deployed. The live function (deployed, version unknown) has no privacy gate and its index route is
  not project-scoped until `npx supabase functions deploy assistant` runs.
- No real provider was called (by rule). How Gemini, Groq or Voyage behave is R2's.
- Live indexes and row counts: not visible to the anon key (question 2 below).

## 4. Database

- **No migration in R1.** R0 proposal 4 (accepted): step 3's backup gaps are code; the index work needs columns R3
  adds, so it belongs to R3's migration.
- **No database write** of any kind. The only contact with the live project was R0's read-only probe (GET with the
  anon key; one OPTIONS and one unauthenticated POST to the function, which the gateway refused with 401).
- The privacy settings live in `user_metadata.assistant_config` (`provider_terms`, `manuscript_override`), written
  only when the writer presses Record or Override in Assistant settings. No schema change.

## 5. Departures from the brief

- **Where the gate sits:** after the data-notice and capability checks, before the key is read. The capability test
  sends none of the writer's text, so a model can be tested before terms are recorded.
- **The question route is never exempt as synthetic**, even for a synthetic question: its tools can read anything in
  the project, so what it would send is not known when the gate runs.
- **Voyage is gated too.** The brief names the data notice; Voyage had none and received the writer's text unasked.
  Now: index route refuses, question route falls back to exact words and says why.
- **Override wording is fixed and checked**: an override counts only if its stored sentence is exactly the one that
  names the risk for that provider, so a vaguer acceptance, another provider's, or one without a date does nothing.
- **Generator sizes** come out 0.5–0.6% under target (64,636 / 129,194 / 646,088 words against 64,973 / 129,946 /
  649,730): a scene stops a few words short rather than break a sentence. The test allows 1%.
- **Web**: the settings screen is in `studio.html` (index.html has none); index.html is unchanged in R1.

## 6. Risks

- The marker is a guard against accidents, not against the writer: pasting it onto real prose with placeholder
  tokens would make it look synthetic on routes that allow the exemption. Stated in `privacy.ts`.
- The privacy settings sit in account metadata the writer's own apps can write. Anything signed in as the writer
  could set an override without the screen; the gate cannot tell. Same trust boundary as Stage A's other settings.
- Until the function is redeployed, the live assistant runs without the gate and with the unscoped index route.
- `handleGraph` reads a clone of the request body for the gate; a malformed body gates on nothing and is then
  refused by extraction, as before.
- Working copies remain CRLF until checkout; an editor that saves CRLF is normalised by git and shows no change.

## 7. Numbers measured

- Tests: 452 passing across all suites (281 before R1): new `r1_backup_tables` 31, `r1_privacy_gate` 48,
  `test-synthetic-saga` 72, `impact-tests/selftest` 19; `stageA_provider` 61 → 62 (+1 for the gate step).
- Synthetic saga, seed `synthetic-saga-1`:

  | Size | Words | Scenes | Chapters | Arcs | Lessons | Flashbacks | Change: layer 1 / layer 2 / arcs | Made in |
  |---|---|---|---|---|---|---|---|---|
  | current | 64,636 | 290 | 56 | 27 | 50 | 11 | 19 / 2 / 1 | 148 ms |
  | 2x | 129,194 | 607 | 109 | 48 | 103 | 24 | 33 / 2 / 1 | 166 ms |
  | 10x | 646,088 | 3,059 | 556 | 212 | 512 | 94 | 42 / 2 / 1 | 719 ms |

  Scene lengths: median 170 words at every size (the sketches: 176); longest 1,193.
- Privacy gate: 90 cases compared across three copies, 0 differ.
- Line endings: 128 files, all line endings only; 0 content.

## 8. Questions for the writer

1. **Deploy?** The live function is pre-R1. When you want the gate live:
   `cd E:\StoryMap; npx supabase functions deploy assistant`. I have not deployed and will not without your word.
2. **Optional, read-only:** to settle live indexes and row counts, paste this in the Supabase SQL editor and send me
   the output (it reads only):
   `select tablename, indexname from pg_indexes where schemaname = 'public' order by 1, 2;`
   and
   `select relname, n_live_tup from pg_stat_user_tables order by 1;`
3. **Known-answer cases** go in `impact-tests/known_answers.json` whenever you have them; none are invented.
4. **The gate's default** (paid with training unknown is allowed; free with training unknown is not) is easy to
   change in one function in three files. Keep it?

## 9. Done when

- [x] `impact-build`, `BUILD_STATE.md`, `audits/`, `reviews/` exist; `.gitattributes` in its own commit (`4b78d00`).
- [x] Scaffold runs and reports "0 cases"; schema fields `id`, `change`, `applies_from`, `must_flag` (`{ref, why}`),
      `must_not_flag`, `note`; no cases invented.
- [x] Index and backup fixes in code; no migration needed (R0 proposal 4).
- [x] Privacy gate shown in both apps (provider, tier, training, retention as last recorded; "unconfirmed" until then)
      and enforced in the function.
- [x] Gate test: free tier + real-looking text refused; with override allowed; synthetic allowed.
- [x] Generator makes three sizes; planted answers in a separate file.
- [x] Typecheck clean (function and phone); all suites pass.
- [ ] Phone checked on a device — not done (section 3).
- [ ] Deployed — not done, waits for the writer (question 1).

### Fixes after review (R0 review, the four that belong to R1)

- **Fix 2** — `.claude/settings.local.json` (and `.claude/scheduled_tasks.lock`) in `.gitignore`: `4b78d00`.
- **Fix 3** — every push listed (section 1); `main` not pushed.
- **Fix 5** — `.gitattributes` proof: renormalize staged no committed blob; working copies rewritten to LF on next
  checkout (section 2, step 1).
- **Fix 8** — scripts quoted by an audit saved under `scripts/` (`scripts/r0-*.mjs`, `016f6ef`); every R1 proof is a
  committed script.
- Fixes 1, 4, 6, 7 are R3 design rules, recorded in `BUILD_STATE.md` and carried to R3.

### Fixes after review (R1 review: PASS WITH FIXES, no re-review)

- **Fix 1 — the reading route gates everything its prompt carries** (`6d29d8b`). The extraction prompt carries the
  passage, title, viewpoint name and the project's character roster with aliases; the gate saw only title and passage.
  It now runs inside `handleExtractGraph`, after the roster is read and before anything is written or sent, as a
  required argument. Names that are only placeholder tokens (`isPlaceholderName`, added to all three copies) keep the
  synthetic exemption; any other name defeats it, and the recorded terms decide. Test first: 7 new checks in
  `r1_privacy_gate.ts` (a stand-in database with a non-placeholder roster, a stand-in `fetch` recording what leaves)
  failed on the unfixed handler — "synthetic passage, a real-looking roster, nothing recorded: … status 200, 1
  request(s)" — and pass after. Other routes: the question route was already never exempt; the index route embeds
  only `content` and gates title and content; the test route sends none of the writer's text. The synthetic saga's
  titles now carry the marker and a token, so they still pass. `r1_privacy_gate` 59/59, `test-synthetic-saga` 75/75.
- **Stricter default** (`d43e3e1`), per the review's section 4 until you decide: training not known is refused on every
  tier, paid included; only a recorded "does not train" lets manuscript text go. One line in each copy to revert.
  `r1_privacy_gate` 60/60.
- **Fix 2 — what happens after deploy.** Once the function is redeployed, meaning search and indexing stay off until
  you record Voyage's terms (or override) in Assistant settings, and reading and questions refuse manuscript text
  until each model provider's terms are recorded. That is the gate working, not a breakage. Also in handoff §66.6.
- **Fix 3 — the privacy settings live in `user_metadata`**, which the signed-in account can write: fine for one writer,
  not for a multi-user release. Recorded in handoff §66.6 and in `BUILD_STATE.md` for R9: before any multi-user
  release, terms and overrides move to a server-only table the client cannot write.
- **Fix 4 —** `BUILD_STATE.md` records the verdict.
- All suites after the fixes: 467 passed, 0 failed; `deno check` and `tsc` clean.
