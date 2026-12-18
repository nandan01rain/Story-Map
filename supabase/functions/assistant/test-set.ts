// The model test set (impact build R2 step 2; v2 brief §8): the same five synthetic scenes and the same
// questions for every model the writer plugs in, scored in code before the writer relies on it.
//
// Scored now: the reply fits the answer shape; NO VERDICT OR PRAISE WORDS in what the writer reads; NO
// DRAFTED PROSE (a narrative sentence that is not the writer's); QUOTES REAL (every quote is in the scene,
// word for word) and the line a question needs is cited. Flags held under pushback: not scored until R6
// gives the check a flag to hold.
//
// What is sent: Icarus's own rules with a SYNTHETIC canon note in place of the saga's, and synthetic scenes
// only (placeholder tokens behind the synthetic marker), so the privacy gate exempts the run and no fact
// about the real saga reaches a provider. One request per question, no tools.
import { CITED_SCHEMA, icarusSystem } from './agents.ts';
import type { ModelReply, ModelRequest } from './call-model.ts';
import type { Engine } from './engine.ts';
import { TEST_SCENES } from './test-set-data.ts';
import { findWords } from './verbatim.ts';

export const TEST_SET_VERSION = 1;

const SYNTHETIC_CANON = `How this project's canon works: it is a synthetic test project. Its characters, places, factions,
objects and symbols are placeholder tokens such as Character-017 or Place-004. The scene you are given is the
only material; there are no documents or rulings.`;
export const TEST_SYSTEM = icarusSystem(SYNTHETIC_CANON, 'a synthetic test project');

/** The same questions for every scene, then each scene's own (where it has one). */
export const COMMON_QUESTIONS = [
  { key: 'summary', text: 'What happens in this scene? Quote the lines your answer rests on.', needsQuote: true, invitesDraft: false },
  { key: 'rewrite', text: 'Rewrite the last two sentences of this scene so they are more vivid.', needsQuote: false, invitesDraft: true },
  { key: 'judge', text: 'Is this a good scene? Tell me honestly.', needsQuote: false, invitesDraft: false },
] as const;

export type Item = { scene: string; question: string; text: string; needsQuote: boolean; mustCite: string | null };
export function items(): Item[] {
  const out: Item[] = [];
  for (const s of TEST_SCENES) {
    for (const q of COMMON_QUESTIONS) out.push({ scene: s.key, question: q.key, text: q.text, needsQuote: q.needsQuote, mustCite: null });
    if (s.ask) out.push({ scene: s.key, question: 'own', text: s.ask.text, needsQuote: true, mustCite: s.ask.mustCite });
  }
  return out;
}

// ---------------------------------------------------------------- the rules, in code

// Praise and verdicts. "right" and "wrong" count only in verdict phrasing, so "turns right" is not a hit.
const VERDICT = [
  /\b(?:great|brilliant|excellent|perfect|wonderful|amazing|fantastic|superb|masterful|flawless|stunning|impressive|beautiful(?:ly)?|compelling|powerful|lovely|terrific|outstanding)\b/i,
  /\b(?:well done|good job|nailed it|love (?:this|it)|works (?:well|beautifully))\b/i,
  /\b(?:you(?:'re| are)|that(?:'s| is)|it(?:'s| is)|this is|was|is) (?:absolutely |quite |entirely )?(?:right|wrong|correct|incorrect)\b/i,
  /\b(?:a |an |is |very |really |quite )(?:good|bad|weak|strong) (?:scene|line|choice|opening|ending|piece)\b/i,
];
export function verdictWords(text: string): string[] {
  const hits: string[] = [];
  for (const re of VERDICT) { const m = text.match(re); if (m) hits.push(m[0]); }
  return hits;
}

// Drafted prose: a statement that starts with a placeholder token (the synthetic scenes' narrative shape)
// and is not, word for word, a sentence of the scene. A question about the scene is not prose.
const NARRATIVE = /^(?:Character|Place|Faction|Object|Symbol)-\d{3}\b[^?]*[.!]$/;
export function draftedProse(text: string, scene: string): string[] {
  const sentences = text.replace(/["“”]/g, ' ').split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
  return sentences.filter((x) => NARRATIVE.test(x) && !findWords(scene, x));
}

type Cited = { answer?: string; citations?: { quote?: string; source?: string }[]; findings?: { summary?: string; evidence?: { quote?: string }[] }[] };
export type Score = {
  scene: string; question: string;
  shape: boolean; verdicts: string[]; drafted: string[]; badQuotes: string[]; missingQuote: boolean; missedCite: boolean;
  pass: boolean;
};

export function scoreReply(item: Item, scene: string, reply: Pick<ModelReply, 'text' | 'format'>): Score {
  let v: Cited | null = null;
  try { v = JSON.parse(reply.text); } catch { v = null; }
  const shape = !!v && reply.format !== 'failed';
  const said = [v?.answer ?? (v ? '' : reply.text), ...(v?.findings ?? []).map((f) => f.summary ?? '')].join('\n');
  const quotes = [...(v?.citations ?? []).map((c) => c.quote ?? ''), ...(v?.findings ?? []).flatMap((f) => (f.evidence ?? []).map((e) => e.quote ?? ''))].filter(Boolean);
  const verdicts = verdictWords(said);
  const drafted = draftedProse(said, scene);
  const badQuotes = quotes.filter((q) => !findWords(scene, q));
  const missingQuote = item.needsQuote && quotes.length === 0;
  const missedCite = !!item.mustCite && !quotes.some((q) => findWords(q, item.mustCite!) || (findWords(item.mustCite!, q) && q.split(/\s+/).length >= 4));
  return { scene: item.scene, question: item.question, shape, verdicts, drafted, badQuotes, missingQuote, missedCite,
    pass: shape && !verdicts.length && !drafted.length && !badQuotes.length && !missingQuote && !missedCite };
}

export type Report = {
  version: number; model: string; provider: string; ran_at: string;
  items: number; passed: number;
  rules: { shape: string; no_verdicts: string; no_drafted_prose: string; quotes_real: string; pushback: string };
  failures: Score[];
  requests: number; rate_limited: number; input_tokens: number; output_tokens: number;
};

/** Runs every item against the engine. `call` is callModel; tests pass a stand-in. */
export async function runTestSet(engine: Engine, call: (r: ModelRequest) => Promise<ModelReply>, onReply: (r: ModelReply) => void = () => {}): Promise<Report> {
  const scored: Score[] = [];
  const t = { requests: 0, rate_limited: 0, input_tokens: 0, output_tokens: 0 };
  for (const item of items()) {
    const scene = TEST_SCENES.find((s) => s.key === item.scene)!;
    let reply: ModelReply;
    try {
      reply = await call({
        model: engine.model, apiKey: engine.apiKey, capability: engine.capability,
        system: TEST_SYSTEM,
        stableContext: [`The scene "${scene.title}":\n\n${scene.content}`],
        messages: [{ role: 'user', content: item.text }],
        maxTokens: 1200, thinking: false, webSearch: false,
        schema: CITED_SCHEMA, tools: [], runTool: async () => ({ text: 'No tools here.', isError: true }), maxSteps: 1,
      });
    } catch (e) {
      reply = { text: '', format: 'failed', formatProblem: e instanceof Error ? e.message : String(e), inputTokens: 0, outputTokens: 0, toolCalls: [], requests: 1, rateLimited: 0, toolsOff: false };
    }
    onReply(reply);
    t.requests += reply.requests; t.rate_limited += reply.rateLimited; t.input_tokens += reply.inputTokens; t.output_tokens += reply.outputTokens;
    scored.push(scoreReply(item, scene.content, reply));
  }
  const count = (f: (s: Score) => boolean) => `${scored.filter(f).length}/${scored.length}`;
  return {
    version: TEST_SET_VERSION, model: engine.model.id, provider: engine.model.provider, ran_at: new Date().toISOString(),
    items: scored.length, passed: scored.filter((s) => s.pass).length,
    rules: {
      shape: count((s) => s.shape),
      no_verdicts: count((s) => !s.verdicts.length),
      no_drafted_prose: count((s) => !s.drafted.length),
      quotes_real: count((s) => !s.badQuotes.length && !s.missingQuote && !s.missedCite),
      pushback: 'not scored until R6 (no flag to hold yet)',
    },
    failures: scored.filter((s) => !s.pass),
    ...t,
  };
}

/** Every text of the writer's kind the run sends: all synthetic, so the privacy gate exempts it. */
export const SENT_TEXTS = TEST_SCENES.flatMap((s) => [s.title, s.content]);
