// Impact build R3 (R3 review fix 6): a phone app from before R3 still calls the old route, extract-graph, whenever the
// writer leaves a chapter. Through the REAL request handler (index.ts), with every outgoing request caught: without the
// writer's go-ahead that call must send nothing to any model and change nothing. The last case gives the go-ahead and
// does reach the (pretend) provider, which is what shows the others would have been noticed.
// Run: cd supabase/tests; npx -y deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net --no-lock --node-modules-dir=none r3_old_app.ts
import { setKey, type Sealed } from '../functions/assistant/keys.ts';

let pass = 0, fail = 0;
const ok = (c: boolean, label: string, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };

const U = '00000000-0000-0000-0000-00000000000a', P = '00000000-0000-0000-0000-0000000000b1', CH = 'cccccccc-0000-0000-0000-000000000001';
const DB = 'http://database.invalid', SECRET = 'r3-old-app-secret-not-a-real-one-01234', M = 'custom:stand-in-model';
for (const [k, v] of Object.entries({ SUPABASE_URL: DB, SUPABASE_ANON_KEY: 'placeholder-anon', SUPABASE_SERVICE_ROLE_KEY: 'placeholder-service', ASSISTANT_KEY_SECRET: SECRET, ASSISTANT_ALLOWED_USER_IDS: U })) Deno.env.set(k, v);
let sealed: Sealed | null = null;
await setKey({ put: (_u, _s, x) => { sealed = x; return Promise.resolve(); }, get: () => Promise.resolve(null) }, SECRET, U, 'custom', 'placeholder-key-not-real', false);

const TEXT = 'Character-001 waits at Place-001. The light changes slowly.';
const row = (id: string, type: string, state: string) => ({ source_type: type, source_id: id, title: 'Event-001', chars: TEXT.length, source_hash: 'h', other_live: 0, why_not: null, state, attempts: 0, error: null, found: 0, kept: 0, discarded: 0 });
// Five trial scenes already read on this model, so only the go-ahead stands between the old call and the provider.
let queue = [...Array.from({ length: 5 }, (_, i) => row(`t${i}`, 'treatment', 'read')), row(CH, 'chapter', 'unread')];
let meta: Record<string, unknown> = {};
const seen: string[] = [], left: string[] = [];
globalThis.fetch = (async (input: Request | URL | string, init?: RequestInit) => {
  const r = input instanceof Request ? input : new Request(input, init);
  const url = new URL(r.url), what = `${r.method} ${url.pathname}`;
  const say = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (url.origin !== DB) { left.push(`${what} ${await r.clone().text()}`); return say({ error: { message: 'stand-in refuses' } }, 401); }
  seen.push(what);
  if (url.pathname === '/auth/v1/user') return say({ id: U, aud: 'authenticated', email: 'placeholder@example.invalid', user_metadata: meta, app_metadata: {} });
  if (url.pathname.endsWith('/rpc/reading_queue')) return say(queue);
  if (url.pathname.endsWith('/rpc/reading_sources')) return say([{ title: 'Event-001', body: TEXT, source_hash: 'h' }]);
  if (url.pathname.endsWith('/rpc/claim_reading')) return say(true);
  if (url.pathname.endsWith('/assistant_keys')) return say(r.headers.get('accept')?.includes('vnd.pgrst.object') ? sealed : [sealed]);
  return say([]);
}) as typeof fetch;

let handler: ((r: Request) => Response | Promise<Response>) | null = null;
// deno-lint-ignore no-explicit-any
(Deno as any).serve = (h: typeof handler) => { handler = h; };
await import('../functions/assistant/index.ts');

const config = (more = {}) => ({ assistant_config: {
  jobs: { reading: { provider: 'custom', baseUrl: 'https://provider.invalid/v1', model: 'stand-in-model' } }, providers_confirmed: { custom: '2026-12-19' },
  capabilities: { [M]: { ok: true, tools: false, structured: 'json_object', extras: false } },
  provider_terms: { custom: { tier: 'paid', training: 'not_allowed', confirmed: '2026-12-19' } }, ...more,
} });
/** Exactly what the installed app sends on leaving a chapter (characterGraph.ts before R3). */
async function oldCall(m: Record<string, unknown>) {
  meta = m; seen.length = 0; left.length = 0;
  const res = await handler!(new Request('http://function.invalid/assistant/extract-graph', {
    method: 'POST', headers: { Authorization: 'Bearer placeholder' },
    body: JSON.stringify({ projectId: P, chapterId: CH, title: 'Event-001', content: TEXT, pov: null, book: 0, act: 1 }),
  }));
  return { status: res.status, body: await res.json() as Record<string, unknown>, writes: seen.filter((s) => /claim_reading|record_reading|PATCH|DELETE/.test(s) || (/^POST/.test(s) && !/\/rpc\//.test(s))) };
}
const quiet = (r: Awaited<ReturnType<typeof oldCall>>) => left.length === 0 && r.writes.length === 0;

ok(handler !== null, 'the real handler is the one under test');
let r = await oldCall(config());
ok(quiet(r), 'the old call, a tested model, no go-ahead: nothing goes to any provider, nothing is written', JSON.stringify([left, r]));
ok(r.status === 200 && r.body.extracted === 0 && r.body.unchanged === true && !('error' in r.body), 'and the old app is told "nothing new", not an error it would show', JSON.stringify(r.body));
r = await oldCall(config({ reading_go: { [P]: { model: 'custom:another-model', at: '2026-12-19', scenes: 99 } } }));
ok(quiet(r), 'a go-ahead for another model is not one');
queue = queue.map((x) => (x.source_id === 't0' ? { ...x, state: 'unread' } : x));
r = await oldCall(config({ reading_go: { [P]: { model: M, at: '2026-12-19', scenes: 99 } } }));
ok(quiet(r), 'nor is one with the trial unfinished');
queue = queue.map((x) => (x.source_id === 't0' ? { ...x, state: 'read' } : x));
r = await oldCall({});
ok(quiet(r), 'no model chosen at all, as the account stands today: nothing is sent');
r = await oldCall(config({ reading_go: { [P]: { model: M, at: '2026-12-19', scenes: 99 } } }));
ok(left.length > 0 && left[0].includes(TEXT.slice(0, 20)), 'with the go-ahead the same call does reach the provider, so the silence above means something', JSON.stringify(r));

console.log(`\n${pass} passed, ${fail} failed`);
Deno.exit(fail ? 1 : 0);
