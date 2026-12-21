// The web studio's Reading, Arcs, Check a change and Branches tabs, for real, with nothing real behind them (impact build R3 to R7): the page as committed,
// the real migrations in an in-memory Postgres, the real reading code, synthetic scenes, and a stand-in model.
// Nothing here can reach the live project or a provider.
//   node --experimental-transform-types --no-warnings scripts/reading-harness.mjs     (from the repo root)
//   then open one of the addresses it prints: a project to read, one with a record kept, for Arcs, and one with its arcs kept, for Check a change
// ?theme=day for the light palette.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { callModel } from '../supabase/functions/assistant/call-model.ts';
import { arcsNext, arcsPlan } from '../supabase/functions/assistant/arcs.ts';
import { setKey } from '../supabase/functions/assistant/keys.ts';
import { readingNext, readingPlan } from '../supabase/functions/assistant/reading.ts';
import { impactNext, impactPlan, impactStart } from '../supabase/functions/assistant/impact.ts';
import { actAs, fakeSupabase, grantAll, P, PY, sqlFile, U } from '../supabase/tests/r3_db.mjs';
import { readLikeAModel } from '../supabase/tests/r3_standin.mjs';
import { proposeLikeAModel } from '../supabase/tests/r5_standin.mjs';
import { changesDb, storyIn } from '../supabase/tests/r6_db.mjs';
import { checkLikeAModel } from '../supabase/tests/r6_standin.mjs';
import { loadSaga } from '../supabase/tests/synthetic_record.mjs';
import { makeSaga } from './make-synthetic-saga.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = Number(process.env.PORT) || 4180;
const db = await changesDb();
await db.exec(sqlFile('20261221_branches.sql'));
const PZ = '55555555-5555-5555-5555-555555555555';
await db.query("insert into projects values ($1, $2, 'A change')", [PZ, U]);
const { saga } = makeSaga({ words: 5200, seed: 'r3-harness', books: 2 });
for (const [i, s] of saga.scenes.entries()) {
  await db.query('insert into public.treatments (id, user_id, project_id, title, position) values ($1, $2, $3, $4, $5)', [s.id, U, P, s.title, (i + 1) * 1000]);
  if (i !== 5) await db.query("insert into public.treatment_versions (treatment_id, user_id, project_id, content, status) values ($1, $2, $3, $4, 'live')", [s.id, U, P, s.content]);
  if (i === 7) await db.query("insert into public.treatment_versions (treatment_id, user_id, project_id, content, status, created_at) values ($1, $2, $3, $4, 'live', now() - interval '1 day')", [s.id, U, P, 'An older telling.']);
}
await db.query("insert into public.storyboard_cast (user_id, project_id, name) values ($1, $2, 'Character-001'), ($1, $2, 'Character-002')", [U, P]);
await grantAll(db); await actAs(db, U);
await loadSaga(db, makeSaga({ words: 13_000, seed: 'r5-pass', books: 2 }).saga, { project: PY, user: U, as: 'treatment', fresh: true });
const changed = (await storyIn(db, { project: PZ, seed: 'r6-harness' })).answers.change;

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).includes('stand-in.invalid')) throw new Error(`The harness does not go to ${url}`);
  await new Promise((r) => setTimeout(r, 500));
  const messages = JSON.parse(init.body).messages, user = messages.at(-1).content;
  const content = JSON.stringify(/Scenes to LOOK AT/.test(user) ? checkLikeAModel(user) : /\d+ scenes, in order:/.test(user) ? proposeLikeAModel(messages.map((m) => m.content).join('\n\n')) : readLikeAModel(user.slice(user.indexOf('---') + 3)));
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: Math.ceil(init.body.length / 4), completion_tokens: Math.ceil(content.length / 4) } }), { status: 200 });
};
void realFetch;

const SECRET = 'harness-secret-not-a-real-one-0123456789', memo = new Map();
const store = { async put(u, s, x) { memo.set(`${u}:${s}`, x); }, async get(u, s) { return memo.get(`${u}:${s}`) ?? null; } };
await setKey(store, SECRET, U, 'custom', 'placeholder-key-not-real', false);
const KEY = 'custom:stand-in-model';
let meta = {
  assistant_enabled: true,
  assistant_config: {
    jobs: Object.fromEntries(['reading', 'questions'].map((j) => [j, { provider: 'custom', baseUrl: 'https://stand-in.invalid/v1', model: 'stand-in-model' }])),
    provider_terms: { custom: { tier: 'paid', training: 'not_allowed', confirmed: '2026-12-20' } }, providers_confirmed: { custom: '2026-12-19' },
    capabilities: { [KEY]: { ok: true, tools: false, structured: 'json_object', extras: false, notes: [], tested_at: '2026-12-19T00:00' }, 'groq:openai/gpt-oss-120b': { ok: true, tools: true, structured: 'json_object', notes: [], tested_at: '2026-12-19T00:00' } },
  },
};
const supabase = fakeSupabase(db);
const routes = {
  async db({ table, steps }) { let b = supabase.from(table); for (const [m, a] of steps) b = b[m] ? b[m](...a) : b; return await b; },
  async rpc({ name, args }) { return await supabase.rpc(name, args); },
  async user({ data }) { if (data) meta = { ...meta, ...data }; return { id: U, user_metadata: meta }; },
  async call({ route, body }) {
    const ctx = { supabase, userId: U, meta, store, secret: SECRET };
    const r = route === 'assistant/reading-plan' ? await readingPlan(body, ctx) : route === 'assistant/reading-next' ? await readingNext(body, ctx, { call: callModel })
      : route === 'assistant/arcs-plan' ? await arcsPlan(body, ctx) : route === 'assistant/arcs-next' ? await arcsNext(body, ctx, { call: callModel }) 
      : route === 'assistant/impact-start' ? await impactStart(body, ctx) : route === 'assistant/impact-plan' ? await impactPlan(body, ctx) : route === 'assistant/impact-next' ? await impactNext(body, ctx, { call: callModel })
      : { status: 400, body: { error: 'The harness only reads.' } };
    return r;
  },
};
// One thing at a time: PGlite has one connection.
let line = Promise.resolve();
const client = `window.supabase = { createClient(){
  const post = async (p, b) => (await fetch('/__' + p, { method: 'POST', body: JSON.stringify(b) })).json();
  const builder = (table) => { const steps = []; const b = new Proxy({}, { get(_, k) { if (k === 'then') { const r = post('db', { table, steps }); return r.then.bind(r); } return (...a) => { steps.push([k, a]); return b; }; } }); return b; };
  return { from: builder, rpc: (name, args) => post('rpc', { name, args }),
    auth: { getUser: async () => ({ data: { user: await post('user', {}) } }), updateUser: async (x) => ({ data: { user: await post('user', x) }, error: null }) },
    functions: { invoke: async (route, { body }) => { const r = await post('call', { route, body }); return r.status === 200 ? { data: r.body, error: null } : { data: null, error: { name: 'FunctionsHttpError', context: { status: r.status, json: async () => r.body } } }; } } };
} }; if (new URLSearchParams(location.search).get('theme')) document.documentElement.setAttribute('data-theme', new URLSearchParams(location.search).get('theme'));`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname.startsWith('/__')) {
    let raw = ''; for await (const c of req) raw += c;
    const mine = line.then(() => routes[url.pathname.slice(3)](JSON.parse(raw || '{}')));
    line = mine.catch(() => {});
    try { res.end(JSON.stringify(await mine)); } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ error: { message: e.message } })); }
    return;
  }
  // Only the studio and what it loads; never canon-import or anything git-ignored.
  const name = url.pathname.slice(1);
  if (!/^(studio\.html|[\w-]+-kit\.js|journal\/journal-kit\.(js|css))$/.test(name)) { res.statusCode = 404; return res.end('not served'); }
  let body = fs.readFileSync(path.join(ROOT, name), 'utf8');
  if (name === 'studio.html') body = body.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase[^>]*><\/script>/, `<script>${client}</script>`).replace('<script src="supabase-config.js"></script>', "<script>const SUPABASE_URL='', SUPABASE_ANON_KEY='';</script>");
  res.setHeader('content-type', TYPES[path.extname(name)]); res.setHeader('cache-control', 'no-store'); res.end(body);
}).listen(PORT, '127.0.0.1', () => console.log(`http://localhost:${PORT}/studio.html?project=${P}&tab=reading\nhttp://localhost:${PORT}/studio.html?project=${PY}&tab=arcs\nhttp://localhost:${PORT}/studio.html?project=${PZ}&tab=changes   (try: "${changed.text}", gone, from story time ${changed.from_story_time})`));
