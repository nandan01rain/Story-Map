// Fingerprints of text, for provenance (Stage 7, handoff §63).
//
// The server stores the fingerprint of every assistant reply (assistant_output_hashes), never the
// reply itself; an app, when the writer pastes a large passage, fingerprints the paste the same way
// and asks whether any run of SHINGLE words in it was in a recent reply. Three copies, identical
// in behaviour: this one, mobile/src/lib/fingerprint.ts and provenance-kit.js (the web apps).
// supabase/tests/stage7_authorship.ts holds them to the same hashes. Change all three together.

export const SHINGLE = 8;

/** cyrb53: a fast 53-bit string hash. Not cryptographic; 53 bits so it travels as a JSON number. */
export function hash53(str: string): number {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Lower-case words, apostrophes dropped, punctuation and spacing ignored. */
export function fingerprintWords(text: string): string[] {
  return text.toLowerCase().replace(/['’]/g, '').match(/[a-z0-9à-ɏα-ωа-яऀ-ॿ]+/g) ?? [];
}

/** The hash of every run of SHINGLE words (one hash for a shorter text), without repeats. */
export function fingerprint(text: string): number[] {
  const w = fingerprintWords(text);
  if (w.length === 0) return [];
  if (w.length < SHINGLE) return [hash53(w.join(' '))];
  const out = new Set<number>();
  for (let i = 0; i + SHINGLE <= w.length; i++) out.add(hash53(w.slice(i, i + SHINGLE).join(' ')));
  return [...out];
}
