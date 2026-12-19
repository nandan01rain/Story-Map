// What reading every scene sketch would take, by model (impact build R3, audit section 7). The app works this out
// itself from the live scenes; this is the same arithmetic on R0's measured total, so nothing is read from the
// live project. Run: node --experimental-transform-types --no-warnings scripts/r3-estimate.mjs
import { READING_SCHEMA, READING_SYSTEM } from '../supabase/functions/assistant/extract.ts';
import { estimate, limitsFor, priceFor } from '../supabase/functions/assistant/pace.ts';
import { estimateLines } from '../mobile/src/lib/readingRecord.ts';

const SCENES = 300, CHARS = 375_281; // audits/R0_AUDIT.md: measured, 300 scene sketches
const fixed = READING_SYSTEM.length + JSON.stringify(READING_SCHEMA).length + 600; // as reading.ts FIXED_CHARS
console.log(`${SCENES} scenes, ${CHARS} characters, ${fixed} fixed characters sent with each\n`);
for (const [provider, model] of [['gemini', 'a Gemini model'], ['groq', 'openai/gpt-oss-120b'], ['mistral', 'a Mistral model'], ['anthropic', 'claude-haiku-5-5'], ['anthropic', 'claude-sonnet-5-5']]) {
  const { limits } = limitsFor(provider, null), { price, note } = priceFor(provider, model);
  const e = estimate(Array(SCENES).fill(CHARS / SCENES), fixed, provider, limits, price);
  console.log(`${provider} · ${model}: in ${e.input}, out ${e.output}, minutes ${e.minutes.toFixed(1)}, days ${e.days?.toFixed(2) ?? '-'}, usd ${e.usd?.toFixed(2) ?? '-'}`);
  for (const l of estimateLines({ ...e, limits, limitsAreYours: false, priceNote: note })) console.log(`    ${l}`);
}
