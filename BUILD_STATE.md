# BUILD_STATE

Impact build (STORYMAP_IMPACT_BUILD_PROMPT.md). Updated after every numbered step. `last_commit` names the
step's own commit; the commit that updates this file follows it.

- **stage:** R1 — foundations
- **step:** 4 of 5 done (privacy gate)
- **status:** in progress
- **branch:** `impact-build` (from `main` at `63d859e`). Pushes so far: `impact-build` only (see R1 audit §1).
- **last_commit:** `c205a7f` R1.4: privacy gate -- recorded terms decide whether manuscript text leaves
- **uncommitted_files:** none of mine. Left untracked by the reviewer's answer (R0 review §5.3):
  `STAGE_A_AUDIT.md`, `STORYMAP_ASSISTANT_BUILD_PROMPT.md`, `STORYMAP_IMPACT_BUILD_PROMPT.md`,
  `STORYMAP_NEXT_BUILD_PROMPT.md`.
- **tests (last run 2026-12-18):** `node scripts/run-all-tests.mjs` → TOTAL 380 passed, 0 failed (incl. r1_privacy_gate 48/48, stageA_provider 62/62, r1_backup_tables 31/31); deno check and tsc exit 0. Web panel exercised in the studio harness (fake client); phone panel typechecked only.
- **next_action:** R1 step 5 — `scripts/make-synthetic-saga.mjs` (placeholder tokens only, every text starts with the synthetic marker, planted setups/payoffs and one planted change with known affected scenes, sizes 1x/2x/10x of the 64,973-word sketch set, answers in a separate file) and `scripts/test-synthetic-saga.mjs`. Then the R1 audit and handoff §66.
- **decisions_taken:**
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
  - The web app has no table-level backup (only index.html's old in-memory Export); not widened in R1, reported in the R1 audit.
- **blocked_on:** nothing.
