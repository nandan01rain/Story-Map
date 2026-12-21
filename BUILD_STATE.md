# BUILD_STATE

Impact build (STORYMAP_IMPACT_BUILD_PROMPT.md). Updated after every numbered step. `last_commit` names the
step's own commit; the commit that updates this file follows it.

- **stage:** R8 (summaries, the always-loaded set, cost control), on synthetic data. R2 and R3 stay open, re-review yes, until the writer's real-data steps are done
- **step:** R8.0: reading what it stands on. R7 reviewed PASS WITH FIXES (no re-review), its one fix applied
- **status:** building R8. `20261221_branches.sql` **may be pasted now** (the reviewer's go, after the fix), then its after-check, then the function deployed again; not yet reported as done. R5's `20261220b_arcs.sql` and R6's `20261220c_change_check.sql` applied 2026-12-21
- **branch:** `impact-build`. Local `main` fast-forwarded to `6b825bb` (R1 with fixes) on 2026-12-18; `origin/main` still `63d859e`, never pushed.
- **last_commit:** R7 review fix 1
- **uncommitted_files:** none of mine (`reviews/R1_REVIEW.md` is committed with this file). Left untracked by the reviewer's answer (R0 review §5.3):
  `STAGE_A_AUDIT.md`, `STORYMAP_ASSISTANT_BUILD_PROMPT.md`, `STORYMAP_IMPACT_BUILD_PROMPT.md`,
  `STORYMAP_NEXT_BUILD_PROMPT.md`.
- **tests (last run 2026-12-21):** `node scripts/run-all-tests.mjs` → TOTAL 1478 passed, 0 failed; deno check and tsc exit 0. `node scripts/r7-planted-faults.mjs` → 29 of 29 (three missed at first, three tests added; the script takes ten minutes, or give it part of a fault's name). Do not run it beside the full suite: memory runs out
- **next_action:** R8 step by step, then its audit and `node scripts/wait-for-review.mjs R8 9`, then R9
- **when the writer says "keys are in":** `audits/R2_AUDIT_2.md` (capability reports, test-set scores, run log exactly as returned, per model three raw passing replies), then `node scripts/wait-for-review.mjs R2 9 REVIEW_2`. When the trial is done and its file is in `audits-private/`: `audits/R3_AUDIT_2.md` (counts only), then `node scripts/wait-for-review.mjs R3 9 REVIEW_2`.
- **decisions_taken:**
  - **R7 review notes.** R8: decisions with `source_kind` 'branch' are labelled as branch moves (or left out) when the assistant reads decisions; the kind stays `ruling`. R9: say in the whole-system checks that only database functions set `storymap.branch_moving`; time a compare and an adopt on the real server and at the larger size.
  - **R7 design:** a thing has one id everywhere, the main row's; a branch's copy is made when first changed and remembers what the main one said (`base`); adopting swaps the two wordings in place and lists what moved, so it can be undone, last one first; branching a change moves it. Record names cannot be renamed in a branch, a model proposes arcs only in the main story, and a branch of a branch is refused. No size limit is suggested; none is set. Prose is not touched.
  - **For R8 from R7:** a summary belongs to a branch (`branch_id`, null = main) and must go stale when what it was made from changes in that branch; read through `branch_here`, write through `branch_open`; new tables join `branches` in backup and restore.
  - **The writer, 2026-12-21: continue to R7, and from now on straight to the next stage** when a stage is reviewed PASS, or PASS WITH FIXES and the fixes are applied, without waiting for them. Same rules otherwise. "The audit must have no blanks."
  - **R6 review notes.** For R9: time a change that touches about 1,300 scenes on the real server (12.4 s in memory). A verdict the wording list misses becomes a list entry with a test. The meaning search stays off until Voyage's terms are recorded.
  - R6, for later stages: the search by meaning never flags, it hands places to the model; its cut-off (0.35, 20 places) is a guess until tried with real vectors. R9 times a check on a real server (about 7 s in memory at 323,000 words, over half of it `change_coverage`) and runs the model test set, now 26 requests, on a slow tier.
  - **The writer, 2026-12-20: continue to R6** on the synthetic corpus, same rules. "R6 must page past the 1,000-row limit, and its coverage report must count unconfirmed arcs, arcs not yet proposed per book, and scenes with carried or unknown story time. An empty result must never read as nothing breaks."
  - **R6 design:** a change is its own table (`changes`), not a kind of ruling: saving a ruling writes it to the decision record and every reader of rulings (the installed phone, the assistants) takes it as decided, while a change being checked is not. Each name in a change is marked "gone from there" or "something about them changes"; only the first lets code flag a scene by itself. Meaning search never raises a flag alone: it hands places to the reasoning net. A flag is closed only by the writer, with a reason, held by a database trigger, which also writes the decision. A flag dealt with is logged as `flag_dismissed` with `detail.to = resolved`: the installed phone app stops on a decision kind it does not know.
  - **R5 review notes.** For R6: the coverage report also says how many arcs exist, how many are confirmed and which books have had an arc pass; an empty answer is never "nothing breaks". For R9: the lookups over a second at ten times the size (`arc_sources` about 4.7 s) are measured on a real server in the scale test, not fixed before. On real text the arc pass needs R3's full read first. The model for arcs is chosen after the R2 test set, not on price alone.
  - R5: the arc pass uses the "Questions and checks" model until the writer decides ([DECIDE] in the audit); story time is never copied onto a line; a change check reads arcs only through `arcs_for_check`; lists are read to their end with `everyRow`. At ten times the size several lookups take 1 to 5 s in memory: look again in the large-size test.
  - **The writer, 2026-12-20: continue to R5** on the synthetic corpus, same rules; design it with R6's two needs in mind: page past the API's 1,000 rows, and count scenes whose story time is carried or unknown.
  - **R4 review notes for R6:** (1) page every call to the R4 functions, and test it past 1,000 rows; (2) the coverage report counts scenes whose `time_basis` is not `marked`, and says how many the writer has marked; (3) set no time limit until measured on the real server; (4) if the after-paste check says no for `scene_reads.trial` or the meaning index, tell the reviewer before R6.
  - `impact-build` is not merged to local `main` after R4's PASS: it carries R2 and R3, whose re-reviews are open.
  - **The writer, 2026-12-20: the stage gate is overridden for R4**, synthetic corpus only, without waiting for the R2 and R3 re-reviews; R5 to R8 the same if they say continue. Review each stage as usual; real-data proofs stay marked UNVERIFIED until they have run them.
  - **Deadline 25 December 2026 (the writer's plan ends).** Must finish: all stages built and tested on the synthetic corpus, project and branch isolation tests, the backup and restore round trip with every new table, the final audit. May slip: the 900k-word scale test (smaller is fine, say so) and the real-model proofs for R5 and R6.
  - R3's migration is applied and the function deployed (writer, 2026-12-20, about 13:02 IST). Never commit `.claude/settings.local.json`.
  - R4: the record is read only through `record_nodes` / `record_edges`; ordering lives only in `story_order`; what cannot be placed comes back with `side` null; `supersedes_id` added now, written first in R7.
  - **R3 review: PASS WITH FIXES, re-review yes.** Real scene text goes only in `audits-private/` (git-ignored; the GitHub repo is public), never in `audits/`, `reviews/`, the handoff or a commit message. If over about a quarter of real items are lost to the word check, report it as a recall problem and propose a fix; do not loosen the check. The migration is pasted only on the reviewer's go, after the pre-check.
  - **R3:** reading never starts by itself (the phone's call on leaving a chapter is gone); the go-ahead is per project, model and number of scenes, and the server enforces it; one shared source for both apps' screens, `mobile/src/lib/readingRecord.ts` → `reading-kit.js`.
  - **R2 review: PASS WITH FIXES, re-review yes.** Fix 1: R2_AUDIT_2 shows, per saved model, three raw replies that
    scored pass (one per question type), unedited, beside the scores; any wording the lists missed becomes a list entry
    with a new test. Fix 2: R3's provider-free parts may proceed on stand-ins; nothing needing a real model is marked
    done; the R3 audit says which parts ran on stand-ins. Gate default: the stricter one is kept (writer's answer via the
    reviewer). Phone over-the-air update: hold until a v7 backup has been test-restored into a throwaway project, or R9.
  - **R1 review: PASS WITH FIXES, no re-review.** Fix 1 (reading route gates its roster) first, then the stricter gate
    default (only a recorded "does not train" passes, on every tier; the writer may revert), then fixes 2–4 (notes).
    Deploy only after fix 1 passes and R1 is merged locally; no real keys or real indexing before then (writer's step).
  - R0 review: PASS WITH FIXES, no re-review. Fixes 2, 3, 5, 8 belong to R1; fixes 1, 4, 6, 7 are R3 design rules:
    1. branch-aware unique keys must be plain column lists (`NULLS NOT DISTINCT` on Postgres 15+, or `branch_id`
       not null with a fixed main value), proven by a test: same row upserted on main twice → 1 row, on main and a
       branch → 2 rows;
    4. R3's migration needs a pre-check that existing rows fit the new keys, a PGlite run with all existing checks,
       and a tested reverse script;
    6. R3 reads the newest live version of each sketch and lists every other live version as "not read" in the
       coverage report;
    7. facts get an idempotency key; a changed passage supersedes its old facts; `manual_override` and confirmed
       rows are never superseded automatically.
  - Proposals 1–9 of the R0 audit accepted (R0 review §4). Unmatched character names stay candidates and never
    create a character on their own. `handleIndex`'s project filter gets a test that a wrong project id returns nothing.
  - Branch rule: work on `impact-build`; merge to `main` locally only after a PASS; never push `main` without the
    writer. Every push is listed in the stage's audit.
  - Privacy gate default kept (R0 review §5.2).
  - Any script whose output an audit quotes is saved under `scripts/` (R0 review fix 8). `scripts/run-all-tests.mjs` runs every suite.
  - Privacy gate (R1.4): the capability test sends no writer text, so it runs before terms are recorded; the gate sits after it in engineFor. Paid tier with training unknown is allowed (the brief's default). The question route is never exempt as synthetic (its tools read the whole project). Not deployed: the live function is still the pre-R1 code until the writer deploys.
  - For R9 (R1 review fix 3): before any multi-user release, privacy terms and overrides move from `user_metadata` to a
    server-only table the client cannot write. Record it in R9's audit and handoff.
  - The web app has no table-level backup (only index.html's old in-memory Export); not widened in R1, reported in the R1 audit.
- **blocked_on:** nothing for R8. Open with the writer: the size at which a branch is offered, and how rewritten scenes are handled in a branch (R7 audit section 8); two or three changes whose effects they know, in `audits-private/`; keys, terms and the R2 test set; the five-scene trial
