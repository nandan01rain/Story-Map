// StoryMap's assistant Edge Function.
//
// Bring your own model and key (Stage A, handoff §65): the writer chooses a provider and a model
// for each job and enters their own key in Assistant settings. The key is sealed here and never
// goes back to an app (keys.ts).
//
// Routes:
//   POST /assistant/keys           -- store, replace or remove one of the writer's keys
//   POST /assistant/test           -- the test call: what a model can do (probe.ts)
//   POST /assistant/index          -- chunk and embed a chapter or document (needs a Voyage key)
//   POST /assistant/ask            -- retrieve, then ask Icarus or Daedalus
//   POST /assistant/reading-plan   -- what there is to read into the record, and what it would cost
//   POST /assistant/reading-next   -- read one scene into the record (extract-graph: the older apps' name for it)
//   POST /assistant/arcs-plan      -- which parts could be asked about arcs, and what it would cost
//   POST /assistant/arcs-next      -- ask about the next few scenes of one part; proposals only
//   POST /assistant/impact-start   -- check a change: exact lookups and meaning search; no model is asked
//   POST /assistant/impact-plan    -- what asking a model about the rest of a check would take
//   POST /assistant/impact-next    -- ask about the next piece of a check
//   POST /assistant/summaries-plan -- which summaries are out of date, and what making them would take
//   POST /assistant/summaries-next -- make the next few
//   POST /assistant/memory         -- what goes with every question, and its size; no model is asked
//   POST /assistant/model-test     -- the synthetic test set, for a saved model
//
// WHO MAY CALL IT: a signed-in account (the gateway checks the JWT, and so does this), AND only an
// account named in ASSISTANT_ALLOWED_USER_IDS. Unset, it answers nobody.
//
// Every read and write of the writer's material runs as the calling user: their JWT is forwarded
// to PostgREST, so row-level security decides what they can read. The service role is used for
// one thing only -- the sealed keys, which no client role can touch -- and always for the verified
// user id (keys.ts).
import { fingerprint } from './fingerprint.ts';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

// No generated Database types in this project, so the client is typed loosely on purpose:
// ReturnType<typeof createClient> resolved every row to `never`.
// deno-lint-ignore no-explicit-any
type Db = SupabaseClient<any, any, any>;

import { type Chunk, chunkText, hashChunk } from './chunk.ts';
import { dropChunksPast, storedChunks, type StoredChunk } from './chunk-store.ts';
import { AGENTS, type AgentName, CITED_SCHEMA } from './agents.ts';
import { callModel, type ModelReply, RateLimited } from './call-model.ts';
import { capabilityKey, engineFor, logRun, type RunRow } from './engine.ts';
import { adminStore, allowed, getKey, type KeyStore, scrub, setKey } from './keys.ts';
import { resolveConfig, SLOT_LABEL } from './models.ts';
import { probeModel } from './probe.ts';
import { arcsNext, arcsPlan } from './arcs.ts';
import { replyJudges, SAY_PLAINLY, trimTurns } from './flags.ts';
import { impactNext, impactPlan, impactStart } from './impact.ts';
import { readingNext, readingPlan } from './reading.ts';
import { isRetiredDoc, type ToolContext } from './library.ts';
import { retrieve } from './retrieval.ts';
import { budgetFor, loadAlways, writeAlways } from './always.ts';
import { embedCounted, overCap } from './spend.ts';
import { summariesNext, summariesPlan } from './summaries.ts';
import { textTokens } from './pace.ts';
import { manuscriptGate, type PrivacyConfig } from './privacy.ts';
import { runTool, toolSpecs } from './tools.ts';
import { runTestSet, SENT_TEXTS } from './test-set.ts';

// Voyage caps a request by both count and total tokens; batching well under the limit keeps
// a single oversized chapter from failing the whole index pass.
const EMBED_BATCH = 64;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

type Ctx = {
  supabase: Db;
  userId: string;
  meta: Record<string, unknown>;
  store: KeyStore;
  secret: string;
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only.' }, 405);

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Not signed in.' }, 401);

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_ANON_KEY') ?? '',
    { global: { headers: { Authorization: authHeader } } },
  );

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) return json({ error: 'Not signed in.' }, 401);
  const userId = userData.user.id;
  if (!allowed(userId, Deno.env.get('ASSISTANT_ALLOWED_USER_IDS'))) {
    return json({ error: 'This assistant does not answer this account.' }, 403);
  }

  const ctx: Ctx = {
    supabase,
    userId,
    meta: (userData.user.user_metadata ?? {}) as Record<string, unknown>,
    store: await adminStore(),
    secret: Deno.env.get('ASSISTANT_KEY_SECRET') ?? '',
  };
  const route = new URL(req.url).pathname.split('/').filter(Boolean).pop();

  try {
    if (route === 'keys') return await handleKeys(req, ctx);
    if (route === 'test') return await handleTest(req, ctx);
    if (route === 'index') return await handleIndex(req, ctx);
    if (route === 'ask') return await handleAsk(req, ctx);
    if (route === 'reading-plan' || route === 'reading-next' || route === 'extract-graph') return await handleReading(req, ctx, route);
    if (route === 'arcs-plan' || route === 'arcs-next') {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const r = route === 'arcs-plan' ? await arcsPlan(body, ctx) : await arcsNext(body, ctx, { call: callModel });
      return json(r.body, r.status);
    }
    if (route === 'impact-start' || route === 'impact-plan' || route === 'impact-next') {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const r = route === 'impact-start' ? await impactStart(body, ctx) : route === 'impact-plan' ? await impactPlan(body, ctx) : await impactNext(body, ctx, { call: callModel });
      return json(r.body, r.status);
    }
    if (route === 'summaries-plan' || route === 'summaries-next') {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const r = route === 'summaries-plan' ? await summariesPlan(body, ctx) : await summariesNext(body, ctx, { call: callModel });
      return json(r.body, r.status);
    }
    if (route === 'memory') return await handleMemory(req, ctx);
    if (route === 'model-test') return await handleModelTest(req, ctx);
    return json({ error: `Unknown route: ${route}` }, 404);
  } catch (e) {
    // Never the request body; and the message is scrubbed of anything key-shaped.
    const message = scrub(e instanceof Error ? e.message : 'Unexpected error.');
    console.error(`assistant/${route}: ${message}`);
    return json({ error: message }, 500);
  }
});

// ---------------------------------------------------------------- keys and the test call

async function handleKeys(req: Request, ctx: Ctx) {
  const { slot, key, clear } = await req.json();
  // The key is never echoed: the reply says only whether the slot is now set.
  const r = await setKey(ctx.store, ctx.secret, ctx.userId, slot, key, clear === true);
  return json(r.body, r.status);
}

async function handleTest(req: Request, ctx: Ctx) {
  const { provider, baseUrl, model } = await req.json();
  const m = resolveConfig({ provider, baseUrl, model });
  if ('error' in m) return json({ error: m.error }, 400);
  const apiKey = await getKey(ctx.store, ctx.secret, ctx.userId, m.provider);
  if (!apiKey) return json({ error: `No ${m.label} key is set. Enter it first.` }, 400);

  // The test sends none of the writer's text, so it needs no data-notice confirmation.
  const t0 = Date.now();
  const { report, stats } = await probeModel(m, apiKey);
  await logRun(ctx.supabase, ctx.userId, {
    job: 'test', route: 'test', provider: m.provider, model: m.id, ms: Date.now() - t0,
    requests: stats.requests, rate_limited: stats.rateLimited, input_tokens: 0, output_tokens: 0,
    outcome: report.ok ? 'ok' : /free-tier limits/.test(report.error ?? '') ? 'rate_limited' : 'error',
    error: report.error ? scrub(report.error, [apiKey]) : null,
  });
  if (report.error) report.error = scrub(report.error, [apiKey]);
  return json({ report, key: capabilityKey(m.provider, m.id) });
}

// ---------------------------------------------------------------- indexing

async function voyageKey(ctx: Ctx): Promise<string | null> {
  return await getKey(ctx.store, ctx.secret, ctx.userId, 'voyage');
}

// The privacy gate for embeddings: Voyage receives the same text a model would, so it answers to
// the same recorded terms or override (impact build R1). Before R1 it had no gate at all.
function voyageGate(ctx: Ctx, texts: string[], exemptable: boolean) {
  const config = ((ctx.meta?.assistant_config ?? {}) as PrivacyConfig);
  return manuscriptGate(config, 'voyage', SLOT_LABEL.voyage, texts, exemptable);
}

async function handleIndex(req: Request, ctx: Ctx) {
  const { supabase, userId } = ctx;
  const { projectId, sourceType, sourceId, title, content } = await req.json();
  if (!projectId || !sourceType || !sourceId) {
    return json({ error: 'projectId, sourceType and sourceId are required.' }, 400);
  }
  const key = await voyageKey(ctx);
  if (!key) {
    return json({
      error: 'No Voyage key is set, so nothing is embedded. Questions use word search instead; add a Voyage key in Assistant settings to turn on meaning search.',
      noEmbeddingKey: true,
    }, 400);
  }

  const gate = voyageGate(ctx, [String(title ?? ''), String(content ?? '')].filter(Boolean), true);
  if (!gate.ok) return json({ error: gate.error, gated: true }, 400);

  const chunks = chunkText(content ?? '');

  // Everything currently stored for this source IN THIS PROJECT, so we can tell what changed.
  let existing: StoredChunk[];
  try {
    existing = await storedChunks(supabase, projectId, sourceType, sourceId);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Could not read the index.' }, 500);
  }

  const previous = new Map<number, { id: string; content_hash: string }>();
  for (const row of existing) previous.set(row.chunk_index, row);

  // A chapter edited in its third paragraph should cost one embedding, not forty. This is
  // the difference between indexing being background noise and being a bill.
  const changed: Chunk[] = chunks.filter(
    (chunk) => previous.get(chunk.index)?.content_hash !== hashChunk(chunk.content),
  );

  // Chunks past the end of the new text -- the source got shorter.
  const staleIndexes = [...previous.keys()].filter((index) => index >= chunks.length);
  await dropChunksPast(supabase, projectId, sourceType, sourceId, staleIndexes);

  if (changed.length === 0) {
    return json({ indexed: 0, total: chunks.length, unchanged: true });
  }

  let embeddings: number[][];
  try { embeddings = await embed(ctx, projectId, changed.map((c) => c.content), key); } catch (e) { return json({ error: e instanceof Error ? e.message : 'The meaning index could not be made.' }, 502); }

  const rows = changed.map((chunk, i) => ({
    user_id: userId,
    project_id: projectId,
    source_type: sourceType,
    source_id: sourceId,
    source_title: title ?? '',
    chunk_index: chunk.index,
    content: chunk.content,
    content_hash: hashChunk(chunk.content),
    embedding: embeddings[i],
    updated_at: new Date().toISOString(),
  }));

  const { error: upsertError } = await supabase
    .from('content_chunks')
    .upsert(rows, { onConflict: 'source_type,source_id,chunk_index' });
  if (upsertError) return json({ error: upsertError.message }, 500);

  return json({ indexed: rows.length, total: chunks.length, unchanged: false });
}

async function embed(ctx: Ctx, projectId: string, texts: string[], key: string): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) out.push(...await embedCounted(ctx, projectId, 'index', key, texts.slice(i, i + EMBED_BATCH), 'document'));
  return out;
}

// ---------------------------------------------------------------- asking

async function handleAsk(req: Request, ctx: Ctx) {
  const { supabase, userId } = ctx;
  const { projectId, agent, question, history, currentChapter } = await req.json();
  // Validated against the roster rather than trusted: an unknown name falls back to the
  // read-only agent, never to one that can write.
  const name: AgentName = agent === 'daedalus' ? 'daedalus' : 'icarus';
  const config = AGENTS[name];

  if (!projectId || !question) return json({ error: 'projectId and question are required.' }, 400);

  // The writer's model for questions and checks; nothing is sent unless it is all in place.
  // Never exempt: the agents' tools can read anything in the project, so what is sent is not known here.
  const sent = [String(question), String(currentChapter ?? '')].filter(Boolean);
  const engine = await engineFor(ctx.meta, 'questions', ctx.store, ctx.secret, userId, sent, false);
  if ('error' in engine) return json({ error: engine.error }, 400);

  const t0 = Date.now();
  const vGate = voyageGate(ctx, sent, false);
  const vKey = vGate.ok ? await voyageKey(ctx) : null;
  const embedQuery = vKey ? async (text: string) => (await embedCounted(ctx, projectId, 'ask', vKey, [text], 'query'))[0] : null;
  const offNote = vGate.ok
    ? undefined
    : `Found by exact words: nothing is sent to ${SLOT_LABEL.voyage}, because ${vGate.reason}.`;
  const { matches, retrieval } = await retrieve(supabase, projectId, question, config.matchCount, embedQuery, vKey, offNote);
  const passages = matches
    .map(
      (m, i: number) =>
        `[${i + 1}] ${String(m.source_type).replace(/^./, (c) => c.toUpperCase())}: ${m.source_title}
${m.content}`,
    )
    // A multi-line literal so the shape of what lands between two passages stays visible.
    .join(`

---

`);

  // What goes with every question, read again each time (always.ts): nothing said earlier in the chat changes it.
  let set: Awaited<ReturnType<typeof loadAlways>>;
  try { set = await loadAlways(supabase, projectId); } catch { return json({ error: 'The rulings and open flags could not be read, so nothing was asked. Try again.' }, 502); }
  const always = writeAlways(set, budgetFor(ctx.meta, projectId), engine.model.provider), flags = set.flags, open = always.flags;

  const stableContext: string[] = always.text ? [`What always goes with a question about this project, as the writer has it now:

${always.text}`] : [];
  if (config.useDigest) {
    const digest = await buildDigest(supabase, projectId);
    if (digest) stableContext.push(`Project overview:

${digest}`);
  }
  if (currentChapter) stableContext.push(`The chapter open in the editor:

${currentChapter}`);
  if (stableContext.length === 0) stableContext.push('No additional project context was supplied.');

  const userContent = passages
    ? `Relevant material from the project:

${passages}

---

${question}`
    : `${question}

(No material matched this question.)`;
  const messages = [...trimTurns(history), { role: 'user' as const, content: open ? `${open}

---

${userContent}` : userContent }];

  // The day's limit, on what this sends at least once. (What a tool then adds is counted once it has been sent.)
  const sending = [config.system, ...stableContext, ...messages.map((m) => m.content), JSON.stringify(toolSpecs(name))].reduce((n, t) => n + t.length, 0);
  const over = await overCap(ctx, engine.model.provider, engine.model.id, textTokens(sending, engine.model.provider) + 1_000, t0);
  if (over) return json({ error: over, overCap: true }, 400);

  // Everything a tool needs, and the place proposals made this turn are collected for the reply.
  const toolCtx: ToolContext = { supabase, projectId, userId, agent: name, embedQuery, proposals: [] };

  const run: RunRow = {
    project_id: projectId, job: 'questions', route: 'ask', provider: engine.model.provider, model: engine.model.id,
    ms: 0, requests: 0, rate_limited: 0, input_tokens: 0, output_tokens: 0, retrieval: retrieval.mode, outcome: 'ok',
  };
  let reply: ModelReply, judging: string | undefined, judgedNote: string | null = null;
  try {
    reply = await callModel({
      model: engine.model,
      apiKey: engine.apiKey,
      capability: engine.capability,
      system: config.system,
      stableContext,
      messages,
      maxTokens: config.maxTokens,
      effort: config.effort,
      thinking: config.preferThinking,
      // Web search is a per-agent capability, and only the Anthropic dialect has it here.
      webSearch: config.webSearch && engine.model.dialect === 'anthropic',
      schema: config.contract === 'cited' ? CITED_SCHEMA : undefined,
      tools: toolSpecs(name),
      runTool: (tool, input) => runTool(toolCtx, tool, input),
      maxSteps: config.maxSteps,
    });
    // Praise or a verdict is asked to be said plainly, once. If it comes back the same, the writer is told.
    const judged = replyJudges(reply, config.contract === 'cited');
    if (judged.length) {
      const again = await callModel({
        model: engine.model, apiKey: engine.apiKey, capability: engine.capability, system: config.system, stableContext,
        messages: [...messages, { role: 'assistant', content: reply.text }, { role: 'user', content: SAY_PLAINLY(judged) }],
        maxTokens: config.maxTokens, effort: config.effort, thinking: config.preferThinking, webSearch: false,
        schema: config.contract === 'cited' ? CITED_SCHEMA : undefined, tools: [], runTool: () => Promise.resolve({ text: 'No tools here.', isError: true }), maxSteps: 1,
      }).catch(() => null);
      const better = !!again && !!again.text.trim() && again.format !== 'failed' && !replyJudges(again, config.contract === 'cited').length;
      const sum = { requests: reply.requests + (again?.requests ?? 1), rateLimited: reply.rateLimited + (again?.rateLimited ?? 0), inputTokens: reply.inputTokens + (again?.inputTokens ?? 0), outputTokens: reply.outputTokens + (again?.outputTokens ?? 0) };
      reply = { ...reply, ...(better ? { text: again!.text, format: again!.format } : {}), ...sum };
      judging = better ? 'said again without praise or a verdict' : 'praise or a verdict stood after one retry';
      if (!better) judgedNote = `This reply judges ("${judged[0]}") even after being asked not to. That is the model's wording, not the check's.`;
    }
  } catch (e) {
    const message = scrub(e instanceof Error ? e.message : 'The model call failed.', [engine.apiKey]);
    await logRun(supabase, userId, { ...run, ms: Date.now() - t0, outcome: e instanceof RateLimited ? 'rate_limited' : 'error', error: message });
    return json({ error: message, slowed: e instanceof RateLimited }, 502);
  }
  await logRun(supabase, userId, {
    ...run, ms: Date.now() - t0, requests: reply.requests, rate_limited: reply.rateLimited,
    input_tokens: reply.inputTokens, output_tokens: reply.outputTokens, format: reply.format, error: judging,
  });

  // Provenance (Stage 7): keep the reply's fingerprint, never the reply, so a later paste of it
  // into the manuscript can be recognised. Best effort: a missing table costs nothing else.
  await recordOutput(supabase, projectId, name, reply.text).catch(() => {});

  return json({
    agent: name,
    // A librarian reply that never fitted its shape is shown as it arrived, and says so.
    contract: config.contract === 'cited' && reply.format === 'failed' ? 'prose' : config.contract,
    model: engine.model.id,
    engine: `${engine.model.label} · ${engine.model.id}`,
    text: reply.text,
    toolCalls: reply.toolCalls,
    proposals: toolCtx.proposals,
    sources: matches.map((m) => ({
      type: String(m.source_type),
      id: String(m.source_id),
      title: String(m.source_title),
    })),
    retrieval,
    slowed: reply.rateLimited > 0,
    format: reply.format,
    formatNote: reply.format === 'failed'
      ? `This reply did not come back in the librarian's answer shape even after one retry (${reply.formatProblem}). It is shown as it arrived.`
      : judgedNote,
    /** What is open in the database, whatever the reply says. */
    openFlags: flags?.length ?? null,
    toolsOff: reply.toolsOff,
    usage: { input_tokens: reply.inputTokens, output_tokens: reply.outputTokens },
  });
}

// ---------------------------------------------------------------- what goes with every question (impact build R8)

async function handleMemory(req: Request, ctx: Ctx) {
  const { projectId } = await req.json();
  if (!projectId) return json({ error: 'projectId is required.' }, 400);
  const jobs = ((ctx.meta?.assistant_config ?? {}) as { jobs?: Record<string, { provider?: string }> }).jobs;
  const set = await loadAlways(ctx.supabase, projectId);
  return json(writeAlways(set, budgetFor(ctx.meta, projectId), jobs?.questions?.provider ?? 'anthropic'));
}

// ---------------------------------------------------------------- the model test set (impact build R2)

// The same five synthetic scenes and questions for any saved model, scored in code (test-set.ts). Only
// synthetic text is sent, so the privacy gate exempts it; the run is logged like any other, job 'test'.
async function handleModelTest(req: Request, ctx: Ctx) {
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* no body: the questions job */ }
  const job = body.job === 'reading' ? 'reading' : 'questions';
  const engine = await engineFor(ctx.meta, job, ctx.store, ctx.secret, ctx.userId, SENT_TEXTS, true);
  if ('error' in engine) return json({ error: engine.error }, 400);
  const t0 = Date.now();
  const over = await overCap(ctx, engine.model.provider, engine.model.id, textTokens(SENT_TEXTS.join('').length, engine.model.provider), t0);
  if (over) return json({ error: over, overCap: true }, 400);
  const base: RunRow = {
    job: 'test', route: 'model-test', provider: engine.model.provider, model: engine.model.id,
    ms: 0, requests: 0, rate_limited: 0, input_tokens: 0, output_tokens: 0, outcome: 'ok',
  };
  try {
    const report = await runTestSet(engine, callModel);
    await logRun(ctx.supabase, ctx.userId, {
      ...base, ms: Date.now() - t0, requests: report.requests, rate_limited: report.rate_limited,
      input_tokens: report.input_tokens, output_tokens: report.output_tokens,
      format: report.failures.some((f) => !f.shape) ? 'failed' : 'ok',
    });
    return json({ key: capabilityKey(engine.model.provider, engine.model.id), report });
  } catch (e) {
    const message = scrub(e instanceof Error ? e.message : 'The test set failed.', [engine.apiKey]);
    await logRun(ctx.supabase, ctx.userId, { ...base, ms: Date.now() - t0, outcome: e instanceof RateLimited ? 'rate_limited' : 'error', error: message });
    return json({ error: message, slowed: e instanceof RateLimited }, 502);
  }
}

// ---------------------------------------------------------------- reading scenes into the record (reading.ts)

async function handleReading(req: Request, ctx: Ctx, route: string) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (route === 'reading-plan') { const r = await readingPlan(body, ctx); return json(r.body, r.status); }
  if (route === 'reading-next') { const r = await readingNext(body, ctx, { call: callModel }); return json(r.body, r.status); }
  // extract-graph: what an app from before R3 calls on leaving a chapter. The same reader now, for that one
  // chapter, from the saved text; it sends nothing without the writer's go-ahead.
  const r = await readingNext({ projectId: body.projectId, picks: [{ type: 'chapter', id: body.chapterId }] }, ctx, { call: callModel });
  return json(r.body.needsGoAhead ? { extracted: 0, flagged: 0, unchanged: true } : { extracted: r.body.kept ?? 0, flagged: 0, ...r.body }, r.body.needsGoAhead ? 200 : r.status);
}

// Daedalus reasons about the shape of the saga, and top-N passage retrieval cannot show
// shape -- it shows fragments. This assembles the outline: every chapter's position, title
// and status, plus the canon documents' titles. Cheap, and it is what lets the model answer
// "what structure should this adopt" instead of only "what does this passage say".
async function buildDigest(supabase: Db, projectId: string): Promise<string> {
  const [{ data: chapters }, { data: documents }] = await Promise.all([
    supabase
      .from('chapters')
      .select('book, act, "order", title, status')
      .eq('project_id', projectId)
      .order('book')
      .order('act')
      .order('order'),
    supabase.from('documents').select('*').eq('project_id', projectId),
  ]);

  const lines: string[] = [];
  let currentBook: number | null = null;
  let currentAct: number | null = null;
  for (const ch of chapters ?? []) {
    if (ch.book !== currentBook) {
      lines.push(`\nBook ${ch.book + 1}`);
      currentBook = ch.book;
      currentAct = null;
    }
    if (ch.act !== currentAct) {
      lines.push(`  Act ${ch.act}`);
      currentAct = ch.act;
    }
    lines.push(`    - ${ch.title || 'Untitled'}${ch.status ? ` (${ch.status})` : ''}`);
  }

  // Current documents only: a retired one is history, and listing it under "Canon documents"
  // is exactly how versions get mixed (handoff §58).
  const current = (documents ?? []).filter((d: Record<string, unknown>) => !isRetiredDoc(d));
  if (current.length > 0) {
    lines.push('\nCanon documents:');
    for (const doc of current) lines.push(`  - ${doc.title} [${doc.type}]`);
  }

  return lines.join('\n').trim();
}

/** The fingerprint of an assistant reply, kept so a paste of it can be recognised (handoff §63). */
async function recordOutput(supabase: SupabaseClient, projectId: string, agent: string, text: string) {
  const hashes = fingerprint(text ?? '');
  if (!hashes.length) return;
  const { error } = await supabase.from('assistant_output_hashes').insert({ project_id: projectId, agent, hashes, chars: (text ?? '').length });
  if (error) throw error;
}
