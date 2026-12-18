VERDICT: PASS WITH FIXES
RE-REVIEW: no

# R0 review (written 2026-12-18, reviewer: Claude in chat)

## In plain words

R0 is good work. It is honest about what it could not see, it caught a mistake in my own brief, and nothing in the product was touched. You can start R1. Make the fixes in section 3 as part of R1; I will check them in the R1 audit, so R0 does not need a second review.

The most important finding: the 300 scene sketches are about 65,000 words, not the 11,000 my brief said. That mistake was mine. The 11k figure came from the title-and-label text in the JSON file, not the sketch bodies. The cost estimate in the audit is built on the right number, and it is still small (about $0.22 on the cheapest paid model for a full first read).

## 1. What I checked myself

Read-only, from the repo on your machine:

| Claim in the audit | What I found |
|---|---|
| Only `audits/R0_AUDIT.md`, `audits/README.md` and `BUILD_STATE.md` were committed | Matches `git show --stat`. 963f489 adds the two audit files, 9ccfaa5 adds the state file. No tracked file changed. |
| Line endings: 128 files, no real changes | Matches. 124 CRLF plus 4 mixed in the working copy, and the index is all LF. The count of LF files went from 113 to 116, which is the three new files, as expected. |
| `deploy/storymap-local.bat` is the only file that needs CRLF | Matches. No `.cmd`, `.ps1`, `.sh` or `.reg` files are tracked. |
| `upsertFact` is a plain insert, so a re-read duplicates facts | Confirmed in `extract-graph.ts` (line 388 onward). |
| `handleIndex` reads and deletes `content_chunks` without a project filter | Confirmed in `index.ts` (lines 163, 182, 209). |
| The cost arithmetic | Re-worked by hand for Haiku, Sonnet and Opus from the stated token counts and prices. It comes out the same. |

## 2. What I could not check (UNVERIFIED by me)

- The 281 passing tests and the two clean typechecks. I did not re-run them. They are Claude Code's own results.
- The live database probes. They need the anon key and the live project, and I did not repeat them.
- The Anthropic, Groq and Gemini prices and limits. The audit marks the Groq and Gemini ones unconfirmed, which is right. I did not check the Anthropic page.
- The 65k-word count itself. The audit's method (cutting from the 05 files the way the loader does) is sound, but I did not repeat it.
- Live row counts, live indexes, whether any key is stored, and whether `content_chunks` is empty. The audit says so too.

## 3. Fixes to make in R1

1. **Do not use an expression-based unique key for branches (audit proposal 5).** The code upserts with `onConflict: 'source_type,source_id,chunk_index'`, which needs a unique constraint on exactly those columns. A key built on `coalesce(branch_id, <zero uuid>)` is an expression index, and a column-list upsert cannot use it. Choose one of these in R3's design and prove it in a test before any paste:
   - a unique constraint that includes `branch_id` and uses `NULLS NOT DISTINCT` (Postgres 15 or later), or
   - `branch_id NOT NULL` with a fixed default for main.
   The proof is a test that upserts the same row twice, once on main and once on a branch, and gets one row and two rows respectively.
2. **Add `.claude/settings.local.json` to `.gitignore` in R1 step 1.** It is untracked and was not in the audit's list of untracked files. It holds your project's public anon key inside permission strings, plus broad permissions such as `git push *`, `git add *` and `git restore *`. The anon key is public by design (the apps ship it), so this is not a leak, but the file should never be committed.
3. **Say whether anything was pushed.** `origin/impact-build` exists on GitHub, so the branch was pushed. The audit does not mention it, and the brief does not authorise pushing. Pushing the branch is harmless here, since the audit holds only counts and no story text. From now on:
   - the audit lists every push;
   - `main` is never pushed without the writer's say-so.
   I will add this rule to the brief.
4. **R3's single migration needs a safety plan.** It will add columns, add indexes and rebuild unique keys on tables that already hold rows. Before it is pasted, the audit must show:
   - a check that no existing rows would break the new keys;
   - the same migration run against the PGlite test harness together with all 281 existing checks;
   - a reverse script, written and tested.
5. **The `.gitattributes` step needs this proof:** run `git add --renormalize .` and show that `git status` lists only `.gitattributes`. If any other file shows up, stop and report it. Say in the audit that your working copies will be rewritten to LF on the next checkout, and that open editors may ask about it.
6. **R3 must never silently drop a sketch version.** Proposal 2 reads only the newest live version of a sketch. A sketch can hold several live versions on purpose, and those may be alternates, which is exactly what R7 branches are for. So: read the newest live version for the main record, and list every other live version in the coverage report as "not read". That is a default. It is your call whether the other versions should be read too.
7. **R3 needs an idempotency key for facts**, so a re-read of an unchanged passage adds nothing and a changed passage supersedes its old facts instead of duplicating them. Rows with `manual_override` or confirmed status must never be superseded automatically.
8. **Keep the proof honest.** The line-ending proof in 2.2 describes a loop and its result, but the script itself is not in the audit. For R1, save any script whose output you quote under `scripts/` or paste its text, so I can check it.

## 4. Proposals 1 to 9 in section 5 of the audit

| # | Verdict |
|---|---|
| 1 Use the measured 65k | Accepted. Brief to be corrected. |
| 2 Newest live version, saga-wide `treatments.position` order | Accepted, with fix 6. |
| 3 One roster, tied to `storyboard_cast` by `cast_id` | Accepted. Unmatched names stay as candidates and never create a new character on their own. |
| 4 R1 step 3 is code only, indexes go to R3 | Accepted. |
| 5 Branch in every unique key | Accepted, but see fix 1 for how. |
| 6 Add the project filter to `handleIndex` | Accepted. Add a test that a wrong project id returns nothing. |
| 7 R3 replaces the graph writer | Accepted, with fix 7. |
| 8 Remove `verdict` from the answer schema in R6 | Accepted. |
| 9 Correct the "not deployed" docs | Accepted. Do it in R1's handoff section, and mark each fact it states as checked or unchecked. |

## 5. Answers to the audit's questions

1. Branch rule: work on `impact-build`, merge to `main` locally only after a PASS, no push of `main` without the writer.
2. Privacy gate: keep the default (block manuscript text for free tiers whose terms allow training). It is easy to revert.
3. Untracked files: leave the briefs and `STAGE_A_AUDIT.md` uncommitted. Commit `reviews/` and `scripts/wait-for-review.mjs` with the R1 step 1 commit, since the loop depends on them.
4. Newest live version of a sketch, with the other versions listed as unread (fix 6).

## 6. Going into R1

- Order inside R1: `.gitattributes` and the `.gitignore` entry as their own commit first, then the rest.
- Backup additions: `project_settings`, `health_marks`, `text_provenance`, `assistant_output_hashes`, `assistant_proposals`, as the audit proposes. `content_chunks`, `assistant_keys`, `assistant_runs` and `journal_pages` stay out, for the reasons given.
- One small optional request for the writer, not blocking: run the audit's `pg_indexes` query in the SQL editor, plus plain row counts for `content_chunks`, `graph_nodes`, `graph_edges`, `treatments` and `chapters`, and paste the results into chat. That closes the gaps in section 2 above.
- Update `BUILD_STATE.md` with the verdict and run `node scripts/wait-for-review.mjs R1 9` after the R1 audit is written.
