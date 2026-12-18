// The privacy gate, the phone's copy (impact build R1 step 4). The function enforces it
// (supabase/functions/assistant/privacy.ts); this copy lets Assistant settings say, before anything
// is sent, whether manuscript text may go to a provider and why not. Identical to the function's
// and to assistant-kit.js: supabase/tests/r1_privacy_gate.ts holds the three to one answer.
//
//   * terms not recorded                           -> refused ("unconfirmed")
//   * the writer recorded that training is allowed -> refused
//   * training not known, on any tier             -> refused (stricter default, R1 review; revertible)
//   * recorded as not training                     -> allowed
// An override for one provider, in overrideRisk()'s exact words, lifts a refusal for that provider.
// Synthetic generator text (marker + placeholder tokens) is exempt.

export type Tier = 'free' | 'paid' | 'unknown';
export type Training = 'allowed' | 'not_allowed' | 'unknown';
/** A provider's terms as the writer last confirmed them. `confirmed` is the date (YYYY-MM-DD). */
export type Terms = { tier: Tier; training: Training; retention?: string; confirmed?: string };
/** The writer's explicit, named acceptance of the risk, for one provider. */
export type Override = { at: string; risk: string };
export type PrivacyConfig = {
  provider_terms?: Record<string, Terms | undefined>;
  manuscript_override?: Record<string, Override | undefined>;
};
export type GateResult =
  | { ok: true; basis: 'synthetic' | 'terms' | 'override' }
  | { ok: false; error: string; reason: string };

export const SYNTHETIC_MARKER = '⟦synthetic-saga⟧';
const PLACEHOLDER = /\b(?:Character|Place|Faction|Object|Event|Arc|Symbol)-\d{3}\b/;

/** True only for text the synthetic generator wrote: the marker first, and a placeholder token. */
export function isSyntheticText(text: unknown): boolean {
  return typeof text === 'string' && text.trimStart().startsWith(SYNTHETIC_MARKER) && PLACEHOLDER.test(text);
}

/**
 * True for a name that is only a placeholder token (`Character-017`). A roster, alias or viewpoint name
 * that is anything else is the writer's, so a request carrying it is not synthetic (R1 review fix 1).
 */
export function isPlaceholderName(name: unknown): boolean {
  return typeof name === 'string' && /^(?:Character|Place|Faction|Object|Event|Arc|Symbol)-\d{3}$/.test(name.trim());
}

/** The words the writer accepts when overriding for one provider. Stored verbatim with the date. */
export function overrideRisk(label: string): string {
  return `${label} may keep my unpublished manuscript and may use it to train its models. StoryMap has not ` +
    `confirmed ${label}'s terms. I accept that risk for ${label}.`;
}

/** Why manuscript text would be refused under these recorded terms; null when the terms allow it. */
export function termsRisk(terms: Terms | undefined | null): string | null {
  if (!terms || !terms.tier || !terms.training) return 'its tier and training terms are not recorded yet (unconfirmed)';
  if (terms.training === 'allowed') return `you recorded that its ${terms.tier === 'unknown' ? '' : `${terms.tier} `}terms allow training on what is sent`;
  // Stricter default (R1 review, 2026-12-18; the writer may revert): training not known is refused on every
  // tier, paid included. Only a recorded "does not train" lets manuscript text go.
  if (terms.training !== 'not_allowed') return 'you recorded that you did not find whether it trains on what is sent';
  return null;
}

/**
 * May these texts go to this provider? `texts` is everything the request would send of the writer's.
 * `exemptable` is false where a request can pull in more of the project than it was given (the
 * question route's tools), so a synthetic question never opens the door to the real manuscript.
 */
export function manuscriptGate(cfg: PrivacyConfig | null | undefined, provider: string, label: string, texts: unknown[], exemptable = true): GateResult {
  if (exemptable && texts.length > 0 && texts.every(isSyntheticText)) return { ok: true, basis: 'synthetic' };
  const risk = termsRisk(cfg?.provider_terms?.[provider]);
  if (!risk) return { ok: true, basis: 'terms' };
  const o = cfg?.manuscript_override?.[provider];
  if (o && typeof o.at === 'string' && o.at && o.risk === overrideRisk(label)) return { ok: true, basis: 'override' };
  return {
    ok: false,
    reason: risk,
    error: `Your manuscript is not sent to ${label}: ${risk}. In Assistant settings, record ${label}'s terms ` +
      `as you read them, or override for ${label} there, which names the risk.`,
  };
}
