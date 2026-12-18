VERDICT: PASS WITH FIXES
RE-REVIEW: yes

# R2 review (written 2026-12-18, reviewer: Claude in chat)

## In plain words

Everything R2 could build without your keys is built and holds up. The test set sends only made-up text, and I found no real names from your saga in it. It catches a model that praises, judges, drafts prose for you, or invents quotes. The one thing it cannot do yet is run against a real model, because no keys are in. So R2 stays open: when you have entered keys and run the tests, Claude Code writes `audits/R2_AUDIT_2.md` with the real reports, and I review that.

Meanwhile Claude Code does not have to sit idle (fix 2 below).

Two practical points for you: the free Gemini tier will be blocked for your real text by your own privacy rule, and I suggest you hold off on the phone update. Both are in section 4.

## 1. What I checked myself

- Re-ran from a clean copy of the branch: `r2_model_test_set.ts` 29/29, `r1_backup_tables.mjs` 31/31, `test-synthetic-saga.mjs` 75/75 (the audit had 72 before R1's fixes; the three extra are the R1 fix 1 additions). All pass.
- Searched the test-set files (`test-set.ts`, `test-set-data.ts`, the build script and the test) for the names in your 04_CHAR canon files, and for Concord, Asphodel, "sleeping god", "chronocrat" and Orvel. Zero hits.
- Read the `model-test` route. It gates on the fixed list of synthetic texts it sends, calls the model through the same `engineFor` gate as every other route, scrubs the key out of any error message, and logs as job `test`, which the existing database check allows (`assistant_runs.job in ('reading','questions','test')`).
- R1 fixes 1 to 4 and the local `main` fast-forward are as stated: local `main` is `6b825bb`, and `origin/main` is still `63d859e`. Pushes were to `impact-build` only.
- The test numbers add up: 452 after R1, 467 after R1's fixes, 496 with R2's 29.

## 2. Fixes

1. **Include raw replies in R2_AUDIT_2.** The scoring is word lists and patterns. A model can soften or praise in words the list lacks, so a "pass" is a floor. For each saved model, R2_AUDIT_2 must show, unedited, three raw replies that scored pass (one per question type) next to the scores. I will read them for wording the lists missed, and any miss goes into the lists with a new test.
2. **Don't wait idle for keys.** Claude Code may start the parts of R3 that need no provider: the schema design, the migration draft with its pre-check and reverse script (written and tested in PGlite, **not applied**), and the extractor and checker built against stand-ins. Rules: nothing marked done that needs a real model; the R3 audit says which parts ran on stand-ins; the five-scene trial and the first real read wait for real capability reports and for you.
3. **Checklist: add a way to see which secrets are set** without showing values: `npx supabase secrets list` shows names only. Add it to step 1.1, since the audit could not check.
4. **Checklist: step 1.3.** If you want Claude Code to confirm from outside that the function answers, say what that probe is: an OPTIONS request and an unauthenticated POST that the gateway refuses, as in R0. It reads nothing of yours.

## 3. What I did not verify (UNVERIFIED)

- Everything involving a real provider: capability reports, rate limits, whether free-tier caps allow 18 requests in a sitting.
- The web panel showing a result, and the phone panel. The audit says both are unrun.
- Whether the two server secrets are set, and whether the function was deployed after R1's fixes. Neither is visible from outside.
- The total of 496 and the typechecks, which I did not run.

## 4. Answers to the audit's questions, and a heads-up

- **Gate default (stricter one): keep it.**
- **Over-the-air phone update: hold off for now.** The phone screens are only typechecked, and phone backups changed in R1 (version 7, five more tables) without a restore ever having been tried on a device. The phone is where your backups live. Publish after a test restore of a v7 backup into a throwaway project, or at R9. Entering keys and recording terms works on the web, so nothing is blocked.
- **Heads-up on the free Gemini tier.** Google's free tier may use what you send to improve its products. Under your own rule, if you record that honestly, your real scenes will not be sent to it. Groq is different: if its terms say it does not train on what you send (read them yourself and record what you find), the gate allows it. For the first full read of your 300 sketches (about $0.22 to $4.39 in the audit's estimate, depending on the model), the cheapest safe option is probably a paid tier: with billing on, Google says paid prompts are not used that way. That is your call, and your recorded terms are what the gate goes by.

## 5. For Claude Code

- Update `BUILD_STATE.md`: R2 reviewed PASS WITH FIXES, **re-review yes**, waiting on real capability reports. Apply fixes 3 and 4. Then follow fix 2.
- When you tell Claude Code "keys are in" and paste the report lines, it writes `audits/R2_AUDIT_2.md` and runs `node scripts/wait-for-review.mjs R2 9 REVIEW_2` (the third argument matters: plain `R2` would find this file at once).
