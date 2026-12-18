// Saved under scripts/ by the R0 review (fix 8): audits/R0_AUDIT.md quotes its output. Read-only:
// it writes nothing to the database, prints no manuscript text, and never prints a key.
//   node scripts/r0-estimate.mjs
// First-read estimate from measured lengths. Assumptions are named and printed with the result.
const CHARS_PER_TOKEN = 4;            // rough English average for OpenAI-style tokenizers (assumption)
const ANTHROPIC_TOKENIZER = 1.3;      // Anthropic docs: Claude 4.7+ tokenizer ~30% more tokens
const OVERHEAD_TOKENS = Math.round((1211 + 2045) / CHARS_PER_TOKEN) + 500; // extract-graph SYSTEM+schema measured, + ~500 roster/context (assumption)
const OUTPUT_PER_REQ = 800;           // assumption: a record with quotes per scene
const sets = {
  'A. 300 scene sketches (what R3 reads)': { chars: 375281, requests: 300, maxChars: 7352 },
  'B. current reference docs (canon 00-04 + 05 + 06; overlaps A)': { chars: 209154 + 1899303 + 99889, requests: Math.ceil((209154 + 1899303 + 99889) / 6000) },
  'C. prose at 500k words (projected, 1,500-word scenes)': { chars: 500000 * 5.78, requests: Math.ceil(500000 / 1500) },
  'D. prose at 900k words (R9 scale)': { chars: 900000 * 5.78, requests: Math.ceil(900000 / 1500) },
};
const price = { haiku: [0.10, 0.50], sonnet: [2, 10], opus: [4, 20] }; // USD per MTok, Anthropic pricing page 2026-12-18
const groq = { tpm: 8000, tpd: 200000, rpd: 1000, rpm: 30 };          // published sample limits, UNCONFIRMED
for (const [name, s] of Object.entries(sets)) {
  const inTok = Math.round(s.chars / CHARS_PER_TOKEN) + s.requests * OVERHEAD_TOKENS;
  const outTok = s.requests * OUTPUT_PER_REQ;
  const total = inTok + outTok;
  const a = (m) => ((inTok * ANTHROPIC_TOKENIZER * price[m][0] + outTok * ANTHROPIC_TOKENIZER * price[m][1]) / 1e6).toFixed(2);
  const groqDays = Math.max(total / groq.tpd, s.requests / groq.rpd);
  const perReqMax = s.maxChars ? Math.round(s.maxChars / CHARS_PER_TOKEN) + OVERHEAD_TOKENS + OUTPUT_PER_REQ : null;
  console.log(`${name}\n  requests=${s.requests} input≈${inTok} output≈${outTok} total≈${total} tokens` +
    `\n  Anthropic (USD, standard / batch half): Haiku 5.5 ${a('haiku')} · Sonnet 5.5 ${a('sonnet')} · Opus 5.5 ${a('opus')}` +
    `\n  Groq free gpt-oss-120b (200k tokens/day, unconfirmed): ${groqDays.toFixed(1)} days` +
    `\n  Gemini free tier (requests/day unconfirmed): at 250/day ${(s.requests / 250).toFixed(1)} days · at 1,500/day ${(s.requests / 1500).toFixed(1)} days` +
    (perReqMax ? `\n  largest single request ≈ ${perReqMax} tokens (Groq per-minute cap 8,000, unconfirmed)` : ''));
}
console.log(`assumptions: ${CHARS_PER_TOKEN} chars/token; overhead ${OVERHEAD_TOKENS} tokens/request; ${OUTPUT_PER_REQ} output tokens/request; Anthropic x${ANTHROPIC_TOKENIZER}`);
