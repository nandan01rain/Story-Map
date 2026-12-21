# StoryMap ("The Trail to Kailash")

> **New session? Read "START HERE" below (2026-10-12) and handoff §47–§53 first.**

A personal writing tool for a five-book mythological saga called "The Trail
to Kailash" — the app itself is branded **StoryMap** throughout the UI (login
screen, page title, PWA manifest); the saga title is the content this tool
exists to help write, not the app's own name. Built and iterated entirely as
a single-file Claude.ai artifact (originally named `story_map.html` in that
sandbox, now `index.html` in this repo so static hosts serve it as the site
root); this repo is the migration of that sandbox into a real, independent app.

> **As of 2026-08-23 this is no longer a sandbox project.** The Android app is
> a standalone APK installed on the writer's phone, taking JavaScript changes
> over the air. `deploy/README.md` has the commands; handoff §20 has the
> reasoning.
>
> **Two corrections to what this file used to claim.** The PWA does *not*
> publish to GitHub Pages — the URL 404s, because the workflow sits in
> `deploy/` (this repo's credential lacks GitHub's `workflow` scope) and Pages
> was never enabled. It runs locally against the same Supabase project with no
> loss of capability. And **four migrations are outstanding** (2026-09-24):
> `20260824_graph_pairs.sql` (supersedes the three graph migrations before it),
> `20260825_spine_support.sql` (story time — Chronology needs it),
> `20260921_progressions.sql` (progressions), `20261011b_storyboard_wall.sql` (dragging
> notes, character colours, pinning scenes to the wall) and `20261011_trash_types.sql` (lets the
> trash hold storyboard events — deleting an event fails with a check-constraint error
> until it runs). `20260924_storyboard.sql` has evidently been applied: events are being
> created on the phone (2026-10-11). Every screen that needs one detects
> its absence, degrades, and says what to paste; nothing else breaks.
>
> **The installed Android binary is build 7, version 1.2.0** (installed 2026-10-11), which is
> also the OTA runtime. Build 6 (same version, 2026-09-24) was built but never installed --
> its download had expired by the time this was found -- so the phone stayed on build 5
> (1.1.0) and every update from 24 Sept until build 7 went to a runtime it did not run. If an update "never arrives",
> check the phone's version in Android's App info against the update's runtime first. Adding a native module means bumping `version`, not only
> `versionCode` — see handoff §36.4 for why, and for the builds ledger.
>
> **As of 2026-08-30, §20's claim that the phone takes changes over the air was
> false for the installed binary and had never been true.** Three separate faults,
> the decisive one being that the APK was built before `updates.url` existed in
> `app.json`, so it never knew where to ask. A week of work never reached the
> device. Fixed by a rebuild; handoff §30.2 has the full diagnosis and the order to
> check things in next time — a successful publish proves nothing about delivery.
>
> **As of 2026-08-27 stage-one raw capture ("Pages") exists in both apps**, and
> **The Margin is gone as a view** — same `sticky_notes` rows, a stack instead of a
> board. It is the answer to the braid drawing almost nothing on the real project:
> plants and reveals are not knowable at drafting time, so annotation is a
> recognition pass on a rare deliberate day, not a daily burden. Handoff §23 is the
> authority, including why neither live-schema question could be answered directly
> and how the migration settles both by design. `20260826_pages.sql` **was applied
> to the live project on 2026-08-27** and verified by REST probe; the degraded
> path both apps carry is still live code for older databases.
>
> **As of 2026-08-26 the character web has been replaced by THE BRAID** in both
> apps — a fixed saga axis rather than a force layout. Handoff §22 is the
> authority; the "character web" described below is history.
>
> **This file is the original project brief and is now stale in several
> places it hasn't been updated for.** `STORYMAP_CODEBASE_HANDOFF.md` in this
> repo is the actively maintained, detailed technical handoff — where the two
> disagree, the handoff doc and the actual code win. Read this file for
> background/intent; read the handoff doc for current architecture, feature
> status, known bugs, and what's actually been built.


## START HERE — where things stand (2026-10-12)

The rest of this file is the original brief with dated notes layered on; much of it is
history. **This section and handoff §47–§53 are the current picture.** Handoff §36–§46 hold
the detail behind each item.

**Two apps, one Supabase project (Saga-01 is the saga).**
- **Phone** (`mobile/`, Expo SDK 57): installed **build 7, version 1.2.0** — the OTA runtime.
  Ship JS changes with `cd mobile && npx eas-cli update --branch preview --environment preview
  --non-interactive --message "…"`; the phone offers "An update is ready" on launch/resume.
  A NEW NATIVE MODULE needs `version` bumped (→ 1.3.0) and a rebuild + manual APK install.
- **Web**: `index.html` (the original PWA) + **`studio.html`** (Scenes, which can become
  chapters; Storyboard as a wide evidence wall; Prose — a book as one manuscript, with prose
  reports; Characters; Documents + Import a patch), opened from the web app's menu.
- **The Write pipeline (both apps, handoff §49):** Pages → Scenes → Storyboard → Prose → Read,
  linked both ways. Scenes have a template (`mobile/src/lib/sceneTemplate.ts`). The assistant is a
  toggle top right of the project page and a ✦ on every stage while on. Menus: Write · Discover ·
  Manage · Project, folding up when closed. "Scene Sketches" is "Scenes" in the UI only.
  Runs locally: `python -m http.server 8080` in the repo root. Not hosted anywhere (§20, §38).

**Saga content loaded (2026-10-11).** Saga-01 holds 70 reference documents (the 19-document
canon, the 22-file 05 drafted set, 29 "Older drafts" now typed **Archive**) and **302 Scene
Sketches** — 300 drafted scenes, verbatim, from the 05 scene index (titles prefixed by book:
`B1 · …`, `Backstory · …`; ⚠ = CONFLICT with canon), plus 2 of the writer's own. The source
files and the one-off loader live in **`canon-import/` — git-ignored, private manuscript; never
commit it.** Loader: `node canon-import/load_reference_docs.mjs <mode> <projectId>` (modes:
inspect, plan, insert, verify, organise, characters); it prompts for the writer's login in the
terminal and never stores it.

**Migrations.** Applied: `20260826_pages`, `20260830b/c` (treatments), `20260924_storyboard`,
`20261011b_storyboard_wall`, `20261011c_characters` (the writer pasted the last two
2026-10-11). **Confirmed NOT run** (read-only REST probe, 2026-10-12):
`20260825_spine_support` (no `chapters.story_time`, no `health_marks`) and
`20260921_progressions` (no `document_progressions`). **Not confirmed:** `20261011_trash_types`
(until it runs, deleting a storyboard note fails with a clear message) and
`20260824_graph_pairs` (a function body; a probe cannot see it). Every screen degrades and says
what to paste. The probe: `GET <url>/rest/v1/<table>?select=<column>&limit=0` with the anon key
from `supabase-config.js` — 42703 / PGRST205 mean missing; it reads and writes nothing.

**Next steps** (in the order they matter):
1. **Finish the characters.** A loader run (`characters` mode) was left waiting at its email
   prompt; run it again and sign in, or tap *Gather from character bibles* in Characters (phone
   or web) — it creates the 11 major characters (Dev, Kal, Zia, Amara, Durga, Noah, Wren, Nadir,
   Coen, Kavi, Eva) linked to their "04 · Character —" bibles. Colours are placeholders; the
   writer will set them.
2. **Exercise studio.html against the live project** — it was verified only against a
   fake-client harness (`canon-import/studio-harness.html?tab=write`, now a real in-memory
   query builder with `phoneEdit(id, text)` to fake a phone save). Open it from the web app's
   menu while signed in; check Write (type, then edit the same chapter on the phone: the
   studio must ask which to keep), drag-save, picture upload, Import a patch.
3. **Check the web app's chapter saves now land** (handoff §48.1): they had failed since
   2026-08-25 on a missing column. Edit a chapter in index.html, reload, see it stay.
4. **Confirm `20261011_trash_types.sql` ran** (delete a test storyboard note). Paste
   `20260825_spine_support.sql` and `20260921_progressions.sql` when Chronology/progressions
   are wanted — then build their web halves (the last two parity gaps).
5. **True blur** behind popups on the phone needs `expo-blur` → version 1.3.0 + a rebuild;
   today it is a fogged-glass wash (`FoggedSheet`). Bundle with any other native change.
6. Longer standing (handoff §7, §15, §25): hosting the PWA, the dormant assistants (no API
   key), trimming bundled font weights, OAuth sign-in, ingesting someone else's manuscript.

**The assistants (handoff §51):** Icarus = librarian (finds, cites, checks, organises; never
touches prose), Daedalus = editor (craft + exact text edits); both act only through PROPOSALS the
writer accepts in Assistant → Proposals. Tools, checks and the proposal queue are built and
tested with no key; still undeployed. Needs `20261012_assistant_library.sql` (after
`20260821_assistant_retrieval.sql`). **No fixed number of books** anywhere (handoff §52): books
are inferred from chapters, and every list offers the next one.

**The storyboard in paper (handoff §53, web only so far):** the studio's storyboard has three
looks — Notes, Clippings (torn newspaper clippings taped to a kraft journal page) and Front page
(each book as a broadsheet with sepia halftone photographs). Phone port pending the writer's verdict.

**The journal (handoff §54, 2026-10-27):** a free-canvas writing diary in both apps, **one per
account, the same in every project** (opened from the landing page on both, and from Write →
Journal inside a project; "Copy to a project" puts a page's words into that project's Pages;
pages are set aside, not trashed), plus **scanning pages from the paper notebook, kept exactly as
written** — no OCR, no clean-up, mirror handwriting preserved. One renderer for both apps:
`journal/journal-kit.js` (the phone inlines it via `node scripts/build-journal-html.mjs` → rerun
after editing anything in `journal/`). Needs **`20261027_journal.sql`** (unrun; it also supersedes
`20261011_trash_types`). The storyboard's Clippings look is now **Scrapbook**, in colour.

**The record keeper and questioner build (handoff §58 on):** stages in the order 1, 2, 3, 7, 4,
5, 6, each waiting for the writer's go. Stage 1 (§58) puts retired documents and set-aside sketch
versions out of every search and read unless history is asked for, in SQL and in code. It needs
`20261210_retired_versions.sql` for the database half (applied). Stage 2 (§59) is the rulings ledger (`20261210b_rulings.sql`, applied); Stage 3 (§60) is the decision record (`20261211_decisions.sql`, applied 2026-12-11). Characters and wheel segments are set aside, never deleted (§62, `20261211b_set_aside_characters.sql`, applied 2026-12-11). Stage 7 (§63) is the authorship line — it may fix, never add; provenance of pasted text (`20261212_provenance.sql`, applied 2026-12-11). Then the web assistant step (§64): studio.html gains **✦ Assistant** and **Proposals** tabs (shown while the assistant is on; the switch is now account-wide on the web too), the editor's two direct-to-model buttons are gone, the assistants no longer propose storyboard notes, and character values must be word for word from the bible, each ticked by the writer. Then brief v2 (the writer's; v2 wins where it differs): **Stage A (§65)** — bring your own model and key. No model or key ships; per job (reading scenes / questions and checks) the writer picks a provider preset and types the model name; keys are sealed server-side, never returned; a test call reports capability; 429s back off; numbers-only run log; data notice per provider; embeddings optional with exact-word fallback. Needs **`20261213_assistant_keys.sql`** (unrun) and the function deployed with `ASSISTANT_KEY_SECRET` and `ASSISTANT_ALLOWED_USER_IDS` set (supabase/README.md). Next: B (memory layers and project isolation), then C, Stage 4, D, 5, 6, E, F — each waiting for the writer's go. **Impact build (branch `impact-build`, `BUILD_STATE.md`, `audits/`, `reviews/`):** R0–R2 reviewed;
**R3 (§68)** reads scenes into a record the writer confirms, in both apps (✦ Assistant → Reading). Built on stand-ins; no
real scene read by 2026-12-20; its migration `20261219_reading_record.sql` is applied and the function deployed that day.
Real scene text goes only in `audits-private/` (git-ignored; the GitHub repo is public). **R4 (§69)** exact lookups,
`20261220_query_layer.sql` (applied 2026-12-20, all after-checks true). On 2026-12-20 the writer let R4 onward be built on synthetic data before the R2 and
R3 re-reviews; their real-data proofs stay UNVERIFIED. **R5 (§70)** arcs, themes and symbols a model proposes and the writer keeps, with
a timeline, and "What is this for?" notes, in both apps; `20261220b_arcs.sql` applied
2026-12-21. **R6 (§71)** Check a change: what a change touches, with quotes, flags only the writer closes, and what the check
could not see; `20261220c_change_check.sql` applied 2026-12-21 and the function deployed. **R7 (§72)** Branches: try a change
in a version of the record beside the main story (never of the prose), put two side by side, make one the main story or shelve it, and
take it back; needs `20261221_branches.sql` (unrun until the reviewer's go) and the function deployed again. After editing
`mobile/src/lib/readingRecord.ts`, `arcRecord.ts`, `impactRecord.ts` or `branchRecord.ts`, run `node scripts/build-reading-kit.mjs`. Migration proofs run in
`supabase/tests/` (PGlite, in memory), never against the live project.

**Rules the writer has set, beyond the design principles below:** always commit AND push;
commands include their `cd`; ask before any database write and dry-run first; never use the
web app's JSON Import (it replaces the project); nothing is ever deleted outright — Trash or
Archive.

## Current state

> **2026-10-12, later: the studio gains Write** (a book as one manuscript, conditional saves that
> ask before overwriting a phone edit, daily words), **prose reports** (identical numbers to the
> phone's) and **sketch → chapter**. Backups carry **character pictures**; restore into a new
> project mints fresh ids (it used to MOVE the original's rows). And the web app's chapter saves
> had been failing since 2026-08-25 on a column the database lacks. Handoff §48.
>
> **2026-10-12: `studio.html`** (beside index.html) is the web app's Storyboard (wide evidence
> wall), Scene Sketches, Characters and Documents (+ Import a patch), opened from the web app's
> menu and using its sign-in. And the web app now saves **only rows it changed** -- it used to
> re-upload everything and revert edits made on the phone. Handoff §46.

Single self-contained HTML file (`index.html`) plus small static sidecar
files (`manifest.json`, `service-worker.js`, `supabase-config.js`). All CSS,
JS, and a base64-embedded map background image live inline in `index.html`.

Alongside those: `supabase/` holds the migrations and the assistant Edge
Function (the only place any API key lives); `demo/` is a disposable test
project converted into a fixture by `scripts/build-demo-fixture.mjs`; `graph/`
holds the braid's layout module, its test harnesses and the demo payload
`build-braid-3d.mjs` reads.

A separate, from-scratch React Native/Expo rewrite lives in `mobile/` (its
own `package.json`, node_modules, etc. — not built from or dependent on
`index.html`), targeting the same Supabase backend. See "Native mobile app"
under Roadmap below and the handoff doc for its current status; nothing
else in this file describes it.

**The storage-layer migration described below is complete.** Persistence is
Supabase (Postgres + Auth), not `window.storage` and not `localStorage` — see
the handoff doc §3-4 for the current data-flow and schema. Multi-project
support, real auth, and PWA installability (manifest + service worker) are
all built — none of these are still "future work" the way earlier drafts of
this file described them.

## Storage layer (historical — kept for context, not a current task)

The original migration plan, now completed:

```js
function loadData(){ /* window.storage.get('storymap-v2', false) ... */ }
function saveData(){ /* window.storage.set('storymap-v2', ...) ... */ }
```

Phase 1 (`localStorage`, offline-testable) and Phase 2 (Supabase,
account-based sync) both happened. `loadData()`/`saveData()` today talk to
Supabase directly — see the handoff doc for the real current implementation,
including its known gaps (silent error swallowing, non-granular per-save
upserts).

## Data model

```
chapters:  {id, book, act, order, title, status, content, wordMin, wordMax,
            notes, annotations[], versions[], storyTime}   // storyTime nullable,
            // = chapters.story_time; sparse by design, an unmarked chapter carries
            // forward the last marked one (handoff §35). scenes.story_time likewise.
scenes:    {id, chapterId, order, title, status, summary, requires[],
            provides[], deferredRequires[], notes, pov}
documents: {id, title, type, content}            // Master Bible, character bibles, etc.
stickyNotes: {id, content, createdAt, rotation}  // "The Margin" — quick idea capture
trash:     {id, type: chapter|scene|document, deletedAt, ...soft-deleted payload}
actLabels: { "bookIndex-actNumber": "custom label" }
document_progressions: {id, document_id, project_id, from_chapter_id, note}
                         // what a document says AS OF a chapter (migration unrun)
storyboard_events:  {id, project_id, book, position, title, summary, chapter_id?}
storyboard_threads: {id, project_id, book, name, color, position}
storyboard_links:   {id, project_id, thread_id, event_id}   // many-to-many (migration unrun)
chapterWordTargets: [[min,max], ...]  // per-book, applies to every chapter in that book
aiEnabled: boolean       // global gate for the two AI-powered features
viewMode:  'list'        // map view removed 2026-08-23; column kept for older clients
nextId:    shared auto-increment counter across all entity types
```

**Account-level data** (separate from the per-project data above — lives in
Supabase Auth's `user_metadata`, not any of the tables the model above
describes, and needs no schema/migration to extend): `display_name`,
`birthday`, `special_occasions: [{label, date}]`, `motion_enabled` (the
global animation on/off preference — see "Full feature list" and the
handoff doc §12.2). Read/write via `supabase.auth.getUser()`/
`supabase.auth.updateUser({data:{...}})`.

`chapters.annotations[]` items: `{id, type: plant|reveal|note|highlight, text,
label, pairs?: [{id, label}], sceneId?, thread?, characterId?,
linkedPlant?: {chapterId, annotationId}}`. `text` is the exact flagged substring from the chapter's
prose — annotations re-locate themselves by searching for that substring on
render, they do **not** track a fixed character offset. If the surrounding
prose is edited enough that the substring no longer matches, the annotation
silently stops rendering inline (though it isn't deleted — it just can't be
positioned). This is a known limitation; see "Still deferred" below.

The four types are not four flavours of one thing:

- `plant` / `reveal` are the two ends of a setup and its payoff. **`pairs` is now
  the only model of that relationship — `linkedPlant` is gone** (2026-08-26): the
  Plant Ledger resolved through one and the graph through the other, and on the
  demo pack they disagreed 4 open versus 28. Legacy links convert on load. The
  relationship is **many-to-many in both directions**: several plants can
  converge on one reveal, one plant can spawn several, and a single flag can
  belong to more than one grouping because a line can do two jobs at once.
  `pairs` is a list of the groupings it takes part in, each carrying that
  grouping's own title. A grouping with no reveal is an **unpaid plant** — a
  real state, not a fault. (`pairId`/`pairLabel`, singular, are the superseded
  shape; the RPC promotes them to a one-element list so old annotations keep
  working.)
- `note` is a remark on a line of prose. It has no far end and belongs to no
  grouping. `sceneId` optionally narrows it from the whole chapter to one scene.
  A note carrying `thread` is a **mythic thread** — the subset the writer has
  marked as echoing a known mythological arc — and `characterId` says whose arc
  it echoes.
- `highlight` is a **reading mark, not a story flag** — no label, no place in
  the Flags list or its count, and it exists only to tint the text in the
  Reader. The distinction matters: the Reader can make highlights and cannot
  make flags.

Groupings and threads are both authored from the Editor's Flags list — pairing
on plant and reveal rows, threads on note rows. The demo pack's build script
(`scripts/demo-plants-reveals.mjs`) writes its own as fixture data.

## Hierarchy

Book → Act → Chapter → Scene. Acts are not a separate stored entity — they're
inferred from whatever integer `act` values exist on chapters in a given book,
sorted ascending. Nothing assumes a fixed act count; a book can have 1 act or
9. `actLabels` optionally gives an act a custom name instead of "Act N".

Chapters, not scenes, hold prose (`content`) and are the unit shown on the
map/list. Scenes are metadata-only children of a chapter — title, summary,
POV, plants, notes — describing what happens, not the prose itself. A chapter
can hold multiple scenes (e.g. a continuous conversation later split across
chapter boundaries for pacing).

## Full feature list

- **List view**: accordion (Book → expand → Acts/Chapters), and the only
  structural view. Map view was removed 2026-08-23 — the character web
  replaces it in both apps, and the SVG trail had become decoration rather
  than a tool. Its removal took ~228 KB out of `index.html`, most of it a
  second inlined copy of the background image List view still uses.
- **Chapter drawer**: position, status, scenes (with POV, summary, plants-needed
  for reference), word count vs. book-level target, Plants/Reveals/Notes
  widget buttons, chapter notes, delete (→ trash), 🧵 Thread button.
- **Full-screen chapter editor**: `contenteditable` div (not a textarea) with
  inline `<mark>` tags injected directly for flagged text — see the handoff
  doc §3.5 for the caret-preservation mechanics this depends on before
  touching it. Autosave (debounced), manual save, version history (last 10
  snapshots,
  restorable), word count vs. target, Plant/Reveal/Note flagging buttons
  with live badge counts.
- **Plant/Reveal/Note flagging**: select text in the editor, flag it. Plant →
  auto-feeds the linked scene's `provides`. Reveal → auto-feeds `requires`,
  plus an optional **soft-suggested / hard-linked** connection to a specific
  Plant (searchable candidate list, ranked by text-overlap scoring). Note →
  optional **thread name** for recurring cross-book motifs (see Mythic
  Threads below).
- **Continuity check**: keyword-overlap matching (not AI) between scenes'
  `requires`/`provides` across the whole saga. Two sections: unmet
  requirements (with deferred-state support — mark a requirement "not due
  yet" to silence its flag without deleting it) and orphan plants (sown,
  never claimed).
- ~~**📖 Plant Ledger**~~ — **removed 2026-08-27.** The braid's Subplots layer
  draws every grouping and its "Still open" layer draws the unpaid ones, off the
  same `pairs` data and the same paid/open rule. A saga-ordered list of the same
  thing was a second window onto one dataset.
- **🧵 Thread view** (per-chapter): one level up (what this chapter depends
  on, and where that's satisfied) and one level down (what this chapter
  plants, and who downstream claims it). Uses the scene requires/provides
  system, not the annotation-link system — broader net, fuzzier match.
- **🧭 Mythic threads**: Notes tagged with a free-text thread name (e.g.
  "Sita–Zia"), for parallels that recur many-to-many across the saga rather than
  as a single plant/reveal pair. **Tagging still happens in the editor** — that is
  how a thread is created at all, and the thread-name datalist is unchanged. The
  separate browser was **removed 2026-08-27**: the braid has a Mythic threads
  layer, and arcs a thread symmetrically because it recurs rather than resolves.
- **👁 POV tracker**: free-text POV field per scene, autocomplete from
  existing names, index of all POV characters with scene counts, full-screen
  browser of every scene in a given POV across the saga.
- **📚 Documents library**: Master Bible / character bibles / scene
  references / timelines, each a free-text document in its own editor.
  **Mobile (2026-10-11):** a library that opens each document in a reader that
  renders its markdown (headings, lists, tables), with editing on its own screen —
  the Reader/Editor split. Saga-01 holds the 70-document reference set. Handoff §39.
- **🎬 Treatments (mobile, 2026-08-30)** — one scene described at plot-summary
  granularity, dialogue unwritten: the layer between a page and a chapter. Ordered
  **saga-wide by dragging**, never by date, and deliberately carrying no book, act or
  chapter — scenes get written before anyone knows where they go. Several versions
  can be `live` at once, which is a way of holding two readings of a scene open, not
  a conflict to resolve; setting one aside filters it and nothing more. Page →
  treatment → chapter, each step copying rather than moving. `treatments` +
  `treatment_versions`, both applied. PWA surface not built. Handoff §30.
- **🗺 Storyboard (mobile, 2026-09-24)** — per book, a chain of events in the book's
  order (drag to reorder) and threads strung through them: tap a thread to enter
  stringing mode, then tap the events that carry it. Each thread is a coloured lane
  — dots where it passes, a line between its first and last — so a thread gone quiet
  is visible as bare line. An event may point at the chapter it became; nothing
  requires it. Deleted events go to Trash with their threads. Needs
  `20260924_storyboard.sql`, **unrun**; degrades and says so. Handoff §37.
- **📄 Pages (both apps, 2026-08-27)** — stage one of the capture pipeline, and
  the replacement for "The Margin". Same `sticky_notes` rows; a stack of pages
  rather than a board of tilted cards, because the same list now holds drafted
  scenes as well as one-line jottings. One blank field with the cursor already
  in it: no title, no type picker, no save button, autosave, and everything else
  behind a single dot. Reverse chronological, first line as the title, a date,
  nothing else — no badges, no counts, no nagging. **Nothing is ever deleted**:
  promotion to a chapter copies and leaves the page untouched, edits snapshot
  the prior text, and the delete controls the board used to have are gone.
  Handoff §23.
- **🧹 Redundancy pass (2026-09-24)** — dead code, stub menu rows and duplicated
  helpers removed across both apps; the drawer's Export/Import now *are* backup
  and restore; mobile's Explore tab searches every project; a "to sync" count shows
  when offline writes are waiting. Handoff §38 lists every change.
- **🔍 Search**: Postgres full-text (GIN-indexed, ranked, `search_everything()`)
  across pages, chapters, scenes and documents, with highlighted match snippets.
  Falls back to the old substring scan where `20260826_pages.sql` has not been
  run. Part of the pages build rather than a follow-up: a page nobody can find
  again in three seconds was lost the moment it was written.
- **🗑 Trash**: chapters/scenes/documents soft-delete into a recoverable bin
  (restore or permanently delete) instead of hard-deleting.
- **⬇⬆ Export/Import**: full-state JSON download/upload.
- **AI features (gated by the `aiEnabled` toggle, off by default)**:
  - Scene-summary sync: sends a chapter's prose to Claude, asks for updated
    scene summaries matching what was actually written.
  - Bible consistency check: sends a chapter + all Documents to Claude, asks
    for direct contradictions only (not gaps/ambiguity).
  - Both show a rough pre-call cost estimate (word count → token estimate →
    Sonnet pricing) and require confirmation before firing.
  - **Important**: these currently work via the Claude-artifact-only API
    proxy. In the real build this must move to a small serverless function
    holding the Anthropic key server-side — an API key can never live in
    client-side JS in a real deployed app.
- **Book-level word targets**: set once per book (not per chapter), every
  chapter in that book inherits it. Flags only — never blocks writing.
- **In-app Reader**: full-screen, Kindle-style paginated book reader —
  chrome-free by default (tap the middle to reveal/hide header+footer, tap
  or swipe the left/right edges to turn pages, animated page-turn
  transitions), a tabbed Font/Layout settings sheet (font picker, size,
  alignment, continuous-scroll toggle, a brightness slider shared with the
  Editor), two independent bookmark systems (one "moving" bookmark per
  book via a single tap, plus any number of "pinned" bookmarks via a
  double tap), and two-way sync with the chapter Editor — select text in
  either the Reader or the Editor to highlight it or jump to/select that
  exact text in the other. See the handoff doc §12.1 for the full detail
  and the architectural note on why the header/footer are overlays rather
  than real layout-affecting elements. (This bullet describes the **PWA's**
  Reader. The mobile app's is a separate from-scratch build and has since
  diverged — it shows plants/reveals/notes behind a toggle and cannot create
  flags at all. See the Native mobile app section under Roadmap, and handoff
  §14.10.)
- **🧵 The Braid** (both apps, 2026-08-26) — replaced the character web. Chapters
  rank 1..N over (book, act, order) and every other coordinate derives from that
  ordinal, so the picture is the same on every run and can be learned. Subplots
  are groupings drawn as arcs that leave the spine at their first plant and
  return at their last reveal — an unpaid one frays instead of returning.
  Mythic threads arc symmetrically because they recur rather than resolve.
  Characters are strands of presence beads. Day and night palettes, a time
  scrubber, and an optional second ordering by `story_time` for flashbacks.
  **Relationships was dropped by decision** — it has no position on a
  reading-order axis. See handoff §22 for the rules, the traps and what is still
  open. The bullet below describes the web it replaced, kept for background.
- ~~**🕸 Character web**~~ — **gone from both apps.** The braid replaced it in
  August; mobile's last traces (the dead 82 KB renderer, the `CharacterWeb` route
  and its labels) were removed 2026-08-30. Kept below for background only: a force-directed graph of the cast, with four
  switchable layers — **Relationships** between characters; **Progression**, a
  character's arc through the events they appear in, in chapter order, with
  everyone else in those events lit alongside; **Plants & Reveals**, every
  flagged line in the prose — plants, reveals and notes — with each plant tied to
  the reveal that pays it; and **Structure**, the map's own
  Book→Act→Chapter→Scene hierarchy, each chapter carrying its scenes, its flags
  and its moment. Events carry serial numbers — chronological by default,
  renumbered from a character's own first event when they are selected in
  Progression, where a gold ribbon also traces the path they take through them.
  Tapping an event turns it and its lines blue; tapping a character keeps the
  gold. Six distinct node shapes: characters circles, events diamonds, chapters
  hexagons, scenes squares, notes turned-corner pages, plants green triangles
  pointing up and reveals red ones pointing down — filterable to
  all/plants/reveals/notes/pairs/unpaid. A searchable **index** lists characters,
  events, chapters, scenes, plants, reveals, notes and pairs separately, so
  nothing has to be found by panning. Tapping any interaction, event or flag
  expands it to an explanation. Reachable from the Reader and the Editor at any
  granularity — a chapter, a scene, or one flagged line. Fills by hand, from the
  demo pack, or by extraction from the prose. Replaces Map view on mobile rather
  than porting it.
- **Account settings**: name/nickname, birthday, a free-form list of
  special occasions, plus email/password — all stored in Supabase Auth's
  `user_metadata` (no new table). Also where the global "moving
  backgrounds & animations" preference lives (see Data model above and
  the handoff doc §12.2).
- **Landing page**: a bottom tab bar (Home / Projects / + / Explore /
  Profile) — Home is a decorative welcome view, Projects is the existing
  project picker, Explore is a placeholder for a not-yet-built
  cross-project search (PWA; mobile's Explore searches every project since
  2026-09-24, handoff §38). Uses its own light "parchment card" color palette,
  distinct from the rest of the app's dark theme.
- **Sign-in screen**: full-bleed background art (a sunset/castle
  illustration with the wordmark baked into the image itself) — opens
  showing just the image, tap or swipe up reveals the sign-in form as a
  bottom sheet, tap outside or swipe down collapses it again. Google/
  Apple/Microsoft buttons are visually present but not wired to real
  OAuth yet (needs provider app registration + Supabase dashboard config
  — see handoff doc §12.4).

## Still deferred (see handoff doc §7 for the full/current list)

- **Per-row-granular database writes.** `saveData()` upserts every row of
  every populated table on every save, not just what changed. Not a blob
  anymore (that part's fixed), but not fine-grained either.
- **AI-assisted plant/reveal matching.** Current matching (both the
  continuity checker and the soft-link suggestions) is pure keyword overlap.
  Works, but is noisy at scale and can't understand paraphrase.
- **Rich-text/position-tracking editor for annotations.** Annotations
  re-locate themselves by searching for the flagged substring on every
  render rather than tracking a fixed position — they silently stop
  rendering (not deleted) if the surrounding prose is edited enough to break
  the match. A proper editor (e.g. TipTap) would fix this properly.
- **Real book-cover art.** List view's book cards have a genuine image-slot
  architecture (`getBookCoverUrl(bookIndex)` as the single resolution
  point), but no actual per-book artwork exists yet — every book currently
  renders a CSS-gradient placeholder.
- **Day/night/sunrise/sunset visuals, app-wide.** Scope as of 2026-08-15:
  this now covers the sign-in screen, the landing page, *and* the writing
  app itself (map/list/editor — currently a single fixed dark palette with
  no day variant designed at all, the biggest lift of the three). All three
  are meant to switch together on the same schedule: real astronomical
  sunrise/sunset for the device's location (not fixed clock hours), via
  `navigator.geolocation` + a public-domain solar-position calculation —
  see handoff doc §9 and §13. Blocked on asset delivery (user will supply
  day/night art) and on the geolocation-decline fallback design, not on
  engineering design otherwise.
- **A gold ring/glow on the chapter node that was just dragged/dropped**
  (so its new position reads clearly) — still not built.
- **The hamburger drawer "Discover section unreachable" bug** — still
  unresolved (see handoff doc §7), diagnosis was interrupted mid-session.

Fixed since the last update of this section (see handoff doc §7/§9 for
detail): List-mode chapter reordering now exists (drag a handle, within-act
only); the drop-target-highlight-flashes-on-tap bug; all app-wide "Close"
buttons are now a smaller "×"; the Reader view's mobile header overflow/crop
(and the Reader has since been rebuilt well past that fix — see handoff §12.1).
- **Anthropic API key handling.** The AI features still call
  `api.anthropic.com` directly from client JS with no key attached — this
  needs a real serverless proxy (e.g. a Supabase Edge Function), not a key
  pasted into client code. Not yet built.
- **OAuth sign-in.** Google/Apple/Microsoft buttons exist on the sign-in
  screen but are inert — needs OAuth apps registered with each provider
  (Apple requires a paid developer account) plus that provider enabled in
  the Supabase Auth dashboard. Account/dashboard work, not a code task, and
  not started.
- **Password-reset landing page.** "Forgot password?" sends a real
  Supabase reset email, but there's no page for that email's link to land
  on to actually set a new password yet.
- **Sign-in background image is an uncompressed ~2.3MB PNG.** No image
  tooling was available in the session that added it to compress/convert
  it (photographic content should be JPEG/WebP, not PNG). A same-toned
  gradient placeholder + preload hides most of the perceived load lag, but
  the underlying file size is still worth fixing.
- **Day/night/dawn art for the sign-in screen**, and the layered/animated
  (as opposed to static) version of that background — scoped in
  conversation, no assets delivered yet beyond the one sunset scene. Now
  part of the broader app-wide day/night requirement above. See handoff
  doc §12.4 and §13.
- **The character web's time-scrubber** — filtering the graph to "as of Book N"
  was flagged in its own spec as the highest-value deferred piece, given how much
  these relationships change across five books. Not built. Nor is automatic
  faction/location extraction, or the PWA's own embedding of the renderer (the
  document is written to be shared; the PWA just doesn't serve it yet).
- ~~**The PWA's own `linkedPlant` shape**~~ — **RESOLVED 2026-08-26.** `pairs` won;
  `linkedPlant` is deleted and legacy links convert on load. The Plant Ledger and the
  braid now answer "is this paid?" with one rule. Handoff §22.5.
- **Pairing across chapters from the editor.** The pairing sheet offers groupings
  already used in *that chapter*, because the editor holds one chapter. A reveal
  several chapters later has to be joined from its own side.
- **Every font weight ships, and eleven are used.** Inter, Spectral, JetBrains
  Mono and Cinzel are bundled complete — around 90 files, several MB — while
  `theme.ts` names eleven. Trimming `useAppFonts` to what is actually used would
  cut both the OTA payload and the APK. Spotted while reading an `eas update`
  asset list; not urgent.
- **The Pages workflow is still not where it needs to run, and the PWA is still not
  hosted.** `https://nandan01rain.github.io/Story-Map/` returns 404. The workflow sits
  in `deploy/` because this repo's credential lacks GitHub's `workflow` scope, so any
  push touching `.github/workflows/` is rejected; it has to be created through GitHub's
  web UI, and Pages has never been enabled. Nothing is blocked by this: the app runs
  locally (`python -m http.server 8080`, or `deploy/storymap-local.bat`) against the
  same Supabase project, installs from localhost, and loses no capability. Deploying
  buys a URL on other devices and not running a server — nothing else.
- **Attaching a note to a scene from the app.** `sceneId` on a note annotation is
  read everywhere it matters and written only by the demo pack's build. Nothing in
  the UI offers the choice.
- **The in-app assistants are built but switched off.** Icarus and
  Daedalus have their database objects (migration already run against the
  live project), Edge Function, agent configurations, account-level toggle,
  indexing pipeline and chat panel — all committed. What is missing is an
  Anthropic API key, a decision on the embedding provider, and
  `supabase functions deploy`. Also still unwritten: Icarus's deterministic
  half (the SQL checks that should run before any model call) and the
  proposal/review queue so canon-document edits arrive as a diff to accept
  rather than a silent write. Handoff doc §15.
- **Stages two to four of the capture pipeline** — Daedalus in recall mode, then in
  SME mode, then Arachne weaving recognised structure into chapters and pairings.
  Deliberately not started: nothing downstream should begin before stage one is in
  daily use, because all of it depends on there being pages. Handoff §23.2.
- **Ingesting a finished book someone else wrote.** Scoped 2026-08-27, not built.
  The braid needs no change at all -- `spine-layout.mjs` never reads `BOOKS` and
  already adapts its banding. **Mobile no longer caps at five (2026-09-21)**: `BOOKS`
  supplies the first five names only, `bookName`/`bookIndices` in `storyData.ts`
  continue indefinitely, the chapter list draws empty books as startable and offers
  "+ Add Book N" past the last, and the promote-to-chapter pickers offer one book
  past the last in use. A book is still its chapters -- nothing new is stored. The
  PWA's `index.html` still has the five-element constant in 28 places. Handoff §36.1.
  **The three steps below are the real work and remain untouched** — the cap was only
  the UI. Labels become data (`project_settings.book_labels`, same precedent
  as `act_labels`), levels become declared per project rather than fixed at
  Book/Act, and an importer that maps a manuscript's own divisions onto rows --
  the bulk of it, since nothing parses a manuscript today. Three levels above the
  chapter (LOTR, Malazan) is a deliberate collapse, not variable depth. Handoff §25.
- **Cross-project search ("Explore" tab) in the PWA** — still a styled
  placeholder there. Built on mobile 2026-09-24 (handoff §38).

## Roadmap

**Stage 1** (Supabase backend, real auth, the storage-layer swap, PWA
packaging, full feature parity with the original sandbox, mobile-responsive
chrome and a visual redesign matching an approved parchment/gilded concept)
is **done**.

**Stage 1.5 — presentation-config + living-map foundations** (also done, see
handoff doc §9 for full detail): a presentation-config resolver applies
palette/typography/layout/motion/background as CSS custom properties, with
one populated preset ("the-atlas") reproducing SAGA-01's existing look
exactly. The map's background image and interactive node/trail layer now
share one coordinate space (a fixed-size SVG world, not derived from
viewport/orientation) — confirmed on real hardware to move together with
zero drift, in both scroll directions and both orientations. Portrait is no
longer cropped the way it used to be.

**Stage 1.6 — Reader overhaul, account settings, sign-in/landing redesign**
(done, see handoff doc §12 for full detail): the in-app Reader rebuilt
Kindle-style (chrome-free full-screen, tap/swipe page turns, Font/Layout
settings sheet, two independent bookmark systems, two-way highlight/jump
sync with the Editor); an account-wide Settings surface (name, birthday,
special occasions, a global motion-preference toggle) backed by Supabase
Auth's `user_metadata`, no new tables; the landing page redesigned with a
bottom tab bar and its own light color palette; the sign-in screen
redesigned around full-bleed background art with a tap/swipe bottom-sheet
form. Real OAuth, the password-reset landing page, image compression for
the new background art, and day/night art for that same screen are the
concrete follow-ups — see "Still deferred" above.

**Stage 2 (in progress, scope expanded 2026-08-15)**: day/night/sunrise/
sunset visuals — originally scoped as the living map only, then also the
sign-in screen; now explicitly **app-wide**, covering the sign-in screen,
the landing page, and the writing app itself (map/list/editor), all
switching together on one schedule. Real reference art exists for the
living map's four states (see handoff doc §9); the sign-in screen has only
its one sunset scene so far; the writing app has no day variant designed
at all yet — art for all of this is expected to be supplied by the user.
Intended schedule source: real astronomical sunrise/sunset times (not
fixed clock hours), computed client-side via geolocation + a public-domain
solar calculation, with sunrise/sunset as ~1hr transition windows and
animated water/ship layers on the map/sign-in screens. Not yet built — see
handoff doc §9 and the new §13 for the open questions (asset delivery
format per surface, geolocation-decline fallback, and how a fixed dark
writing-app palette becomes two palettes) blocking implementation. The
Stage 1.6 motion-preference toggle (`motion_enabled` in `user_metadata`, a
`motion-on` class on `<html>`) was built in anticipation of gating this
work's animated layers, but no surface reads it yet.

**Stage 4 — in-app assistants and the character web (2026-08-21)**:

The **character knowledge graph** is built and running, and needs no API key to
use. It is the mobile answer to Map view, which a portrait phone cannot usefully
show. Characters, events and flagged lines are nodes in one graph with three
switchable layers: **Relationships** (who knows whom, coloured by what passes
between them), **Progression** (a character's arc through events in chapter
order, numbered from their own first event and traced as a path, lighting every
other character standing in those same events) and **Plants & Reveals** (each
plant tied to the reveal that pays it, with unpaid plants visible as unpaid). All
three list their contents as headings that expand to an explanation, and a
searchable index lists each kind separately so a growing web stays navigable. Populated three ways — by hand, by the
demo pack, or by extraction from the prose, which is the only one that costs
money. See handoff doc §17 for the schema, the deviations from the supplied spec,
and the traps.

The **assistants** themselves (groundwork built 2026-08-21, dormant by
choice): two in-house agents, **Icarus** (validation — continuity,
unreferenced ideas, arcs gone quiet; mostly deterministic SQL with a cheap
model only for the judgment step) and **Daedalus** (craft judgment —
structure, mythological parallels and where they should stop, technique,
grounded comparison to published work). The retrieval layer, the Edge
Function and the app-side toggle/panel are all built and committed; nothing
is deployed and no API key has been bought, so nothing runs and nothing is
billed. This is a deliberate pause, not an unfinished build. MCP is a
complementary later addition — a second door onto the same retrieval layer,
and the only path that would run on a Claude subscription rather than an API
key. See handoff doc §15 for the full design, the decisions worth not
re-litigating, and the one open question (which embedding provider, since
Anthropic has none).

The **engine is selectable per agent** — Claude, Kimi, DeepSeek, Qwen, GPT, or
any OpenAI-compatible host including a self-hosted one — because the model is the
least important thing separating the two agents. What actually separates them is
their tools, their permissions, their output contract and their retrieval
strategy: Icarus is read-only, cannot write prose at all, and must answer under a
schema of claim-and-evidence; Daedalus may propose document edits and additionally
receives a digest of the whole saga. A cheap model running Icarus is still Icarus.
Handoff doc §16.

**Stage 3**: the prose-only storyboard exists (mobile, 2026-09-24, handoff §37).
Image generation and anything else past prose-only tooling is still not started.

**Native mobile app (in progress, separate track from Stages 1-3 above)**:
a from-scratch React Native/Expo rewrite in `mobile/` (its own package.json,
not part of the PWA's `index.html`), started 2026-08-16 after the user
decided a PWA — still Chrome's engine underneath regardless of how "app-
like" it's made to feel, see the day/night/compass/fullscreen work above —
wasn't a substitute for a genuine native app. Full rationale, architecture
decisions, and phased scope live in the plan doc referenced in conversation
and in the handoff doc's dedicated section (§14); short version: same
Supabase backend/tables as the PWA (no schema changes), React Navigation +
Zustand, Expo SDK 57.

As of 2026-08-19 the mobile app has grown well past initial parity and now
has its own app-wide day/night theme system, a real e-reader, and several
features (sticky notes, book-level chapter creation, account settings) the
PWA either doesn't have on mobile at all or handles differently. Built and
verified on a real device: auth, project CRUD (including reordering, a
PWA gap filled mobile-first), List view (Book→Act→Chapter, book-wide drag-
reorder, a "+" per book to create a chapter directly into a chosen act),
the chapter drawer (word count that glows blue/gold/red against the book's
target instead of printing the raw numbers), a single always-editing
chapter editor (TextInput-native selection for Plant/Reveal/Note flagging,
autosave, version history), a from-scratch Reader (real page-level
pagination via off-screen text measurement, a chrome-hidden fullscreen mode
and a chrome-visible peeking three-page carousel, a table of contents that
slides in from the left, Font/Layout controls including alignment and a
curated font choice, local moving/pinned bookmarks, and two-way
"View in Editor"/"View in Reader" jumps that land on the exact selected
text), sticky notes ("The Margin", real `sticky_notes` table CRUD, cards
that open into a full-screen editor), and a Settings screen (day/night/auto
theme — auto follows the device clock, not the OS light/dark setting — plus
an app-scoped screen-brightness slider). The main hamburger menu and the
Reader's table of contents are both real slide-in-from-the-left panels
opened purely by an edge swipe, no button.

Added since (2026-08-21): a **living sign-in scene** ported from the PWA —
the layered artwork with bobbing ships, gliding birds, twinkling city
lights, flickering lanterns and drifting water bands, switching between
day/sunrise-sunset/night on real time with a manual override in Settings;
the PWA's **landing page** with its Home/Projects/+/Explore/Profile tab bar
in the same three time modes; a **Documents library** (the PWA's Master
Bible / character bibles / references / timelines, which mobile had lacked
entirely); **Google Drive import**, which pulls documents straight into a
project rather than making the writer copy them across by hand; **full-text
search**; a real **highlight** in the Reader; and the dormant **assistant**
groundwork described under Stage 4 above.

Added 2026-08-21: the **character web** described under Stage 4 above, which
is the mobile replacement for Map view; a **demo pack** (`demo/`) that loads a
complete 17-chapter test project — prose, scenes, POV, documents, cast,
relationships and 27 plant/reveal pairs flagged into the prose itself — from the
Projects tab in one tap, so every feature can be exercised against real material
without writing any (handoff §18); and **selectable engines** for the two
assistants.

Added 2026-08-22, in three passes:

**The character web's Plants & Reveals layer**, event **serial numbers**
(chronological by default, renumbered from a character's own first event when
they are selected in Progression) and per-character **progression paths** — a
gold ribbon through their events in order, drawn as a frame overlay rather than
as links, because links would join the simulation and pull the arc into a ring.
Tapping an event turns it and its lines blue; a character keeps the gold. Plus a
searchable **index**, because past a couple of dozen nodes a graph you have to
pan through is a graph you stop opening.

**A fourth layer, Structure** — the map's own Book→Act→Chapter→Scene hierarchy,
with every chapter carrying its scenes, its flags and its moment. Chapters and
events are both in the graph and are **not the same thing**: an event is
somewhere characters are present and a chapter nobody has been placed in has
none, while a chapter exists regardless, owns the prose, and is what an
annotation actually hangs off. Notes joined plants and reveals as a third flag
kind. Six distinct node shapes.

**The Reader stopped making flags and started showing them.** Its
Plant/Reveal/Note button is gone; instead a header toggle (off by default,
persisted) tints plants green, reveals red and notes amber. Highlighting stays,
because a highlight is a reading mark rather than a story flag. The character
web is now reachable from the Reader and the Editor at **any granularity** — a
chapter, a scene, or one flagged line — through a single `focusNodeId`, which
needs no translation because all three are nodes under their own database ids.

Plants, reveals and notes are read live out of `chapters.annotations` rather
than copied into the graph tables, so flagging a line in the editor puts it on
the web with no sync step. **Four migrations have not been run against the live
project yet** — `20260822_graph_flags.sql`, `20260822b_graph_structure.sql`,
`20260823_graph_threads.sql` and `20260824_graph_pairs.sql`; each supersedes
the one before, so running only `20260824_graph_pairs.sql` is enough. Until then those layers return nothing and nothing
else breaks: the client defaults each key of the payload independently.
`graph/character-web-demo.html` is now generated from the renderer plus the demo
pack by `scripts/build-graph-demo.mjs` instead of being a hand-kept duplicate
with an invented cast.

Still not built: Map view (**not planned for mobile** — the character web
replaces it there), the remaining secondary features (continuity checker, POV
tracker, Mythic Threads — **trash was ported 2026-08-23**, see the parity section
below), a dictionary/word-lookup feature in the Reader
(deferred by explicit choice), and the two assistants' actual operation (built,
not deployed — see Stage 4 and handoff §15). Google Drive import is written but
needs a Google Cloud OAuth client and the Google provider enabled in the
Supabase dashboard before it can connect — account work, not code. See handoff
doc §14 for the mobile app's session-by-session detail, §16 for the engine
layer, §17 for the character web and §18 for the demo pack — this paragraph is
the summary only.

**PWA / mobile parity (2026-08-23).** The two apps were independent codebases
over one Supabase project, neither a superset of the other. Closed in both
directions so development can continue on both. Into the PWA: the character
web (all four layers, embedded from one shared renderer rather than
reimplemented) and day/night/auto. Out of the PWA: Map view, scrapped — the
web replaces it, and its removal took 228 KB out of `index.html`. Into
mobile: trash (same table and row shape as the PWA, so either app can restore
the other's deletions) and EPUB export. New in both, via the shared renderer:
mythic threads, and Progression laid out as a linear thread rather than a web.
Deliberately not ported: the PWA's POV tracker and Mythic Threads (superseded
by Progression's POV marks and by thread-flagged notes respectively), and the
continuity checker, which is Icarus's job now. See handoff §19.

- **🧵 The Loom + Arachne (2026-08-27)** — the write side of the braid. The braid
  renders; nothing in it ever created a flag. The Loom is the manual half: join a
  plant in one chapter to its reveal in another, which **the editor structurally
  cannot do** (it holds one chapter, so it can only offer what is in front of it).
  Many-to-many both ways, paid/open by the same rule the Ledger and braid use.
  `arachne` is **a tool on Daedalus, not a third agent** — briefly configured as one,
  and reversed: split the work into what needs a model and what does not, and nothing
  is left for a third speaker. Deciding what is a plant is craft judgment (Daedalus);
  anchoring, grouping and idempotency are deterministic (`graph/arachne.mjs`,
  `scripts/test-arachne.mjs`, 34 assertions). The decide/inscribe boundary is held by
  the proposal queue and that module, not by a second speaker. It concerns what the
  braid draws, **not the drawing** — layout, zoom, labels and find stay deterministic
  and keep working with every assistant off. Handler unwritten, and blocked on stages
  two/three. Handoff §24.

- **🎨 The drawer is artwork (2026-08-30, completed 2026-09-05)** — the nav
  drawer is supplied plates with live text printed into measured gaps. **Day and night
  are now the same two plates** — a header in the scroll flow, a city pinned to the foot
  — differing only in which files they name and whether a sun or a crescent sits over
  the rose; the full-height day plate and the fixed scroll window it forced are gone.
  `scripts/build-drawer-plates.py` conditions the supplied art and prints the two rail
  colours `theme.ts` carries. The app icon is the same rose, lifted off the same plate
  (`scripts/build-app-icon.py`, §36.2). Panel colours are
  **sampled from the artwork with Pillow**, never chosen, because the drawer is the
  plate and a chosen value shows as a seam. Section rows and the quotation box stay
  drawn in code: a row's parts must lay out together or they misalign, and the box
  moves when a section expands. Handoff §32.

- **✍️ The continuous Writer (2026-09-19)** — `Manage → Write`: one book as one scrolling
  manuscript, every chapter editable under its own heading, opening where you left off like
  the Reader. Beside the per-chapter Editor, not instead of it (a heading opens that chapter's
  Editor for flags and history). A **daily word target** counts finished prose only — chapters,
  never pages — as total-now minus a baseline taken on the day's first open. **Goals &
  streak** (2026-09-21, `lib/writingStats.ts`): streaks of met days and a daily reminder
  notification on unmet days, counted from either editor; needs `expo-notifications`, hence
  version 1.1.0 / build 5 and a new runtime. Goals and the streak live under **Profile** on
  the landing page, with today's words against the target top right on every tab (for the
  last-opened project). The drawer's first section is now **Write**: Write, Read, Pages,
  Treatments. Same day fixed
  the Editor overwriting new text with old on exit (a stale unmount closure; handoff §33.1)
  and the Reader hanging when opened from the Editor (no request deadline; §31.6).

- **📱 Found on the device (2026-09-19 → 21, handoff §36.3)** — four faults worth
  knowing because each looked like something else: a focused multiline `TextInput`
  keeps a vertical drag for itself (`scrollEnabled={false}` is not reliable on the new
  architecture — size the input to its content instead); a horizontal `ScrollView` in a
  column stretches its children to full height unless `flexGrow: 0`; a native `Modal`
  cannot survive the list beneath it remounting in the same instant; and a surface that
  **restates** a theme value instead of reading it drifts the next time the theme moves
  (the landing page was still "deep leather" three weeks after night became royal blue).

- **🔍 The craft layer (2026-09-21, handoff §35)** — **Prose reports** (sentence rhythm,
  repeated openings, overused words, adverbs, filter words, dialogue tags; deterministic,
  offline; Editor → Report, Discover → Prose report). **Version history** snapshots once per
  editing session, with a word-level **diff**. **Word export** (.docx, manuscript format,
  hand-built OOXML over jszip). **Chronology** (Discover): `story_time` per chapter with
  carry-forward, `born` per character, ages and before-birth contradictions — needs
  `20260825_spine_support.sql`, **still unrun**; degrades and says so. **Progressions**:
  what a document says as of a chapter — needs `20260921_progressions.sql`, **unrun**;
  degrades and says so.

- **🗂 Backup and restore (2026-09-21, corrected 2026-09-24)** — Profile. **Save a backup
  file**: everything in one `.json` — chapters, documents, pages, treatments, scenes, the
  braid — through the share sheet, which is **the way to get a copy into Google Drive**
  (Drive's provider refuses to hand a folder to Android's picker, so the folder route below
  cannot reach it; §34.1 corrects the original assumption). **Mirror to a folder**: a folder
  on the phone or one a sync app watches, written after every save. **Restore from a backup**:
  additive, idempotent, never deletes, into a new project by default (§34.2). The first
  snapshot carried chapters and pages only and would have lost the Master Bible; it now
  carries every project-scoped table. Needs build 6 / 1.2.0 (`expo-document-picker`).

- **📴 Offline (2026-08-30)** — the app opens and is writable without a network.
  Auth had a launch hang (a token refresh that cannot fail fast), now on a 2.5s
  deadline. Chapters, pages and treatments read from a last-known-good cache and
  **write local-first through an outbox** (`mobile/src/lib/outbox.ts`): client-minted
  ids make replay idempotent, updates coalesce so six hours of autosave is one
  pending write, order is preserved, and a rejected op is dropped rather than
  blocking those behind it. No new dependency, so it ships over the air. The braid
  still needs the network (three.js from a CDN). `fallbackToCacheTimeout` is 0 since
  2026-09-21 (build 4) -- launch no longer waits up to 8s on the update server; the
  in-app check offers updates instead, on launch and on every resume. Handoff §31.

## Design principles worth preserving

- Every AI feature must stay behind the `aiEnabled` toggle and must never be
  required for core functionality — add/edit/organize/write must work fully
  offline with AI off.
- Flags, never hard limits. Word targets, continuity gaps, orphan plants —
  all advisory. Nothing should block the user from writing what they want.
- Destructive actions get a confirmation and a trash entry, not a silent
  permanent delete.
- The aesthetic (Cinzel headers, parchment/leather palette, the embedded map
  background) is a deliberate, discussed choice — "papyrus, Pirates of the
  Caribbean, Avatar, Dune" — not a placeholder theme. Mobile chrome (List
  view, the hamburger nav drawer) has since been redesigned to match an
  approved gilded/parchment concept — see the handoff doc for what's real
  art vs. CSS/SVG placeholder in that redesign.
- Temporary diagnostic code must be clearly marked and actually removed once
  it's served its purpose. `DEBUG_TOUCH_OVERLAY` and the drawer-scroll console
  logging were the live examples; both were removed 2026-09-24 (handoff §38).
