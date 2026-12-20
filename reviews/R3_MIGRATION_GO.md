# R3 migration: reviewer's go (not a stage verdict)

Date: 2026-12-20, about 12:58 IST.

**Go: paste `supabase/migrations/20261219_reading_record.sql`, then deploy the function in the same sitting.**

## Pre-check rows the writer sent (read-only check, all ok)
- Postgres 17.11 (needs 15 or later): ok
- same character, place or faction twice in one project: 0
- same chapter's event twice: 0
- same relation twice: 0
- rows there now: 28 nodes, 62 edges (for the record)

## What I looked at since the R3 review
- Commit `35931ff` changed the migration by six lines: a nullable `trial jsonb` column in the `create table` of `scene_reads`, plus comments. Nothing else in the file changed. The reverse script is unchanged and still leaves `scene_reads` in place.
- The column is null on every row except the five-scene trial. It holds scene text, so it sits under the same row rule as the rest of `scene_reads` (own rows only). It is only ever read back to the writer to build the private file in `audits-private/`.

## Not verified
- I did not re-run the test suites after commit `35931ff`; the figures are Claude Code's.
- The pre-check does not say whether `scene_reads` already exists. The migration says `create table if not exists`, so if a table of that name was created earlier, the new column would be skipped silently. If the trial step later fails on a missing `trial` column, tell the reviewer.
