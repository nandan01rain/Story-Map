# R0 — Orientation audit (2026-12-18)

Read-only stage. No code, no migration, no database write. The only files this stage adds are
`audits/R0_AUDIT.md` and `BUILD_STATE.md`.

## 0. Plain summary for the writer

- I checked what the earlier work left behind before building anything new. Almost all of it is as the notes say.
- The "128 changed files" are not real changes. The files only differ in how line breaks are stored. I propose a small one-file fix at the start of R1.
- The assistant is switched on at the server, and almost every table it needs is in place. One older table (health marks) is there but looks different from what my notes expected; that is harmless.
- The 300 scene sketches hold about 65,000 words, not 11,000 as the brief guessed. Reading all of them once would cost roughly 22 US cents on the cheapest paid model, or take about four days on Groq's free allowance.
- The existing "story graph" can hold the story record, but it lacks quotes, a confirmed/candidate status, story time and a branch marker. R3 adds those rather than building a second record.
- Five kinds of project data are missing from the phone's backup file (project settings, health marks, the typed/pasted record, assistant fingerprints, assistant proposals). R1 adds them.
- Every earlier test still passes (281 checks), and both apps' code checks are clean.
- Nothing blocks R1. Two defaults from the brief are taken unless you say otherwise (section 8).

## 1. What was built

Nothing in the product. This stage writes two files:

| Commit | File | Added | Removed |
|---|---|---|---|
| R0 audit (this commit) | `audits/R0_AUDIT.md` | new | 0 |
| R0 audit (this commit) | `audits/README.md` | the reviewer's existing file, committed as found | 0 |
| R0 audit (this commit) | `BUILD_STATE.md` | new | 0 |

Line counts for these files are in the commit itself (`git show --stat` on the R0 commit). Scratch scripts used for
the measurements below live in the session scratchpad, outside the repo, and were never committed.

## 2. Proof

### 2.1 Start of session

```
$ git status --short
?? STAGE_A_AUDIT.md
?? STORYMAP_ASSISTANT_BUILD_PROMPT.md
?? STORYMAP_IMPACT_BUILD_PROMPT.md
?? STORYMAP_NEXT_BUILD_PROMPT.md
?? audits/
?? reviews/
?? scripts/wait-for-review.mjs
$ git log --oneline -1
63d859e Embeddings to voyage-4 at 1024; daily counter marked approximate
$ ls BUILD_STATE.md
ls: cannot access 'BUILD_STATE.md': No such file or directory      → start at R0
```

No tracked file was modified. The seven untracked items were placed by the writer/reviewer; they are listed in
`BUILD_STATE.md` and left untouched (section 8, Q3).

### 2.2 Step 2 — git hygiene (line endings)

```
$ git diff --stat                          → (0 lines)
$ git diff --ignore-space-at-eol --stat    → (0 lines)
$ git config --show-origin --get-all core.autocrlf
file:C:/Program Files/Git/etc/gitconfig	true
$ ls .gitattributes                        → No such file or directory
$ git ls-files --eol | awk '{print $1, $2}' | sort | uniq -c
    124 i/lf w/crlf
    113 i/lf w/lf
     75 i/-text w/-text
      4 i/lf w/mixed
```

Both diffs are empty here because this Git converts CRLF back to LF when comparing (`core.autocrlf=true`, set
system-wide, not in the repo). The 128 files show as modified for any tool that runs Git without that system
setting. Proof that all 128 differ by line endings only, without touching the index:

```
for each file in `git ls-files -s`: compare `git hash-object --no-filters` (raw bytes)
and `git hash-object` (normalised) with the committed blob
→ raw bytes differ from committed blob: 128
→ differ even after line-ending normalisation: 0
```

128 = the 124 `w/crlf` files + the 4 `w/mixed` files (`braid.html`, `graph/braid-3d.html`,
`graph/spine-prototype.html`, `mobile/src/lib/braidHtml.ts`). **Conclusion: line-ending noise, no real edits.**

Proposed for R1 step 1, its own commit: a `.gitattributes` of
`* text=auto eol=lf`, `*.bat text eol=crlf` (`deploy/storymap-local.bat` must keep CRLF to run), and
`*.png *.jpg *.webp *.ttf *.otf binary`. The index already holds LF everywhere, so `git add --renormalize .` should
change no blob; the working copies are rewritten to LF on the next checkout. Not done here (R0 changes nothing).

### 2.3 Step 3 — live database probe (read-only)

Method: `GET <url>/rest/v1/<table>?select=<column>&limit=0` with the anon key read from `supabase-config.js` by a
script that never prints it. `present` = `[]`; `42703` = column missing (the table exists); `42501` = table exists,
anon may not read it (expected for the two Stage A tables); `PGRST205` = table missing. The service-role-only
OpenAPI listing was tried first and refused (`401 Only the service_role API key can be used for this endpoint`),
so every object was probed by name.

| Object (migration) | Result | Meaning |
|---|---|---|
| `chapters.story_time`, `scenes.story_time` (20260825) | present | live |
| `project_settings.complexity` (20260825) | present | live |
| `health_marks.id` / `health_marks.subject` (20260825) | 42703 / present | live; table has no `id`, keyed `(project_id, subject, kind)` as the migration says |
| `document_progressions.id` (20260921) | present | live |
| `chapters.search`, `sticky_notes.search` (20260826) | present | live |
| `storyboard_events.character_ids`, `.x` (20261011b) | present | live |
| `storyboard_events.story_time`, `treatments.story_time` | 42703 | do not exist (no migration creates them) |
| `journal_pages.scan_path` (20261027) | present | live |
| `documents.status`, `.retired_on`, `.retired_by` (20261210) | present | live |
| `rulings.history`, `.applies_from`, `.applies_chapter_id`; `retired_terms`; `sweep_dismissals` (20261210b) | present | live |
| `decisions.origin` (20261211) | present | live |
| `storyboard_cast.set_aside_at`, `character_fields.set_aside_at` (20261211b) | present | live |
| `text_provenance`, `assistant_output_hashes` (20261212) | present | live |
| `assistant_proposals` (20261012) | present | live |
| `assistant_keys.slot`, `assistant_runs.job` (20261213) | 42501 | live; anon has no privilege, as designed |
| `content_chunks.embedding`, `.project_id`, `.content_hash` (20260821) | present | live |
| `graph_nodes.node_type`, `.source`, `.confidence`, `.properties`, `.needs_review`; `graph_edges.edge_type`, `.event_id`, `.source`, `.needs_review` | present | live |
| `graph_nodes.story_time`, `.branch_id`, `.status` | 42703 | do not exist (expected; R3) |
| `projects.kind` | 42703 | does not exist (v2 Stage B; paused) |
| `nonexistent_table_probe.id` (control) | PGRST205 | control behaves as expected |

Functions, checked without running any: each call passes `not-a-uuid` for a uuid argument, so an existing function
fails with `22P02` while its arguments are cast, before its body runs; a missing one answers `PGRST202`.

```
search_everything (3 args, incl. p_include_history): 400 EXISTS (failed at argument cast, body not run)
match_content_chunks (incl. p_include_history):      400 EXISTS
sweep_ruling:                                         400 EXISTS
character_footprint:                                  400 EXISTS
add_provenance:                                       400 EXISTS
character_graph, content_chunk_status:                exist (PostgREST hint names the signature "(p_project_id)")
```

The assistant function:

```
OPTIONS /functions/v1/assistant/ask            → 200 ok
OPTIONS /functions/v1/assistant/extract-graph  → 200 ok
POST    /functions/v1/assistant/ask (no auth)  → 401 {"code":"UNAUTHORIZED_NO_AUTH_HEADER",...}
```

**Deployed, with the gateway's token check on.** Handoff §64 and §65.3 still say "not deployed (404)"; that is now
out of date and the brief's claim is right.

Not in the migrations at all, so not probed as migration objects: the base tables (`projects`, `chapters`,
`scenes`, `documents`, `sticky_notes`, `trash`, `project_settings`) predate `supabase/migrations/`.

### 2.4 Step 4 — overlap table: old Stage 4 `story_facts` against `graph_nodes` / `graph_edges`

Read from `20260821b_character_graph.sql` and `extract-graph.ts`.

| `story_facts` wanted | In the graph today | Verdict |
|---|---|---|
| source (`source_type`, `source_id`) | Indirect only: an `event` node carries `properties.chapter_id` / `scene_id`; a `fact` node carries `properties.first_seen_event_id`; edges carry `event_id`. No scene-sketch (`treatments`) id anywhere. | **Missing as a column.** Add `source_type`, `source_id`. |
| `story_time` | None on nodes or edges. `chapters.story_time` and `scenes.story_time` exist live (numeric); `treatments` has none. | **Missing.** Add `story_time numeric`. |
| characters (`character_ids`) | `character` nodes + `PRESENT_AT` / `KNOWS_ABOUT` edges. | **Exists**, as edges. But see risk 6.1: a second character list beside `storyboard_cast`. |
| kind (`fact`, `knowledge`, `cue_candidate`, `promise`, `cost`) | `node_type` ∈ character/event/location/faction/fact (check constraint); `edge_type` ∈ the five edge kinds. `fact` + `KNOWS_ABOUT` covers fact and knowledge. | **Partly.** promise/cost/cue_candidate have no home. Promise belongs to R5 arcs (setup/payoff); cost and cue candidates to the paused Stages 5/6. Propose `properties.kind` for now, no constraint change. |
| text | `label` (cut to 120 chars) + `properties.description`. | **Exists.** |
| `quote` (verbatim) | None. The extraction prompt asks for nothing quoted. | **Missing.** Add `quote text` on nodes and edges (a `KNOWS_ABOUT` edge is itself a claim and needs its own quote). |
| status (candidate/confirmed/dismissed) | `needs_review` boolean (set only below confidence 0.6 or for a new name) and `source = manual_override`. No dismissed state. | **Missing.** Add `status`; keep `needs_review` for the existing screens. |
| `source_hash` | Event node holds `properties.chunk_hashes` (per chapter, FNV-1a from `chunk.ts`). | **Partly.** Add `source_hash` per row. |
| `model` | None. | **Missing.** |
| `confidence` | `confidence real` on both. | **Exists.** |
| `branch_id` | None. | **Missing** (R3 adds it; R7 uses it). |

Recommendation: **reuse the graph** (as the brief expected) and add `status`, `quote`, `source_type`, `source_id`,
`source_hash`, `story_time`, `model`, `branch_id` to both tables in R3's migration. Two defects found in the current
writer of the graph, which R3 must replace rather than build on:

1. `upsertFact` is a plain `insert`. Every re-read of a changed passage adds a second copy of every fact in it.
   (`extract-graph.ts`, `upsertFact`.) There is no idempotency key for facts.
2. `handleExtractGraph` requires a `chapterId` and reads chapter prose. The material actually loaded is the 302
   scene sketches (`treatments` / `treatment_versions`), which it cannot read at all.

### 2.5 Step 5 — indexes

From the migration files (the live index list is not visible to the anon key; see 3):

- `content_chunks`: `content_chunks_embedding_idx` **HNSW on `embedding vector_cosine_ops`** (nearest-neighbour
  index exists in the migration), `content_chunks_project_idx (project_id, source_type)`,
  `content_chunks_source_idx (source_type, source_id)`, and the unique key `(source_type, source_id, chunk_index)`.
- Graph: `graph_nodes_type_idx (project_id, node_type)`, `graph_nodes_props_idx` GIN on properties,
  `graph_nodes_review_idx`, unique `graph_nodes_character_label_idx (project_id, lower(label)) where character`,
  unique `graph_nodes_event_scope_idx (project_id, chapter_id, scene_id) where event`; edges: from, to, event,
  `(project_id, edge_type)`, GIN properties, unique scoped/unscoped keys.

What R4 will need and is not there: `(project_id, branch_id, story_time)` and `(project_id, branch_id, node_type)`
on the graph — the columns do not exist yet, so these belong in R3's migration, not R1's. And every unique key above
(chunks, character label, event scope, edge keys) must take `branch_id` in, or a branch's own row will collide with
main's (section 5, proposal 5).

### 2.6 Step 6 — backup against the migrations

`mobile/src/lib/backup.ts` (`collectSnapshot`) and `restore.ts` (`TABLES`) list the same set: chapters, pages
(`sticky_notes`), documents, document_progressions, scenes, treatments, treatment_versions, storyboard_events,
storyboard_threads, storyboard_links, storyboard_cast, character_fields, rulings, retired_terms, sweep_dismissals,
decisions, graph_nodes, graph_edges, trash, plus the project row and character pictures.

| Table | In backup? | Proposal |
|---|---|---|
| `project_settings` (act labels, word targets, complexity) | **no** (`grep project_settings backup.ts restore.ts` → nothing) | add in R1 |
| `health_marks` (20260825) | **no** | add in R1 |
| `text_provenance` (20261212) | **no** | add in R1 |
| `assistant_output_hashes` (20261212) | **no** | add in R1 (without it, a restored project can no longer recognise a pasted assistant reply) |
| `assistant_proposals` (20261012) | **no** | add in R1 (decided proposals are part of the record) |
| `content_chunks` | no | leave out on purpose: derived, rebuilt by indexing; say so in the backup's notes. Rebuilding costs embedding tokens. |
| `assistant_keys` | no | never: sealed secrets, unreadable by clients by design |
| `assistant_runs` | no | leave out: an account's numbers-only log, not project data |
| `journal_pages` | no | account-level, not per project, and the journal is off limits; out of scope |

### 2.7 Step 7 — size check (local files; numbers only, nothing sent)

`canon-import/` is git-ignored (`git check-ignore -q canon-import` → true). Words by `wc -w` over the `.md` files:

| Set | Files | Words | Bytes |
|---|---|---|---|
| top level (canon 00–04 and the index) | 23 | 35,242 | 209,154 |
| `05_drafted` | 23 | 310,801 | 1,899,303 |
| `06_ext` | 11 | 16,237 | 99,889 |
| `older_drafts` (retired, Archive) | 29 | 407,602 | 2,453,698 |

The 300 scene sketches, cut from their 05 source files exactly as the loader (`entryBody`) cut them:

```
scenes=300 words total=64973 min=21 median=176 p90=414 max=1195
chars total=375281 median=1019 p90=2400 max=7352 utf8 bytes total=378045
by book field: Backstory 17 (3,611 w), Prologue 2 (1,116), B1 106 (22,974), B2 45 (6,958), Skip 12 (2,526),
B3 19 (4,414), B4 41 (9,119), B5 10 (2,424), B6 20 (3,629), After 9 (3,124), Unplaced 19 (5,078)
source files=16
```

**The brief's "about 11k words" for the 300 sketches is wrong: 64,973.** (Titles plus labels in
`scenes_approved.json` come to about 9,800 words, which may be where 11k came from.) The sketches are cut from 16 of
the 23 `05_drafted` files, so they overlap the 311k "drafted set" (about 21% of it). The canon's 35k (not 32k)
includes the index file. Live counts (chapters with prose, the 2 writer-made sketches, the 70 documents) need a
signed-in read and were not taken (section 3). The handoff (§43, §47) says 70 documents and 302 sketches,
"verified byte-for-byte"; prose is not yet written.

### 2.8 Step 8 — first-read estimate (nothing sent)

Assumptions, all stated in the script: 4 characters per token; the reading prompt's fixed part measured from
`extract-graph.ts` (system 1,211 chars + schema 2,045 chars ≈ 814 tokens) plus ~500 tokens of roster and context, so
1,314 tokens a request; 800 output tokens a request (a guess: a record with quotes); Anthropic's newer tokenizer
counted at ×1.3 (Anthropic's pricing page). One request per scene, as R3 specifies.

Prices and limits used:
- Anthropic, from its pricing page on 2026-12-18: Haiku 5.5 $0.10 in / $0.50 out per million tokens (prompts under
  100k); Sonnet 5.5 $2 / $10; Opus 5.5 $4 / $20; the Batch API halves each. The Claude API has no free tier.
- Groq, `openai/gpt-oss-120b` free tier: 30 requests/minute, 1,000/day, 8,000 tokens/minute, 200,000 tokens/day.
  **Unconfirmed**: Groq calls its published numbers samples; the account's own Limits page is authoritative.
- Gemini AI Studio free tier: **unconfirmed and not found.** Google's docs give the structure (per minute, per day,
  per project, reset at midnight Pacific) but no reliable current per-day figure for Flash/Flash-Lite; third-party
  figures range from 250 to 1,500 requests a day. Shown at both ends.

```
A. 300 scene sketches (what R3 reads)
  requests=300 input≈488,020 output≈240,000 total≈728,020 tokens
  Anthropic (USD, standard; batch is half): Haiku 5.5 0.22 · Sonnet 5.5 4.39 · Opus 5.5 8.78
  Groq free gpt-oss-120b (200k tokens/day): 3.6 days
  Gemini free tier: at 250/day 1.2 days · at 1,500/day 0.2 days
  largest single request ≈ 3,952 tokens (under Groq's 8,000/minute cap)
B. current reference docs (canon 00-04 + 05 + 06; overlaps A)
  requests=369 total≈1,332,153 tokens · Haiku 0.33 · Sonnet 6.53 · Opus 13.07 · Groq 6.7 days · Gemini 1.5 / 0.2 days
C. prose at 500k words (projected, 1,500-word scenes)
  requests=334 total≈1,428,576 tokens · Haiku 0.32 · Sonnet 6.49 · Opus 12.99 · Groq 7.1 days · Gemini 1.3 / 0.2 days
D. prose at 900k words (R9 scale)
  requests=600 total≈2,568,900 tokens · Haiku 0.58 · Sonnet 11.67 · Opus 23.34 · Groq 12.8 days · Gemini 2.4 / 0.4 days
```

On Groq the per-minute cap also paces the work: at about 2,400 tokens a request, about three scenes a minute.
Older drafts (408k words) are retired and excluded from every estimate. Embedding (Voyage `voyage-4`) is not
included; its free allowance (200M tokens per model, per Voyage's docs as read in §65.6) is unconfirmed.

### 2.9 Baseline: earlier tests and typechecks (run in memory; nothing touched the live project)

```
$ cd supabase/tests && node <suite>.mjs
stage1_retired_versions: 17 passed, 0 failed
stage2_rulings:          30 passed, 0 failed
stage3_decisions:        29 passed, 0 failed
set_aside_characters:    10 passed, 0 failed
stage7_provenance:       13 passed, 0 failed
stageA_keys:             24 passed, 0 failed
$ npx deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net <suite>.ts
stage1_guard:      11 passed, 0 failed
stage3_tool:       15 passed, 0 failed
stage7_authorship: 39 passed, 0 failed
web_assistant:     32 passed, 0 failed
stageA_provider:   61 passed, 0 failed
$ cd supabase/functions/assistant && npx deno@2.9.6 check index.ts   → exit 0
$ cd mobile && npx tsc --noEmit                                        → exit 0
$ git status --short | grep -v '^??' | wc -l                           → 0 (the runs changed no tracked file)
```

Total 281 checks. `web_assistant` is 32, where handoff §65.4 says 31; the extra one is a later addition, not a
failure.

## 3. Not verified

- **Live indexes.** PostgREST does not expose `pg_indexes` to the anon key, and the OpenAPI listing needs the
  service role. The HNSW index and the others are known from the migration files only. A read-only query the writer
  could paste into the SQL editor, if wanted:
  `select tablename, indexname, indexdef from pg_indexes where schemaname='public' and tablename in ('content_chunks','graph_nodes','graph_edges','chapters','scenes','treatments') order by 1,2;`
- **Whether `content_chunks` is empty and whether any key is stored.** Row-level security hides both from the anon
  key; `assistant_keys` is unreadable by any client by design. Needs the writer signed in (Assistant settings shows
  "Set <date>" per key; the run log shows any model call).
- **Live row counts** (chapters, sketches, documents, graph rows). Same reason. The local source was measured instead
  (2.7), and the handoff's byte-for-byte verification of the load (§43) was not re-run.
- **`20260824_graph_pairs`** is a function body over `chapters.annotations`; its function was not probed.
- **Trigger functions** (`decisions_*`, `rulings_keep_history`, `documents_archive_status`) are not callable through
  PostgREST, so they were not probed; the tables they sit on are live and Stage 2/3 behaviour is covered by the
  in-memory tests only.
- **Provider limits and data terms**: Groq's and Gemini's numbers are unconfirmed (2.8); no provider's training or
  retention terms are confirmed.
- **The "app's own export"**: no backup file exists in the repo; the phone's backups live on the phone. Not read.

## 4. Database

No migration written, none applied, no write of any kind. Every probe was a GET with `limit=0`, or a function call
made to fail at argument casting before its body ran, or an OPTIONS / unauthenticated POST to the function (refused
by the gateway before the function runs). Status of the existing migrations as probed: section 2.3.
`20261213_assistant_keys.sql` is live (both tables answer 42501, not PGRST205); `health_marks` is live.

## 5. Departures from this brief, and changes I propose to it

Departures in R0: none. `BUILD_STATE.md` is created in R0 rather than R1, and the `impact-build` branch is created
now, because section 3 requires the audit and state file to be committed and the brief's default is to work on
that branch. Both are R1 step 1 items done early; nothing else from R1 was started.

**Changes I propose to this brief**, with reasons:

1. **Use the measured size.** The sketches are 65k words, not 11k (2.7). Every R3 estimate should use 2.8, not the
   brief's figure.
2. **R3 reads scene sketches, and "chapter order" does not exist for them.** The loaded material is 302 sketches in
   `treatments` / `treatment_versions`; sketches deliberately carry no book, act or chapter (handoff §30). The
   ordering fallback for a sketch should be its saga-wide `treatments.position`, and, once it became a chapter,
   that chapter's order. A sketch can hold several *live* versions on purpose; I propose R3 reads the newest live
   version, the same rule the indexer uses (§58). **[DECIDE]** if you want every live version read instead.
3. **One roster, not two.** The graph keeps its own `character` nodes; the Characters screen keeps
   `storyboard_cast` (the 11 people). R3 should tie each graph character to its `storyboard_cast` row (a `cast_id`
   in the record) and keep any new name as a candidate, rather than letting reading grow a second cast.
4. **R1 step 3 needs no migration.** The backup gaps (2.6) are code only; the index work depends on columns R3
   creates. I propose R1 ships the backup additions and the code-side project filter (next item), and all new
   indexes go into R3's single paste. That keeps "one paste per stage" and avoids an R1 paste with nothing in it.
5. **Branch in every unique key, from R3.** The unique keys on `content_chunks`, character labels, event scope and
   edges do not include `branch_id`. When R3 adds the column it should also rebuild those keys over
   `coalesce(branch_id, <zero uuid>)`, or R7's branch rows will collide with main's.
6. **A project filter missing in code.** `handleIndex` (`index.ts`) reads and deletes `content_chunks` by
   `(source_type, source_id)` without `project_id`. Ids are uuids, so no leak is likely, but the brief's rule is
   "every lookup filters on project_id in code". Fix in R1 step 3.
7. **R3 must replace, not extend, `extract-graph`'s writes**: facts are re-inserted on every re-read (2.4, defect 1).
8. **The verdict field.** The librarian's answer schema (`CITED_SCHEMA`) still has `verdict` on findings
   (problem / false_alarm / inconclusive), noted in §65.6. R6's no-verdict rule should remove it there.
9. **Docs out of date.** Handoff §64/§65.3 and `supabase/README.md` say the function is not deployed; it is (2.3).
   I propose correcting them in R1's handoff section rather than now (R0 changes nothing outside audits/).

## 6. Risks and limits, stated plainly

1. **Two character lists** (graph nodes and the cast) can drift apart, and an extraction that misreads a nickname
   creates a twin that every later scene attaches to. Proposal 3 above.
2. **Line endings**: until `.gitattributes` lands, any tool or session that runs Git without this machine's system
   config will see 128 "modified" files, and could commit them as whole-file rewrites.
3. **Free-tier limits are unknown** until the writer's own consoles are read. Groq's daily token cap, not its request
   cap, decides the pace; a model may also fail the answer shape on long prompts, which only the run log will show.
4. **Cost estimates rest on two guesses**: 800 output tokens a scene and 4 characters a token. Real runs could be
   half or double. The five-scene trial in R3 will replace both with measured numbers.
5. **Unverified live state** (section 3): indexes, row counts, keys and chunk contents.
6. **Several migrations predate the folder**: the base tables have no migration file, so a scratch database for
   R9's restore test has to reproduce them from the existing test harnesses (they already do, in PGlite).

## 7. Numbers measured

| Number | Value | How |
|---|---|---|
| Files differing from git by line endings only | 128 (0 by content) | `git hash-object` raw vs normalised against `git ls-files -s` |
| Reference words | 35,242 / 310,801 / 16,237 / 407,602 (retired) | `wc -w` on `.md` per folder |
| Scene sketches | 300; 64,973 words; median 176, p90 414, max 1,195 words; 375,281 chars | loader's own cut, `scene_sizes.mjs` |
| Reading prompt fixed part | 1,211 + 2,045 chars | measured from `extract-graph.ts` |
| First read of the sketches | ≈728k tokens; $0.22 Haiku 5.5 / $4.39 Sonnet 5.5 / $8.78 Opus 5.5; 3.6 days Groq free; 0.2–1.2 days Gemini free | `estimate.mjs`, 2.8 |
| At 900k words of prose | ≈2.57M tokens; $0.58 / $11.67 / $23.34; 12.8 days Groq free | same |
| Baseline checks | 281 passed, 0 failed | 2.9 |

## 8. Questions for the writer

None blocks R1. Defaults taken unless you say otherwise:

1. **Branch rule** (brief §2.2): work on `impact-build`, merge to `main` only after a stage's PASS. Taken.
2. **Privacy gate** (R1 step 4): manuscript text refused by default for a provider/tier whose terms allow training,
   with a once-per-provider override naming the risk. Taken; easy to revert.
3. Not blocking: the seven untracked files you or the reviewer placed (`STAGE_A_AUDIT.md`, the three
   `STORYMAP_*_PROMPT.md` briefs, `reviews/`, `scripts/wait-for-review.mjs`) are left uncommitted, since I did not
   write them. `audits/README.md` is committed with this audit because the audit lives in that folder. Say if the
   others should be committed.
4. For R3, not now: proposal 2's **[DECIDE]** (newest live version of a sketch, or every live version).

## 9. Done-when checklist

| Item | Evidence |
|---|---|
| Step 2: git hygiene answered with evidence | 2.2 |
| Step 3: live probe of tables, columns, functions | 2.3 |
| Step 4: overlap table and reuse decision | 2.4 |
| Step 5: index check | 2.5 (live list unverified, 3) |
| Step 6: backup gaps | 2.6 |
| Step 7: size check | 2.7 (live counts unverified, 3) |
| Step 8: first-read estimate per provider | 2.8 |
| "Changes I propose to this brief" | 5 |
| No file outside `audits/` and `BUILD_STATE.md` changed | `git status` after commit, in `BUILD_STATE.md` |
