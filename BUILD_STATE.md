# BUILD_STATE

Impact build (STORYMAP_IMPACT_BUILD_PROMPT.md). Updated after every numbered step. `last_commit` names the
step's own commit; the commit that updates this file follows it.

- **stage:** R2 reviewed PASS WITH FIXES, **re-review yes** (waits on real capability reports); R3's provider-free parts started per R2 review fix 2
- **step:** R2 review fixes 3 and 4 done (`9d28003`, `37d3197`); R3 design and migration next
- **status:** R2 open until the writer's keys (then `audits/R2_AUDIT_2.md` and `node scripts/wait-for-review.mjs R2 9 REVIEW_2`); working on R3 on stand-ins meanwhile
- **branch:** `impact-build`. Local `main` fast-forwarded to `6b825bb` (R1 with fixes) on 2026-12-18; `origin/main` still `63d859e`, never pushed.
- **last_commit:** `37d3197` R2 review fix 4 (this state commit follows)
- **uncommitted_files:** none of mine (`reviews/R1_REVIEW.md` is committed with this file). Left untracked by the reviewer's answer (R0 review §5.3):
  `STAGE_A_AUDIT.md`, `STORYMAP_ASSISTANT_BUILD_PROMPT.md`, `STORYMAP_IMPACT_BUILD_PROMPT.md`,
  `STORYMAP_NEXT_BUILD_PROMPT.md`.
- **tests (last run 2026-12-18):** `node scripts/run-all-tests.mjs` → TOTAL 496 passed, 0 failed (incl. r2_model_test_set 29/29, r1_privacy_gate 60/60); deno check and tsc exit 0.
- **next_action:** R3 step 1 (design note for the audit's section 5) and step 2 (migration draft, pre-check, reverse script; PGlite only, not applied). When the writer says keys are in: write R2_AUDIT_2 with the capability reports, test-set scores and run log exactly as returned, plus, per model, three raw replies that scored pass (one per question type), unedited; then wait with `REVIEW_2`.
- **decisions_taken:**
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
- **blocked_on:** R2 re-review on the writer's keys. R3's five-scene trial and first real read wait on real capability reports and the writer.
