# BUILD_STATE

Impact build (STORYMAP_IMPACT_BUILD_PROMPT.md). Updated after every numbered step. `last_commit` names the
step's own commit; the commit that updates this file follows it.

- **stage:** R1 — foundations
- **step:** 2 of 5 done (known-answer scaffold)
- **status:** in progress
- **branch:** `impact-build` (from `main` at `63d859e`). Pushes so far: `impact-build` only (see R1 audit §1).
- **last_commit:** `1c8a3d7` R1.2: known-answer scaffold (no cases; stand-in checker) and its self-test
- **uncommitted_files:** none of mine. Left untracked by the reviewer's answer (R0 review §5.3):
  `STAGE_A_AUDIT.md`, `STORYMAP_ASSISTANT_BUILD_PROMPT.md`, `STORYMAP_IMPACT_BUILD_PROMPT.md`,
  `STORYMAP_NEXT_BUILD_PROMPT.md`.
- **tests (last run 2026-12-18):** R0 baseline 281/281; check-line-endings 128 eol-only, 0 content; impact-tests/selftest.mjs 19/19; run.mjs "0 cases".
  only, 0 content (also with `GIT_CONFIG_NOSYSTEM=1`).
- **next_action:** R1 step 3 — add project_settings, health_marks, text_provenance, assistant_output_hashes, assistant_proposals to the phone backup and restore (and the web export if it carries tables), and add the project filter to handleIndex with a wrong-project test.
  `impact-tests/run.mjs` (stand-in impact check) and show it reporting "0 cases".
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
  - Any script whose output an audit quotes is saved under `scripts/` (R0 review fix 8).
- **blocked_on:** nothing.
