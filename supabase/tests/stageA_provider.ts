// Stage A proof (handoff §65): bring your own model and key, against STAND-IN providers on
// localhost. No real provider, no real key, no database.
//   - keys: sealed, bound to their account and slot, never echoed, removed without trace;
//   - no key ever reaches a reply, an error or a log line (every console call is captured);
//   - 429: waits (Retry-After honoured), retries, then says "slowed by free-tier limits";
//   - the capability report for a capable host, a limited host, an Anthropic-dialect host, a
//     refused key and an unknown model name;
//   - an answer shape checked in code: fits first time, fits after one retry, never fits;
//   - a model that cannot call tools is asked without them;
//   - nothing is sent until model, data notice, test and key are all in place;
//   - retrieval says which search found the passages, and falls back to exact words.
// Run: cd supabase/tests; npx -y deno@2.9.6 run --allow-net --allow-env --allow-read stageA_provider.ts
import { allowed, getKey, type KeyStore, keyProblem, open, scrub, seal, type Sealed, setKey } from '../functions/assistant/keys.ts';
import { callModel, post, RateLimited, type Capability } from '../functions/assistant/call-model.ts';
import { probeModel } from '../functions/assistant/probe.ts';
import { checkShape } from '../functions/assistant/shape.ts';
import { engineFor } from '../functions/assistant/engine.ts';
import { resolveConfig, type ResolvedModel } from '../functions/assistant/models.ts';
import { retrieve, voyage } from '../functions/assistant/retrieval.ts';
import { wordsQuery } from '../functions/assistant/library.ts';
import { CITED_SCHEMA } from '../functions/assistant/agents.ts';

let pass = 0, fail = 0;
const ok = (c: boolean, label: string, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };

// Every console line from here on is kept, to prove no key is ever written to a log.
const logged: string[] = [];
for (const k of ['log', 'error', 'warn', 'info', 'debug'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); orig(...a); };
}

const SECRET = 'a-test-secret-that-is-at-least-32-characters-long';
const KEY = 'gsk_TESTKEY1234567890abcdefXYZ';
const U = 'user-1', OTHER = 'user-2';

// ---- keys ----------------------------------------------------------------------------------
console.log('\nKeys');
const memory = new Map<string, Sealed | null>();
const store: KeyStore = {
  async put(u, s, sealed) { memory.set(`${u}:${s}`, sealed); },
  async get(u, s) { return memory.get(`${u}:${s}`) ?? null; },
};
const sealed = await seal(SECRET, U, 'groq', KEY);
ok(!sealed.ciphertext.includes(KEY) && !atob(sealed.ciphertext).includes(KEY), 'the sealed text does not contain the key');
ok(await open(SECRET, U, 'groq', sealed) === KEY, 'it opens for the same account and slot');
ok(await open(SECRET, OTHER, 'groq', sealed).then(() => false, () => true), 'it will not open for another account');
ok(await open(SECRET, U, 'gemini', sealed).then(() => false, () => true), 'nor in another slot');
ok(await open('another-secret-also-at-least-32-characters', U, 'groq', sealed).then(() => false, (e) => /enter the key again/i.test(e.message)), 'a changed secret says to enter the key again');
ok(await seal('short', U, 'groq', KEY).then(() => false, (e) => /ASSISTANT_KEY_SECRET/.test(e.message)), 'no secret, no storing (fails closed)');

const saved = await setKey(store, SECRET, U, 'groq', KEY, false);
ok(saved.status === 200 && JSON.stringify(saved.body) === '{"slot":"groq","set":true}', 'saving replies only {slot, set}', JSON.stringify(saved.body));
ok(await getKey(store, SECRET, U, 'groq') === KEY, 'the function can read it back for the same account');
ok(await getKey(store, SECRET, OTHER, 'groq') === null, 'another account has no key there');
const bad = await setKey(store, SECRET, U, 'groq', 'gsk_has a space in it', false);
ok(bad.status === 400 && !JSON.stringify(bad.body).includes('has a space'), 'a bad key is refused without repeating it', JSON.stringify(bad.body));
ok((await setKey(store, SECRET, U, 'openai', KEY, false)).status === 400, 'an unknown slot is refused');
ok(keyProblem('short') !== null && keyProblem(KEY) === null, 'keyProblem: too short refused, a real-shaped key accepted');
await setKey(store, SECRET, U, 'gemini', 'AIzaTESTKEY_abcdefghijklmnopqrstuv', false);
const cleared = await setKey(store, SECRET, U, 'gemini', null, true);
ok(cleared.body && (cleared.body as { set: boolean }).set === false && memory.get(`${U}:gemini`) === null, 'removing a key stores nothing in its place');

ok(scrub(`bad key ${KEY} here`, [KEY]) === 'bad key [key hidden] here', 'scrub hides a known key');
ok(!/sk-ant|AIza|gsk_|pa-/.test(scrub('sk-ant-abc123456789 AIzaSyA1234567890123456789012 gsk_abcdefghijk1 pa-abcdefghijkl Bearer xyz.abc.def123')), 'scrub hides key-shaped text it was not told about');
ok(!allowed(U, undefined) && !allowed(U, '') && allowed(U, ` ${OTHER}, ${U} `) && !allowed(OTHER, U), 'only listed accounts may call; unset means none');

// ---- stand-in providers ------------------------------------------------------------------------
type Handler = (body: Record<string, any>, req: Request) => Response | Promise<Response>;
const seen: Record<string, any>[] = [];
let handler: Handler = () => new Response('{}');
const server = Deno.serve({ port: 0, onListen() {} }, async (req) => {
  const body = await req.json();
  seen.push({ ...body, _auth: req.headers.get('authorization') ?? req.headers.get('x-api-key'), _path: new URL(req.url).pathname });
  return handler(body, req);
});
const base = `http://localhost:${server.addr.port}`;
const jsonRes = (b: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', ...headers } });
const openaiModel: ResolvedModel = { provider: 'groq', label: 'Groq', dialect: 'openai', baseUrl: base, id: 'stand-in-model', structured: null };
const anthModel: ResolvedModel = { provider: 'anthropic', label: 'Anthropic', dialect: 'anthropic', baseUrl: base, id: 'stand-in-claude', structured: null };
const waits: number[] = [];
const http = { sleep: async (ms: number) => { waits.push(ms); } };
const chat = (content: string | null, tool_calls?: unknown[]) => jsonRes({ choices: [{ message: { role: 'assistant', content, ...(tool_calls ? { tool_calls } : {}) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });

// ---- 429 ---------------------------------------------------------------------------------------
console.log('\nRate limits');
let n = 0;
handler = () => (++n <= 2 ? jsonRes({ error: 'rate limit' }, 429, { 'retry-after': '1' }) : chat('fine'));
const stats = { requests: 0, rateLimited: 0 };
const r1 = await post(openaiModel, KEY, { model: 'x', messages: [] }, stats, http);
ok(r1.choices[0].message.content === 'fine' && stats.rateLimited === 2 && stats.requests === 3, 'two 429s, then an answer: waited twice, three requests', JSON.stringify(stats));
ok(waits.join() === '1000,1000', 'Retry-After was honoured', waits.join());
waits.length = 0;
handler = () => jsonRes({ error: `rate limit for key ${KEY}` }, 429);
const limited = await post(openaiModel, KEY, {}, { requests: 0, rateLimited: 0 }, http).then(() => null, (e) => e);
ok(limited instanceof RateLimited && /Slowed by free-tier limits/.test(limited.message), 'still refused after the retries: "Slowed by free-tier limits"', limited?.message);
ok(!limited.message.includes(KEY), 'and the provider\'s echo of the key is hidden');
ok(waits.join() === '2000,4000,8000', 'without Retry-After it backs off 2s, 4s, 8s', waits.join());
handler = () => jsonRes({ error: { message: `Invalid API key ${KEY}` } }, 401);
const refused = await post(openaiModel, KEY, {}, { requests: 0, rateLimited: 0 }, http).then(() => null, (e) => e);
ok(refused && !refused.message.includes(KEY) && /401/.test(refused.message), 'a provider error that echoes the key comes back without it');
ok(seen.at(-1)._auth === `Bearer ${KEY}` && seen.at(-1)._path === '/chat/completions', 'the key goes only to the provider, in its header');

// ---- capability reports ------------------------------------------------------------------------
console.log('\nCapability reports');
handler = (b) => {
  if (b.tools) return chat(null, [{ id: 'c1', type: 'function', function: { name: 'report_ready', arguments: '{"ready":true}' } }]);
  if (b.response_format?.type === 'json_schema') return chat('{"colour":"green","count":3}');
  return chat('ready');
};
let { report } = await probeModel(openaiModel, KEY, http);
ok(report.ok && report.tools === true && report.structured === 'json_schema', 'capable host: tools yes, schema enforced', JSON.stringify(report));
ok(report.notes.length === 1 && /tools in play/.test(report.notes[0]), 'and the one thing that degrades is said plainly', report.notes.join(' | '));

handler = (b) => {
  if (b.tools || b.response_format) return jsonRes({ error: 'unsupported' }, 400);
  return chat('Sure! Here is green and 3.');
};
({ report } = await probeModel(openaiModel, KEY, http));
ok(report.ok && report.tools === false && report.structured === 'prompt', 'limited host: no tools, no shape', JSON.stringify(report));
ok(report.notes.some((x) => /cannot call tools/.test(x)) && report.notes.some((x) => /cannot be held to an answer shape/.test(x)), 'its notes say what degrades');

handler = (b) => {
  if (b.tools) return chat('I am ready.');
  if (b.response_format?.type === 'json_schema') return jsonRes({ error: 'no schema' }, 400);
  if (b.response_format?.type === 'json_object') return chat('{"colour":"green","count":3}');
  return chat('ready');
};
({ report } = await probeModel(openaiModel, KEY, http));
ok(report.tools === false && report.structured === 'json_object', 'a host that ignores tools and only promises JSON: json_object', JSON.stringify(report));

handler = (b, req) => {
  if (req.headers.get('anthropic-version') !== '2023-06-01') return jsonRes({ error: 'version' }, 400);
  if (b.thinking) return jsonRes({ type: 'error', error: { message: 'thinking not supported' } }, 400);
  if (b.tools) return jsonRes({ content: [{ type: 'tool_use', id: 't1', name: 'report_ready', input: { ready: true } }], stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 2 } });
  if (b.output_config?.format) return jsonRes({ content: [{ type: 'text', text: '{"colour":"green","count":3}' }], stop_reason: 'end_turn', usage: {} });
  return jsonRes({ content: [{ type: 'text', text: 'ready' }], stop_reason: 'end_turn', usage: {} });
};
({ report } = await probeModel(anthModel, KEY, http));
ok(report.ok && report.tools && report.structured === 'json_schema' && report.extras === false, 'Anthropic dialect: tools, schema, no thinking', JSON.stringify(report));
ok(seen.at(-1)._path === '/v1/messages' && seen.at(-1)._auth === KEY, 'Anthropic dialect: its own path and header');

handler = () => jsonRes({ error: { message: `bad key ${KEY}` } }, 401);
({ report } = await probeModel(openaiModel, KEY, http));
ok(!report.ok && /refused the key/.test(report.error ?? '') && !(report.error ?? '').includes(KEY), 'a refused key: plain words, key hidden', report.error);
handler = () => jsonRes({ error: 'model not found' }, 404);
({ report } = await probeModel(openaiModel, KEY, http));
ok(!report.ok && /does not know a model called "stand-in-model"/.test(report.error ?? ''), 'an unknown model name: says to copy it from the console', report.error);

// ---- answer shape, checked in code ------------------------------------------------------------------
console.log('\nAnswer shape');
const cap = (c: Partial<Capability>): Capability => ({ ok: true, tools: true, structured: 'prompt', extras: false, ...c });
const good = JSON.stringify({ answer: 'In chapter two.', citations: [{ quote: 'the ford', source: 'chapter 2' }], findings: [] });
const req = (capability: Capability, extra = {}) => ({
  model: openaiModel, apiKey: KEY, capability, system: 'sys', stableContext: ['ctx'], messages: [{ role: 'user' as const, content: 'q' }],
  maxTokens: 500, thinking: false, webSearch: false, schema: CITED_SCHEMA, tools: [], runTool: async () => ({ text: 'r', isError: false }), maxSteps: 3, http, ...extra,
});
handler = () => chat(good);
let reply = await callModel(req(cap({})));
ok(reply.format === 'ok' && reply.requests === 1, 'fits first time: one request');
ok(String(seen.at(-1).messages[0].content).includes('"citations"'), 'a model that can only be asked is told the shape in its system prompt');
let calls = 0;
handler = () => (++calls === 1 ? chat('Here you go: it is in chapter two.') : chat('```json\n' + good + '\n```'));
reply = await callModel(req(cap({})));
ok(reply.format === 'retried_ok' && reply.requests === 2 && JSON.parse(reply.text).answer === 'In chapter two.', 'does not fit, fits after one retry (fence tolerated)', JSON.stringify(reply));
ok(/not valid JSON/.test(seen.at(-1).messages.at(-1).content) && /Change the shape only/.test(seen.at(-1).messages.at(-1).content), 'the retry says what was wrong and asks for the shape only');
handler = () => chat('{"answer":"x","citations":[],"findings":[{"verdict":"looks great","summary":"","evidence":[],"needs":""}]}');
reply = await callModel(req(cap({})));
ok(reply.format === 'failed' && reply.requests === 2 && /verdict/.test(reply.formatProblem ?? ''), 'never fits (a verdict has no place in the shape): failed after exactly one retry, with the reason', reply.formatProblem);
handler = () => chat(good);
await callModel(req(cap({ structured: 'json_schema' })));
ok(seen.at(-1).response_format?.type === 'json_schema' && seen.at(-1).response_format.json_schema.strict === true, 'a model that enforces a schema is sent it');
ok(checkShape('{"answer":"a","citations":[],"findings":[],"extra":1}', CITED_SCHEMA).ok === false, 'an unexpected field does not fit');

// ---- tools ---------------------------------------------------------------------------------------
console.log('\nTools');
const toolSpec = [{ name: 'read_chapter', description: 'read', input_schema: { type: 'object', properties: {} } }];
let step = 0;
handler = () => (++step === 1 ? chat(null, [{ type: 'function', function: { name: 'read_chapter', arguments: '{}' } }]) : chat(good));
reply = await callModel(req(cap({ tools: true }), { tools: toolSpec }));
ok(reply.toolCalls.join() === 'read_chapter' && reply.format === 'ok' && !reply.toolsOff, 'a tool call, then the answer');
ok(seen.at(-1).messages.some((m: any) => m.role === 'tool' && m.tool_call_id === 'call_0_0'), 'a host that left the call id off still gets its result matched');
handler = () => chat(good);
reply = await callModel(req(cap({ tools: false }), { tools: toolSpec }));
ok(reply.toolsOff && !('tools' in seen.at(-1)), 'a model that cannot call tools is asked without them, and the reply says so');

// ---- nothing is sent until everything is in place --------------------------------------------------------
console.log('\nBefore anything is sent');
const memo2 = new Map<string, Sealed | null>();
const store2: KeyStore = { async put(u, s, x) { memo2.set(`${u}:${s}`, x); }, async get(u, s) { return memo2.get(`${u}:${s}`) ?? null; } };
const job = { provider: 'groq', model: 'openai/gpt-oss-120b' };
let e = await engineFor({}, 'questions', store2, SECRET, U);
ok('error' in e && /No provider is chosen/.test(e.error), 'no model chosen: says so');
e = await engineFor({ assistant_config: { jobs: { questions: job } } }, 'questions', store2, SECRET, U);
ok('error' in e && /data notice/.test(e.error), 'not confirmed: asks for the data notice first');
const confirmed = { jobs: { questions: job }, providers_confirmed: { groq: '2026-12-11' } };
e = await engineFor({ assistant_config: confirmed }, 'questions', store2, SECRET, U);
ok('error' in e && /Test openai\/gpt-oss-120b/.test(e.error), 'not tested: asks for the test first');
const tested = { ...confirmed, capabilities: { 'groq:openai/gpt-oss-120b': { ok: true, tools: true, structured: 'json_object', extras: null } } };
e = await engineFor({ assistant_config: tested }, 'questions', store2, SECRET, U);
ok('error' in e && /not sent to Groq/.test(e.error), 'terms not recorded: the privacy gate refuses (impact build R1)');
const termed = { ...tested, provider_terms: { groq: { tier: 'paid', training: 'not_allowed', confirmed: '2026-12-18' } } };
e = await engineFor({ assistant_config: termed }, 'questions', store2, SECRET, U);
ok('error' in e && /No Groq key/.test(e.error), 'no key: says so');
await setKey(store2, SECRET, U, 'groq', KEY, false);
e = await engineFor({ assistant_config: termed }, 'questions', store2, SECRET, U);
ok(!('error' in e) && e.apiKey === KEY && e.model.baseUrl === 'https://api.groq.com/openai/v1' && e.capability.structured === 'json_object', 'all in place: the engine carries the preset URL and the tested capability');
e = await engineFor({ assistant_config: termed }, 'reading', store2, SECRET, U);
ok('error' in e, 'a job with no model of its own is not quietly given the other job\'s');
ok('error' in resolveConfig({ provider: 'custom', baseUrl: 'http://example.com', model: 'm' }), 'a base URL that is not https is refused');
ok('error' in resolveConfig({ provider: 'gemini', model: 'gemini flash' }), 'a model name with a space is refused');

// ---- retrieval --------------------------------------------------------------------------------------------
console.log('\nRetrieval');
ok(wordsQuery('Where does Kal first meet Zia?') === 'kal or meet or zia', 'a question becomes an any-of-these-words search', wordsQuery('Where does Kal first meet Zia?'));
const rpcCalls: any[] = [];
const fakeDb = {
  rpc: async (name: string, args: any) => {
    rpcCalls.push({ name, args });
    if (name === 'search_everything') return { data: [{ kind: 'chapter', id: 'c1', title: 'The Ford', snippet: 'Kal meets <b>Zia</b> at the ford', status: 'live' }], error: null };
    return { data: [], error: null };
  },
  from: () => { const q: any = { select: () => q, eq: () => q, then: (f: any) => f({ data: [], error: null }) }; return q; },
};
let got = await retrieve(fakeDb, 'p1', 'Where does Kal first meet Zia?', 12, null);
ok(got.retrieval.mode === 'words' && /no embedding key/.test(got.retrieval.note) && got.matches[0].content === 'Kal meets Zia at the ford', 'no embedding key: exact words, and the answer says so', JSON.stringify(got.retrieval));
ok(rpcCalls.at(-1).args.p_query === 'kal or meet or zia', 'the word search runs on the question\'s own words');
got = await retrieve(fakeDb, 'p1', 'Where does Kal first meet Zia?', 12, async () => [0.1, 0.2]);
ok(got.retrieval.mode === 'words' && /Nothing in the meaning index matched/.test(got.retrieval.note), 'a key but nothing indexed: falls back to words, and says why');
got = await retrieve(fakeDb, 'p1', 'q', 12, async () => { throw new Error(`voyage refused ${KEY}`); }, KEY);
ok(got.retrieval.mode === 'words' && /Meaning search failed/.test(got.retrieval.note) && !got.retrieval.note.includes(KEY), 'a failing embedding service: words, and the reason without the key');

// ---- the embedding request (voyage-4 at 1024, handoff §65.6) -----------------------------------------
console.log('\nEmbedding request');
let sent: any = null, sentUrl = '';
const fakeVoyage = (async (url: string, init: RequestInit) => {
  sentUrl = url; sent = JSON.parse(String(init.body));
  return new Response(JSON.stringify({ data: sent.input.map(() => ({ embedding: new Array(1024).fill(0.1) })) }), { status: 200 });
}) as unknown as typeof fetch;
const vecs = await voyage('pa-TESTKEY123456', ['a passage'], 'document', fakeVoyage);
ok(sentUrl === 'https://api.voyageai.com/v1/embeddings', 'it goes to Voyage\'s embeddings endpoint');
ok(sent.model === 'voyage-4' && sent.output_dimension === 1024 && sent.input_type === 'document', 'model voyage-4, output_dimension 1024 sent explicitly, input_type document', JSON.stringify({ ...sent, input: undefined }));
await voyage('pa-TESTKEY123456', ['a question'], 'query', fakeVoyage);
ok(sent.input_type === 'query' && sent.output_dimension === 1024, 'a question is embedded as a query, at the same 1024');
ok(vecs[0].length === 1024, 'the vector fits the vector(1024) column');
const vErr = await voyage('pa-TESTKEY123456', ['x'], 'query', (async () => new Response('bad key pa-TESTKEY123456', { status: 401 })) as unknown as typeof fetch).then(() => null, (e) => e.message);
ok(vErr && !vErr.includes('pa-TESTKEY123456') && /401/.test(vErr), 'a Voyage error comes back without the key');

await server.shutdown();

// ---- the whole run's log ----------------------------------------------------------------------------------
const leaked = logged.filter((l) => l.includes(KEY) && !l.startsWith('  PASS') && !l.startsWith('  FAIL'));
ok(leaked.length === 0, 'no console line during the whole run contained the key', leaked.join('\n'));

console.log(`\n${pass} passed, ${fail} failed`);
Deno.exit(fail ? 1 : 0);
