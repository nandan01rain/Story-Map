// Word for word (2026-12-11, handoff §64): does a value appear in a source text exactly as the
// writer wrote it there?
//
// The writer's rule for character cards: a value the assistant proposes must be the bible's own
// words, and he confirms each one. "Word for word" here means the same words in the same order,
// ignoring case, punctuation and markdown -- so "**Age:** 34" in a bible supports "34" and
// "Age 34", and a value at the start of a sentence still matches the same words mid-sentence.
// It does NOT allow a paraphrase, a summary, a reordering or a single changed word.
//
// Three copies, kept identical: supabase/functions/assistant/verbatim.ts (the server refuses a
// proposal whose values are not in the source), this one and studio.html (the apps check again on
// accept, since the bible may have changed since). supabase/tests/web_assistant.ts holds them to one answer.

export type Found = { quote: string; before: string; after: string; at: number };

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

type Tok = { w: string; s: number; e: number };

function tokens(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(WORD)) {
    const s = m.index ?? 0;
    out.push({ w: m[0].toLowerCase().replace(/’/g, "'"), s, e: s + m[0].length });
  }
  return out;
}

/** Where `value` appears word for word in `source`, with a little context; null if it does not. */
export function findWords(source: string, value: string): Found | null {
  const want = tokens(value).map((t) => t.w);
  if (!want.length) return null;
  const have = tokens(source);
  outer: for (let i = 0; i + want.length <= have.length; i++) {
    for (let j = 0; j < want.length; j++) if (have[i + j].w !== want[j]) continue outer;
    const s = have[i].s, e = have[i + want.length - 1].e;
    return { quote: source.slice(s, e), before: source.slice(Math.max(0, s - 60), s), after: source.slice(e, e + 60), at: s };
  }
  return null;
}
