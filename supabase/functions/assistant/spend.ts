// What a day has taken, and the writer's own stop (impact build R8, step 4).
//
// The provider's own limit is the real one: set it on the provider's billing page. This one is StoryMap's: every call that
// spends the writer's tokens asks here first, and is refused, in words, once the day's figure would go over. The count is
// of the run log, so it is what the provider said each call took; the money is tokens times a price, and a model whose
// price nobody has entered is counted in tokens and named, never put at nothing without a word.
//
// Two devices that send at the same moment can each be let through: the day can end one call over.
import { logRun, type RunRow } from './engine.ts';
import { EMBEDDING_MODEL } from './models.ts';
import { type Limits, type Price, priceFor } from './pace.ts';
import { voyageCounted } from './retrieval.ts';

/** tz: the time zone the writer's day is counted in, as their device names it. */
export type DayCap = { tokens?: number | null; usd?: number | null; tz?: string };
type Meta = Record<string, unknown> | null | undefined;
type Config = { day_cap?: DayCap; reading_limits?: Record<string, Limits & { price?: Price }> };
const cfg = (meta: Meta) => ((meta?.assistant_config ?? {}) as Config);
const MIGRATION = '20261222_summaries.sql';

/** Midnight where the writer is. A zone nobody knows is UTC. */
export function dayStart(tz: string | undefined, now: number): Date {
  let at: Intl.DateTimeFormat;
  const o = { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' } as const;
  try { at = new Intl.DateTimeFormat('en-US', { ...o, timeZone: tz || 'UTC' }); } catch { at = new Intl.DateTimeFormat('en-US', { ...o, timeZone: 'UTC' }); }
  const wall = (t: number) => { const p = Object.fromEntries(at.formatToParts(t).map((x) => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second); };
  const s = Math.floor(now / 1000) * 1000, midnight = Math.floor(wall(s) / 86_400_000) * 86_400_000;
  // The offset at midnight can differ from the one now, on the day the clocks change.
  let t = midnight - (wall(s) - s);
  t = midnight - (wall(t) - t);
  return new Date(t);
}

export type DayRow = { provider: string; model: string; job: string; runs: number; requests: number; rate_limited: number; input_tokens: number; output_tokens: number; shape_failed: number; errors: number };
export type Day = { tokens: number; usd: number; unpriced: string[] };
export function dayTotal(rows: DayRow[], config: Config): Day {
  const d: Day = { tokens: 0, usd: 0, unpriced: [] };
  for (const r of rows) {
    const i = Number(r.input_tokens), o = Number(r.output_tokens), key = `${r.provider}:${r.model}`;
    d.tokens += i + o;
    const { price } = priceFor(r.provider, r.model, config.reading_limits?.[key]?.price);
    if (price) d.usd += (i * price.in + o * price.out) / 1e6;
    else if (i + o && !d.unpriced.includes(key)) d.unpriced.push(key);
  }
  return d;
}

const num = (n: number) => Math.round(n).toLocaleString('en-US');

/** Why a call of about `tokens` may not go now, or null. With no cap set, nothing is asked. */
// deno-lint-ignore no-explicit-any
export async function overCap(ctx: { supabase: any; meta: Meta }, provider: string, model: string, tokens: number, now: number): Promise<string | null> {
  const config = cfg(ctx.meta), cap = config.day_cap;
  const maxTokens = Number(cap?.tokens) > 0 ? Number(cap!.tokens) : null, maxUsd = Number(cap?.usd) > 0 ? Number(cap!.usd) : null;
  if (!maxTokens && !maxUsd) return null;
  const { data, error } = await ctx.supabase.rpc('usage_since', { p_since: dayStart(cap!.tz, now).toISOString() });
  // A stop that cannot count is not a stop.
  if (error) return `You set a limit for the day, and what was used today could not be counted, so nothing was sent${/could not find the function|does not exist|schema cache/i.test(error.message) ? `. Paste ${MIGRATION} into the SQL Editor` : ''}.`;
  const used = dayTotal((data ?? []) as DayRow[], config);
  const more = 'Change the limit in Assistant settings, or go on after midnight.';
  if (maxTokens && used.tokens + tokens > maxTokens) return `Your limit for a day is ${num(maxTokens)} tokens. ${num(used.tokens)} are used and this needs about ${num(tokens)}. Nothing was sent. ${more}`;
  const { price } = priceFor(provider, model, config.reading_limits?.[`${provider}:${model}`]?.price);
  // Tokens to come are priced as sent, the cheaper side: the count catches up with the answer on the next call.
  if (maxUsd && used.usd + (price ? (tokens * price.in) / 1e6 : 0) > maxUsd) return `Your limit for a day is $${maxUsd.toFixed(2)}. About $${used.usd.toFixed(2)} is used. Nothing was sent. ${more}`;
  return null;
}

/** Texts to the meaning search, inside the day's limit and in the run log like everything else that is sent. */
export async function embedCounted(
  // deno-lint-ignore no-explicit-any
  ctx: { supabase: any; meta: Meta; userId: string }, projectId: string, route: string, key: string, texts: string[], kind: 'document' | 'query', f: typeof fetch = fetch,
): Promise<number[][]> {
  const guess = Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4), t0 = Date.now();
  const over = await overCap(ctx, 'voyage', EMBEDDING_MODEL, guess, t0);
  if (over) throw new Error(over);
  const run: RunRow = { project_id: projectId, job: 'search', route, provider: 'voyage', model: EMBEDDING_MODEL, ms: 0, requests: 1, rate_limited: 0, input_tokens: 0, output_tokens: 0, outcome: 'ok' };
  try {
    const r = await voyageCounted(key, texts, kind, f);
    await logRun(ctx.supabase, ctx.userId, { ...run, ms: Date.now() - t0, input_tokens: r.tokens ?? guess });
    return r.vectors;
  } catch (e) {
    await logRun(ctx.supabase, ctx.userId, { ...run, ms: Date.now() - t0, outcome: 'error', error: e instanceof Error ? e.message : 'It failed.' });
    throw e;
  }
}
