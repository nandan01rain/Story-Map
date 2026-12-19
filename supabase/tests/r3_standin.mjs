// A stand-in for a model reading a scene (impact build R3). It can read the synthetic saga's scenes because they are
// written from a few fixed sentences. It also plants three faults in every answer: an invented quote, an invented
// name, and a quote too short to mean anything. Used by r3_reading.mjs and scripts/reading-harness.mjs.
import { SYNTHETIC_MARKER } from '../functions/assistant/privacy.ts';

const TOKEN = (kind) => new RegExp(`\\b${kind}-\\d{3}\\b`, 'g');
const INVENTED = 'the invented herald announces a wedding nobody has written';
export function readLikeAModel(text) {
  const sentences = text.replace(SYNTHETIC_MARKER, ' ').split(/(?<=\.)\s+/).map((s) => s.trim()).filter(Boolean);
  const first = (kind) => {
    const seen = new Map();
    for (const s of sentences) for (const m of s.matchAll(TOKEN(kind))) if (!seen.has(m[0])) seen.set(m[0], s);
    return [...seen].map(([name, quote]) => ({ name, known_as: '', quote, confidence: 0.9 }));
  };
  const interactions = [], facts = [];
  for (const s of sentences) {
    let m = s.match(/^(Character-\d{3}) (?:meets|speaks with) (Character-\d{3})\b/);
    if (m) interactions.push({ from: m[1], to: m[2], what: `${m[1]} and ${m[2]} talk.`, type: 'other', valence: 'ambiguous', quote: s, confidence: 0.8 });
    m = s.match(/^(Character-\d{3}) learns (?:from Character-\d{3} )?that (.+)\.$/);
    if (m) facts.push({ kind: 'learned', what: `${m[2]}.`, learned_by: [m[1]], certainty: 'confirmed', quote: s, confidence: 0.9 });
    m = s.match(/^(Character-\d{3}) recovers (Object-\d{3})/);
    if (m) facts.push({ kind: 'happens', what: `${m[1]} has ${m[2]}.`, learned_by: [], certainty: 'confirmed', quote: s, confidence: 0.9 });
  }
  // The planted faults, three in every answer.
  const characters = [...first('Character'), { name: 'Character-999', known_as: '', quote: sentences[0], confidence: 0.9 }];
  facts.push({ kind: 'happens', what: 'A wedding is announced.', learned_by: [], certainty: 'confirmed', quote: INVENTED, confidence: 0.99 });
  facts.push({ kind: 'happens', what: 'Something.', learned_by: [], certainty: 'suspected', quote: 'The', confidence: 0.1 });
  return { characters, places: first('Place'), factions: first('Faction'), interactions, facts };
}
