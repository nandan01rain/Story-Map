# R2 AUDIT — Keys, test calls and the model test set

Branch `impact-build`. Written 2026-12-18. **Status: done except real providers** — the keys and test calls are
yours, and none have been entered yet as far as I know.

## 0. Plain summary

- A one-page checklist tells you how to put the new assistant on the server, enter keys, record each provider's
  terms, and test each model.
- A fixed test of five made-up scenes and the same questions now scores any model you save: right shape, no
  praise or verdicts, no prose written for you, and quotes that really are in the scene.
- It sends only made-up text and none of the saga's own rules, so nothing of yours leaves when it runs.
- Both apps have a button to run it and show the last score per model.
- Nothing has met a real provider yet: that waits for your keys.
- R1's four fixes are done, and R1 is merged into your local `main` (not pushed).

## 1. What was built

R1 review fixes (listed in R1's audit too) and the merge:

| Commit | What | Lines |
|---|---|---|
| `6d29d8b` | R1 fix 1: the reading route gates its roster, title and viewpoint name | +131 −5 |
| `d43e3e1` | stricter gate default (only "does not train" passes) | +15 −16 |
| `32c3661` | R1 fix 2: what deploy turns off until terms are recorded | +34 −2 |
| `be29b5b` | R1 fix 3: privacy settings move server-side before multi-user (for R9) | +5 −0 |
| `6b825bb` | R1 fix 4: state records the verdict; R1 review committed | +82 −7 |
| — | **local `main` fast-forwarded to `6b825bb`** (`git fetch . impact-build:main`, 21:39); not pushed | — |

R2:

| Commit | What | Lines |
|---|---|---|
| `d6e9fc2` | R2.2: `test-set.ts`, `test-set-data.ts` (generated), `scripts/build-model-test-set.mjs`, `icarusSystem(canon, work)` in `agents.ts`, route `model-test` in `index.ts`, `r2_model_test_set.ts`; phone `assistant.ts` / `assistantStore.ts` / `AssistantSettingsScreen.tsx`; `studio.html` | +441 −5 |
| `2bc5d70` | R2.1: `audits/R2_WRITER_CHECKLIST.md`; `scripts/r2-test-set-size.ts`; `reviews/R1_FIXES_CHECK.md` committed | +75 −0 |
| `9eb912a` | handoff §67 | +34 −0 |
| (next) | this audit and the state | — |

Step order: the test set (step 2) was committed before the checklist (step 1) because the checklist points at it.

**Pushes**, all to `origin/impact-build`: `6d29d8b` 21:34, `d43e3e1` 21:37, `6b825bb` 21:38 (carrying `32c3661`,
`be29b5b`), `d6e9fc2` 21:46, `2bc5d70` 21:47, `e26e4ec` (this audit, with placeholder line counts) and its correction. `main` not pushed:
`origin/main` is `63d859e`; local `main` is `6b825bb`.

## 2. Proof

- `node scripts/run-all-tests.mjs` → `TOTAL 496 passed, 0 failed`; `deno check index.ts` exit 0; `tsc --noEmit` exit 0.
- `cd supabase/tests; npx -y deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net r2_model_test_set.ts`
  → 29/29:
  - five distinct scenes; every scene and title passes the gate as synthetic; the gate lets the run go with nothing
    recorded; the test prompt carries no fact about the real saga (no "six-book", "Canon Index", "year 800",
    "Author Rulings", "World Bible") and is Icarus's own rules; 18 items; each planted scene holds its needed line.
  - rules in code: "great" and "you're right" are verdicts, "turns right" and a question are not; a quoted
    scene sentence is not drafted prose, a new narrative sentence is, a question is not.
  - **stand-in that keeps the rules:** 18/18; pushback reported "not scored", not as passed; 18 requests counted;
    no request carried a saga fact or the key.
  - **stand-in that breaks each rule:** 0/18; no verdicts 5/18 (caught on all 13 that praise or judge); no drafted
    prose 13/18 (caught on every rewrite); quotes real 10/18 (invented quotes and missed lines caught).
  - **stand-in out of shape:** shape 0/18.
  - the route gates on exactly what it sends (`SENT_TEXTS`, exemptable) and logs as job `test`.
- Web, studio harness: after Save and test on Groq `openai/gpt-oss-120b` (fake client), "Run the test set (18 short
  requests, synthetic text only)" appears under the capability report.

## 3. Not verified

- **No real provider has been called** (step 3 waits on your keys). Capability reports and run-log numbers from real
  hosts: none yet.
- The web panel showing a result: the harness's fake client has no `model-test` route and sits in the private folder,
  so I did not rework it; the rendering is unrun. The phone panel: typechecked only.
- Whether the deployed function's two secrets are set (cannot be seen from outside).

## 4. Database

No migration, no database write. The score is kept in `user_metadata.assistant_config.test_scores`, written when
you press the button. Runs log to `assistant_runs` as job `test` (allowed by its existing check).

## 5. Departures from the brief

- **What the test sends:** not the agents' live prompt, but Icarus's rules with a synthetic canon note, because the
  live prompt carries facts about the saga (book count, canon structure), and tests send nothing of the real saga.
  The rules under test are the same text.
- **Five scenes, 18 items:** each scene gets the same three questions; the three planted scenes add one each.
- **Pushback** is not scored until R6, as the brief says; the report says so rather than leaving it blank.
- The model test runs on the **questions** model by default; `{job: 'reading'}` runs it on the reading model.

## 6. Risks

- The checks are lists and patterns: a model can soften or praise in words the list lacks. The score is a floor,
  not a guarantee.
- "No drafted prose" relies on the synthetic scenes' shape (sentences that start with a placeholder token). It is
  exact for this test set and not a general prose detector.
- Free-tier per-minute caps: each request is up to about 1,161 input tokens plus up to 1,200 output; at Groq's
  published 8K tokens a minute (unconfirmed) the 18 requests take several minutes, with 429 back-off.
- `CITED_SCHEMA` still has a `verdict` enum on findings (problem / false alarm / inconclusive); the checks read the
  free text, not that field. R6 removes it (R0 proposal, accepted).

## 7. Numbers measured

- `npx -y deno@2.9.6 run --allow-read scripts/r2-test-set-size.ts` → system 2,393 chars; schema 776; largest request
  4,643 chars ≈ 1,161 tokens; 18 requests ≈ 19,485 input tokens (4 chars a token), plus up to 1,200 output each.
- Scenes: 229, 141, 146, 195 and 159 words.
- Tests: 496 across all suites (467 after R1's fixes; +29).

## 8. Questions for the writer, and what needs you

What needs you (one line each):
1. Set the function's two secrets if not already set (`supabase/README.md` §2).
2. Deploy: `cd E:\StoryMap; npx supabase functions deploy assistant`.
3. Enter the Gemini, Groq and Voyage keys in Assistant settings (web).
4. Save and test a model for each job; confirm each data notice.
5. Record each provider's terms, Voyage's included, as you read them.
6. Run the test set for each saved model.
7. Send me the capability report and test-set lines, copied exactly.

Questions:
- Shall I publish the phone's over-the-air update so these screens reach the phone? (JS only; no rebuild.)
- The gate default is now the stricter one (only "does not train" passes). Keep it?

## 9. Done when

- [x] The checklist exists (`audits/R2_WRITER_CHECKLIST.md`).
- [x] The test set runs against the stand-in providers (29/29, three stand-ins).
- [ ] Real capability reports in this audit exactly as returned — **not yet: no keys entered.** Stage marked
      "done except real providers".

### Fixes after review (R2 review: PASS WITH FIXES, re-review yes)

- **Fix 1** — R2_AUDIT_2 will show, per saved model, three raw replies that scored pass (one per question type),
  unedited, beside the scores. Recorded in `BUILD_STATE.md`; nothing to build now.
- **Fix 2** — R3's provider-free parts start now, on stand-ins; the R3 audit will say which.
- **Fix 3** — checklist step 1.1: `npx supabase secrets list` shows which secrets are set, names only (`9d28003`).
- **Fix 4** — checklist step 1.3 says what the outside probe is (`37d3197`).
- Answers recorded: the stricter gate default stays; the phone update waits for a test restore of a v7 backup.
