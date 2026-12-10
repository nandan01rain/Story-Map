// The pure rules of provenance (Stage 7, handoff §63), free of any import but the fingerprint, so
// supabase/tests/stage7_authorship.ts tests exactly what the phone runs. provenance.ts holds the
// record and re-exports all of this. provenance-kit.js is the web copy; change both together.

import { fingerprint } from './fingerprint';

/** One change inserting at least this many characters is a paste, and is marked. */
export const PASTE_THRESHOLD = 80;
/** Assistant replies from this far back count as "recent". */
export const RECENT_DAYS = 30;
/** How much of a paste a mark keeps (enough to find it again in the text). */
export const MARK_TEXT_MAX = 4000;
export const NOT_KEPT = 'Not kept: paste supabase/migrations/20261212_provenance.sql once to keep this record.';

export type TargetType = 'chapter' | 'scene';
export type Mark = {
  kind: 'ai_text' | 'pasted_unknown';
  chars: number;
  text: string;
  at: string;
  /** When the assistant reply it matches was given. */
  matched_at?: string | null;
  /** The part of the paste found in that reply, 0..1. */
  share?: number;
};
export type Provenance = { typed: number; pasted: number; ai_pasted: number; polished: number; marks: Mark[]; created_at?: string };
export type Output = { hashes: number[]; created_at: string };

/** What one change to a text inserted: the new middle between the unchanged start and end. */
export function insertedText(prev: string, next: string): string {
  let p = 0;
  while (p < prev.length && p < next.length && prev[p] === next[p]) p++;
  let q = 0;
  while (q < prev.length - p && q < next.length - p && prev[prev.length - 1 - q] === next[next.length - 1 - q]) q++;
  return next.slice(p, next.length - q);
}

/** Whether a pasted text matches recent assistant replies: the share of its fingerprint found, and when. */
export function matchPaste(text: string, outputs: Output[]): { share: number; matched_at: string | null } {
  const fp = fingerprint(text);
  if (!fp.length || !outputs.length) return { share: 0, matched_at: null };
  const when = new Map<number, string>();
  for (const o of outputs) for (const h of o.hashes ?? []) {
    const n = Number(h);
    if (!when.has(n) || (when.get(n) ?? '') < o.created_at) when.set(n, o.created_at);
  }
  let hits = 0, latest: string | null = null;
  for (const h of fp) {
    const at = when.get(h);
    if (at) { hits++; if (!latest || at > latest) latest = at; }
  }
  return { share: hits / fp.length, matched_at: latest };
}

export function markFor(text: string, outputs: Output[], at = new Date().toISOString()): Mark {
  const m = matchPaste(text, outputs);
  return {
    kind: m.share > 0 ? 'ai_text' : 'pasted_unknown',
    chars: text.length,
    text: text.slice(0, MARK_TEXT_MAX),
    at,
    ...(m.share > 0 ? { matched_at: m.matched_at, share: Math.round(m.share * 100) / 100 } : {}),
  };
}

/** The share of added characters the writer typed, 0..1; null until anything has been added. */
export function typedShare(p: Provenance): number | null {
  const all = p.typed + p.pasted + p.ai_pasted + p.polished;
  return all > 0 ? p.typed / all : null;
}

