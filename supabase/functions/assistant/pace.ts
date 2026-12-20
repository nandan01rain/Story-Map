// Pacing and estimates for the reading pass (impact build R3, steps 3 and 4). Arithmetic only: no model, no
// network, nothing of the writer's text. reading.ts asks this BEFORE sending, so a run keeps inside a
// provider's limits instead of finding them by being refused.
import type { PresetId } from './models.ts';

/** Requests and tokens, per minute and per day. Anything left out is not limited. */
export type Limits = { rpm?: number; tpm?: number; rpd?: number; tpd?: number };
/** US dollars per million tokens, in and out. */
export type Price = { in: number; out: number };

/**
 * Where to start when the writer has not entered the limits their own console shows. UNCONFIRMED published
 * figures, deliberately on the low side: a limit set too low is slower, one set too high gets refused. The
 * settings screen says they are starting values and takes the writer's own.
 */
export const STARTING_LIMITS: Record<PresetId, Limits> = {
  gemini: { rpm: 10, tpm: 250_000, rpd: 250 },
  groq: { rpm: 30, tpm: 8_000, rpd: 1_000, tpd: 200_000 },
  openrouter: { rpm: 20, rpd: 50 },
  mistral: { rpm: 60, tpm: 50_000 },
  anthropic: { rpm: 50, tpm: 30_000 },
  custom: { rpm: 20 },
};

/** Anthropic's published prices, read 2026-12-18 (audits/R0_AUDIT.md 2.8). Others: the writer's own figure, or none. */
export const PRICES: { model: RegExp; price: Price }[] = [
  { model: /^claude-haiku-5-5/, price: { in: 0.1, out: 0.5 } },
  { model: /^claude-sonnet-5-5/, price: { in: 2, out: 10 } },
  { model: /^claude-opus-5-5/, price: { in: 4, out: 20 } },
];
export const PRICES_READ_ON = '2026-12-18';

const CHARS_PER_TOKEN = 4; // a rough English average; replaced by measured figures once scenes have been read
/** Anthropic's current tokenizer makes about 30% more tokens of the same text (its docs). */
const perProvider = (provider: string) => (provider === 'anthropic' ? 1.3 : 1);
/** What one scene's record comes to, before any has been measured. */
export const ASSUMED_OUTPUT = 800;

export const textTokens = (chars: number, provider: string) => Math.ceil((chars / CHARS_PER_TOKEN) * perProvider(provider));

/** Limits the writer entered for this model, over the starting values. */
export function limitsFor(provider: PresetId, mine: Limits | undefined | null): { limits: Limits; yours: boolean } {
  const own = Object.fromEntries(Object.entries(mine ?? {}).filter(([k, v]) => ['rpm', 'tpm', 'rpd', 'tpd'].includes(k) && typeof v === 'number' && v > 0));
  return Object.keys(own).length ? { limits: own as Limits, yours: true } : { limits: STARTING_LIMITS[provider] ?? {}, yours: false };
}

/** One past call, from the run log: when it ended, how many requests it made, and its tokens in and out. */
export type PastCall = { at: number; requests: number; tokens: number };

export type Pace =
  | { go: true }
  | { go: false; waitMs: number; why: 'minute' | 'day' }
  | { go: false; tooBig: true; limit: number };

const MINUTE = 60_000, DAY = 86_400_000;

/**
 * May a call of about `tokens` (in plus the most it may answer) go now? Counted over the last 60 seconds and
 * the last 24 hours of calls to the same model, whichever device made them.
 */
export function pace(limits: Limits, past: PastCall[], tokens: number, now: number): Pace {
  if (limits.tpm && tokens > limits.tpm) return { go: false, tooBig: true, limit: limits.tpm };
  if (limits.tpd && tokens > limits.tpd) return { go: false, tooBig: true, limit: limits.tpd };
  const until = (span: number, maxRequests?: number, maxTokens?: number): number => {
    const recent = past.filter((c) => now - c.at < span).sort((a, b) => a.at - b.at);
    let requests = recent.reduce((n, c) => n + c.requests, 0), used = recent.reduce((n, c) => n + c.tokens, 0);
    let wait = 0;
    for (const c of recent) {
      if ((!maxRequests || requests + 1 <= maxRequests) && (!maxTokens || used + tokens <= maxTokens)) break;
      // Wait for the oldest call to leave the window, then look again.
      wait = c.at + span - now;
      requests -= c.requests; used -= c.tokens;
    }
    return Math.max(0, wait);
  };
  const day = until(DAY, limits.rpd, limits.tpd);
  if (day > 0) return { go: false, waitMs: day, why: 'day' };
  const minute = until(MINUTE, limits.rpm, limits.tpm);
  if (minute > 0) return { go: false, waitMs: minute, why: 'minute' };
  return { go: true };
}

/** What has been measured on this model so far: totals over the scenes it has read. */
export type Measured = { scenes: number; chars: number; input: number; output: number };

export type Estimate = {
  scenes: number; input: number; output: number;
  /** Days at the daily limits, or null when the provider has none set. */
  days: number | null;
  /** Minutes of sending at the per-minute limits (the model's own thinking time is on top). */
  minutes: number;
  usd: number | null;
  /** 'measured' once five scenes have been read on this model; until then the two assumptions above. */
  basis: 'measured' | 'assumed';
};

/** Tokens, money and time to read these scenes. `fixed` is the part sent with every scene, in characters. */
export function estimate(lengths: number[], fixed: number, provider: string, limits: Limits, price: Price | null, measured?: Measured | null, assumed = ASSUMED_OUTPUT): Estimate {
  const scenes = lengths.length;
  const chars = lengths.reduce((n, c) => n + c, 0);
  let input = textTokens(chars + scenes * fixed, provider), output = scenes * Math.ceil(assumed * perProvider(provider));
  const enough = !!measured && measured.scenes >= 5 && measured.input > 0;
  if (enough) {
    // The same guess for the scenes already read, against what they really took.
    const guessed = textTokens(measured.chars + measured.scenes * fixed, provider);
    input = Math.ceil(input * (measured.input / guessed));
    output = Math.ceil(scenes * (measured.output / measured.scenes));
  }
  const total = input + output;
  const days = limits.rpd || limits.tpd ? Math.max(limits.rpd ? scenes / limits.rpd : 0, limits.tpd ? total / limits.tpd : 0) : null;
  const minutes = Math.max(limits.rpm ? scenes / limits.rpm : 0, limits.tpm ? total / limits.tpm : 0);
  return { scenes, input, output, days, minutes, usd: price ? (input * price.in + output * price.out) / 1e6 : null, basis: enough ? 'measured' : 'assumed' };
}

export function priceFor(provider: string, model: string, mine?: Price | null): { price: Price | null; note: string } {
  if (mine && typeof mine.in === 'number' && typeof mine.out === 'number' && mine.in >= 0 && mine.out >= 0) return { price: mine, note: 'your figure' };
  const known = provider === 'anthropic' ? PRICES.find((p) => p.model.test(model)) : null;
  return known ? { price: known.price, note: `Anthropic's price on ${PRICES_READ_ON}` } : { price: null, note: "no price recorded: free on a free tier, otherwise see the provider's page" };
}
