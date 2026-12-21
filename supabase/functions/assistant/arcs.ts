// The arc pass (impact build R5, step 2): a part of the saga at a time, proposed to the writer, never decided.
//
//   POST /assistant/arcs-plan  -- what could be asked about, part by part, and what it would cost. Sends nothing.
//   POST /assistant/arcs-next  -- asks about the next few scenes of ONE part, or says how long to wait. The app calls
//                                 it in a loop, as for reading; closing the app stops it, and it carries on later.
//
// Only a scene with something the writer has confirmed in it is ever sent. Scenes already asked about at their
// present text are not sent again, whichever model was asked (arc_passes); what one model was asked can be asked again
// when the writer says so (`again`). Nothing is sent until the writer gave the go-ahead for this
// part, on this model, for this many scenes; until the privacy gate passes on everything the request carries; and
// until the provider's limits have room. Which model: the writer's choice for "Questions and checks".
import { ARC_ANSWER, ARC_SCHEMA, ARC_SYSTEM, type ArcReply, buildArcs, type Card, cardText, type KnownArc, knownText, pack, PIECE_CHARS, pieceChars } from './arc-pass.ts';
import { capabilityKey, engineFor, logRun, type RunRow } from './engine.ts';
import { scrub } from './keys.ts';
import { type PresetId, PRESETS, resolveJob } from './models.ts';
import { estimate, type Limits, limitsFor, type Measured, pace, type Price, priceFor, textTokens } from './pace.ts';
import { type Out, pastCalls, type ReadCtx, type ReadDeps } from './reading.ts';
import { overCap } from './spend.ts';

const MIGRATION = '20261220b_arcs.sql';
const MAX_TRIES = 3;
/** Raise it when ARC_SYSTEM or ARC_SCHEMA changes (supabase/tests/r8_server.mjs holds them to it). */
export const ARC_PROMPT = 1;
/** What an answer comes to before any has been measured: a guess, and said to be one. */
const ASSUMED_ANSWER = 2_500;

type Source = { source_type: 'chapter' | 'treatment'; source_id: string; title: string; part: string; chars: number; source_hash: string; state: 'due' | 'changed' | 'read' | 'not_ready' | 'again'; tries: number; total: number; mine?: boolean; read_by?: string[] };
export type ArcGo = { model: string; part: string; scenes: number; at: string; again?: string | null };
type Config = { capabilities?: Record<string, { ok?: boolean }>; arcs_go?: Record<string, ArcGo>; reading_limits?: Record<string, Limits & { price?: Price }> };
const cfg = (ctx: ReadCtx) => ((ctx.meta?.assistant_config ?? {}) as Config);

const bad = (error: string, extra: Record<string, unknown> = {}, status = 400): Out => ({ status, body: { error, ...extra } });
export class Stop extends Error { constructor(readonly out: Out) { super('stop'); } }

/**
 * Every row of a list function. The API stops a list at 1,000 rows and says nothing, so each row of these functions
 * carries the true total, and this goes on until it has them all. A list that stops short is an error, not an answer.
 */
// deno-lint-ignore no-explicit-any
export async function everyRow<T extends { total: number }>(supabase: any, fn: string, args: Record<string, unknown>, needs = { what: 'Arcs need', file: MIGRATION }): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await supabase.rpc(fn, { ...args, p_offset: rows.length });
    if (error) {
      const missing = /could not find the function|does not exist|schema cache/i.test(error.message);
      throw new Stop(bad(missing ? `${needs.what} its database tables. Paste ${needs.file} into the SQL Editor first.` : error.message, missing ? { needsMigration: needs.file } : {}));
    }
    rows.push(...(data ?? []));
    const total = rows[0]?.total ?? 0;
    if (rows.length >= total) return rows;
    if (!data?.length) throw new Stop(bad(`Only ${rows.length} of ${total} rows came back. Try again.`, {}, 502));
  }
}

const againOf = (body: Record<string, unknown>) => (typeof body.again === 'string' && body.again ? body.again : null);
async function sourcesOf(ctx: ReadCtx, projectId: string, branchId: string | null, model: string, again: string | null): Promise<Source[]> {
  const args = { p_project_id: projectId, p_branch_id: branchId, p_model: model };
  let rows: Source[];
  try { rows = await everyRow<Source>(ctx.supabase, 'arc_sources', { ...args, p_prompt: ARC_PROMPT }); } catch (e) {
    if (!(e instanceof Stop && e.out.body.needsMigration)) throw e;
    rows = await everyRow<Source>(ctx.supabase, 'arc_sources', args); // deployed before R8's migration was pasted
  }
  if (!again) return rows;
  if (rows.length && !rows[0].read_by) throw new Stop(bad('Asking again needs its database tables. Paste 20261222_summaries.sql into the SQL Editor first.', { needsMigration: '20261222_summaries.sql' }));
  return rows.map((s) => (s.state === 'read' && !s.mine && s.read_by!.includes(again) ? { ...s, state: 'again' as const } : s));
}
const due = (s: Source[], again: string | null) => s.filter((x) => (again ? x.state === 'again' : x.state === 'due' || x.state === 'changed') && x.tries < MAX_TRIES);

async function knownArcs(ctx: ReadCtx, projectId: string, branchId: string | null): Promise<KnownArc[]> {
  const rows = await everyRow<{ id: string; kind: string; title: string; owner_label: string | null; retired_at: string | null; merged_into: string | null; total: number }>(ctx.supabase, 'arcs_list', { p_project_id: projectId, p_branch_id: branchId });
  // One folded into another is neither: the other speaks for it.
  return rows.filter((r) => !r.merged_into).map((r) => ({ id: r.id, kind: r.kind, title: r.title, owner: r.owner_label, setAside: !!r.retired_at }));
}

/** Story that fits in one request: what the provider allows at once, less the fixed part and the answer. */
export function roomFor(limits: Limits, provider: PresetId, fixed: number, tries: number, answer = ARC_ANSWER): number {
  const most = Math.min(limits.tpm ?? Infinity, limits.tpd ?? Infinity);
  const perChar = textTokens(100_000, provider) / 100_000;
  const fits = Number.isFinite(most) ? Math.floor((most * 0.9 - answer) / perChar) - fixed : Infinity;
  // An answer that never came back whole is asked for again about half as much.
  return Math.min(PIECE_CHARS, fits) / 2 ** tries;
}
const FIXED = ARC_SYSTEM.length + JSON.stringify(ARC_SCHEMA).length;
const SMALLEST = 2_000;

function goAheadProblem(ctx: ReadCtx, projectId: string, model: string, part: string, scenes: number, again: string | null): string | null {
  const go = cfg(ctx).arcs_go?.[projectId];
  if (!go || go.model !== model || go.part !== part || (go.again ?? null) !== again) return 'Asking about this part waits for your go-ahead.';
  if (scenes > go.scenes) return `You gave the go-ahead for ${go.scenes} scenes and ${scenes} are now due. Look at the estimate and give it again.`;
  return null;
}

// ---------------------------------------------------------------- the plan

export async function arcsPlan(body: Record<string, unknown>, ctx: ReadCtx): Promise<Out> {
  try {
    const projectId = String(body.projectId ?? ''), branchId = body.branchId ? String(body.branchId) : null, again = againOf(body);
    if (!projectId) return bad('projectId is required.');
    const m = resolveJob(ctx.meta, 'questions');
    const current = 'error' in m ? null : capabilityKey(m.provider, m.id);
    const scenes = await sourcesOf(ctx, projectId, branchId, current ?? '', again);
    const fixed = FIXED + knownText(await knownArcs(ctx, projectId, branchId)).text.length;
    const { data: reads, error } = await ctx.supabase.rpc('arc_totals', { p_project_id: projectId, p_branch_id: branchId });
    if (error) return bad(error.message);
    const totals = new Map(((reads ?? []) as Record<string, unknown>[]).map((r) => [String(r.model), r]));

    const config = cfg(ctx);
    const parts = [...new Set(scenes.map((s) => s.part))];
    const keys = [...new Set([...(current ? [current] : []), ...Object.entries(config.capabilities ?? {}).filter(([, c]) => c?.ok).map(([k]) => k)])];
    const estimates = keys.flatMap((key) => {
      const provider = key.slice(0, key.indexOf(':')) as PresetId, model = key.slice(key.indexOf(':') + 1);
      if (!PRESETS[provider]) return [];
      const mine = config.reading_limits?.[key];
      const { limits, yours } = limitsFor(provider, mine);
      const { price, note } = priceFor(provider, model, mine?.price);
      const t = totals.get(key);
      const measured: Measured | null = t ? { scenes: Number(t.passes), chars: Number(t.chars), input: Number(t.input_tokens), output: Number(t.output_tokens) } : null;
      const room = roomFor(limits, provider, fixed, 0);
      return [{
        key, provider, label: PRESETS[provider].label, model, current: key === current, limits, limitsAreYours: yours, priceNote: note, tooSmall: room < SMALLEST,
        // (Before R8's migration, another model would start from the beginning.)
        parts: parts.map((part) => {
          const mineHere = (key === current || scenes[0]?.read_by ? due(scenes, again) : scenes.filter((s) => s.state !== 'not_ready')).filter((s) => s.part === part);
          return { part, ...estimate(pack(mineHere, Math.max(room, SMALLEST)).map(pieceChars), fixed, provider, limits, price, measured, ASSUMED_ANSWER), pieces: pack(mineHere, Math.max(room, SMALLEST)).length, scenes: mineHere.length };
        }),
      }];
    });
    const count = (part: string, f: (s: Source) => boolean) => scenes.filter((s) => s.part === part && f(s)).length;
    return {
      status: 200,
      body: {
        model: current, modelProblem: 'error' in m ? m.error : null,
        parts: parts.map((part) => ({
          part, scenes: count(part, () => true), due: due(scenes, again).filter((s) => s.part === part).length, changed: count(part, (s) => s.state === 'changed'),
          read: count(part, (s) => s.state === 'read'), failed: count(part, (s) => s.state !== 'read' && s.tries >= MAX_TRIES), notReady: count(part, (s) => s.state === 'not_ready'),
        })),
        again, readers: [...new Set(scenes.flatMap((s) => s.read_by ?? []))].sort().map((x) => ({ model: x, scenes: scenes.filter((s) => s.read_by?.includes(x) && !s.mine && s.state !== 'not_ready').length })).filter((x) => x.scenes),
        estimates, go: config.arcs_go?.[projectId] ?? null,
        quality: [...totals.values()].map((t) => ({ model: String(t.model), scenes: Number(t.scenes), found: Number(t.found), kept: Number(t.kept), discarded: Number(t.discarded), rate: Number(t.found) ? Number(t.discarded) / Number(t.found) : 0, reasons: t.reasons ?? {} })),
      },
    };
  } catch (e) { if (e instanceof Stop) return e.out; throw e; }
}

// ---------------------------------------------------------------- the next few scenes

export async function arcsNext(body: Record<string, unknown>, ctx: ReadCtx, deps: ReadDeps): Promise<Out> {
  try { return await next(body, ctx, deps); } catch (e) { if (e instanceof Stop) return e.out; throw e; }
}

async function next(body: Record<string, unknown>, ctx: ReadCtx, deps: ReadDeps): Promise<Out> {
  const projectId = String(body.projectId ?? ''), branchId = body.branchId ? String(body.branchId) : null, part = String(body.part ?? ''), again = againOf(body);
  if (!projectId || !part) return bad('projectId and part are required.');
  const now = deps.now ?? Date.now;
  const m = resolveJob(ctx.meta, 'questions');
  if ('error' in m) return bad(m.error);
  const model = capabilityKey(m.provider, m.id);

  // "Try again" is the writer's press: what was given up on is due once more, with its tries counted from nothing.
  if (body.retry === true) {
    let u = ctx.supabase.from('arc_passes').update({ status: 'waiting' }).eq('project_id', projectId).eq('part', part).eq('model', model).eq('status', 'failed');
    u = branchId ? u.eq('branch_id', branchId) : u.is('branch_id', null);
    const { error } = await u;
    if (error) return bad(error.message);
  }
  const sources = await sourcesOf(ctx, projectId, branchId, model, again), here = sources.filter((s) => s.part === part);
  const waiting = due(here, again);
  if (!waiting.length) return { status: 200, body: { done: true, left: 0, notReady: here.filter((s) => s.state === 'not_ready').length } };
  const problem = goAheadProblem(ctx, projectId, model, part, waiting.length, again);
  if (problem) return bad(problem, { needsGoAhead: true });

  // Those that have failed least first, in story order; a failed lot goes again in smaller pieces.
  const tries = Math.min(...waiting.map((s) => s.tries));
  const known = knownText(await knownArcs(ctx, projectId, branchId));
  const { limits } = limitsFor(m.provider, cfg(ctx).reading_limits?.[model]);
  const room = roomFor(limits, m.provider, FIXED + known.text.length, tries);
  if (room < SMALLEST) return bad(`This model's limit (${Math.min(limits.tpm ?? Infinity, limits.tpd ?? Infinity).toLocaleString('en-US')} tokens) leaves no room for enough scenes at once. Choose one with a larger limit for questions and checks.`, { stop: true });
  const pieces = pack(waiting.filter((s) => s.tries === tries), room);
  const left = pieces.length + pack(waiting.filter((s) => s.tries > tries), Math.max(SMALLEST, room / 2)).length;
  const piece = pieces[0];
  const name = { type: piece[0].source_type, id: piece[0].source_id, title: piece.length > 1 ? `${piece.length} scenes from "${piece[0].title}"` : `"${piece[0].title}"` };

  const { data, error } = await ctx.supabase.rpc('arc_scene_cards', { p_project_id: projectId, p_branch_id: branchId, p_ids: piece.map((s) => ({ type: s.source_type, id: s.source_id })) });
  if (error) return bad(error.message);
  const cards = (data ?? []) as Card[];
  if (cards.length !== piece.length || cards.some((c, i) => c.hash !== piece[i].source_hash)) return { status: 200, body: { left, waitMs: 0, changedUnderneath: true } };

  // The privacy gate, on everything this request would carry: the scenes, their titles, what was confirmed in them, and
  // the names of the arcs. Only text the synthetic generator wrote passes without recorded terms, so a request with a
  // confirmed line in it never does.
  const carried = cards.flatMap((c) => [c.text, c.title, ...c.here, ...c.happens]).concat(known.byLabel.size || known.text.includes('\n') ? [known.text] : []).filter((t) => t.trim());
  const engine = await engineFor(ctx.meta, 'questions', ctx.store, ctx.secret, ctx.userId, carried, true);
  if ('error' in engine) return bad(engine.error, { stop: true });

  const content = cards.map((c, i) => cardText(c, `S${i + 1}`)).join('\n\n---\n\n');
  const tokens = textTokens(FIXED + known.text.length + content.length, m.provider) + ARC_ANSWER;
  const over = await overCap(ctx, m.provider, m.id, tokens, now());
  if (over) return bad(over, { stop: true, overCap: true });
  const when = pace(limits, await pastCalls(ctx, m.provider, m.id, now()), tokens, now());
  if (!when.go && !('tooBig' in when)) return { status: 200, body: { left, waitMs: when.waitMs, why: when.why, next: name } };

  const scenes = cards.map((c) => ({ type: c.type, id: c.id, hash: c.hash }));
  const { data: pass, error: claimError } = await ctx.supabase.rpc('claim_arc_pass', { p_project_id: projectId, p_branch_id: branchId, p_part: part, p_model: model, p_scenes: scenes, p_chars: pieceChars(piece), ...(sources[0].read_by ? { p_prompt: ARC_PROMPT } : {}) });
  if (claimError) return bad(claimError.message);
  if (!pass) return { status: 200, body: { left, waitMs: 5_000, busy: 1, next: name } }; // another device is at it
  const end = async (status: 'failed' | 'waiting', why: string, run?: RunRow) => {
    await ctx.supabase.from('arc_passes').update({ status, error: why.slice(0, 300), finished_at: new Date(now()).toISOString(), input_tokens: run?.input_tokens ?? 0, output_tokens: run?.output_tokens ?? 0 }).eq('id', pass);
  };
  if (!when.go) {
    const why = `About ${tokens.toLocaleString('en-US')} tokens, over this model's limit of ${('limit' in when ? when.limit : 0).toLocaleString('en-US')} at once.`;
    await end('failed', why);
    return { status: 200, body: { left: left - 1, waitMs: 0, scene: name, failed: why } };
  }

  const t0 = now();
  const run: RunRow = { project_id: projectId, job: 'questions', route: 'arcs-next', provider: m.provider, model: m.id, ms: 0, requests: 0, rate_limited: 0, input_tokens: 0, output_tokens: 0, outcome: 'ok' };
  let reply;
  try {
    reply = await deps.call({
      model: engine.model, apiKey: engine.apiKey, capability: engine.capability, system: ARC_SYSTEM, stableContext: [known.text],
      messages: [{ role: 'user', content: `${cards.length} scenes, in order:\n\n${content}` }],
      maxTokens: ARC_ANSWER, thinking: false, webSearch: false, schema: ARC_SCHEMA,
      tools: [], runTool: () => Promise.resolve({ text: 'No tools here.', isError: true }), maxSteps: 1, http: { maxRetries: 1 },
    });
  } catch (e) {
    const message = scrub(e instanceof Error ? e.message : 'The model call failed.', [engine.apiKey]);
    const status = (e as { status?: number }).status, limited = (e as object)?.constructor?.name === 'RateLimited';
    await logRun(ctx.supabase, ctx.userId, { ...run, ms: now() - t0, outcome: limited ? 'rate_limited' : 'error', error: message });
    if (limited) { await end('waiting', message); return { status: 200, body: { left, waitMs: 60_000, why: 'minute', slowed: true, next: name } }; }
    // A refusal that will not mend itself (the key, the model name, the account) stops the run and costs no try.
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 413) { await end('waiting', message); return bad(message, { stop: true }, 502); }
    await end('failed', message);
    return { status: 200, body: { left, waitMs: 15_000, why: 'minute', trouble: message, next: name } };
  }
  Object.assign(run, { ms: now() - t0, requests: reply.requests, rate_limited: reply.rateLimited, input_tokens: reply.inputTokens, output_tokens: reply.outputTokens, format: reply.format });
  await logRun(ctx.supabase, ctx.userId, run);
  if (reply.format === 'failed') {
    const why = `The answer did not come back in the shape asked for, even after one retry (${reply.formatProblem ?? 'not the shape asked for'}).`;
    await end('failed', why, run);
    const last = tries + 1 >= MAX_TRIES;
    return { status: 200, body: last ? { left: left - 1, waitMs: 0, scene: name, failed: why } : { left, waitMs: 1_000, trouble: 'the answer came back cut off or misshapen, so fewer scenes go next time', next: name } };
  }

  const built = buildArcs(JSON.parse(reply.text) as ArcReply, cards, known.byLabel);
  const { data: wrote, error: saveError } = await ctx.supabase.rpc('record_arcs', {
    p: { project_id: projectId, branch_id: branchId, pass_id: pass, model, scenes, arcs: built.arcs, found: built.found, kept: built.kept, discarded: built.discarded, reasons: built.reasons, input_tokens: run.input_tokens, output_tokens: run.output_tokens },
  });
  if (saveError) { await end('failed', `Asked, but not saved: ${saveError.message}`, run); return bad(`Asked, but not saved: ${saveError.message}`, { stop: true }, 500); }
  const w = (wrote ?? {}) as { stale?: boolean; new_arcs?: number; new_beats?: number; set_aside_before?: number };
  if (w.stale) return { status: 200, body: { left, waitMs: 0, changedUnderneath: true, next: name } };
  return { status: 200, body: { left: left - 1, waitMs: 0, scene: name, found: built.found, kept: built.kept, discarded: built.discarded, reasons: built.reasons, newArcs: w.new_arcs, newBeats: w.new_beats, setAsideBefore: w.set_aside_before } };
}
