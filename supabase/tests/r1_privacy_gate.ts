// Impact build R1 step 4: the privacy gate. Manuscript text is refused for a provider whose terms the
// writer has not recorded, whose recorded terms allow training, or whose training is unknown on a free
// or unknown tier -- unless the writer overrode for that provider in the named words. Synthetic
// generator text is exempt where the route can send nothing else. Three copies (function, phone, web)
// must give one answer; the function routes must apply it before anything leaves.
//
// No model or embedding provider is called: every text here is a placeholder, and the routes are
// checked by reading their source and by calling engineFor with a fake key store.
// Run (--sloppy-imports for the extensionless phone module):
//   cd supabase/tests; npx -y deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net r1_privacy_gate.ts
import * as server from '../functions/assistant/privacy.ts';
import * as phone from '../../mobile/src/lib/privacyGate.ts';
import { engineFor } from '../functions/assistant/engine.ts';
import { type KeyStore, type Sealed, setKey } from '../functions/assistant/keys.ts';
await import('../../assistant-kit.js');
// deno-lint-ignore no-explicit-any
const web = (globalThis as any).AssistantKit;

let pass = 0, fail = 0;
const ok = (c: boolean, label: string, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const LABEL = 'Groq';
const REAL = 'Placeholder prose: Character-017 walks to Place-004 at dusk.'; // no marker: treated as manuscript
const SYN = `${server.SYNTHETIC_MARKER} Character-017 walks to Place-004 at dusk.`;
const MARK_ONLY = `${server.SYNTHETIC_MARKER} A line with no placeholder token.`;

// ---- the rule ----------------------------------------------------------------------------------------------
console.log('The rule');
const terms = (tier: string, training: string) => ({ provider_terms: { groq: { tier, training, confirmed: '2026-12-18' } } });
const gate = (cfg: unknown, texts: unknown[], exemptable = true) => server.manuscriptGate(cfg as server.PrivacyConfig, 'groq', LABEL, texts, exemptable);
ok(!gate({}, [REAL]).ok, 'terms not recorded: refused');
ok(/unconfirmed/.test((gate({}, [REAL]) as { reason: string }).reason), 'and the reason says unconfirmed');
ok(!gate(terms('free', 'unknown'), [REAL]).ok, 'free tier, training not known: refused');
ok(!gate(terms('unknown', 'unknown'), [REAL]).ok, 'tier not known, training not known: refused');
ok(!gate(terms('paid', 'allowed'), [REAL]).ok, 'paid tier whose terms allow training: refused');
ok(!gate(terms('free', 'allowed'), [REAL]).ok, 'free tier whose terms allow training: refused');
ok(!gate(terms('paid', 'unknown'), [REAL]).ok, 'paid tier, training not known: refused (the stricter default, R1 review)');
ok(gate(terms('free', 'not_allowed'), [REAL]).ok, 'free tier recorded as not training: allowed');
ok(gate(terms('unknown', 'not_allowed'), [REAL]).ok, 'tier not known, recorded as not training: allowed');
ok(gate(terms('paid', 'not_allowed'), [REAL]).ok, 'paid tier recorded as not training: allowed');
ok(!gate({ provider_terms: { groq: { tier: 'paid' } } }, [REAL]).ok, 'half-recorded terms count as unrecorded');
ok(gate(terms('paid', 'not_allowed'), [REAL]).ok && !server.manuscriptGate(terms('paid', 'not_allowed') as server.PrivacyConfig, 'gemini', 'Google Gemini (AI Studio)', [REAL]).ok,
  "one provider's terms do not open another's");

console.log('\nThe override');
const over = (risk: string, at = '2026-12-18T10:00:00Z') => ({ ...terms('free', 'unknown'), manuscript_override: { groq: { at, risk } } });
ok(gate(over(server.overrideRisk(LABEL)), [REAL]).ok, 'an override in the named words: allowed');
ok((gate(over(server.overrideRisk(LABEL)), [REAL]) as { basis: string }).basis === 'override', 'and it says the basis is the override');
ok(!gate(over(server.overrideRisk('Mistral')), [REAL]).ok, "another provider's words do not override this one");
ok(!gate(over('I accept.'), [REAL]).ok, 'a vaguer acceptance does not override');
ok(!gate(over(server.overrideRisk(LABEL), ''), [REAL]).ok, 'an override with no date does not count');
ok(!gate({ manuscript_override: { groq: null } }, [REAL]).ok, 'a withdrawn override (null) does not count');
ok(/train/.test(server.overrideRisk(LABEL)) && /keep/.test(server.overrideRisk(LABEL)) && /not confirmed/.test(server.overrideRisk(LABEL)),
  'the override names the risk: kept, trained on, terms not confirmed');

console.log('\nSynthetic text');
ok(server.isSyntheticText(SYN), 'marker plus a placeholder token is synthetic');
ok(!server.isSyntheticText(REAL), 'placeholder tokens without the marker are not');
ok(!server.isSyntheticText(MARK_ONLY), 'the marker without a placeholder token is not');
ok(!server.isSyntheticText(`Real prose first. ${SYN}`), 'the marker must come first');
ok(gate({}, [SYN, SYN]).ok && (gate({}, [SYN]) as { basis: string }).basis === 'synthetic', 'all synthetic, terms unrecorded: allowed as synthetic');
ok(!gate({}, [SYN, REAL]).ok, 'one real text among synthetic ones: refused');
ok(!gate({}, [SYN], false).ok, 'synthetic on a route whose tools can read the whole project: refused');
ok(!gate({}, []).ok, 'nothing named to send is not an exemption');

// ---- three copies, one answer ------------------------------------------------------------------------------
console.log('\nThe phone and web copies agree with the function');
const configs = [
  {}, terms('free', 'unknown'), terms('paid', 'unknown'), terms('paid', 'allowed'), terms('free', 'not_allowed'),
  terms('unknown', 'not_allowed'), over(server.overrideRisk(LABEL)), over(server.overrideRisk('Mistral')), over(server.overrideRisk(LABEL), ''),
];
const textSets = [[REAL], [SYN], [SYN, REAL], [MARK_ONLY], []];
let disagreements = 0, cases = 0;
for (const c of configs) for (const t of textSets) for (const ex of [true, false]) {
  cases++;
  const a = server.manuscriptGate(c as server.PrivacyConfig, 'groq', LABEL, t, ex);
  const b = phone.manuscriptGate(c as phone.PrivacyConfig, 'groq', LABEL, t, ex);
  const w = web.manuscriptGate(c, 'groq', LABEL, t, ex);
  if (!same(a, b) || !same(a, w)) disagreements++;
}
ok(disagreements === 0, `${cases} cases: function, phone and web give the same answer, reason and message`, `${disagreements} differ`);
ok(server.SYNTHETIC_MARKER === phone.SYNTHETIC_MARKER && server.SYNTHETIC_MARKER === web.SYNTHETIC_MARKER, 'one marker in all three');
ok(server.overrideRisk(LABEL) === phone.overrideRisk(LABEL) && server.overrideRisk(LABEL) === web.overrideRisk(LABEL), 'one override wording in all three');
const names = ['Character-017', ' Place-004 ', 'Character-17', 'Character-0170', 'Fixture Person', 'Character-017 and friend', '', null];
ok(names.every((n) => server.isPlaceholderName(n) === phone.isPlaceholderName(n) && server.isPlaceholderName(n) === web.isPlaceholderName(n)),
  'one placeholder-name rule in all three');
ok(server.isPlaceholderName('Character-017') && !server.isPlaceholderName('Fixture Person') && !server.isPlaceholderName('Character-017 and friend'),
  'a placeholder name is the token alone');
const body = (src: string) => src.slice(src.indexOf('export const SYNTHETIC_MARKER'));
const [sSrc, pSrc] = await Promise.all([
  Deno.readTextFile(new URL('../functions/assistant/privacy.ts', import.meta.url)),
  Deno.readTextFile(new URL('../../mobile/src/lib/privacyGate.ts', import.meta.url)),
]);
ok(body(sSrc) === body(pSrc), 'the phone file is the function file, line for line, below its header');

// ---- the function applies it before anything leaves ---------------------------------------------------------
console.log('\nThe function applies it');
const SECRET = 'r1-test-secret-not-a-real-one-0123456789';
const U = '00000000-0000-4000-8000-000000000001';
const memo = new Map<string, Sealed | null>();
const store: KeyStore = { async put(u, s, x) { memo.set(`${u}:${s}`, x); }, async get(u, s) { return memo.get(`${u}:${s}`) ?? null; } };
await setKey(store, SECRET, U, 'groq', 'placeholder-key-not-real', false);
const ready = {
  jobs: { questions: { provider: 'groq', model: 'openai/gpt-oss-120b' }, reading: { provider: 'groq', model: 'openai/gpt-oss-120b' } },
  providers_confirmed: { groq: '2026-12-18' },
  capabilities: { 'groq:openai/gpt-oss-120b': { ok: true, tools: true, structured: 'json_object', extras: null } },
};
let e = await engineFor({ assistant_config: { ...ready, ...terms('free', 'unknown') } }, 'reading', store, SECRET, U, [REAL]);
ok('error' in e && /not sent to Groq/.test(e.error), 'engineFor: free tier, real-looking text: refused with the reason');
e = await engineFor({ assistant_config: { ...ready, ...over(server.overrideRisk(LABEL)) } }, 'reading', store, SECRET, U, [REAL]);
ok(!('error' in e), 'engineFor: the same, with the override: allowed');
e = await engineFor({ assistant_config: ready }, 'reading', store, SECRET, U, [SYN]);
ok(!('error' in e), 'engineFor: synthetic text, nothing recorded: allowed');
e = await engineFor({ assistant_config: ready }, 'questions', store, SECRET, U, [SYN], false);
ok('error' in e, 'engineFor: synthetic question, not exemptable: refused');
e = await engineFor({ assistant_config: ready }, 'reading', store, SECRET, U);
ok('error' in e, 'engineFor: a caller that names no texts is gated, not waved through');

const idx = await Deno.readTextFile(new URL('../functions/assistant/index.ts', import.meta.url));
const fn = (name: string) => { const i = idx.indexOf(`async function ${name}(`); return idx.slice(i, idx.indexOf('\nasync function ', i + 10)); };
const ask = fn('handleAsk'), index = fn('handleIndex'), graph = fn('handleGraph');
ok(/engineFor\([^)]*sent, false\)/.test(ask), 'ask: engineFor gets what is sent, not exemptable');
ok(ask.indexOf('voyageGate(') > -1 && ask.indexOf('voyageGate(') < ask.indexOf('voyage(vKey'), 'ask: the Voyage gate comes before any query embedding');
ok(/vGate\.ok \? await voyageKey/.test(ask), 'ask: a refused Voyage gate means no key, so exact-word search');
ok(ask.indexOf('engineFor(') < ask.indexOf('retrieve('), 'ask: the model gate comes before retrieval');
ok(index.indexOf('voyageGate(') > -1 && index.indexOf('voyageGate(') < index.indexOf('embed('), 'index: the Voyage gate comes before embedding');
ok(/req\.clone\(\)\.json\(\)/.test(graph) && /engineFor\([^)]*sent, true\)/.test(graph), 'graph: reads the body and gates on its title and content');
ok(graph.indexOf('engineFor(') < graph.indexOf('handleExtractGraph('), 'graph: the gate comes before extraction');
ok(/manuscriptGate\(config, engine\.model\.provider/.test(graph), 'graph: hands the extraction its gate');
const eg = await Deno.readTextFile(new URL('../functions/assistant/extract-graph.ts', import.meta.url));
ok(eg.indexOf('gate(carried') > eg.indexOf('rosterText') && eg.indexOf('gate(carried') < eg.indexOf('upsertEvent(supabase'),
  'extraction: gates after the roster is read and before anything is written or sent');

// ---- review fix 1: the reading route gates everything its prompt carries ----------------------------------
// The prompt holds the passage, the title, the viewpoint name AND the project's character roster with aliases.
// A synthetic passage must not carry a real roster out under the synthetic exemption.
console.log('\nThe reading route gates its roster (R1 review fix 1)');
{
  const { handleExtractGraph } = await import('../functions/assistant/extract-graph.ts');
  const NOT_A_TOKEN = 'Fixture Person'; // stands for a real name: anything that is not a placeholder token
  // A stand-in database: every chain resolves; the roster query returns the given characters.
  const fakeDb = (roster: { id: string; label: string; properties: Record<string, unknown> }[]) => {
    const chain = (table: string): any => {
      const state = { select: '', single: false, filters: [] as string[] };
      const p: any = new Proxy({}, {
        get(_t, k) {
          if (k === 'then') {
            const data = table === 'graph_nodes' && state.filters.includes('node_type=character') ? roster
              : state.single ? { id: '00000000-0000-4000-8000-0000000000e1' } : null;
            return (res: (v: unknown) => void) => res({ data, error: null });
          }
          return (...args: unknown[]) => {
            if (k === 'eq') state.filters.push(`${args[0]}=${args[1]}`);
            if (k === 'single' || k === 'maybeSingle') state.single = k === 'single';
            return p;
          };
        },
      });
      return p;
    };
    return { from: chain };
  };
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sent.push(String(init?.body ?? ''));
    const empty = JSON.stringify({ characters: [], interactions: [], facts: [] });
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: empty }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const engine = {
    model: { provider: 'groq', label: LABEL, dialect: 'openai', baseUrl: 'https://stand-in.invalid/v1', id: 'stand-in-model', structured: 'json_object' },
    apiKey: 'placeholder-key-not-real',
    capability: { ok: true, tools: false, structured: 'json_object', extras: false },
  };
  const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const run = async (cfg: unknown, roster: { id: string; label: string; properties: Record<string, unknown> }[], body: Record<string, unknown>) => {
    sent.length = 0;
    const req = new Request('http://local/extract-graph', { method: 'POST', body: JSON.stringify({ projectId: 'p1', chapterId: 'c1', ...body }) });
    const gate = (texts: string[], exemptable: boolean) => server.manuscriptGate(cfg as server.PrivacyConfig, 'groq', LABEL, texts, exemptable);
    // deno-lint-ignore no-explicit-any
    const res = await (handleExtractGraph as any)(req, fakeDb(roster), U, jsonRes, engine, () => {}, gate);
    return { status: res.status, body: await res.json(), sent: [...sent] };
  };
  // Long enough to make a chunk (the chunker drops anything under 120 characters).
  const LONG_SYN = `${SYN} ${'Character-017 waits by Place-004 while the light changes slowly. '.repeat(4)}`.trim();
  const LONG_REAL = LONG_SYN.replace(server.SYNTHETIC_MARKER, '').trim();
  const synthBody = { title: `${server.SYNTHETIC_MARKER} B1 · Scene 0001 · Event-001`, content: LONG_SYN };
  try {
    let r = await run({}, [{ id: 'n1', label: NOT_A_TOKEN, properties: { aliases: [] } }], synthBody);
    ok(r.sent.length === 0 && r.status === 400 && /not sent to Groq/.test(r.body.error ?? ''),
      'synthetic passage, a real-looking roster, nothing recorded: refused, nothing leaves', `status ${r.status}, ${r.sent.length} request(s)`);
    r = await run({}, [{ id: 'n1', label: 'Character-017', properties: { aliases: [NOT_A_TOKEN] } }], synthBody);
    ok(r.sent.length === 0 && r.status === 400, 'a real-looking alias on a placeholder character: refused');
    r = await run({}, [{ id: 'n1', label: 'Character-017', properties: { aliases: [] } }], { ...synthBody, povCharacter: NOT_A_TOKEN });
    ok(r.sent.length === 0 && r.status === 400, 'a real-looking viewpoint name: refused');
    r = await run({}, [{ id: 'n1', label: 'Character-017', properties: { aliases: ['Character-018'] } }], { ...synthBody, povCharacter: 'Character-017' });
    ok(r.status === 200 && r.sent.length > 0, 'synthetic passage, placeholder roster and viewpoint: allowed');
    r = await run({}, [], synthBody);
    ok(r.status === 200 && r.sent.length > 0, 'synthetic passage, empty roster: allowed');
    r = await run({}, [], { ...synthBody, title: 'An ordinary title' });
    ok(r.sent.length === 0 && r.status === 400, 'a title that is not synthetic: refused');
    r = await run(terms('paid', 'not_allowed'), [{ id: 'n1', label: NOT_A_TOKEN, properties: { aliases: [] } }], { title: 'An ordinary title', content: LONG_REAL });
    ok(r.status === 200 && r.sent.some((b) => b.includes(NOT_A_TOKEN)), 'recorded terms that allow it: the roster goes, as before');
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ---- both apps show it ---------------------------------------------------------------------------------------
console.log('\nBoth apps show it');
const [screen, studio] = await Promise.all([
  Deno.readTextFile(new URL('../../mobile/src/screens/AssistantSettingsScreen.tsx', import.meta.url)),
  Deno.readTextFile(new URL('../../studio.html', import.meta.url)),
]);
for (const [name, src] of [['phone', screen], ['web', studio]] as const) {
  ok(/termsRisk\(/.test(src) && /overrideRisk\(/.test(src), `${name}: shows the recorded terms and the named override`);
  ok(/unconfirmed/.test(src), `${name}: says "unconfirmed" until the writer records terms`);
  ok(/voyage/.test(src) && /PrivacyTerms provider="voyage"|termsHtml\(cfg, 'voyage'/.test(src), `${name}: Voyage has its own terms panel`);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) Deno.exit(1);
