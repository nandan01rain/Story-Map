// Impact build R3, steps 3-5: the reading pass end to end, on STAND-IN providers and synthetic text. The real
// function code (reading.ts, engineFor, the privacy gate, callModel) runs against the real migrations in an
// in-memory Postgres; only fetch is replaced, so no model is ever called and nothing leaves this machine.
// Run: cd supabase/tests && node --experimental-transform-types --no-warnings r3_reading.mjs
//
// The stand-in reader can read the synthetic scenes because they are written from a few fixed sentences. It also
// plants faults in every answer: an invented quote, an invented name, a quote too short to mean anything.
//
//  A. Nothing is sent before the writer says so.         E. The privacy gate, on everything a request carries.
//  B. The trial, then the go-ahead, then the full read.  F. When the provider misbehaves.
//  C. What is kept is in the scene; discards counted.    G. Pacing and estimates, as arithmetic.
//  D. Resuming, re-running, editing one scene.           H. A long chapter.
import { makeSaga } from '../../scripts/make-synthetic-saga.mjs';
import { callModel } from '../functions/assistant/call-model.ts';
import { buildRecord, partsOf, quoteProblem } from '../functions/assistant/extract.ts';
import { setKey } from '../functions/assistant/keys.ts';
import { estimate, limitsFor, pace, priceFor } from '../functions/assistant/pace.ts';
import { overrideRisk, SYNTHETIC_MARKER } from '../functions/assistant/privacy.ts';
import { readingNext, readingPlan } from '../functions/assistant/reading.ts';
import { findWords } from '../functions/assistant/verbatim.ts';
import { actAs, fakeSupabase, freshDb, grantAll, P, PY, R3, sqlFile, tally, U } from './r3_db.mjs';

const { ok, done } = tally();
const db = await freshDb();
await db.exec(sqlFile(R3));
const q = async (sql, params) => (await db.query(sql, params)).rows;
const n = async (sql) => Number(Object.values((await q(sql))[0])[0]);

// ---------------------------------------------------------------- forty synthetic scenes, twice: two projects
const { saga, answers } = makeSaga({ words: 8600, seed: 'r3-reading', books: 2 });
const scenes = saga.scenes;
const inPY = new Map();
for (const [i, s] of scenes.entries()) {
  const other = crypto.randomUUID(); inPY.set(s.id, other);
  for (const [tid, project] of [[s.id, P], [other, PY]]) {
    await db.query('insert into public.treatments (id, user_id, project_id, title, position) values ($1, $2, $3, $4, $5)', [tid, U, project, s.title, (i + 1) * 1000]);
    await db.query("insert into public.treatment_versions (treatment_id, user_id, project_id, content, status) values ($1, $2, $3, $4, 'live')", [tid, U, project, s.content]);
  }
}
await grantAll(db); await actAs(db, U);

// ---------------------------------------------------------------- the stand-in provider
const TOKEN = (kind) => new RegExp(`\\b${kind}-\\d{3}\\b`, 'g');
const INVENTED = 'the invented herald announces a wedding nobody has written';
function readLikeAModel(text) {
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
let mode = 'good', clock = Date.now(), seq = 0;
const sent = []; // every request that would have left
const reply = (status, body, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body), user = body.messages.at(-1).content;
  sent.push({ at: clock, url, body: init.body, user, n: ++seq, max: body.max_tokens });
  if (mode === 'limited') return reply(429, 'slow down', { 'retry-after': '0' });
  if (mode === 'badkey') return reply(401, 'no such key placeholder-key-not-real');
  if (mode === 'down') return reply(503, 'try later');
  const answer = (content) => reply(200, { choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: Math.ceil(init.body.length / 5), completion_tokens: Math.ceil(content.length / 5) } });
  if (mode === 'prose') return answer('I loved this scene! Everyone is in it.');
  return answer(JSON.stringify(readLikeAModel(user.slice(user.indexOf('---') + 3))));
};

const memo = new Map();
const store = { async put(u, s, x) { memo.set(`${u}:${s}`, x); }, async get(u, s) { return memo.get(`${u}:${s}`) ?? null; } };
const SECRET = 'r3-test-secret-not-a-real-one-0123456789';
for (const slot of ['groq', 'custom']) await setKey(store, SECRET, U, slot, 'placeholder-key-not-real', false);
const M = 'stand-in-model', KEY = `custom:${M}`;
const config = {
  jobs: { reading: { provider: 'custom', baseUrl: 'https://stand-in.invalid/v1', model: M } },
  providers_confirmed: { custom: '2026-12-19', groq: '2026-12-19' },
  capabilities: { [KEY]: { ok: true, tools: false, structured: 'json_object', extras: false }, 'anthropic:claude-haiku-5-5': { ok: true, structured: 'json_schema' } },
  reading_limits: { [KEY]: { rpm: 10, tpm: 24_000 } },
};
const supabase = fakeSupabase(db);
const ctx = (over = {}) => ({ supabase, userId: U, meta: { assistant_config: { ...config, ...over } }, store, secret: SECRET });
const deps = { call: callModel, now: () => clock, sleep: async (ms) => { clock += ms; } };
// The run log stamps real time; this run lives on its own clock, so each new row is moved onto it.
const stamped = new Set();
async function stamp() {
  for (const r of await q('select id from public.assistant_runs')) {
    if (stamped.has(r.id)) continue;
    stamped.add(r.id);
    await db.exec('reset role'); await db.query('update public.assistant_runs set started_at = $1 where id = $2', [new Date(clock).toISOString(), r.id]); await actAs(db, U);
  }
}
const step = async (body, over) => { clock += 1500; const r = await readingNext({ projectId: P, ...body }, ctx(over), deps); await stamp(); return r; };
const plan = async (over, projectId = P) => (await readingPlan({ projectId }, ctx(over))).body;
/** What both apps do: call until done, waiting as told. */
async function drive(body, over, stopAfter = Infinity) {
  const log = [];
  for (let i = 0; i < 400; i++) {
    const r = await step(body, over); log.push(r);
    if (r.status !== 200 || r.body.done || log.filter((x) => x.body.scene).length >= stopAfter) break;
    clock += r.body.waitMs ?? 0;
  }
  return log;
}
const GO = { reading_go: { [P]: { model: KEY, at: '2026-12-19', scenes: scenes.length }, [PY]: { model: KEY, at: '2026-12-19', scenes: scenes.length } } };

console.log(`A. nothing is sent before the writer says so (${scenes.length} scenes, ${answers.words} words)`);
let pl = await plan();
ok(pl.counts.due === scenes.length && pl.counts.read === 0 && pl.scenes.length === scenes.length, 'the plan counts what there is to read');
ok(pl.estimates.length === 2 && pl.estimates[0].current && pl.estimates[0].input > 0 && pl.estimates[0].minutes > 0 && pl.estimates[1].usd > 0, 'and estimates tokens, time and money for each tested model', JSON.stringify(pl.estimates));
ok(pl.estimates[0].basis === 'assumed' && pl.estimates[0].limitsAreYours && !pl.estimates[1].limitsAreYours, 'saying what is assumed, and whose limits it used');
ok(/^Try 5 scenes/.test(pl.blocked), 'the full read is blocked until five scenes have been tried');
let r = await step({});
ok(r.status === 400 && /Try 5 scenes/.test(r.body.error) && sent.length === 0, 'asking for the full read anyway is refused, and nothing leaves');
r = await step({ scope: 'trial', picks: scenes.slice(0, 6).map((s) => ({ type: 'treatment', id: s.id })) });
ok(r.status === 400 && sent.length === 0, 'a trial of six is refused: it is for one to five');

console.log('B. the trial, the go-ahead, the full read');
const picks = [2, 9, 17, 25, 33].map((i) => ({ type: 'treatment', id: scenes[i].id }));
let log = await drive({ scope: 'trial', picks });
ok(sent.length === 5 && log.filter((x) => x.body.scene).length === 5 && log.at(-1).body.done, 'five picked scenes: five requests, one each', `${sent.length}`);
ok(picks.every((p) => log.some((x) => x.body.scene?.id === p.id)), 'and they are the five that were picked');
pl = await plan();
ok(pl.counts.read === 5 && /waits for your go-ahead/.test(pl.blocked), 'the full read now waits for the go-ahead');
ok(pl.estimates[0].basis === 'measured', 'the estimate now rests on what those five took');
r = await step({});
ok(r.status === 400 && r.body.needsGoAhead && sent.length === 5, 'without it: refused, nothing leaves');
ok((await step({}, { reading_go: { [P]: { ...GO.reading_go[P], model: 'groq:another' } } })).status === 400, 'a go-ahead for another model does not count');
ok((await step({}, { reading_go: { [P]: { ...GO.reading_go[P], scenes: 3 } } })).status === 400, 'nor one for far fewer scenes than are due');

// D first half: interrupted in the middle, as if the app were closed while an answer was being saved.
const guess = pl.estimates[0];
await drive({}, GO, 12);
const rpc = supabase.rpc; supabase.rpc = async (name, args) => { if (name === 'record_reading') throw new Error('connection lost'); return rpc.call(supabase, name, args); };
let lost = ''; for (let i = 0; i < 5 && !lost; i++) { try { const x = await step({}, GO); clock += x.body.waitMs ?? 0; } catch (e) { lost = e.message; } }
supabase.rpc = rpc; await stamp();
ok(lost === 'connection lost' && await n("select count(*) from public.scene_reads where status = 'reading'") === 1, 'interrupted: one scene was sent and never saved');
const before = sent.length;
await db.exec("reset role; update public.scene_reads set started_at = now() - interval '6 minutes' where status = 'reading';"); await actAs(db, U);
log = await drive({}, GO);
ok(log.at(-1).body.done && (await plan(GO)).counts.read === scenes.length, 'starting again finishes the rest', JSON.stringify(log.at(-1).body));
ok(sent.length === scenes.length + 1, 'every scene was sent once; only the one that was lost, twice', `${sent.length} for ${scenes.length}`);
ok(sent.length - before === scenes.length - 5 - 12, 'nothing already read was sent again');

// pacing, from what was actually sent
const worst = (span, f) => Math.max(...sent.map((s) => sent.filter((x) => x.at > s.at - span && x.at <= s.at).reduce((a, x) => a + f(x), 0)));
const logged = await q('select started_at, input_tokens + output_tokens as t from public.assistant_runs order by started_at');
const worstTokens = Math.max(...logged.map((s) => logged.filter((x) => x.started_at > new Date(s.started_at - 60_000) && x.started_at <= s.started_at).reduce((a, x) => a + x.t, 0)));
ok(worst(60_000, () => 1) <= 10, `never more than 10 requests in any minute (most: ${worst(60_000, () => 1)})`);
ok(worstTokens <= 24_000, `never more than 24,000 tokens in any minute (most: ${worstTokens})`);
ok(await n('select count(*) from public.assistant_runs where rate_limited > 0') === 0, 'and the provider never had to refuse one');

console.log('C. what is kept is in the scene');
const byId = new Map(scenes.map((s) => [s.id, s]));
const items = await q(`select source_id, quote, node_type as kind, status from public.graph_nodes where source_type = 'treatment' and project_id = '${P}' and node_type <> 'event'
  union all select source_id, quote, edge_type, status from public.graph_edges where source_type = 'treatment' and project_id = '${P}'`);
ok(items.length > 200 && items.every((i) => i.quote && findWords(byId.get(i.source_id).content, i.quote)), `all ${items.length} kept items quote their own scene, word for word`);
ok(items.every((i) => i.status === 'candidate'), 'and every one is a candidate: nothing is confirmed by reading');
ok(await n(`select count(*) from public.graph_nodes where label in ('Character-999', 'A wedding is announced.', 'Something.')`) === 0, 'none of the planted faults was kept');
const quality = (await plan(GO)).quality[0];
// One synthetic scene has somebody meeting themselves; that is discarded too, and rightly.
ok(quality.discarded === 3 * scenes.length + (quality.reasons['one person with themselves'] ?? 0) && quality.found === quality.kept + quality.discarded && quality.reasons['name not in the scene'] === scenes.length && quality.reasons['quote not in the scene'] === scenes.length && quality.reasons['quote too short to check'] === scenes.length,
  `the discards are counted, by reason, for the model: ${quality.discarded} of ${quality.found} (${(quality.rate * 100).toFixed(1)}%)`, JSON.stringify(quality));
// Against the generator's own answers: who is in which scene.
const presence = new Map();
for (const e of await q(`select g.label, e.source_id from public.graph_edges e join public.graph_nodes g on g.id = e.from_node_id where e.edge_type = 'PRESENT_AT' and e.project_id = '${P}'`)) {
  if (!presence.has(e.label)) presence.set(e.label, new Set()); presence.get(e.label).add(e.source_id);
}
const wanted = Object.entries(answers.entity_scenes).filter(([t]) => /^(Character|Place|Faction)-/.test(t));
const wrong = wanted.filter(([t, ids]) => ids.length !== (presence.get(t)?.size ?? 0) || ids.some((x) => !presence.get(t).has(x)));
ok(wrong.length === 0 && presence.size === wanted.length, `every character, place and faction is recorded in exactly the scenes the generator put it in (${wanted.length} names)`, JSON.stringify(wrong.slice(0, 3)));
const lessons = await q(`select g.label as who, f.quote, e.source_id from public.graph_edges e join public.graph_nodes g on g.id = e.from_node_id join public.graph_nodes f on f.id = e.to_node_id where e.edge_type = 'KNOWS_ABOUT' and e.project_id = '${P}' and f.properties ->> 'kind' = 'learned'`);
ok(answers.knowledge.every((k) => lessons.some((l) => l.who === k.character && l.source_id === k.scene_id && findWords(k.quote, l.quote))) && lessons.length === new Set(answers.knowledge.map((k) => k.scene_id + k.quote)).size, `and every lesson: who learnt it, and where (${lessons.length})`);

console.log('D. running it again');
const at = sent.length;
r = await step({}, GO);
ok(r.body.done && sent.length === at, 'an unchanged project sends nothing');
const rows = async (p) => [await n(`select count(*) from public.graph_nodes where project_id = '${p}'`), await n(`select count(*) from public.graph_edges where project_id = '${p}'`)];
const target = scenes[9], rowsWere = await rows(P);
await db.query("update public.treatment_versions set content = content || ' Character-001 speaks with Character-002 at Place-001.' where treatment_id = $1", [target.id]);
log = await drive({}, GO);
ok(sent.length === at + 1 && sent.at(-1).user.includes(target.content.slice(30, 120)), 'editing one scene sends that scene, and only it');
ok((await rows(P)).every((x, i) => x >= rowsWere[i] && x <= rowsWere[i] + 5), 'and adds only what the new sentence says', JSON.stringify([rowsWere, await rows(P)]));
ok(await n(`select count(*) from public.graph_nodes where project_id = '${PY}'`) === 0 && (await plan(GO, PY)).counts.read === 0, 'reading one project put nothing in the other');
const doneInP = await rows(P);
await drive({ projectId: PY, scope: 'trial', picks: picks.map((p) => ({ ...p, id: inPY.get(p.id) })) });
await drive({ projectId: PY }, GO);
const edges = async (p, not = '') => (await q(`select a.label as x, b.label as y, e.edge_type, e.quote from public.graph_edges e join public.graph_nodes a on a.id = e.from_node_id join public.graph_nodes b on b.id = e.to_node_id where e.project_id = '${p}' and e.source_id <> '${not}' order by 1, 2, 3, 4`)).map((x) => JSON.stringify(x));
const [ep, ey] = [await edges(P, target.id), await edges(PY, inPY.get(target.id))];
ok(ep.length > 200 && JSON.stringify(ep) === JSON.stringify(ey), `the interrupted read and one straight through give the same record (${ep.length} relations compared)`);
ok(JSON.stringify(await rows(P)) === JSON.stringify(doneInP), 'and reading the second project left the first as it was');

console.log('E. the privacy gate, on everything a request carries');
// "Fixture Person" stands for a real name: anything that is not a placeholder token.
const NAME = 'Fixture Person', LABEL = 'Custom (OpenAI-compatible)';
const mk = async (title, content) => {
  const id = crypto.randomUUID();
  await db.query('insert into public.treatments (id, user_id, project_id, title, position) values ($1, $2, $3, $4, 1)', [id, U, P, title]);
  await db.query("insert into public.treatment_versions (treatment_id, user_id, project_id, content, status) values ($1, $2, $3, $4, 'live')", [id, U, P, content]);
  return [{ type: 'treatment', id }];
};
const synTitle = `${SYNTHETIC_MARKER} A scene · Event-001`, syn = `${SYNTHETIC_MARKER} Character-017 waits by Place-004 while the light changes slowly.`;
const tryIt = async (picks_, over) => { const was = sent.length; clock += 120_000; const x = await step({ scope: 'trial', picks: picks_ }, over); return { r: x, out: sent.length - was }; };
const realName = async (sql) => { await db.query(sql); };
const plainText = 'An ordinary passage, not from any saga, where somebody waits by a door.';
let g = await tryIt(await mk('An ordinary title', plainText), {});
ok(g.out === 0 && g.r.status === 400 && g.r.body.stop && /not sent to/.test(g.r.body.error), 'manuscript text, no terms recorded: refused, nothing leaves');
const free = { provider_terms: { custom: { tier: 'free', training: 'allowed' } } };
g = await tryIt(await mk('An ordinary title', plainText), free);
ok(g.out === 0 && /allow training/.test(g.r.body.error), 'a free tier that may train: refused, with the reason');
ok(await n("select count(*) from public.scene_reads where error like '%not sent%'") === 0 && (await plan()).scenes.filter((s) => s.title === 'An ordinary title').every((s) => s.state === 'unread'), 'and the scene stays unread, not failed');
const withOverride = { ...free, manuscript_override: { custom: { at: '2026-12-19', risk: overrideRisk(LABEL) } } };
const ordinary = await mk('An ordinary title', plainText);
g = await tryIt(ordinary, withOverride);
ok(g.out === 1 && g.r.status === 200, 'the same with the named override: sent');
g = await tryIt(await mk('An ordinary title', plainText), { provider_terms: { custom: { tier: 'paid', training: 'not_allowed' } } });
ok(g.out === 1, 'or with terms that say it does not train: sent');
g = await tryIt(await mk('An ordinary title', syn), {});
ok(g.out === 0 && g.r.status === 400, 'synthetic text under an ordinary title: refused');
g = await tryIt(await mk(synTitle, syn), {});
ok(g.out === 1 && g.r.status === 200, 'synthetic text, title and names: allowed');
await realName(`insert into public.storyboard_cast (user_id, project_id, name) values ('${U}', '${P}', '${NAME}')`);
g = await tryIt(await mk(synTitle, syn), {});
ok(g.out === 0 && g.r.status === 400, 'a real-looking name on the Characters list goes with every scene, so synthetic text alone is refused');
g = await tryIt(await mk('An ordinary title', plainText), withOverride);
ok(g.out === 1 && sent.at(-1).body.includes(NAME), 'where terms or an override allow it, the list goes with the scene');
await db.exec(`update public.storyboard_cast set set_aside_at = now() where name = '${NAME}'`);
g = await tryIt(await mk(synTitle, syn), {});
ok(g.out === 1 && !sent.at(-1).body.includes(NAME), 'a character set aside is not sent');
await db.exec(`update public.graph_nodes set properties = jsonb_build_object('aliases', jsonb_build_array('${NAME}')), source = 'manual_override' where label = 'Character-017' and project_id = '${P}'`);
g = await tryIt(await mk(synTitle, syn), {});
ok(g.out === 0 && g.r.status === 400, 'a real-looking alias on a placeholder character: refused');
await db.exec(`update public.graph_nodes set properties = '{"aliases": ["Character-018"]}' where label = 'Character-017' and project_id = '${P}'`);
g = await tryIt(await mk(synTitle, syn), {});
ok(g.out === 1 && sent.at(-1).body.includes('also: Character-018'), 'placeholder names and aliases: allowed');
ok(sent.every((s) => !s.body.includes('placeholder-key-not-real')), 'the key was in no request body');

console.log('F. when the provider misbehaves');
const PAID = { provider_terms: { custom: { tier: 'paid', training: 'not_allowed' } } };
const stateOf = async (p) => (await q(`select status, attempts, error from public.scene_reads where source_id = '${p[0].id}'`))[0];
const one = async (content = syn) => await mk(synTitle, content);
mode = 'limited'; let p1 = await one(); g = await tryIt(p1, PAID);
ok(g.r.body.slowed && g.r.body.waitMs === 60_000 && (await stateOf(p1)).status === 'waiting', 'refused for going too fast: the scene stays due, and the run waits a minute');
mode = 'badkey'; p1 = await one(); g = await tryIt(p1, PAID);
ok(g.r.status === 502 && g.r.body.stop && g.out === 1 && !JSON.stringify(g.r.body).includes('placeholder-key'), 'a key the provider rejects stops the run at once, and is not repeated back');
mode = 'down'; p1 = await one(); const tries = []; for (let i = 0; i < 3; i++) tries.push((await tryIt(p1, PAID)).r.body);
ok(tries[0].trouble && tries[1].trouble && tries[2].failed && (await stateOf(p1)).status === 'failed', 'a provider that is down is tried three times, then the scene is set down with the reason');
mode = 'prose'; p1 = await one(); g = await tryIt(p1, PAID);
ok(/shape/.test(g.r.body.failed) && g.out === 2 && (await stateOf(p1)).status === 'failed', 'an answer in prose: asked once more, then marked failed, and nothing is kept');
ok(await n(`select count(*) from public.graph_nodes where source_id = '${p1[0].id}'`) === 0, 'nothing was written for it');
const was = sent.length; clock += 120_000;
for (const x of await drive({ scope: 'trial', picks: p1 }, PAID)) g = { r: x };
ok(g.r.body.done && sent.length - was === 4 && (await stateOf(p1)).attempts === 3, 'left running, it is tried three times in all and then given up on: no loop that spends for ever', `${sent.length - was}`);
mode = 'good'; clock += 120_000; g = { r: await step({ scope: 'trial', picks: p1, retry: true }, PAID) };
ok(g.r.body.kept >= 2 && (await stateOf(p1)).status === 'read', 'the writer pressing try again reads it');
p1 = await one(); const twice = await Promise.all([1, 2].map(() => supabase.rpc('claim_reading', { p_project_id: P, p_branch_id: null, p_source_type: 'treatment', p_source_id: p1[0].id, p_hash: 'h', p_model: KEY })));
ok(twice.filter((x) => x.data === true).length === 1, 'two devices reaching for one scene: one gets it');

console.log('G. pacing and estimates');
const T0 = 1_000_000_000, call = (ago, tokens = 1000) => ({ at: T0 - ago, requests: 1, tokens });
ok(pace({ rpm: 2, tpm: 10_000 }, [], 5000, T0).go === true, 'nothing sent yet: go');
ok(pace({ rpm: 2 }, [call(50_000), call(10_000)], 10, T0).waitMs === 10_000, 'two requests this minute against a limit of two: wait until the older is a minute old');
ok(pace({ tpm: 8000 }, [call(50_000, 3000), call(20_000, 3000)], 4000, T0).waitMs === 10_000, 'tokens the same way: wait only as long as it takes to make room');
ok(pace({ tpm: 8000 }, [call(50_000, 3000), call(20_000, 3000)], 7900, T0).waitMs === 40_000, 'and longer when one call leaving is not enough');
const dayStop = pace({ rpd: 2 }, [call(3_600_000), call(1000)], 10, T0);
ok(dayStop.why === 'day' && dayStop.waitMs === 86_400_000 - 3_600_000, 'a daily limit says when it lifts');
ok(pace({ tpm: 8000 }, [], 9000, T0).tooBig === true, 'a scene over the limit on its own is said to be too big, not waited for');
p1 = await one(`${SYNTHETIC_MARKER} ${'Character-017 waits by Place-004 until morning. '.repeat(120)}`);
g = await tryIt(p1, { ...PAID, reading_limits: { [KEY]: { tpm: 3000 } } });
ok(g.out === 0 && /limit of 3,000 at once/.test(g.r.body.failed), 'and is set down with that reason, unsent', JSON.stringify(g.r.body));
const e1 = estimate([4000, 4000], 4000, 'custom', { rpd: 1, tpm: 1000 }, { in: 1, out: 2 });
ok(e1.input === 4000 && e1.output === 1600 && e1.days === 2 && e1.minutes === 5.6 && Math.abs(e1.usd - 0.0072) < 1e-9, 'two scenes of 4,000 characters, worked by hand: 4,000 in, 1,600 out, 2 days, 5.6 minutes, $0.0072');
const e2 = estimate([4000, 4000], 4000, 'custom', {}, null, { scenes: 5, chars: 20_000, input: 20_000, output: 1500 });
ok(e2.basis === 'measured' && e2.input === 8000 && e2.output === 600 && e2.usd === null && e2.days === null, 'after five scenes the measured figures replace the assumptions; no price is no figure, never zero');
ok(limitsFor('groq', { tpm: 99 }).yours && limitsFor('groq', {}).limits.tpm === 8000 && priceFor('groq', 'x').price === null && priceFor('anthropic', 'claude-haiku-5-5').price.out === 0.5, 'the writer\'s limits win; only a recorded price is used');
const took = (await q(`select sum(input_tokens)::int i, sum(output_tokens)::int o from public.scene_reads where project_id = '${P}' and source_id = any ($1)`, [scenes.map((s) => s.id)]))[0];
ok(Math.abs(guess.input / ((took.i) * ((scenes.length - 5) / (scenes.length + 1))) - 1) < 0.25, `the estimate after the trial was within a quarter of what the rest took (${guess.input} guessed)`);

console.log('H. a long chapter');
const para = (i) => `Character-0${10 + (i % 40)} walks to Place-0${10 + (i % 40)}. ${'The light changes slowly. Nothing else is said for a while. '.repeat(6)}`;
const long = `${SYNTHETIC_MARKER} ${Array.from({ length: 70 }, (_, i) => para(i)).join('\n\n')}`;
const parts = partsOf(long);
ok(parts.length === 3 && parts.every((x) => x.length <= 12_000) && parts.join('').replace(/\s+/g, '') === long.replace(/\s+/g, ''), `cut into ${parts.length} parts between paragraphs, losing nothing`);
ok(partsOf('x'.repeat(30_000)).every((x) => x.length <= 12_000) && partsOf('short').length === 1, 'one unbroken line is cut too; a short scene is not');
await db.exec(`reset role; update public.graph_nodes set properties = '{}' where label = 'Character-017'; insert into public.chapters (id, user_id, project_id, book, act, "order", title, content, story_time) values ('cccccccc-0000-0000-0000-000000000001', '${U}', '${P}', 0, 1, 1, '${synTitle}', $c$${long}$c$, 12);`); await actAs(db, U);
g = await tryIt([{ type: 'chapter', id: 'cccccccc-0000-0000-0000-000000000001' }], PAID);
ok(g.out === 3 && g.r.body.kept === 80, 'three requests, one record: forty characters and forty places', JSON.stringify(g.r.body));
ok(await n("select count(*) from public.graph_edges where source_id = 'cccccccc-0000-0000-0000-000000000001' and story_time = 12") === 80, 'with the chapter\'s story time on each');
const braid = (await q(`select public.character_graph('${P}') g`))[0].g;
ok(braid.events.length === 1 && braid.events[0].participants === 40, 'and a chapter\'s people do join the braid: forty of them, the places not counted as people');

console.log('I. the rules, one at a time');
const roster = [{ node_id: 'n1', cast_id: 'c1', kind: 'character', name: 'Character-001', aliases: ['the Lamplighter'] }];
const T = 'The Lamplighter waits at Place-001. Character-002 strikes the Lamplighter’s hand.';
const base = { characters: [], places: [], factions: [], interactions: [], facts: [] };
let rec = buildRecord(T, { ...base, characters: [{ name: 'the Lamplighter', known_as: 'Character-001', quote: 'the lamplighter waits at place-001', confidence: 2 }, { name: 'Character-002', known_as: '', quote: "strikes the lamplighter's hand", confidence: 0.5 }],
  interactions: [{ from: 'Character-002', to: 'the Lamplighter', what: 'A blow.', type: 'confrontation', valence: 'negative', quote: 'Character-002 strikes the Lamplighter’s hand', confidence: 0.9 }] }, roster);
ok(rec.kept === 3 && rec.entities[0].cast_id === 'c1' && rec.entities[0].name === 'Character-001' && rec.interactions[0].to === 'Character-001', 'a nickname resolves to the writer\'s own character, in the list and in relations');
ok(rec.entities[0].quote === 'The Lamplighter waits at Place-001' && rec.entities[0].confidence === 1, 'the quote is stored as the scene has it');
rec = buildRecord(T, { ...base, characters: [{ name: 'Character-002', known_as: '', quote: 'Character-002 hits the Lamplighter', confidence: 1 }], interactions: [{ from: 'Character-002', to: 'Character-001', what: '', type: 'other', valence: 'negative', quote: 'Character-002 strikes the Lamplighter’s hand', confidence: 1 }] }, roster);
ok(rec.kept === 0 && rec.reasons['quote not in the scene'] === 1 && rec.reasons['names somebody not kept'] === 1, 'one changed word loses the item, and the relation that leant on it');
const same = { kind: 'happens', what: 'A blow.', learned_by: [], certainty: 'confirmed', quote: 'strikes the Lamplighter’s hand', confidence: 1 };
const k1 = buildRecord(T, { ...base, facts: [same] }, roster).facts[0].fact_key, k2 = buildRecord(T, { ...base, facts: [{ ...same, what: 'Somebody is struck.', quote: "STRIKES the lamplighter's hand" }] }, roster).facts[0].fact_key;
ok(k1 === k2, 'the same line worded differently is the same fact');
ok(new Set(buildRecord(T, { ...base, facts: [same, { ...same, what: 'And a hand is hurt.' }] }, roster).facts.map((f) => f.fact_key)).size === 2, 'two facts on one line are two');
ok(quoteProblem(T, '') === 'no quote' && quoteProblem(T, 'waits at') === 'quote too short to check', 'no quote, or two words, is not evidence');

done();
