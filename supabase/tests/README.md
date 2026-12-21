# Database and assistant tests

Proofs that run **without touching the live project**. Migrations are replayed in PGlite, an
in-memory Postgres with pgvector, and the assistant's code runs against a fake database.

```
cd supabase/tests
npm install
node stage1_retired_versions.mjs
npx deno@2.9.6 run --allow-read --allow-env --allow-net stage1_guard.ts
node stage2_rulings.mjs
node stage3_decisions.mjs
node set_aside_characters.mjs
node stage7_provenance.mjs
npx deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net stage7_authorship.ts
npx deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net web_assistant.ts
npx deno@2.9.6 run --allow-read --allow-env --allow-net stage3_tool.ts
node stageA_keys.mjs
npx deno@2.9.6 run --allow-net --allow-env --allow-read stageA_provider.ts
node r1_backup_tables.mjs
npx deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net r1_privacy_gate.ts
npx deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net r2_model_test_set.ts
node r3_record.mjs
node --experimental-transform-types --no-warnings r3_reading.mjs
node --experimental-transform-types --no-warnings r3_screens.mjs
node r4_queries.mjs
node r5_arcs.mjs
node --experimental-transform-types --no-warnings r5_pass.mjs
node --experimental-transform-types --no-warnings r5_screens.mjs
node --experimental-transform-types --no-warnings r6_changes.mjs
node --experimental-transform-types --no-warnings r6_check.mjs
node --experimental-transform-types --no-warnings r6_screens.mjs
npx deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net --no-lock --node-modules-dir=none r6_chat.ts
node --no-warnings r7_main.mjs
node --no-warnings r7_branches.mjs
node --no-warnings r7_adopt.mjs
node --experimental-transform-types --no-warnings r7_screens.mjs
npx deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net --no-lock --node-modules-dir=none r3_old_app.ts
```

Or all of them, with both typechecks, from the repo root: `node scripts/run-all-tests.mjs`
(`--repeat 20`, `--only r3_`). What a bad suite printed is kept in `test-output/`. `scripts/stress-suites.mjs` runs each
suite many times at once, looking for one that passes and then ends badly.

- `r3_record.mjs` (impact build R3): `20261219_reading_record.sql` run twice over the real chain: existing rows kept, one
  key per item on main and on a branch, what a reading may and may not touch, the writer's decisions, accounts and
  projects apart, and the reverse script.
- `r3_reading.mjs`: the reading pass end to end on the synthetic saga and a stand-in model (`r3_standin.mjs`): nothing
  sent before a trial and a go-ahead, every kept quote in its scene, resuming, editing one scene, the privacy gate on
  everything carried, misbehaving providers, pacing and estimates.
- `r3_screens.mjs`: what both confirmation screens share, and that `reading-kit.js` is built from the phone's file.
- `r4_queries.mjs`: the exact lookups against the synthetic saga's planted answers at three sizes, with timings; ordering,
  branches, projects, accounts, the reverse script. `R4_SIZES=current` for one size. `synthetic_record.mjs` loads the saga
  through `record_reading` as a perfect reader. `node scripts/r4-planted-faults.mjs` (repo root) takes out 15 rules.
- `r5_arcs.mjs` (impact build R5): what `20261220b_arcs.sql` holds whoever calls it: a line must be in its scene, nothing is
  confirmed but by the writer, nothing deleted, what a change check is given, branches, projects, accounts, past 1,000
  rows, backup and restore, the reverse script.
- `r5_pass.mjs`: the arc pass end to end against planted arcs with a stand-in model (`r5_standin.mjs`) that also plants four
  faults in every answer.
- `r5_screens.mjs`: what both Arcs screens share, and that `arc-kit.js` is built from the phone's file.
  `node scripts/r5-planted-faults.mjs` (repo root) takes out 23 rules; `scripts/r5-timings.mjs` times the lookups.
- `r6_changes.mjs` (impact build R6): what `20261220c_change_check.sql` holds whoever calls it: words that are not there are
  refused, a flag closes only with a reason and comes back when its words change, what the coverage counts, branches,
  projects, accounts, past 1,000 rows, backup and restore, the reverse script.
- `r6_check.mjs`: the whole check against the planted change, with a stand-in model (`r6_standin.mjs`) that also plants bad
  answers: what is found, what is flagged wrongly, what is refused, and that "be gentle" changes nothing.
- `r6_screens.mjs`: what both Check a change screens share, that every open flag is drawn, and that no empty answer says all is well.
- `r6_chat.ts`: every open flag goes with every turn, through the real request handler; no reply closes one.
- `r7_main.mjs` (impact build R7): with no branch given, every reading function answers as it did before `20261221_branches.sql`,
  letter for letter; the reverse puts the old ones back, and refuses while a branch is there.
- `r7_branches.mjs`: a branch is the main story with its differences and nothing else, against a second database in which the same
  differences were made to the main story itself; and nothing done in a branch shows in the main story.
- `r7_adopt.mjs`: collisions; adopt, take back, shelve and reopen with nothing lost; projects, branches and accounts; backup.
- `r7_screens.mjs`: what both apps' branch pages share, and that every read and write in the studio says which branch it means.
  `r6_changes.mjs` and `r6_check.mjs` also run with `R7=1` in front, on top of the branches migration.
  `node scripts/r6-planted-faults.mjs` (repo root) takes out 32 rules; `scripts/r6-timings.mjs` times a check.
- `r3_old_app.ts`: an app from before R3 calls the old route; through the real request handler, nothing is sent without
  the writer's go-ahead, and with it the same call is seen to leave.
- `node scripts/r3-planted-faults.mjs` (repo root) takes out thirteen rules one at a time and checks the suites notice.
- `r1_backup_tables.mjs` (impact build R1): every table a migration creates is backed up or listed as
  deliberately not, with a reason; backup.ts reads every table restore writes; each new table's restore
  rule, run as PostgREST's upsert against the real migrations (twice is once; an older backup never
  lowers a typed/pasted count or reopens a decided proposal; two planted failures); and the index's
  `content_chunks` reads and deletes stay inside the project asked for.
- `r2_model_test_set.ts` (impact build R2): the model test set (five synthetic scenes, the same questions)
  sends no fact about the real saga and only synthetic text, so the gate exempts it; a stand-in that keeps the
  rules scores 18/18, one that praises, drafts prose and invents quotes is caught on each, one that answers out of
  shape scores 0; the route gates on exactly what it sends and logs as job 'test'. Calls no provider.
- `r1_privacy_gate.ts` (impact build R1): manuscript text is refused for a provider whose terms the writer
  has not recorded, whose terms allow training, or whose training is unknown on a free or unknown tier,
  unless overridden for that provider in the named words; synthetic generator text is exempt only where
  the route can send nothing else; the function, phone and web copies agree on 90 cases; engineFor and
  the ask, index and reading routes gate before anything leaves (Voyage included); both apps show it.
  Calls no provider.

- `stageA_keys.mjs` (Stage A, handoff §65) runs `20261213_assistant_keys.sql` twice and checks that
  no client role, not even the key's own account, can read, write or delete a sealed key; that
  `assistant_key_status()` gives an account only its own set slots and never sealed text; that a
  removed key leaves nothing behind; and that the run log is the account's own, never rewritten.
- `stageA_provider.ts` runs the function's provider layer against stand-in providers on localhost:
  sealing bound to account and slot, keys never echoed or logged (every console line is captured),
  429 back-off and "slowed by free-tier limits", the capability report for capable, limited and
  Anthropic-dialect hosts, a refused key and an unknown model, the answer shape checked in code and
  retried once, a model without tools asked without them, nothing sent until model, data notice,
  test and key are all in place, and retrieval falling back to exact words and saying so.

- `stage1_retired_versions.mjs` replays the applied migration chain, then runs
  `20261210_retired_versions.sql` twice. It checks the backfill, both search functions with and
  without history, the Archive trigger, and that another account still sees nothing.
- `stage2_rulings.mjs` replays the chain (storyboard and characters included, against a stand-in for
  Supabase's storage schema), runs `20261210b_rulings.sql` twice, and sweeps:
  - every kind of place;
  - whole words in any case, plurals, possessives, `y`→`ies`, multi-word terms, and regex characters
    taken literally;
  - history left out;
  - a dismissal kept with its reason, and undismissed when the text around it changes;
  - "applies from a chapter" marking earlier hits;
  - a withdrawn term not swept;
  - deletes refused on all three tables, and another account seeing nothing.
- `stage3_decisions.mjs` replays the chain with rulings already in use, runs `20261211_decisions.sql`
  twice, and checks the one-time copy, the logging triggers, open questions and their settling,
  that entries cannot be rewritten or deleted, restores that neither double nor lose an entry, and
  that deleting a whole project still works.
- `stage3_tool.ts` checks the assistants' read-only `list_decisions` tool against a fake database,
  with the record and without it.
- `stage1_guard.ts` checks the assistant's code guard (`library.ts`) against a database that does
  NOT have the migration yet, which is the live project today.

The tables that predate the migrations (projects, chapters, scenes, documents, sticky_notes)
are recreated by hand at the top of each test, with only the columns the migrations touch.
- `set_aside_characters.mjs` replays the chain through `20261011c_characters.sql`, runs
  `20261211b_set_aside_characters.sql` twice, and checks that characters and wheel segments can be set
  aside and restored with their words kept, that a delete is refused (the row stays), that another
  account can neither see nor change them, and that deleting a project still removes them (§62).
- `stage7_provenance.mjs` runs `20261212_provenance.sql` twice and checks that `add_provenance` adds up and
  appends marks, never subtracts, that nothing can be deleted, and that accounts are kept apart (§63).
- `stage7_authorship.ts` checks the fix-not-add rules (server and phone agree), the refused and
  accepted edits the brief names, the empty new-scene template, paste marking, and that server, phone
  and web fingerprint text identically (§63).
- `web_assistant.ts` checks that the browser's copies of the assistant's rules (`assistant-kit.js`:
  fix-not-add, word for word, the engine list) give the same answers as the server's and the phone's;
  that no agent can propose a storyboard note; and that a character's card values are queued only when
  every one is word for word in a current source document, never from a retired one, never for a
  set-aside character (§64).
