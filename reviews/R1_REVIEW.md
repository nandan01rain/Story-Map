VERDICT: PASS WITH FIXES
RE-REVIEW: no

# R1 review (written 2026-12-18, reviewer: Claude in chat)

## In plain words

R1 is solid and the proof is real: I re-ran six of its test suites from a clean copy of the branch and every number matched. The line-ending noise is fixed, the backup now carries the five missing tables, the index no longer reads across projects, and the privacy gate does what it says for the cases it tests.

One real hole in the privacy gate needs fixing before you enter any real keys. The "synthetic text is exempt" rule checks only the text of the request. For the reading route, the request also carries the **list of known characters taken from your real project** (`Known characters in this saga: ...`). So a request with synthetic text and a real project would still send your real character names to the provider, and the gate would call it fine. Fix 1 below closes it. It is a small fix, and I will check it in the R2 audit.

Two decisions are yours, and I recommend answers to both (section 4).

## 1. What I checked myself

From a clean copy of `impact-build` (`git archive`, so Claude Code's working folder was not touched), then `npm install` of the test dependency:

| Suite | Audit says | I got |
|---|---|---|
| `r1_backup_tables.mjs` | 31 | 31 passed, 0 failed |
| `stage2_rulings.mjs` | 30 | 30 passed |
| `stageA_keys.mjs` | 24 | 24 passed |
| `scripts/test-synthetic-saga.mjs` | 72 | 72 passed |
| `impact-tests/selftest.mjs` | 19 | 19 passed |
| `r1_privacy_gate.ts` (Deno) | 48 | 48 passed |

From the repo itself:

- The commits match the audit's table, and nothing outside the stated files changed.
- `.gitattributes` is as described. `.claude/settings.local.json` and `.claude/scheduled_tasks.lock` are in `.gitignore`. R0 fixes 2, 3, 5 and 8 are done, and fixes 1, 4, 6 and 7 are written into `BUILD_STATE.md` as R3 rules.
- `origin/main` and local `main` are both still `63d859e`. Only `impact-build` was pushed.
- The gate is enforced inside the function: `engineFor` calls `manuscriptGate` before it reads the key, and the index route gates Voyage before anything is embedded. If `texts` is left out, the gate does not exempt anything, so it fails closed.
- The graph route embeds the same text it gates (`content` from the body), so a fake `content` cannot hide a real chapter. That part is sound.

## 2. Not verified by me (UNVERIFIED)

- The 452 total, `deno check` and the phone `tsc`. I ran only the suites in the table.
- The phone screens, the backup restore on a device, and the `studio.html` panels. The audit says so itself.
- That the deployed function is still the old one. The audit says it is. I did not call it.
- Any live provider behaviour. Correctly left to R2.

## 3. Fixes

**1. (Important) Gate everything the model call sends, not only the body text.** `extract-graph.ts` builds the prompt from `content` plus a character roster read from your project's graph (`rosterText`, lines 153 onward) plus the title, book, act and viewpoint name. The gate sees only `title` and `content`. Under the synthetic exemption, real character names and aliases leave your machine.
   - Make the check happen where the full prompt is known: after the roster is read, gate on `rosterText` and the other fields as well. A real roster is not synthetic, so the exemption then fails, and an empty roster passes.
   - Add a failing-case test first: synthetic `content`, a project with a real-looking roster, expected result refused. Show it failing on the current code and passing after the fix.
   - Look for the same pattern on every route that adds project context to what the writer typed. The question route is already never exempt, which is the right model.

**2. Say what happens after deploy.** After the next deploy, meaning-search and indexing stay off until you record Voyage's terms in Assistant settings, because the gate refuses unrecorded terms. That is the intended behaviour, but the audit should tell you so, so it doesn't look like a breakage.

**3. (Record, don't build yet) The privacy settings live in `user_metadata`, which the signed-in user can write.** Fine for one writer. It is not fine for a published app: a bug or script on the client could flip an override. Add to the R9 notes and the handoff: "before any multi-user release, terms and overrides move to a server-only table the client cannot write".

**4. The audit's own `BUILD_STATE.md` line should record the verdict:** R1 reviewed PASS WITH FIXES, fix 1 first in R2.

## 4. Your decisions

- **Gate default (audit question 4).** Right now "paid tier, training unknown" is allowed. Your stated top concern is that unpublished work never trains anyone's model. I recommend tightening it: allow only when you have recorded that the provider does **not** train on what is sent, for free and paid alike. It is a one-function change in three files. This is your call; until you answer, Claude Code should make the stricter change, since you can revert it.
- **Deploy (audit question 1).** Deploy after fix 1 passes its test and R1 is merged to `main` locally. Do not enter real keys or index real text before then, because the live function has neither the gate nor the project filter. The command is in the audit: `cd E:\StoryMap; npx supabase functions deploy assistant`. I will not run it.

## 5. Answers to the audit's questions

1. Deploy: after fix 1, as above.
2. The two read-only queries (indexes and row counts): still optional. They would settle R0's open items. Paste the output into chat when convenient.
3. Known-answer cases: yours to write, whenever you have them. I can help draft a first few from the canon, as proposals you confirm, if you want.
4. Gate default: see section 4.

## 6. Going into R2

- Order: fix 1 and its test, then the gate default change, then R2 as briefed (keys, capability tests, the model test set on synthetic scenes).
- After fix 1, merge `impact-build` to local `main` only if R1's suites and fix 1's test all pass, and list the merge in the R2 audit.
- R2 is where you enter keys. Those steps need you; Claude Code should list each one in the audit's "what needs the writer" section, one line each.
- Update `BUILD_STATE.md`, then run `node scripts/wait-for-review.mjs R2 9` once the R2 audit is written.
