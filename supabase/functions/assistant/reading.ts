// The reading pass (impact build R3): one scene per request, into the record, resumable and paced.
//
//   POST /assistant/reading-plan  -- what there is to read and what it would cost. Calls no model, sends nothing.
//   POST /assistant/reading-next  -- reads ONE scene, or says how long to wait. The app calls it in a loop, so
//                                    closing the app stops the run and opening it again carries on.
//
// What is read is kept in scene_reads (20261219_reading_record.sql): a scene already read at its present text is never
// sent again, whichever model read it (20261222_summaries.sql); an edited scene is due again, and only that scene.
// Choosing another model, or new instructions, makes nothing due. The writer can ask for what ONE model read to be read
// again (`again`), and sees the cost first, as for any reading.
//
// Nothing is sent until: the writer picked the scenes (a trial, up to five) or recorded a go-ahead for this
// model on this project (the full read); the privacy gate passes on EVERYTHING the request carries, known names
// included; and the provider's limits have room (pace.ts).
import type { ModelReply, ModelRequest } from './call-model.ts';
import { capabilityKey, type Engine, engineFor, logRun, type RunRow } from './engine.ts';
import { buildRecord, mergeReadings, namesFor, partsOf, type Reading, READING_SCHEMA, READING_SYSTEM, rosterText, type RosterName } from './extract.ts';
import { type KeyStore, scrub } from './keys.ts';
import { overCap } from './spend.ts';
import { type PresetId, PRESETS, resolveJob } from './models.ts';
import { estimate, type Limits, limitsFor, type Measured, pace, type PastCall, type Price, priceFor, textTokens } from './pace.ts';
import { isPlaceholderName } from './privacy.ts';
import { findWords } from './verbatim.ts';

// deno-lint-ignore no-explicit-any
type Db = any;
export type ReadCtx = { supabase: Db; userId: string; meta: Record<string, unknown>; store: KeyStore; secret: string };
export type ReadDeps = { call: (req: ModelRequest) => Promise<ModelReply>; now?: () => number; sleep?: (ms: number) => Promise<void> };
export type Out = { status: number; body: Record<string, unknown> };
const bad = (error: string, extra: Record<string, unknown> = {}, status = 400): Out => ({ status, body: { error, ...extra } });

export const TRIAL_SCENES = 5;
const MAX_TRIES = 3;
const MIGRATION = '20261219_reading_record.sql';
/** Raise it when READING_SYSTEM or READING_SCHEMA changes (supabase/tests/r8_server.mjs holds them to it). */
export const READ_PROMPT = 1;

type QueueRow = {
  source_type: 'treatment' | 'chapter'; source_id: string; title: string; chars: number; source_hash: string; other_live: number; why_not: string | null;
  state: 'unread' | 'changed' | 'read' | 'failed' | 'reading' | 'not_read' | 'again'; attempts: number; error: string | null; found: number; kept: number; discarded: number;
  /** Since R8's migration; without it, reading goes by the present model alone, as before. */
  mine?: string | null; read_by?: string[]; tried?: boolean;
};
type Pick = { type: string; id: string };
export type GoAhead = { model: string; at: string; scenes: number; from?: string };
type Config = {
  capabilities?: Record<string, { ok?: boolean }>;
  reading_go?: Record<string, GoAhead>;
  reading_again?: Record<string, GoAhead>;
  reading_limits?: Record<string, Limits & { price?: Price }>;
};
const cfg = (ctx: ReadCtx) => ((ctx.meta?.assistant_config ?? {}) as Config);

/** The fixed part of every request, in characters: the instructions, the shape, and the few known names. */
const FIXED_CHARS = READING_SYSTEM.length + JSON.stringify(READING_SCHEMA).length + 600;
/** Room for the answer, by the length of the scene: enough to finish, small enough for a low per-minute cap. */
const answerRoom = (tokens: number) => Math.min(4000, Math.max(1500, 1000 + tokens));

const missing = (message: string) => /could not find the function|does not exist|schema cache/i.test(message);

const NEEDS_R8 = '20261222_summaries.sql';
async function queueOf(ctx: ReadCtx, projectId: string, branchId: string | null, model: string, again: string | null = null): Promise<QueueRow[] | Out> {
  // As one value per page: the API stops a list at 1,000 rows, and a saga can have more scenes than that.
  const rows: QueueRow[] = [];
  let prompt: { p_prompt?: number } = { p_prompt: READ_PROMPT };
  for (let page = 0; ; page++) {
    const ask = () => ctx.supabase.rpc('reading_queue', { p_project_id: projectId, p_branch_id: branchId, p_model: model, p_offset: page * 1000, ...prompt });
    let { data, error } = await ask();
    // The function was deployed before R8's migration was pasted: reading goes on as it did.
    if (error && page === 0 && missing(error.message)) { prompt = {}; ({ data, error } = await ask()); }
    if (error) return bad(missing(error.message) ? `Reading needs its database tables. Paste ${MIGRATION} into the SQL Editor first.` : error.message, missing(error.message) ? { needsMigration: MIGRATION } : {});
    rows.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  if (!again) return rows;
  if (rows.length && !rows[0].read_by) return bad(`Reading again needs its database tables. Paste ${NEEDS_R8} into the SQL Editor first.`, { needsMigration: NEEDS_R8 });
  // What that model read, and this one with these instructions has not: due, until this one has read it or given up on it.
  return rows.map((r) => {
    if (r.state !== 'read' || !r.read_by!.includes(again) || r.mine === 'read') return r;
    return { ...r, state: r.mine === 'reading' ? 'reading' : r.mine === 'failed' && r.attempts >= MAX_TRIES ? 'failed' : 'again' };
  });
}

const isOut = (x: QueueRow[] | Out): x is Out => !Array.isArray(x);
const readable = (q: QueueRow[]) => q.filter((r) => r.state !== 'not_read');
const due = (q: QueueRow[], again: string | null = null) => q.filter((r) => (again ? r.state === 'again' : r.state === 'unread' || r.state === 'changed' || (r.state === 'failed' && r.attempts < MAX_TRIES)));
/** Has the trial been read on this model? Scenes read before and edited since still count. */
const triedIt = (r: QueueRow) => r.tried ?? (r.state === 'read' || r.state === 'changed');
const triedOut = (q: QueueRow[]) => q.filter(triedIt).length;
/** How many scenes make a trial: five, or as many as this model has read or could now read. */
const trialNeeds = (q: QueueRow[], again: string | null) => { const d = new Set(due(q, again)); return Math.min(TRIAL_SCENES, q.filter((r) => triedIt(r) || d.has(r)).length); };

/** Why a full read may not start, or null. */
function goAheadProblem(ctx: ReadCtx, projectId: string, model: string, q: QueueRow[], again: string | null): string | null {
  const need = trialNeeds(q, again), read = triedOut(q), n = due(q, again).length;
  if (read < need) return `Try ${need} scenes you choose first, and look at what it took from them (${read} read so far on this model).`;
  const go = again ? cfg(ctx).reading_again?.[projectId] : cfg(ctx).reading_go?.[projectId];
  if (!go || go.model !== model || (again && go.from !== again)) return again ? 'Reading these again waits for your go-ahead.' : 'The full read waits for your go-ahead on this model.';
  if (n > go.scenes) return `You gave the go-ahead for ${go.scenes} scenes and ${n} are now due. Look at the estimate and give it again.`;
  return null;
}

// ---------------------------------------------------------------- the plan

export async function readingPlan(body: Record<string, unknown>, ctx: ReadCtx): Promise<Out> {
  const projectId = String(body.projectId ?? ''), branchId = body.branchId ? String(body.branchId) : null, again = againOf(body);
  if (!projectId) return bad('projectId is required.');
  const m = resolveJob(ctx.meta, 'reading');
  const current = 'error' in m ? null : capabilityKey(m.provider, m.id);
  const q = await queueOf(ctx, projectId, branchId, current ?? '', again);
  if (isOut(q)) return q;

  // What has been measured: every finished read, by model.
  const { data: reads } = await ctx.supabase.rpc('reading_totals', { p_project_id: projectId, p_branch_id: branchId });
  const totals = new Map<string, { scenes: number; chars: number; input: number; output: number; found: number; kept: number; discarded: number; reasons: Record<string, number> }>(
    ((reads ?? []) as Record<string, unknown>[]).map((r) => [String(r.model), {
      scenes: Number(r.scenes), chars: Number(r.chars), input: Number(r.input_tokens), output: Number(r.output_tokens),
      found: Number(r.found), kept: Number(r.kept), discarded: Number(r.discarded), reasons: (r.reasons ?? {}) as Record<string, number>,
    }]));

  const config = cfg(ctx);
  // Every model that has passed its test, the chosen one first.
  const keys = [...new Set([...(current ? [current] : []), ...Object.entries(config.capabilities ?? {}).filter(([, c]) => c?.ok).map(([k]) => k)])];
  const estimates = keys.flatMap((key) => {
    const provider = key.slice(0, key.indexOf(':')) as PresetId, model = key.slice(key.indexOf(':') + 1);
    if (!PRESETS[provider]) return [];
    const mine = config.reading_limits?.[key];
    const { limits, yours } = limitsFor(provider, mine);
    const { price, note } = priceFor(provider, model, mine?.price);
    const t = totals.get(key);
    const measured: Measured | null = t ? { scenes: t.scenes, chars: t.chars, input: t.input, output: t.output } : null;
    // What is due is due for any of them. (Before R8's migration, another model would start from the beginning.)
    const list = (key === current || q[0]?.read_by ? due(q, again) : readable(q)).map((r) => r.chars);
    return [{ key, provider, label: PRESETS[provider].label, model, current: key === current, ...estimate(list, FIXED_CHARS, provider, limits, price, measured), limits, limitsAreYours: yours, priceNote: note }];
  });

  const count = (s: QueueRow['state']) => q.filter((r) => r.state === s).length;
  return {
    status: 200,
    body: {
      model: current, modelProblem: 'error' in m ? m.error : null,
      counts: { total: q.length, due: due(q, again).length, unread: count('unread'), changed: count('changed'), read: count('read'), failed: count('failed'), reading: count('reading'), notRead: count('not_read') },
      // Said plainly, so nothing is missing without a word: what is left out, and other live versions of a scene.
      leftOut: q.filter((r) => r.state === 'not_read').map((r) => ({ type: r.source_type, id: r.source_id, title: r.title, why: r.why_not })),
      otherLive: q.filter((r) => r.other_live > 0).map((r) => ({ type: r.source_type, id: r.source_id, title: r.title, versions: r.other_live })),
      estimates,
      trial: { need: trialNeeds(q, again), read: triedOut(q) },
      // Which models have read what is here, where the present one has not: what could be read again.
      again, readers: [...new Set(q.flatMap((r) => r.read_by ?? []))].sort().map((x) => ({ model: x, scenes: q.filter((r) => r.read_by?.includes(x) && r.mine !== 'read').length })).filter((x) => x.scenes),
      go: (again ? config.reading_again : config.reading_go)?.[projectId] ?? null,
      blocked: current ? (due(q, again).length ? goAheadProblem(ctx, projectId, current, q, again) : null) : 'Choose a model for reading scenes in Assistant settings.',
      quality: [...totals].map(([model, t]) => ({ model, scenes: t.scenes, found: t.found, kept: t.kept, discarded: t.discarded, rate: t.found ? t.discarded / t.found : 0, reasons: t.reasons })),
      scenes: readable(q).map((r) => ({ type: r.source_type, id: r.source_id, title: r.title, chars: r.chars, state: r.state, error: r.error, found: r.found, kept: r.kept, discarded: r.discarded, readBy: r.read_by ?? [] })),
    },
  };
}

const againOf = (body: Record<string, unknown>) => (typeof body.again === 'string' && body.again ? body.again : null);

// ---------------------------------------------------------------- one scene

const titleFrom = (title: string, text: string) =>
  title.trim() || (text.split('\n').map((l) => l.trim().replace(/^#+\s*/, '').replace(/\*\*/g, '').trim()).find(Boolean) ?? '').slice(0, 80) || 'Untitled scene';

const DAY = 86_400_000;
export async function pastCalls(ctx: ReadCtx, provider: string, model: string, now: number): Promise<PastCall[]> {
  const { data } = await ctx.supabase.from('assistant_runs').select('started_at, requests, input_tokens, output_tokens')
    .eq('user_id', ctx.userId).eq('provider', provider).eq('model', model).gte('started_at', new Date(now - DAY).toISOString())
    .order('started_at', { ascending: false }).limit(1000);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({ at: new Date(r.started_at as string).getTime(), requests: Number(r.requests), tokens: Number(r.input_tokens) + Number(r.output_tokens) }));
}

export async function readingNext(body: Record<string, unknown>, ctx: ReadCtx, deps: ReadDeps): Promise<Out> {
  const projectId = String(body.projectId ?? ''), branchId = body.branchId ? String(body.branchId) : null;
  if (!projectId) return bad('projectId is required.');
  const trial = body.scope === 'trial', from = againOf(body);
  const picks = (Array.isArray(body.picks) ? body.picks : []) as Pick[];
  const now = deps.now ?? Date.now;

  const m = resolveJob(ctx.meta, 'reading');
  if ('error' in m) return bad(m.error);
  const model = capabilityKey(m.provider, m.id);
  const q = await queueOf(ctx, projectId, branchId, model, from), newer = !!q && !isOut(q) && !!q[0]?.read_by;
  if (isOut(q)) return q;

  const picked = (r: QueueRow) => picks.some((p) => p.id === r.source_id && p.type === r.source_type);
  // Before the go-ahead, everything the model said is kept for the writer to judge it by. Afterwards, counts only.
  const judging = trial && goAheadProblem(ctx, projectId, model, q, from) !== null;
  if (trial) {
    if (picks.length < 1 || picks.length > TRIAL_SCENES) return bad(`Choose one to ${TRIAL_SCENES} scenes to try.`);
  } else {
    const problem = due(q, from).length ? goAheadProblem(ctx, projectId, model, q, from) : null;
    if (problem) return bad(problem, { needsGoAhead: true });
  }
  // Every loop ends: a scene is given up on after three failures. `retry` is the writer pressing "try again" on
  // one scene, and covers this one call only.
  const again = body.retry === true && picks.length === 1;
  const list = picks.length ? (again ? q.filter((r) => picked(r) && ['unread', 'changed', 'failed', 'again'].includes(r.state)) : due(q, from).filter(picked)) : due(q, from);
  const left = list.length;
  if (!left) return { status: 200, body: { done: true, left: 0, busy: q.filter((r) => r.state === 'reading' && (!picks.length || picked(r))).length } };

  // Failed ones last, so one bad scene never holds up the rest.
  const failedOnce = (r: QueueRow) => Number(r.state === 'failed' || r.mine === 'failed');
  const next = [...list].sort((a, b) => failedOnce(a) - failedOnce(b))[0];
  const name = { type: next.source_type, id: next.source_id, title: next.title };

  const { data: src, error: srcError } = await ctx.supabase.rpc('reading_sources', { p_project_id: projectId, p_source_id: next.source_id });
  if (srcError) return bad(srcError.message);
  const source = (src ?? [])[0] as { title: string; body: string; source_hash: string } | undefined;
  if (!source || source.source_hash !== next.source_hash) return { status: 200, body: { left, waitMs: 0, changedUnderneath: true } };
  const text = source.body, title = titleFrom(source.title, text);

  const { data: rosterData, error: rosterError } = await ctx.supabase.rpc('reading_roster', { p_project_id: projectId, p_branch_id: branchId });
  if (rosterError) return bad(rosterError.message);
  const roster = (rosterData ?? []) as RosterName[];
  const sendNames = namesFor(roster, text);

  // The privacy gate, on everything this request would carry. Names that are only placeholder tokens keep the
  // synthetic exemption; any other name is the writer's (R1 review fix 1).
  const bare = sendNames.flatMap((r) => [r.name, ...r.aliases]);
  const carried = [title, text, ...(bare.every(isPlaceholderName) ? [] : [bare.join('\n')])];
  // A title taken from the scene's own first line is that text, not a second thing.
  if (!source.title.trim()) carried.shift();
  const engine = await engineFor(ctx.meta, 'reading', ctx.store, ctx.secret, ctx.userId, carried, true);
  if ('error' in engine) return bad(engine.error, { stop: true });

  // Pace before sending: every part of this scene, with room for its answers.
  const parts = partsOf(text);
  const known = rosterText(sendNames);
  const sizes = parts.map((p) => { const t = textTokens(READING_SYSTEM.length + JSON.stringify(READING_SCHEMA).length + known.length + p.length, m.provider); return { input: t, room: answerRoom(textTokens(p.length, m.provider)) }; });
  const biggest = Math.max(...sizes.map((s) => s.input + s.room));
  const over = await overCap(ctx, m.provider, m.id, sizes.reduce((n, s) => n + s.input + s.room, 0), now());
  if (over) return bad(over, { stop: true, overCap: true });
  const { limits } = limitsFor(m.provider, cfg(ctx).reading_limits?.[model]);
  const when = pace(limits, await pastCalls(ctx, m.provider, m.id, now()), biggest, now());
  if (!when.go && !('tooBig' in when)) return { status: 200, body: { left, waitMs: when.waitMs, why: when.why, next: name } };

  const claim = { p_project_id: projectId, p_branch_id: branchId, p_source_type: next.source_type, p_source_id: next.source_id, p_hash: next.source_hash, p_model: model, ...(newer ? { p_prompt: READ_PROMPT } : {}) };
  const { data: mine, error: claimError } = await ctx.supabase.rpc('claim_reading', claim);
  if (claimError) return bad(claimError.message);
  if (mine !== true) return { status: 200, body: { left, waitMs: 1000, busy: 1 } }; // another device has just taken it
  const onRead = async (row: Record<string, unknown>): Promise<string | null> => {
    let u = ctx.supabase.from('scene_reads').update(row)
      .eq('project_id', projectId).eq('source_type', next.source_type).eq('source_id', next.source_id).eq('source_hash', next.source_hash).eq('model', model);
    if (newer) u = u.eq('prompt_version', READ_PROMPT);
    u = branchId ? u.eq('branch_id', branchId) : u.is('branch_id', null);
    return (await u).error?.message ?? null;
  };
  const mark = async (status: 'failed' | 'waiting', error: string) => { await onRead({ status, error: error.slice(0, 300), finished_at: new Date(now()).toISOString() }); };
  if (!when.go) {
    const why = `About ${biggest.toLocaleString('en-US')} tokens, over this model's limit of ${('limit' in when ? when.limit : 0).toLocaleString('en-US')} at once. Use a model with a larger limit for it.`;
    await mark('failed', why);
    return { status: 200, body: { left: left - 1, waitMs: 0, scene: name, failed: why } };
  }

  return await readOne({ ctx, deps, engine, projectId, branchId, model, next, left, name, text, title, parts, known, sizes, limits, roster, mark, onRead, judging, now });
}

type One = {
  ctx: ReadCtx; deps: ReadDeps; engine: Engine; projectId: string; branchId: string | null; model: string; next: QueueRow; left: number; name: Pick & { title: string };
  text: string; title: string; parts: string[]; known: string; sizes: { input: number; room: number }[]; limits: Limits; roster: RosterName[];
  mark: (status: 'failed' | 'waiting', error: string) => Promise<void>; onRead: (row: Record<string, unknown>) => Promise<string | null>; judging: boolean; now: () => number;
};

async function readOne(o: One): Promise<Out> {
  const { ctx, engine, next } = o;
  const t0 = o.now();
  const run: RunRow = { project_id: o.projectId, job: 'reading', route: 'reading-next', provider: engine.model.provider, model: engine.model.id, ms: 0, requests: 0, rate_limited: 0, input_tokens: 0, output_tokens: 0, outcome: 'ok' };
  const readings: Reading[] = [], replies: string[] = [];
  const sent: PastCall[] = [];
  let shapeFailed = '', waited = 0;
  try {
    for (let i = 0; i < o.parts.length && !shapeFailed; i++) {
      // A long chapter's later parts are paced too, inside the time one request to this function may take.
      if (i > 0) {
        const p = pace(o.limits, sent, o.sizes[i].input + o.sizes[i].room, o.now());
        const wait = !p.go && 'waitMs' in p ? p.waitMs : 0;
        if (waited + wait > 90_000) {
          const why = `This chapter needs ${o.parts.length} requests, more than this model's limits allow in one go. Use a model with a larger per-minute limit for it.`;
          await logRun(ctx.supabase, ctx.userId, { ...run, ms: o.now() - t0 });
          await o.mark('failed', why);
          return { status: 200, body: { left: o.left - 1, waitMs: 0, scene: o.name, failed: why } };
        }
        if (wait) { waited += wait; await (o.deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(wait); }
      }
      const reply = await o.deps.call({
        model: engine.model, apiKey: engine.apiKey, capability: engine.capability,
        system: READING_SYSTEM,
        stableContext: [o.known],
        messages: [{ role: 'user', content: `The scene${o.parts.length > 1 ? ` (part ${i + 1} of ${o.parts.length})` : ''}, titled "${o.title}":\n\n---\n\n${o.parts[i]}` }],
        maxTokens: o.sizes[i].room, thinking: false, webSearch: false, schema: READING_SCHEMA,
        tools: [], runTool: () => Promise.resolve({ text: 'No tools here.', isError: true }), maxSteps: 1,
        // Pacing is done above; one short retry covers a limit another app used up.
        http: { maxRetries: 1 },
      });
      run.requests += reply.requests; run.rate_limited += reply.rateLimited; run.input_tokens += reply.inputTokens; run.output_tokens += reply.outputTokens;
      sent.push({ at: o.now(), requests: reply.requests, tokens: reply.inputTokens + reply.outputTokens });
      if (o.judging) replies.push(reply.text);
      run.format = reply.format === 'failed' ? 'failed' : run.format === 'retried_ok' ? 'retried_ok' : reply.format;
      if (reply.format === 'failed') shapeFailed = reply.formatProblem ?? 'not the shape asked for';
      else readings.push(JSON.parse(reply.text) as Reading);
    }
  } catch (e) {
    const message = scrub(e instanceof Error ? e.message : 'The model call failed.', [engine.apiKey]);
    const status = (e as { status?: number }).status;
    const limited = (e as object)?.constructor?.name === 'RateLimited';
    await logRun(ctx.supabase, ctx.userId, { ...run, ms: o.now() - t0, outcome: limited ? 'rate_limited' : 'error', error: message });
    // Not the scene's fault, so it stays due. A refusal that will not mend itself (the key, the model name, the
    // account) stops the run; anything passing is tried again after a pause.
    if (limited) { await o.mark('waiting', message); return { status: 200, body: { left: o.left, waitMs: 60_000, why: 'minute', slowed: true, next: o.name } }; }
    if (status === 413) { await o.mark('failed', message); return { status: 200, body: { left: o.left - 1, waitMs: 0, scene: o.name, failed: message } }; }
    if (typeof status === 'number' && status >= 400 && status < 500) { await o.mark('waiting', message); return bad(message, { stop: true }, 502); }
    const last = next.attempts + 1 >= MAX_TRIES;
    await o.mark(last ? 'failed' : 'waiting', message);
    return { status: 200, body: last ? { left: o.left - 1, waitMs: 5_000, scene: o.name, failed: message } : { left: o.left, waitMs: 15_000, why: 'minute', trouble: message, next: o.name } };
  }
  await logRun(ctx.supabase, ctx.userId, { ...run, ms: o.now() - t0 });

  if (shapeFailed) {
    if (o.judging) await o.onRead({ trial: { replies, dropped: [] } });
    const why = `The answer did not come back in the shape asked for, even after one retry (${shapeFailed}).`;
    await o.mark('failed', why);
    return { status: 200, body: { left: o.left - 1, waitMs: 0, scene: o.name, failed: why } };
  }

  const record = buildRecord(o.text, mergeReadings(readings), o.roster);
  // First, so a trial scene is never marked read without what the writer needs to judge it: it would not be sent again.
  if (o.judging) {
    const problem = await o.onRead({ trial: { replies, dropped: record.dropped } });
    if (problem) { await o.mark('failed', `Read, but what was thrown away could not be saved: ${problem}`); return bad(`Read, but not saved: ${problem}`, { stop: true }, 500); }
  }

  // What the writer already confirmed from this scene: is each line still in it?
  const gone: string[] = [];
  for (const table of ['graph_nodes', 'graph_edges']) {
    let sel = ctx.supabase.from(table).select('id, quote').eq('project_id', o.projectId).eq('source_type', next.source_type).eq('source_id', next.source_id).eq('status', 'confirmed').not('quote', 'is', null);
    sel = o.branchId ? sel.eq('branch_id', o.branchId) : sel.is('branch_id', null);
    const { data } = await sel;
    for (const r of (data ?? []) as { id: string; quote: string }[]) if (!findWords(o.text, r.quote)) gone.push(r.id);
  }

  const { data: wrote, error } = await ctx.supabase.rpc('record_reading', {
    p: {
      project_id: o.projectId, branch_id: o.branchId, source_type: next.source_type, source_id: next.source_id, source_hash: next.source_hash, model: o.model, prompt_version: READ_PROMPT, title: o.title,
      chars: o.text.length, input_tokens: run.input_tokens, output_tokens: run.output_tokens, quote_gone: gone,
      entities: record.entities, interactions: record.interactions, facts: record.facts,
      found: record.found, kept: record.kept, discarded: record.discarded, reasons: record.reasons,
    },
  });
  if (error) { await o.mark('failed', `Read, but not saved: ${error.message}`); return bad(`Read, but not saved: ${error.message}`, { stop: true }, 500); }
  if ((wrote as { stale?: boolean })?.stale) return { status: 200, body: { left: o.left, waitMs: 0, changedUnderneath: true, scene: o.name } };
  return { status: 200, body: { left: o.left - 1, waitMs: 0, scene: o.name, found: record.found, kept: record.kept, discarded: record.discarded, reasons: record.reasons } };
}
