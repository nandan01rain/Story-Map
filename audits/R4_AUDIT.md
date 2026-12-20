# R4 AUDIT — Query layer (exact lookups, no model)

Branch `impact-build`. Written 2026-12-20. **Status: built and proven on the synthetic saga; not run on the live
database or on any real scene.** Started before the R2 and R3 re-reviews on the writer's explicit word (below, section 5).

## 0. Plain summary

- The app can now answer plain questions about your story exactly, without any AI: which scenes someone is in from a
  certain point on, what a character knows by then, everything about one person in order, and where certain words appear.
- It goes by when things happen, not the order they are told. Flashbacks are recognised and never treated as mistakes.
- When it cannot tell whether a scene is before or after, it says so instead of leaving the scene out.
- A scene sketch can now say when it happens, as a chapter already could. Both apps have a place for it.
- All of it was tested on a made-up saga at today's size, twice that and ten times that, and every answer was right.
- There is nothing to see yet beyond that one field. These lookups are what the change check (R6) will stand on.
- From you: one database paste, after the reviewer's go (section 8).

## 1. What was built

| Commit | What | Lines |
|---|---|---|
| `214f523` | the reviewer's `R3_MIGRATION_GO.md`, as filed | +20 |
| `aad4c03` | `20261220_query_layer.sql`, its reverse script, the check to run after pasting; `r4_queries.mjs`, `synthetic_record.mjs`, `r4-planted-faults.mjs`; the harness and the runner know of them | +699 −1 |
| `d3f0e52` | `treatments.story_time` in both apps: phone (scene's dot menu), web (button beside Rename); a chapter made from a sketch takes it along; service worker cache v23 | +61 −10 |
| (next) | this audit, handoff §69, `CLAUDE.md`, state | — |

**Pushes in R4** (all to `impact-build`): those four. `main` not pushed. Nothing deployed, no over-the-air update.

## 2. Proof

`node scripts/run-all-tests.mjs` → `TOTAL 731 passed, 0 failed`; deno check and tsc exit 0. (It runs R4 at the current
size only: 55 checks.)

`node r4_queries.mjs` (all three sizes, in `supabase/tests`) → `79 passed, 0 failed`. At each size the saga goes in through
R3's own `record_reading`, then:

| Check | current | 2x | 10x |
|---|---|---|---|
| scenes / relations in the record | 290 / 5,012 | 607 / 11,070 | 3,059 / 57,435 |
| `entity_scenes` equals the planted list, in story order | all 68 names | 63 of 126 names | 107 of 637 names |
| the planted change: exactly its scenes, none set before it | yes | yes | yes |
| `entity_scenes` from three other points | 34 names | 32 | 40 |
| `knowledge_as_of` at three times each | 28 of 28 characters | 56 of 56 | 56 of 276 |
| `entity_timeline`: each appearance once, in order | 34 names | 32 | 40 |
| `story_order`: every scene in the order it happens | equal | equal | equal |
| `terms_scenes`: twelve words | equal | equal | equal |

Every one of these was equal. The planted answers are computed by the generator from what it wrote, not by these functions.

Then, at a small size: scene sketches as the source; from a scene instead of a time; no story times at all; a time asked
of scenes with none; carried times, held against a copy of the rule in `chronology.ts`; sketch against chapter; set-aside and trashed scenes;
a Characters id; a folded name; unconfirmed and dismissed items; the word matcher. Branches: an empty branch equals main;
a branch's changes show there and only there; **main answers row for row the same afterwards**; what main gains later
reaches the branch. Projects: the same saga in two projects, nothing crosses. Accounts: another account sees nothing;
nobody signed out may call any of the nine. The migration twice; its refusal without R3 or the rulings; the reverse.

`node scripts/r4-planted-faults.mjs` → `all 15 caught`. Its first run missed two (one project's rows in the record itself;
permission when signed out). Both were gaps in the tests, now covered.

**In the browser** (harness, synthetic scenes): set a time, a word instead of a number (refused, nothing changed), cancel,
clear. The next scene reads as carried from the one set.

## 3. Not verified

- **UNVERIFIED on real data:** any real scene, and the live database. The timings are from an in-memory Postgres.
- The phone's new field: typechecked, not seen on a device.
- At 2x and 10x, `entity_scenes` and `entity_timeline` were checked on samples of the names, as the table says.
- The meaning index. R0 found it in the migration file; nobody has yet seen it in the live database. The check file asks.

## 4. Database

- **Pending:** `20261220_query_layer.sql`. Adds columns only (`treatments.story_time`; `supersedes_id` on the two record
  tables; `story_time` on chapters and scenes if missing) and nine read-only functions. No table, no row changed.
  It stops before changing anything if R3's migration or the rulings are not there. Not run by me.
- No new table, so the backup and restore lists are unchanged; the phone's backup copies whole rows, new columns included.
- Read-only probe, 2026-12-20: R3's migration **is applied** (`graph_nodes.item_key`, `graph_edges.quote` answer;
  `scene_reads` refuses an anonymous reader, as it should).
- After pasting: `supabase/checks/20261220_after.sql`, read only, five rows. It also settles the reviewer's open point
  about `scene_reads.trial`.

## 5. Departures from this brief

- **Started before the R2 and R3 re-reviews.** The writer, 2026-12-20: "I am overriding the stage gate for one thing, on
  purpose: start R4 now, on the synthetic corpus only, without waiting for the R2 and R3 re-reviews." Both still happen.
- **No index for meaning search was added**, as the brief says to add one only if R0 found none.
- **A point in the story can be a scene as well as a time**, because the writer's sketches have no story times yet.
- **`treatments.story_time` and its field in both apps** are not in the brief. Without them the 300 sketches could only
  ever be ordered as they are told, and every flashback among them would be placed wrongly.
- **`supersedes_id` now, not in R7**, so that R4's "branch scoping tests pass" tests R7's rule and not a placeholder.
- `terms_scenes` covers scenes only. The sweep still covers documents and the rest.

## 6. Risks and limits, stated plainly

- **They are only as good as the record.** A scene nobody has read or confirmed is not in an answer (`terms_scenes`
  aside: it reads the text). R6's coverage report must say how much that is.
- **A scene without its own time takes the one before it**, even if that one was a flashback. Then it is placed in the
  past. That is the app's existing rule (Chronology, the braid). Marking the scene after a flashback fixes it.
- A flashback told straight after an even earlier one is placed correctly but not labelled a flashback; same rule.
- A chapter is one place in story time. Scenes inside one that happen at different times are not told apart.
- The API stops a function's answer at 1,000 rows. Anything that calls these must page.
- One lookup is over a second at ten times today's size: twelve words at once.

## 7. Numbers measured

Milliseconds, median (worst), this machine, Postgres compiled to run inside Node, through row-level security. A real
server may well be faster; not measured.

| | current (64,973 words) | 2x (129,946) | 10x (649,730) |
|---|---|---|---|
| `entity_scenes` | 59 (108) | 140 (173) | 564 (**1,043**) |
| `knowledge_as_of` | 53 (82) | 134 (220) | 520 (855) |
| `entity_timeline` | 71 (110) | 145 (180) | 547 (575) |
| `story_order` | 24 (40) | 48 (75) | 189 (235) |
| `terms_scenes`, one word | 40 (51) | 74 (101) | 244 (260) |
| `terms_scenes`, twelve words | 185 (201) | 343 (468) | **1,236 (1,247)** |

Over one second, so flagged: the two in bold. Measuring found and fixed two faults: a character looked up again for every
relation (6.6 s for 37 scenes, now 0.05 s), and the starting scene searched for once per scene (2.3 s at 10x, now 0.2 s).

## 8. Questions for the writer

Neither blocks R5.

1. After the reviewer's go, paste `supabase/migrations/20261220_query_layer.sql`, then
   `supabase/checks/20261220_after.sql` and send its five rows to the reviewer. Until then the new field stays hidden.
2. **[DECIDE]** a time limit for these lookups. Until you set one, anything over a second is flagged, as above.

## 9. Done-when checklist

- [x] Every function matches the planted answers at all three sizes (section 2; samples at 2x and 10x as stated)
- [x] Timings in the audit (section 7), anything over a second flagged
- [x] Branch and project scoping tests pass (section 2)
- [ ] UNVERIFIED: the same on the writer's own record
