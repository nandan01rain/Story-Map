# StoryMap server side

Everything here runs on Supabase, not on the device. It exists for one reason: API keys must
never reach client code. Since Stage A (handoff §65) the keys are **the writer's own**, entered
in Assistant settings in either app, sealed by the function and never returned to a client.
The function itself holds only one secret of its own (the sealing secret) and a list of the
accounts it answers.

```
supabase/
  migrations/   SQL to run once, by hand, in the dashboard
  functions/
    assistant/  the Icarus + Daedalus Edge Function
```

## 1. Run the migrations

Two files, in this order: `migrations/20260821_assistant_retrieval.sql` (the search index),
then `migrations/20261012_assistant_library.sql` (lets the index hold scenes, pages, storyboard
notes and characters, and creates the proposal queue the assistants write their suggestions to).
Then `migrations/20261213_assistant_keys.sql` (Stage A: the sealed-key table no client can read,
the key-status function, and the numbers-only run log).
Then, for Reading (impact build R3): run `checks/20261219_precheck.sql`, which only reads; if every `ok` is true, paste
`migrations/20261219_reading_record.sql`, and deploy the function (section 3) in the same sitting. To undo it:
`reverse/20261219_reading_record_reverse.sql`.
Then `migrations/20261220_query_layer.sql` (R4), and for Arcs (R5) `migrations/20261220b_arcs.sql`, and for Check a change (R6)
`migrations/20261220c_change_check.sql`, and for Branches (R7) `migrations/20261221_branches.sql` (never an older one again after it); after each, run the file of the same date in `checks/`, which only reads. Deploy the
function again after the second and the third.

You need DDL rights, which the app's anon key does not have and never should. Two ways to
get them, both using access you already own as the project's owner:

**The dashboard (no install, recommended).**

1. Open [supabase.com/dashboard](https://supabase.com/dashboard) and pick the StoryMap project.
2. **SQL Editor** in the left sidebar → **New query**.
3. Paste the whole of `migrations/20260821_assistant_retrieval.sql` and press **Run**; then the
   same with `migrations/20261012_assistant_library.sql`.

The editor connects as `postgres`, the database superuser, so it can create extensions and
tables. The migration is written to be safe to run twice — every statement is guarded with
`if not exists` or `or replace` — so re-running it after an edit is fine.

**The CLI**, if you would rather keep migrations in version control:

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npx supabase db push
```

`db push` applies anything in `migrations/` that the remote has not seen. It asks for the
database password, which is under **Project Settings → Database**, not your account
password.

To confirm it worked, run this in the SQL Editor — it should return one row:

```sql
select count(*) from public.content_chunks;
```

## 2. Set the function's two settings (once, by you, in your own terminal)

Neither goes in chat, and neither is an API key. The commands read the values without
printing them.

**The sealing secret.** The function seals every API key you enter with this before storing
it. If it is ever lost or changed, stored keys can no longer be opened and you simply enter
them again in Assistant settings. Generate a random one and set it in one step (PowerShell):

```powershell
cd E:\StoryMap; $b = New-Object byte[] 48; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); npx supabase secrets set "ASSISTANT_KEY_SECRET=$([Convert]::ToBase64String($b))"; Remove-Variable b
```

**The accounts it answers.** The function refuses every account not listed here, and with
nothing set it answers nobody. Your user id is in the Supabase dashboard, Authentication →
Users (it is not a secret):

```powershell
cd E:\StoryMap; npx supabase secrets set ASSISTANT_ALLOWED_USER_IDS=<your-user-id>
```

`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically —
do not set them. The service role is used for one thing: reading and writing the sealed keys in
`assistant_keys`, a table no client role can touch, always for the account the request was
verified as.

API keys are **not** function secrets any more: `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY` and the
rest are no longer read. Enter keys in Assistant settings.

## 3. Deploy the function

```powershell
cd E:\StoryMap; npx supabase functions deploy assistant
```

Status, checked 2026-12-18 by a read-only probe (handoff §66.2): a function named `assistant` is
deployed and answers; which version is not visible from outside. Nothing from the impact build (the
privacy gate, the project-scoped index) is live until it is deployed again with the command above.

Deployed without `--no-verify-jwt`, so Supabase's gateway refuses any request without a valid
signed-in token before the function runs; the function then checks the token itself and the
allow-list. Check after deploying: a request with no token gets 401, and a signed-in account
not on the list gets 403.

## 4. In the app: Assistant → Settings

For each job (reading scenes in bulk; questions and checks): a provider, its base URL (a preset
fills it), and the model name exactly as the provider's console shows it. Save and test runs a
few tiny calls with none of your text and reports what the model can do. Enter your keys. The
first time a provider would receive your text you are shown its data notice and confirm once.

Embeddings are optional. With a Voyage key, questions are found by meaning (`voyage-4`, `output_dimension`
1024, matching the `vector(1024)` column; switched from `voyage-3.5` before anything was indexed); without one, by exact words. Every answer says
which.

## Billing

Both keys bill per request. Nothing is charged while the assistant toggle is off — with one
caveat worth knowing: **indexing costs money too**, because embedding a chapter is an API
call. Indexing is therefore gated on the same toggle, and only runs while the assistant is
switched on. Turning it on for the first time pays to index the existing manuscript once;
after that only changed chunks are re-embedded, which is why chunks carry a content hash.

Set a spend cap at each provider you use if you want a hard ceiling rather than a habit. Free
tiers rate-limit instead: the function waits and retries on a 429 (Retry-After honoured) and
says "slowed by free-tier limits"; Assistant settings shows each model's requests today. Free-tier
and data terms are the provider's, and StoryMap has not confirmed any of them.

## Routes

All take a signed-in user's JWT in `Authorization`, and refuse accounts not in
`ASSISTANT_ALLOWED_USER_IDS`. The function forwards the JWT to PostgREST and runs as that user
for everything it reads or writes of the manuscript, so row-level security decides what can be
read. The service role is used only for the sealed keys.

### `POST /assistant/keys`

`{ slot, key }` stores or replaces a key; `{ slot, clear: true }` removes it. Replies
`{ slot, set }` — never the key.

### `POST /assistant/test`

`{ provider, baseUrl, model }`. The test call: replies `{ report, key }`, the capability report
(tool calls, how answers can be held to shape, what degrades) the app stores with the model.

### `POST /assistant/index`

```json
{ "projectId": "...", "sourceType": "chapter", "sourceId": "...", "title": "...", "content": "..." }
```

Chunks on paragraph boundaries, embeds only what changed, returns `{ indexed, total, unchanged }`.

### `POST /assistant/reading-plan`

`{ projectId }`. What there is to read, what each tested model would take (tokens, time, money), the trial, the go-ahead
and discard rates. Calls no model.

### `POST /assistant/reading-next`

`{ projectId, scope?: 'trial', picks?: [{ type, id }], retry? }`. Reads one scene into the record, or answers
`{ waitMs }`. `trial` needs one to five picked scenes. Without it, the server wants a finished trial and the writer's
go-ahead. `extract-graph` is the older apps' name for reading one chapter.

### `POST /assistant/arcs-plan`

`{ projectId }`. For each book: how many scenes a model could be asked about for arcs, how many were, how many are not
ready, and an estimate per tested model. Calls no model.

### `POST /assistant/arcs-next`

`{ projectId, part, retry? }`. Asks about one piece of one book (`part` is `B1`, `Backstory`...) and stores what it
proposes, unconfirmed, or answers `{ waitMs }`. Wants the writer's go-ahead for that book, model and number of scenes.

### `POST /assistant/impact-start`

`{ projectId, changeId, assistant? }`. Checks a saved change: exact lookups, then the search by meaning (not with
`assistant: false`, or without a Voyage key and its terms). Saves the flags and what is left to ask. Asks no model.

### `POST /assistant/impact-plan`, `POST /assistant/impact-next`

`{ projectId, runId }`: what asking a model about the rest would take. Then `{ projectId, runId, go: { model, pieces } }`
asks about one piece at a time, or answers `{ waitMs }`. `go` is the writer's go-ahead for that model and that many.

### `POST /assistant/ask`

```json
{ "projectId": "...", "agent": "daedalus", "question": "...", "history": [], "currentChapter": "..." }
```

Returns `{ agent, contract, text, sources, toolCalls, proposals, usage }`. `sources` is what the
first retrieval found; `toolCalls` is every tool the agent then used (searches, reads, checks),
so the writer can see what the answer rests on rather than take it on faith. Icarus (the
librarian) answers with `contract: "cited"` -- `text` is JSON `{ answer, citations, findings }`;
Daedalus (the editor) in prose.

### Tools and proposals (2026-10-12)

The agents work through a tool loop (`call-model.ts`, both dialects). Their tools are in
`tools.ts`, with each agent's permissions enforced there rather than in a prompt: the library
(`library.ts` -- search by meaning or by exact words, read any document, chapter, scene, page,
storyboard or character, the outline) and six deterministic checks (unpaid plants, unmet scene
requirements, idle threads, POV gaps, old unread pages, unplaced scenes) for both; proposals
(`proposals.ts`) for filing a page as a scene, a storyboard note, a scene's chapter, a
character's fields -- both -- and an exact text edit, Daedalus only. **Proposals change nothing**:
they wait in `assistant_proposals` until the writer accepts in the app (Assistant →
Proposals), which re-checks them against the current text and applies them through the app's
own stores.
