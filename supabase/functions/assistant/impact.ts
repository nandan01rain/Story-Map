// The change check, run (impact build R6): three nets, in order, each recorded in what the check says of itself.
//
//   POST /assistant/impact-start -- nets 1 (exact) and 2 (meaning), saved as a check with its flags. No model is asked.
//   POST /assistant/impact-plan  -- what asking a model about the rest of a check would take. Sends nothing.
//   POST /assistant/impact-next  -- net 3: asks about the next piece, or says how long to wait. The app calls it in turn.
//
// The check reads the record and the texts, and nothing else: no chat, no learned preference, no "be gentle". It is
// given none of them, so none of them can change what is flagged (supabase/tests/r6_check.mjs).
// Flags live in the database. Nothing here, and no assistant, can close one: only the writer does, with a reason.
import { everyRow, roomFor, Stop } from './arcs.ts';
import { askText, type BeatRow, buildHits, type Change, CHECK_ANSWER, CHECK_SCHEMA, CHECK_SYSTEM, exactNet, type LessonRow, type Name, type Piece, type Ref, type Reply, type SceneRow, type TermRow, type TextRow } from './change-check.ts';
import { capabilityKey, engineFor, logRun, type RunRow } from './engine.ts';
import { getKey, scrub } from './keys.ts';
import { matchChunks } from './library.ts';
import { EMBEDDING_MODEL, type PresetId, PRESETS, resolveJob, SLOT_LABEL } from './models.ts';
import { estimate, type Limits, limitsFor, pace, type Price, priceFor, textTokens } from './pace.ts';
import { manuscriptGate, type PrivacyConfig } from './privacy.ts';
import { type Out, pastCalls, type ReadCtx, type ReadDeps } from './reading.ts';
import { embedCounted, overCap } from './spend.ts';
import { PIECE_CHARS } from './arc-pass.ts';

const NEEDS = { what: 'Checking a change needs', file: '20261220c_change_check.sql' };
/** How alike a passage must be, and how many are looked at. The writer's own figures go in assistant_config.impact. */
export const MEANING = { cutoff: 0.35, top_k: 20 };
/** Things somebody learnt that are also searched for by meaning. The rest are found by their words alone. */
const LESSONS_SEARCHED = 8;
const MAX_TRIES = 2;
const ASSUMED_ANSWER = 1_200;
const FIXED = CHECK_SYSTEM.length + JSON.stringify(CHECK_SCHEMA).length + 800;
const SMALLEST = 2_000;

type Config = { capabilities?: Record<string, { ok?: boolean }>; reading_limits?: Record<string, Limits & { price?: Price }>; impact?: { cutoff?: number; top_k?: number } };
const cfg = (ctx: ReadCtx) => ((ctx.meta?.assistant_config ?? {}) as Config);
const bad = (error: string, extra: Record<string, unknown> = {}, status = 400): Out => ({ status, body: { error, ...extra } });
const key = (r: { source_type: string; source_id: string }) => `${r.source_type}:${r.source_id}`;

type Row = Record<string, unknown>;
type ChangeRow = { id: string; words: string; names: { id: string; label: string; how: 'gone' | 'changed' }[]; terms: string[]; applies_from: 'always' | 'time' | 'scene'; applies_from_story_time: number | string | null; applies_source_id: string | null };
type Scope = { projectId: string; branchId: string | null };
const scopeOf = (body: Row): Scope => ({ projectId: String(body.projectId ?? ''), branchId: body.branchId ? String(body.branchId) : null });

async function changeOf(ctx: ReadCtx, s: Scope, id: string): Promise<{ row: ChangeRow; time: number | null; source: string | null }> {
  let q = ctx.supabase.from('changes').select('id, words, names, terms, applies_from, applies_from_story_time, applies_source_id').eq('id', id).eq('project_id', s.projectId);
  q = s.branchId ? q.eq('branch_id', s.branchId) : q.is('branch_id', null);
  const { data, error } = await q.maybeSingle();
  if (error) throw new Stop(bad(/does not exist|schema cache/i.test(error.message) ? `${NEEDS.what} its database tables. Paste ${NEEDS.file} into the SQL Editor first.` : error.message, { needsMigration: NEEDS.file }));
  if (!data) throw new Stop(bad('That change is not in this project.'));
  const row = data as ChangeRow;
  return { row, time: row.applies_from === 'time' ? Number(row.applies_from_story_time) : null, source: row.applies_from === 'scene' ? row.applies_source_id : null };
}

/** The texts themselves, a few at a time: 200 scenes to an answer, so that no list is ever cut. */
async function textsOf(ctx: ReadCtx, s: Scope, ids: string[], time: number | null, source: string | null): Promise<Map<string, TextRow>> {
  const out = new Map<string, TextRow>(), all = [...new Set(ids)];
  for (let i = 0; i < all.length; i += 200) {
    const rows = await everyRow<TextRow>(ctx.supabase, 'change_texts', { p_project_id: s.projectId, p_ids: all.slice(i, i + 200), p_time: time, p_source: source }, NEEDS);
    for (const r of rows) out.set(key(r), { ...r, at: r.at === null ? null : Number(r.at) });
  }
  return out;
}

// ---------------------------------------------------------------- nets 1 and 2

export async function impactStart(body: Row, ctx: ReadCtx, f: typeof fetch = fetch): Promise<Out> {
  try { return await begin(body, ctx, f); } catch (e) { if (e instanceof Stop) return e.out; throw e; }
}

async function begin(body: Row, ctx: ReadCtx, f: typeof fetch): Promise<Out> {
  const s = scopeOf(body), changeId = String(body.changeId ?? ''), off = body.assistant === false;
  if (!s.projectId || !changeId) return bad('projectId and changeId are required.');
  const { row, time, source } = await changeOf(ctx, s, changeId);
  const base = { p_project_id: s.projectId, p_branch_id: s.branchId }, point = { p_time: time, p_source: source };
  const rows = <T extends { total: number }>(fn: string, args: Row) => everyRow<T>(ctx.supabase, fn, { ...base, ...args }, NEEDS);

  // ---- net 1: what the record and the words themselves say
  const names: Name[] = [];
  for (const n of row.names) {
    const known = (await rows<{ id: string; aliases: string[]; total: number }>('change_names', { p_words: n.label })).find((k) => k.id === n.id);
    names.push({ ...n, names: [n.label, ...(known?.aliases ?? [])] });
  }
  const change: Change = { id: row.id, words: row.words, names, terms: row.terms ?? [] };
  const ids = names.map((n) => n.id);
  const some = ids.length > 0;
  const [from, everywhere, lessons, terms, mentions] = await Promise.all([
    some ? rows<SceneRow>('change_scenes', { p_entities: ids, ...point }) : [],
    some ? rows<SceneRow>('change_scenes', { p_entities: ids }) : [],
    some ? rows<LessonRow>('change_lessons', { p_entities: ids, ...point }) : [],
    change.terms.length ? rows<TermRow>('change_terms', { p_terms: change.terms, ...point }) : [],
    some ? rows<TermRow>('change_terms', { p_terms: names.flatMap((n) => n.names), ...point }) : [],
  ]);
  const knowers = [...new Set(lessons.filter((l) => !l.known_otherwise).map((l) => l.knower))];
  const laterOf = new Map<string, SceneRow[]>();
  for (const r of knowers.length ? await rows<SceneRow>('change_scenes', { p_entities: knowers, ...point }) : []) laterOf.set(r.entity, [...(laterOf.get(r.entity) ?? []), r]);
  const beats = new Map<string, BeatRow>();
  for (const n of ids) for (const b of await rows<BeatRow & { beat_id: string }>('arcs_for_check', { p_entity: n, ...point, p_include_unconfirmed: true })) if (!beats.has(b.beat_id)) beats.set(b.beat_id, b);

  // ---- net 2: passages close in meaning to the change
  const want = { cutoff: cfg(ctx).impact?.cutoff ?? MEANING.cutoff, top_k: Math.min(50, Math.max(1, cfg(ctx).impact?.top_k ?? MEANING.top_k)) };
  const raw: { type: Ref['type']; id: string; title: string; lesson: number | null }[] = [];
  const net2 = off ? { ran: false, why: 'the assistant is switched off' } as { ran: boolean; why?: string; alike?: number; places?: number } : await meaningNet();
  async function meaningNet(): Promise<{ ran: boolean; why?: string; alike?: number; places?: number }> {
    const said = [change.words, ...lessons.filter((l) => !l.known_otherwise).slice(0, LESSONS_SEARCHED).map((l) => l.what)];
    const gate = manuscriptGate((ctx.meta?.assistant_config ?? {}) as PrivacyConfig, 'voyage', SLOT_LABEL.voyage, said, true);
    if (!gate.ok) return { ran: false, why: `nothing is sent to ${SLOT_LABEL.voyage}, because ${gate.reason}` };
    const voyageKey = await getKey(ctx.store, ctx.secret, ctx.userId, 'voyage');
    if (!voyageKey) return { ran: false, why: 'no key for meaning search is set' };
    try {
      const vectors = await embedCounted(ctx, s.projectId, 'impact-start', voyageKey, said, 'query', f);
      const open = lessons.map((l, i) => ({ l, i })).filter((x) => !x.l.known_otherwise);
      let alike = 0;
      for (let i = 0; i < vectors.length; i++) {
        for (const m of await matchChunks(ctx.supabase, s.projectId, vectors[i], want.top_k)) {
          if (Number(m.similarity) < want.cutoff) continue;
          const type = ({ scene: 'treatment', chapter: 'chapter', document: 'document' } as Record<string, Ref['type']>)[String(m.source_type)];
          if (!type) continue; // pages, storyboard notes and cards are not the story as written
          alike++;
          const lesson = i === 0 ? null : open[i - 1].i;
          if (!raw.some((x) => x.id === m.source_id && x.lesson === lesson)) raw.push({ type, id: String(m.source_id), title: String(m.source_title ?? ''), lesson });
        }
      }
      return { ran: true, alike, places: new Set(raw.map((r) => r.id)).size };
    } catch (e) {
      return { ran: false, why: `it failed: ${scrub(e instanceof Error ? e.message : String(e), [voyageKey], 160)}` };
    }
  }

  // Of the scenes before the change only the last few of each name are needed, to show where it stood.
  const after = new Set(from.map((r) => `${r.entity}|${key(r)}`));
  const before = ids.flatMap((id) => everywhere.filter((r) => r.entity === id && !after.has(`${id}|${key(r)}`)).slice(-5));
  const texts = await textsOf(ctx, s, [
    ...[...from, ...before, ...lessons, ...terms, ...[...laterOf.values()].flat()].map((r) => r.source_id), ...[...beats.values()].map((b) => b.source_id), ...raw.map((r) => r.id),
  ], time, source);
  // A passage is searched as it was when it was indexed; the place counts only while its text is still read.
  const found = raw.flatMap((r) => { const t = texts.get(`${r.type}:${r.id}`); return t ? [{ ...r, title: t.title, side: t.side }] : []; });
  // Arcs with a line in a scene only net 2 found.
  const fresh = new Set(found.filter((r) => r.lesson === null && r.side !== null && r.side >= 0 && !from.some((x) => x.source_id === r.id)).map((r) => r.id));
  if (fresh.size) {
    const every = await rows<BeatRow & { beat_id: string }>('arcs_for_check', { p_entity: null, ...point, p_include_unconfirmed: true });
    const arcs = new Set(every.filter((b) => fresh.has(b.source_id)).map((b) => b.arc_id));
    const more = every.filter((b) => arcs.has(b.arc_id) && !beats.has(b.beat_id));
    for (const b of more) beats.set(b.beat_id, b);
    for (const [k, t] of await textsOf(ctx, s, more.map((b) => b.source_id), time, source)) texts.set(k, t);
  }

  // ---- what is left for net 3
  const m = resolveJob(ctx.meta, 'questions');
  const limits = 'error' in m ? null : limitsFor(m.provider, cfg(ctx).reading_limits?.[capabilityKey(m.provider, m.id)]).limits;
  const room = 'error' in m || !limits ? PIECE_CHARS : Math.max(SMALLEST, roomFor(limits, m.provider, FIXED, 0, CHECK_ANSWER));
  const net = exactNet({ change, from, everywhere, lessons, terms, mentions, beats: [...beats.values()], laterOf, texts, meaning: found, room });

  const { data: cover, error: coverError } = await ctx.supabase.rpc('change_coverage', { ...base, ...point });
  if (coverError) return bad(coverError.message);
  const save = {
    project_id: s.projectId, branch_id: s.branchId, change_id: change.id, hits: net.hits, work: net.pieces, touched: net.touched,
    nets: { exact: { ran: true, names: names.length, terms: change.terms.length }, meaning: { ...net2, ...want, model: EMBEDDING_MODEL }, reasoning: { pieces: net.pieces.length } },
    coverage: { ...(cover as Row), found: net.counts },
  };
  const { data, error } = await ctx.supabase.rpc('start_impact_run', { p: save });
  if (error) return bad(error.message);
  return { status: 200, body: { runId: (data as { run: string }).run, flags: net.hits.length, pieces: net.pieces.length } };
}

// ---------------------------------------------------------------- what net 3 would take

export async function impactPlan(body: Row, ctx: ReadCtx): Promise<Out> {
  try {
    const s = scopeOf(body), run = await runOf(ctx, s, String(body.runId ?? ''));
    const left = (run.work as Piece[]).filter((w) => w.state === 'waiting' || w.state === 'asking');
    const m = resolveJob(ctx.meta, 'questions'), current = 'error' in m ? null : capabilityKey(m.provider, m.id), config = cfg(ctx);
    const keys = [...new Set([...(current ? [current] : []), ...Object.entries(config.capabilities ?? {}).filter(([, c]) => c?.ok).map(([k]) => k)])];
    const estimates = keys.flatMap((k) => {
      const provider = k.slice(0, k.indexOf(':')) as PresetId, model = k.slice(k.indexOf(':') + 1);
      if (!PRESETS[provider]) return [];
      const mine = config.reading_limits?.[k], { limits, yours } = limitsFor(provider, mine), { price, note } = priceFor(provider, model, mine?.price);
      const tooSmall = left.some((w) => textTokens(FIXED + w.chars, provider) + CHECK_ANSWER > Math.min(limits.tpm ?? Infinity, limits.tpd ?? Infinity));
      return [{ key: k, provider, label: PRESETS[provider].label, model, current: k === current, limits, limitsAreYours: yours, priceNote: note, tooSmall, ...estimate(left.map((w) => w.chars), FIXED, provider, limits, price, null, ASSUMED_ANSWER) }];
    });
    return { status: 200, body: { model: current, modelProblem: 'error' in m ? m.error : null, pieces: left.length, places: new Set(left.flatMap((w) => w.ask.map((a) => `${a.type}:${a.id}`))).size, estimates } };
  } catch (e) { if (e instanceof Stop) return e.out; throw e; }
}

type RunDbRow = { id: string; change_id: string; status: string; work: unknown };
async function runOf(ctx: ReadCtx, s: Scope, id: string): Promise<RunDbRow> {
  if (!s.projectId || !id) throw new Stop(bad('projectId and runId are required.'));
  let q = ctx.supabase.from('impact_runs').select('id, change_id, status, work').eq('id', id).eq('project_id', s.projectId);
  q = s.branchId ? q.eq('branch_id', s.branchId) : q.is('branch_id', null);
  const { data, error } = await q.maybeSingle();
  if (error) throw new Stop(bad(error.message));
  if (!data) throw new Stop(bad('That check is not in this project.'));
  return data as RunDbRow;
}

// ---------------------------------------------------------------- net 3, a piece at a time

export async function impactNext(body: Row, ctx: ReadCtx, deps: ReadDeps): Promise<Out> {
  try { return await next(body, ctx, deps); } catch (e) { if (e instanceof Stop) return e.out; throw e; }
}

async function next(body: Row, ctx: ReadCtx, deps: ReadDeps): Promise<Out> {
  const s = scopeOf(body), run = await runOf(ctx, s, String(body.runId ?? '')), now = deps.now ?? Date.now;
  const work = run.work as Piece[], waiting = work.filter((w) => w.state === 'waiting' || w.state === 'asking');
  if (run.status !== 'open' || !waiting.length) return { status: 200, body: { done: true, left: 0, replaced: run.status === 'replaced' } };
  const m = resolveJob(ctx.meta, 'questions');
  if ('error' in m) return bad(m.error, { stop: true });
  const model = capabilityKey(m.provider, m.id), go = (body.go ?? {}) as { model?: string; pieces?: number };
  if (go.model !== model || !(Number(go.pieces) >= waiting.length)) return bad('Asking a model waits for your go-ahead.', { needsGoAhead: true });

  // The one the database will hand out next: built first, so that the gate and the limits are asked before it is taken.
  const n = work.map((w, i) => ({ w, i })).filter(({ w }) => w.state === 'waiting' || w.state === 'asking').sort((a, b) => a.w.tries - b.w.tries || a.i - b.i)[0].i, piece = work[n];
  const name = { type: piece.ask[0].type, id: piece.ask[0].id, title: piece.label };
  const { row, time, source } = await changeOf(ctx, s, run.change_id);
  const texts = await textsOf(ctx, s, [...piece.ask, ...piece.with].map((r) => r.id), time, source);
  const change: Change = { id: row.id, words: row.words, names: row.names.map((x) => ({ ...x, names: [x.label] })), terms: row.terms ?? [] };
  const beats: BeatRow[] = [], purposes: string[] = [];
  for (const a of piece.arcs) {
    const lines = await everyRow<{ id: string; role: string; quote: string; confirmed: boolean; retired_at: string | null; left_out: string | null; quote_there: boolean; source_type: Ref['type']; source_id: string; total: number }>(ctx.supabase, 'arc_timeline', { p_project_id: s.projectId, p_branch_id: s.branchId, p_arc: a.id }, NEEDS);
    beats.push(...lines.filter((l) => l.confirmed && !l.retired_at && !l.left_out && l.quote_there).map((l) => ({ ...l, arc_id: a.id }) as unknown as BeatRow));
    purposes.push(...(await everyRow<{ text: string; total: number }>(ctx.supabase, 'change_purposes', { p_project_id: s.projectId, p_branch_id: s.branchId, p_arcs: [a.id] }, NEEDS)).map((x) => x.text));
  }
  const where = row.applies_from === 'always' ? 'It holds for the whole story.' : row.applies_from === 'time' ? `It holds from story time ${Number(row.applies_from_story_time)} on.` : 'It holds from one scene on. Every scene to look at comes after it.';
  const { text, labels } = askText(change, where, piece, texts, beats, purposes);

  // The privacy gate, on everything the request would carry.
  const carried = [...[...texts.values()].flatMap((t) => [t.title, t.body]), row.words, piece.tells, ...piece.arcs.map((a) => a.title), ...beats.map((b) => b.quote), ...purposes].filter((t) => t.trim());
  const engine = await engineFor(ctx.meta, 'questions', ctx.store, ctx.secret, ctx.userId, carried, true);
  if ('error' in engine) return bad(engine.error, { stop: true });
  const { limits } = limitsFor(m.provider, cfg(ctx).reading_limits?.[model]);
  const tokens = textTokens(FIXED + text.length, m.provider) + CHECK_ANSWER;
  const over = await overCap(ctx, m.provider, m.id, tokens, now());
  if (over) return bad(over, { stop: true, overCap: true });
  const when = pace(limits, await pastCalls(ctx, m.provider, m.id, now()), tokens, now());
  if (!when.go && !('tooBig' in when)) return { status: 200, body: { left: waiting.length, waitMs: when.waitMs, why: when.why, next: name } };

  const { data: claim, error: claimError } = await ctx.supabase.rpc('claim_impact_piece', { p_run: run.id });
  if (claimError) return bad(claimError.message);
  const c = claim as { closed?: boolean; busy?: boolean; n?: number; piece?: Piece };
  if (c.closed) return { status: 200, body: { done: true, left: 0 } };
  if (c.busy) return { status: 200, body: { left: waiting.length, waitMs: 5_000, busy: 1, next: name } };
  // deno-lint-ignore no-explicit-any
  const end = async (state: 'done' | 'failed' | 'waiting', result: Row, hits: unknown[] = []): Promise<any> => {
    const { data, error } = await ctx.supabase.rpc('end_impact_piece', { p: { run_id: run.id, n: c.n, state, model, hits, result } });
    return error ? { error: error.message } : data;
  };
  // Another device got there between the two: what was built no longer fits, so it goes back untouched.
  if (c.n !== n || (c.piece?.tries ?? 0) !== piece.tries) { await end('waiting', {}); return { status: 200, body: { left: waiting.length, waitMs: 0, changedUnderneath: true, next: name } }; }
  if (!when.go) {
    const why = `About ${tokens.toLocaleString('en-US')} tokens, over this model's limit of ${('limit' in when ? when.limit : 0).toLocaleString('en-US')} at once.`;
    await end('failed', { why });
    return { status: 200, body: { left: waiting.length - 1, waitMs: 0, scene: name, failed: why } };
  }
  if (![...labels.values()].some((x) => x.ask) || labels.size < 2) {
    const why = 'These scenes are no longer there to be read.';
    await end('failed', { why });
    return { status: 200, body: { left: waiting.length - 1, waitMs: 0, scene: name, failed: why } };
  }

  const t0 = now();
  const log: RunRow = { project_id: s.projectId, job: 'questions', route: 'impact-next', provider: m.provider, model: m.id, ms: 0, requests: 0, rate_limited: 0, input_tokens: 0, output_tokens: 0, outcome: 'ok' };
  let reply;
  try {
    reply = await deps.call({
      model: engine.model, apiKey: engine.apiKey, capability: engine.capability, system: CHECK_SYSTEM, stableContext: [], messages: [{ role: 'user', content: text }],
      maxTokens: CHECK_ANSWER, thinking: false, webSearch: false, schema: CHECK_SCHEMA, tools: [], runTool: () => Promise.resolve({ text: 'No tools here.', isError: true }), maxSteps: 1, http: { maxRetries: 1 },
    });
  } catch (e) {
    const message = scrub(e instanceof Error ? e.message : 'The model call failed.', [engine.apiKey]);
    const status = (e as { status?: number }).status, limited = (e as object)?.constructor?.name === 'RateLimited';
    await logRun(ctx.supabase, ctx.userId, { ...log, ms: now() - t0, outcome: limited ? 'rate_limited' : 'error', error: message });
    if (limited) { await end('waiting', {}); return { status: 200, body: { left: waiting.length, waitMs: 60_000, why: 'minute', slowed: true, next: name } }; }
    // A refusal that will not mend itself (the key, the model name, the account) stops the check and costs no try.
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 413) { await end('waiting', {}); return bad(message, { stop: true }, 502); }
    const last = piece.tries + 1 >= MAX_TRIES;
    await end(last ? 'failed' : 'waiting', { tries: piece.tries + 1, why: message });
    return { status: 200, body: last ? { left: waiting.length - 1, waitMs: 0, scene: name, failed: message } : { left: waiting.length, waitMs: 15_000, why: 'minute', trouble: message, next: name } };
  }
  Object.assign(log, { ms: now() - t0, requests: reply.requests, rate_limited: reply.rateLimited, input_tokens: reply.inputTokens, output_tokens: reply.outputTokens, format: reply.format });

  const last = piece.tries + 1 >= MAX_TRIES;
  if (reply.format === 'failed') {
    const why = `The answer did not come back in the shape asked for (${reply.formatProblem ?? 'not the shape asked for'}).`;
    await logRun(ctx.supabase, ctx.userId, log);
    await end(last ? 'failed' : 'waiting', { tries: piece.tries + 1, why });
    return { status: 200, body: last ? { left: waiting.length - 1, waitMs: 0, scene: name, failed: why } : { left: waiting.length, waitMs: 1_000, trouble: 'the answer came back misshapen, so it is asked once more', next: name } };
  }
  const built = buildHits(JSON.parse(reply.text) as Reply, piece, labels);
  // Failing the checks is logged as that: how many points and why, never the words.
  await logRun(ctx.supabase, ctx.userId, { ...log, ...(built.left_out.length ? { format: last ? 'failed' : 'retried_ok', error: `${built.left_out.length} of ${built.found} points failed the checks` } : {}) } as RunRow);
  const again = built.left_out.length > 0 && !last;
  // Points that stood the first time are kept, and the second answer adds to them: asking again never loses one.
  const before = (piece.taken ?? []).length;
  const state = again ? 'waiting' : built.left_out.length && !built.hits.length && !before ? 'failed' : 'done';
  const w = await end(state, {
    tries: piece.tries + 1, left_out: built.left_out, taken: [...(piece.taken ?? []), ...built.taken], cannot_tell: built.cannot_tell, why: built.left_out.length && !again ? `${built.left_out.length} of its points failed the checks twice and are not shown.` : '',
  }, built.hits);
  if (w.error) return bad(`Asked, but not saved: ${w.error}`, { stop: true }, 500);
  if (w.stale) return { status: 200, body: { done: true, left: 0, replaced: true } };
  const said = { found: built.found, kept: built.hits.length - (w.refused ?? 0), discarded: built.left_out.length + (w.refused ?? 0), cannotTell: built.cannot_tell.length };
  if (again) return { status: 200, body: { left: waiting.length, waitMs: 500, trouble: `${built.left_out.length} of its points failed the checks, so they are asked for once more`, next: name, ...said } };
  return { status: 200, body: { left: waiting.length - 1, waitMs: 0, scene: name, ...said, ...(state === 'failed' ? { failed: 'its answer failed the checks twice' } : {}) } };
}
