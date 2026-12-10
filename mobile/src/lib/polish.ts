// "It may fix, never add" (Stage 7, handoff §63). A COPY of supabase/functions/assistant/polish.ts,
// run before an accepted text edit is applied, so an edit queued before the rules existed (or by an
// older server) still cannot add to the writer's text. supabase/tests/stage7_authorship.ts holds the
// two copies to the same answers; change both together. The limits are POLISH_LIMITS below, the
// same numbers as the constants at the top of supabase/functions/assistant/proposals.ts.

export type PolishLimits = { maxInsertedWords: number; maxNetAddedWords: number };

const WORD = /[A-Za-z0-9À-ɏͰ-ϿЀ-ӿ'’]+/g;
// A sentence break: end punctuation, any closing quote or bracket, then space before more text.
const BREAK = /[.!?…]['"”’)\]]*\s+(?=\S)/g;

function words(s: string): string[] {
  return (s.match(WORD) ?? []).map((w) => w.replace(/^['’]+|['’]+$/g, '')).filter(Boolean);
}

/** Length of the longest common subsequence of two word lists: the words the edit kept, in order. */
function kept(a: string[], b: string[]): number {
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) row[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], row[j - 1]);
    prev = row;
  }
  return prev[b.length];
}

function breaks(s: string): [number, number][] {
  return [...s.matchAll(BREAK)].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
}

export type PolishVerdict = { ok: true } | { ok: false; problems: string[] };

/** Whether replacing `find` with `replace` is a fix (allowed) or an addition (refused), and why. */
export function checkPolish(find: string, replace: string, limits: PolishLimits): PolishVerdict {
  const problems: string[] = [];
  const fw = words(find), rw = words(replace);
  if (fw.length * rw.length > 4_000_000) return { ok: false, problems: ['the passage is too long to check: quote only the sentence that changes'] };
  const lower = (w: string) => w.toLowerCase();

  const inserted = rw.length - kept(fw.map(lower), rw.map(lower));
  const net = rw.length - fw.length;
  if (inserted > limits.maxInsertedWords) {
    problems.push(`it brings in ${inserted} words the passage did not have (at most ${limits.maxInsertedWords})`);
  }
  if (net > limits.maxNetAddedWords) problems.push(`it makes the passage ${net} words longer (at most ${limits.maxNetAddedWords})`);

  // No new capitalised words: an edit cannot introduce a name. "he" → "He" is not new.
  const known = new Set(fw.map(lower));
  const newCaps = [...new Set(rw.filter((w) => /^[A-ZÀ-ÞΑ-ΩА-Я]/.test(w) && !known.has(lower(w))))];
  if (newCaps.length) problems.push(`it introduces ${newCaps.map((w) => `"${w}"`).join(', ')}, which the passage does not have`);

  // One sentence: the edit neither adds nor removes a sentence break, and what it changes sits
  // inside a single sentence of the original.
  const fb = breaks(find), rb = breaks(replace);
  if (rb.length > fb.length) problems.push('it starts a new sentence');
  else if (rb.length < fb.length) problems.push('it joins or removes sentences');
  else {
    let p = 0;
    while (p < find.length && p < replace.length && find[p] === replace[p]) p++;
    let q = 0;
    while (q < find.length - p && q < replace.length - p && find[find.length - 1 - q] === replace[replace.length - 1 - q]) q++;
    const s = p, e = find.length - q;
    const crosses = fb.some(([b0, b1]) => (s === e ? b0 < s && s < b1 : b0 < e && b1 > s));
    if (crosses) problems.push('it reaches across a sentence break (an edit stays inside one sentence)');
  }
  return problems.length ? { ok: false, problems } : { ok: true };
}

/** Keep equal to MAX_INSERTED_WORDS / MAX_NET_ADDED_WORDS in the server's proposals.ts. */
export const POLISH_LIMITS: PolishLimits = { maxInsertedWords: 3, maxNetAddedWords: 2 };
