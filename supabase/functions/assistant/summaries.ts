// Summaries (impact build R8, step 1): what a scene, a chapter, a stretch, a book and the saga are about, in a few plain
// sentences, made by the model chosen for reading and remade only where the words have changed.
//
//   POST /assistant/summaries-plan  -- how many there are, how many are due, and what that would take. Sends nothing.
//   POST /assistant/summaries-next  -- the next few, or how long to wait. The app calls it in a loop, as for reading.
//
// The database says which are out of date (summary_tree): a scene is summarised from its words, a stretch from its scenes'
// summaries, a book from its stretches', the saga from its books'. So one edited scene costs one scene and its own chain.
// Any model's summary of the present words counts: choosing another model makes nothing due. `again` (a model's name) is the
// writer asking for those it made to be made again.
//
// A summary is for finding the way. It is never evidence, it is never in the story record, and the arcs and lines the writer
// kept are not touched by it. What comes back is held to a few rules in code, and what breaks one is thrown away.
import { everyRow, roomFor, Stop } from './arcs.ts';
import { capabilityKey, engineFor, logRun, type RunRow } from './engine.ts';
import { scrub } from './keys.ts';
import { type PresetId, PRESETS, resolveJob } from './models.ts';
import { estimate, type Limits, limitsFor, pace, type Price, priceFor, textTokens } from './pace.ts';
import { type Out, pastCalls, type ReadCtx, type ReadDeps } from './reading.ts';
import { overCap } from './spend.ts';
import { verdictWords } from './test-set.ts';

export const SUMMARY_PROMPT = 1; // raise it when SUMMARY_SYSTEM or SUMMARY_SCHEMA changes (supabase/tests/r8_server.mjs holds them to it)
const NEEDS = { what: 'Summaries need', file: '20261222_summaries.sql' };
const AT_ONCE = 20, ANSWER = 4_000, SMALLEST = 2_000, ASSUMED = 1_500;

export type Level = 'scene' | 'chapter' | 'stretch' | 'book' | 'saga';
export type Node = {
  level: Level; source_type: 'treatment' | 'chapter' | null; source_id: string | null; part: string; title: string; source_hash: string; chars: number; things: number;
  stretch: string | null; state: 'current' | 'stale' | 'missing'; id: string | null; text: string | null; model: string | null; prompt_version: number | null; made_at: string | null; total: number;
};
export type SummariesGo = { model: string; due: number; again?: string | null; at: string };
type Config = { reading_limits?: Record<string, Limits & { price?: Price }>; summaries_go?: Record<string, SummariesGo> };
const cfg = (ctx: ReadCtx) => ((ctx.meta?.assistant_config ?? {}) as Config);
const bad = (error: string, extra: Record<string, unknown> = {}, status = 400): Out => ({ status, body: { error, ...extra } });

export const nodeKey = (n: { level: string; source_id: string | null; part: string }) => `${n.level}:${n.source_id ?? n.part}`;
const isThing = (n: Node) => n.level === 'scene' || n.level === 'chapter';

/** What each is made from: a stretch from its scenes, a part from its stretches (or its scenes, where it is one), the saga from its parts. */
export function madeFrom(nodes: Node[], n: Node): Node[] {
  if (n.level === 'stretch') return nodes.filter((x) => isThing(x) && x.stretch === n.source_id && x.part === n.part);
  if (n.level === 'book') { const st = nodes.filter((x) => x.level === 'stretch' && x.part === n.part); return st.length ? st : nodes.filter((x) => isThing(x) && x.part === n.part); }
  return n.level === 'saga' ? nodes.filter((x) => x.level === 'book') : [];
}

/** What is to be made: what is out of date or missing; and with `again`, what that model made. A stretch only when its part is. */
export function dueNodes(nodes: Node[], model: string, again: string | null): Node[] {
  const redo = (n: Node) => !!again && n.model === again && (n.model !== model || n.prompt_version !== SUMMARY_PROMPT);
  const parts = new Set(nodes.filter((n) => n.level === 'book' && (n.state !== 'current' || redo(n))).map((n) => n.part));
  return nodes.filter((n) => redo(n) || (n.state !== 'current' && (n.level !== 'stretch' || parts.has(n.part))));
}

// ---------------------------------------------------------------- what is asked, and what comes back
const WORDS: Record<Level, number> = { scene: 45, chapter: 90, stretch: 90, book: 140, saga: 160 };
export const SUMMARY_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['summaries'],
  properties: { summaries: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['of', 'text'], properties: { of: { type: 'string' }, text: { type: 'string' } } } } },
};
export const SUMMARY_SYSTEM = `You write short index notes for one writer's own story, so that they and their tools can find their way in it. Each text you are given has a label. For each, say what it is about.

- Only what the text says. Nothing you know from anywhere else, nothing guessed, no name that is not in it.
- Plain sentences in the present tense: who, where, what happens, what somebody learns, what is left open.
- No praise and no judgement of the writing. No advice. No example of how a line could read.
- Do not copy its sentences and do not imitate its style. This is a note about the story, not a piece of it.
- What the text leaves unclear, leave unclear, or say that it is.
- Keep to the number of words given with each label.

Answer with one summary for every label, and nothing else.`;

export type Card = { label: string; node: Node; text: string };
const whatItIs = (n: Node) => (n.level === 'saga' ? 'the whole story, from notes on its books' : n.level === 'book' ? `the part "${n.part}", from notes on it in order` : n.level === 'stretch' ? 'scenes that follow one another, from notes on each' : `"${n.title}"`);
export const cardText = (c: Card) => `${c.label}: ${whatItIs(c.node)}. At most ${WORDS[c.node.level]} words.\n\n${c.text}`;

const MOST = 1_500;
/** Why a summary is not kept, or null. Reasons are counted, never quoted. */
export function refusal(text: string, from: string, level: Level): string | null {
  const t = text.trim();
  if (!t) return 'empty';
  if (t.length > MOST || t.split(/\s+/).length > WORDS[level] * 2) return 'too long';
  if (verdictWords(t).length) return 'judges the writing';
  const has = from.toLowerCase();
  // A name is a capital inside a sentence, or anything with a number in it. (One that begins a sentence cannot be told from
  // any other first word, and passes.)
  for (const m of t.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)) {
    const w = m[0].replace(/['’]s$/, ''), before = t.slice(0, m.index), begins = !before.trim() || /[.!?:]["”’)]*\s+["“‘(]*$/.test(before);
    const name = (/\p{N}/u.test(w) && /\p{L}/u.test(w)) || (!begins && /^\p{Lu}/u.test(w) && w !== 'I');
    if (name && !has.includes(w.toLowerCase())) return 'a name the text does not have';
  }
  return null;
}
export function takeSummaries(reply: { summaries: { of: string; text: string }[] }, cards: Card[]): { kept: { node: Node; text: string }[]; reasons: Record<string, number>; left: Node[] } {
  const kept: { node: Node; text: string }[] = [], reasons: Record<string, number> = {}, left: Node[] = [];
  for (const c of cards) {
    const said = (reply.summaries ?? []).find((s) => String(s.of).trim() === c.label);
    const why = said ? refusal(String(said.text ?? ''), c.text, c.node.level) : 'not answered';
    if (why) { reasons[why] = (reasons[why] ?? 0) + 1; left.push(c.node); } else kept.push({ node: c.node, text: String(said!.text).trim() });
  }
  return { kept, reasons, left };
}

// ---------------------------------------------------------------- the plan
const treeOf = (ctx: ReadCtx, projectId: string) => everyRow<Node>(ctx.supabase, 'summary_tree', { p_project_id: projectId }, NEEDS);
const FIXED = SUMMARY_SYSTEM.length + JSON.stringify(SUMMARY_SCHEMA).length;
const againOf = (body: Record<string, unknown>) => (typeof body.again === 'string' && body.again ? body.again : null);

/** The requests these would take, as character counts: scenes some at once, everything above them one at a time. */
function lots(due: Node[], nodes: Node[], room: number): number[] {
  const out: number[] = [];
  let size = 0, n = 0;
  for (const d of due.filter(isThing)) { if (n && (n >= AT_ONCE || size + d.chars > room)) { out.push(size); size = 0; n = 0; } size += d.chars; n++; }
  if (n) out.push(size);
  for (const d of due.filter((x) => !isThing(x))) out.push(madeFrom(nodes, d).length * 350);
  return out;
}

export async function summariesPlan(body: Record<string, unknown>, ctx: ReadCtx): Promise<Out> {
  try {
    const projectId = String(body.projectId ?? ''), again = againOf(body);
    if (!projectId) return bad('projectId is required.');
    const m = resolveJob(ctx.meta, 'reading'), model = 'error' in m ? null : capabilityKey(m.provider, m.id);
    const nodes = await treeOf(ctx, projectId), due = dueNodes(nodes, model ?? '', again);
    const levels = (['scene', 'chapter', 'stretch', 'book', 'saga'] as Level[]).map((level) => {
      const of = nodes.filter((n) => n.level === level), count = (s: Node['state']) => of.filter((n) => n.state === s).length;
      return { level, total: of.length, current: count('current'), stale: count('stale'), missing: count('missing'), due: due.filter((n) => n.level === level).length };
    });
    let est = null;
    if (!('error' in m) && PRESETS[m.provider as PresetId]) {
      const mine = cfg(ctx).reading_limits?.[model!], { limits, yours } = limitsFor(m.provider, mine), { price, note } = priceFor(m.provider, m.id, mine?.price);
      const sizes = lots(due, nodes, roomFor(limits, m.provider, FIXED, 0, ANSWER));
      est = { key: model, provider: m.provider, label: PRESETS[m.provider].label, model: m.id, current: true, limits, limitsAreYours: yours, priceNote: note, ...estimate(sizes, FIXED, m.provider, limits, price, null, ASSUMED), requests: sizes.length, scenes: due.length };
    }
    return { status: 200, body: { model, modelProblem: 'error' in m ? m.error : null, levels, due: due.length, again, estimate: est, go: cfg(ctx).summaries_go?.[projectId] ?? null, blocked: !model ? 'Choose a model for reading scenes in Assistant settings.' : due.length ? goProblem(ctx, projectId, model, due.length, again) : null } };
  } catch (e) { if (e instanceof Stop) return e.out; throw e; }
}
function goProblem(ctx: ReadCtx, projectId: string, model: string, due: number, again: string | null): string | null {
  const go = cfg(ctx).summaries_go?.[projectId];
  if (!go || go.model !== model || (go.again ?? null) !== again) return 'Making summaries waits for your go-ahead on this model.';
  return due > go.due ? `You gave the go-ahead for ${go.due} summaries and ${due} are now due. Look at the estimate and give it again.` : null;
}

// ---------------------------------------------------------------- the next few
export async function summariesNext(body: Record<string, unknown>, ctx: ReadCtx, deps: ReadDeps): Promise<Out> {
  try { return await next(body, ctx, deps); } catch (e) { if (e instanceof Stop) return e.out; throw e; }
}

// `skip` and `smaller` come back from the app: what this run has already failed on, and how many times to halve what is
// asked at once. They last as long as the run, so a new one tries everything again.
async function next(body: Record<string, unknown>, ctx: ReadCtx, deps: ReadDeps): Promise<Out> {
  const projectId = String(body.projectId ?? ''), again = againOf(body), now = deps.now ?? Date.now;
  if (!projectId) return bad('projectId is required.');
  const skip = new Set((Array.isArray(body.skip) ? body.skip : []).map(String)), smaller = Math.min(5, Math.max(0, Number(body.smaller) || 0));
  const m = resolveJob(ctx.meta, 'reading');
  if ('error' in m) return bad(m.error);
  const model = capabilityKey(m.provider, m.id);
  const nodes = await treeOf(ctx, projectId), due = dueNodes(nodes, model, again);
  const problem = due.length ? goProblem(ctx, projectId, model, due.length, again) : null;
  if (problem) return bad(problem, { needsGoAhead: true });

  // From the bottom up: nothing is made from a summary that is itself due.
  const isDue = new Set(due.map(nodeKey));
  const ready = due.filter((d) => !skip.has(nodeKey(d)) && madeFrom(nodes, d).every((c) => !isDue.has(nodeKey(c))));
  if (!ready.length) return { status: 200, body: { done: true, left: due.length } };
  const { limits } = limitsFor(m.provider, cfg(ctx).reading_limits?.[model]);
  const room = roomFor(limits, m.provider, FIXED, smaller, ANSWER);
  if (roomFor(limits, m.provider, FIXED, 0, ANSWER) < SMALLEST) return bad(`This model's limit (${Math.min(limits.tpm ?? Infinity, limits.tpd ?? Infinity).toLocaleString('en-US')} tokens) leaves no room to send a scene and hear back. Choose one with a larger limit for reading.`, { stop: true });
  const things = ready.filter(isThing), most = Math.max(1, Math.floor(AT_ONCE / 2 ** smaller)), pick: Node[] = [];
  if (things.length) { let size = 0; for (const t of things) { if (pick.length && (pick.length >= most || size + t.chars > room)) break; pick.push(t); size += t.chars; } } else pick.push(ready[0]);

  const cards: Card[] = [];
  if (things.length) {
    for (const [i, t] of pick.entries()) {
      const { data, error } = await ctx.supabase.rpc('reading_sources', { p_project_id: projectId, p_source_id: t.source_id });
      if (error) return bad(error.message);
      const s = (data ?? [])[0] as { body: string; source_hash: string } | undefined;
      if (!s || s.source_hash !== t.source_hash) return { status: 200, body: { left: due.length, waitMs: 0, changedUnderneath: true } };
      cards.push({ label: `S${i + 1}`, node: t, text: s.body });
    }
  } else cards.push({ label: 'S1', node: pick[0], text: madeFrom(nodes, pick[0]).filter((c) => c.text).map((c, i) => `${i + 1}. ${c.level === 'book' ? c.part : c.title}: ${c.text}`).join('\n') });
  const title = pick.length > 1 ? `${pick.length} scenes from "${pick[0].title}"` : pick[0].level === 'stretch' ? `Scenes from "${pick[0].title}" on` : `"${pick[0].title}"`;
  const name = { type: 'treatment', id: pick[0].source_id ?? '', title };
  const content = cards.map(cardText).join('\n\n---\n\n');

  // The privacy gate, on everything the request carries: the words, their titles, and the notes made from them.
  const carried = cards.flatMap((c) => [c.text, ...(isThing(c.node) ? [c.node.title] : [])]).filter((t) => t.trim());
  const engine = await engineFor(ctx.meta, 'reading', ctx.store, ctx.secret, ctx.userId, carried, true);
  if ('error' in engine) return bad(engine.error, { stop: true });
  const tokens = textTokens(FIXED + content.length, m.provider) + ANSWER;
  const over = await overCap(ctx, m.provider, m.id, tokens, now());
  if (over) return bad(over, { stop: true, overCap: true });
  const when = pace(limits, await pastCalls(ctx, m.provider, m.id, now()), tokens, now());
  const gaveUp = (why: string): Out => ({ status: 200, body: { left: due.length, waitMs: 0, scene: name, failed: why, skip: pick.map(nodeKey) } });
  if (!when.go) {
    if ('waitMs' in when) return { status: 200, body: { left: due.length, waitMs: when.waitMs, why: when.why, next: name } };
    return gaveUp(`About ${tokens.toLocaleString('en-US')} tokens, over this model's limit of ${when.limit.toLocaleString('en-US')} at once.`);
  }

  const t0 = now();
  const run: RunRow = { project_id: projectId, job: 'reading', route: 'summaries-next', provider: m.provider, model: m.id, ms: 0, requests: 0, rate_limited: 0, input_tokens: 0, output_tokens: 0, outcome: 'ok' };
  let reply;
  try {
    reply = await deps.call({
      model: engine.model, apiKey: engine.apiKey, capability: engine.capability, system: SUMMARY_SYSTEM, stableContext: [], messages: [{ role: 'user', content }],
      maxTokens: ANSWER, thinking: false, webSearch: false, schema: SUMMARY_SCHEMA, tools: [], runTool: () => Promise.resolve({ text: 'No tools here.', isError: true }), maxSteps: 1, http: { maxRetries: 1 },
    });
  } catch (e) {
    const message = scrub(e instanceof Error ? e.message : 'The model call failed.', [engine.apiKey]), status = (e as { status?: number }).status, limited = (e as object)?.constructor?.name === 'RateLimited';
    await logRun(ctx.supabase, ctx.userId, { ...run, ms: now() - t0, outcome: limited ? 'rate_limited' : 'error', error: message });
    if (limited) return { status: 200, body: { left: due.length, waitMs: 60_000, why: 'minute', slowed: true, next: name } };
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 413) return bad(message, { stop: true }, 502);
    return pick.length > 1 ? { status: 200, body: { left: due.length, waitMs: 15_000, trouble: message, smaller: true, next: name } } : gaveUp(message);
  }
  await logRun(ctx.supabase, ctx.userId, { ...run, ms: now() - t0, requests: reply.requests, rate_limited: reply.rateLimited, input_tokens: reply.inputTokens, output_tokens: reply.outputTokens, format: reply.format });
  if (reply.format === 'failed') {
    const why = `The answer did not come back in the shape asked for, even after one retry (${reply.formatProblem ?? 'not the shape asked for'}).`;
    return pick.length > 1 ? { status: 200, body: { left: due.length, waitMs: 1_000, trouble: 'the answer came back cut off or misshapen, so fewer go next time', smaller: true, next: name } } : gaveUp(why);
  }
  const got = takeSummaries(JSON.parse(reply.text), cards);
  const items = got.kept.map(({ node: n, text }) => ({ level: n.level, source_type: n.source_type, source_id: n.source_id, part: n.part, source_hash: n.source_hash, text, chars: n.chars }));
  const { data: wrote, error } = await ctx.supabase.rpc('save_summaries', { p: { project_id: projectId, model, prompt_version: SUMMARY_PROMPT, items } });
  if (error) return bad(`Made, but not saved: ${error.message}`, { stop: true }, 500);
  const w = wrote as { saved: number };
  return { status: 200, body: { left: due.length - w.saved, waitMs: 0, scene: name, found: cards.length, kept: w.saved, discarded: got.left.length, reasons: got.reasons, skip: got.left.map(nodeKey) } };
}
