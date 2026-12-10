# Database and assistant tests

Proofs that run **without touching the live project**. Migrations are replayed in PGlite, an
in-memory Postgres with pgvector, and the assistant's code runs against a fake database.

```
cd supabase/tests
npm install
node stage1_retired_versions.mjs
npx deno@2.9.6 run --allow-read --allow-env --allow-net stage1_guard.ts
```

- `stage1_retired_versions.mjs` replays the applied migration chain, then runs
  `20261210_retired_versions.sql` twice. It checks the backfill, both search functions with and
  without history, the Archive trigger, and that another account still sees nothing.
- `stage1_guard.ts` checks the assistant's code guard (`library.ts`) against a database that does
  NOT have the migration yet, which is the live project today.

The tables that predate the migrations (projects, chapters, scenes, documents, sticky_notes)
are recreated by hand at the top of each test, with only the columns the migrations touch.
