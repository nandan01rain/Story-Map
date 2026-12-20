// Impact build R5, step 2: the arc pass end to end, on a STAND-IN provider and synthetic text. The real function code
// (arcs.ts, engineFor, the privacy gate, callModel) runs against the real migrations in an in-memory Postgres; only
// fetch is replaced, so no model is ever called and nothing leaves this machine. What it shows is the machinery: what is
// sent, kept, thrown away and paid for. It says nothing of how well a real model sees an arc.
// Run: cd supabase/tests && node --experimental-transform-types --no-warnings r5_pass.mjs
import { makeSaga } from '../../scripts/make-synthetic-saga.mjs';
import { buildArcs, pack, PIECE_CHARS } from '../functions/assistant/arc-pass.ts';
import { arcsNext, arcsPlan } from '../functions/assistant/arcs.ts';
import { callModel } from '../functions/assistant/call-model.ts';
import { setKey } from '../functions/assistant/keys.ts';
import { overrideRisk } from '../functions/assistant/privacy.ts';
import { actAs, fakeSupabase, grantAll, P, PY, tally, U } from './r3_db.mjs';
import { arcsDb } from './r5_db.mjs';
import { INVENTED, proposeLikeAModel } from './r5_standin.mjs';
import { loadSaga } from './synthetic_record.mjs';

const { ok, done } = tally();
const J = JSON.stringify;
const db = await arcsDb();
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
await grantAll(db);
await db.exec('create policy test_clock on public.assistant_runs for update to authenticated using (true)'); // see stamp()
await actAs(db, U);
const { saga, answers } = makeSaga({ words: 13_000, seed: 'r5-pass', books: 2 });
await loadSaga(db, saga, { project: P, user: U, as: 'treatment' });
await loadSaga(db, saga, { project: PY, user: U, as: 'treatment', fresh: true });
// One scene nobody has confirmed anything in, one set aside.
const [quiet, gone] = [saga.scenes[4], saga.scenes[9]];
await db.query("update graph_edges set status = 'candidate' where project_id = $1 and source_id = $2", [P, quiet.id]);
await db.query("update graph_nodes set status = 'candidate' where project_id = $1 and source_id = $2 and node_type = 'fact'", [P, quiet.id]);
await db.query("update treatment_versions set status = 'set_aside' where treatment_id = $1", [gone.id]).catch(async () => { await db.query("update treatment_versions set status = 'retired' where treatment_id = $1", [gone.id]); });

// ---------------------------------------------------------------- the stand-in provider
let mode = 'good', clock = Date.now();
const sent = [];
const reply = (status, body, headers = {}) => new Response(typeof body === 'string' ? body : J(body), { status, headers });
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  sent.push({ at: clock, raw: init.body, user: body.messages.at(-1).content, all: body.messages.map((x) => x.content).join('\n'), max: body.max_tokens });
  if (mode === 'limited') return reply(429, 'slow down', { 'retry-after': '0' });
  if (mode === 'badkey') return reply(401, 'no such key placeholder-key-not-real');
  if (mode === 'down') return reply(503, 'try later');
  const answer = (content) => reply(200, { choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: Math.ceil(init.body.length / 4), completion_tokens: Math.ceil(content.length / 4) } });
  if (mode === 'prose') return answer('What a wonderful theme!');
  return answer(J(proposeLikeAModel(body.messages.map((x) => x.content).join('\n\n'))));
};
const memo = new Map();
const store = { async put(u, s, x) { memo.set(`${u}:${s}`, x); }, async get(u, s) { return memo.get(`${u}:${s}`) ?? null; } };
const SECRET = 'r5-test-secret-not-a-real-one-0123456789';
await setKey(store, SECRET, U, 'custom', 'placeholder-key-not-real', false);
const M = 'stand-in-model', KEY = `custom:${M}`;
const PAID = { provider_terms: { custom: { tier: 'paid', training: 'not_allowed', confirmed: '2026-12-20' } } };
const config = {
  jobs: { questions: { provider: 'custom', baseUrl: 'https://stand-in.invalid/v1', model: M } }, providers_confirmed: { custom: '2026-12-20' },
  capabilities: { [KEY]: { ok: true, tools: false, structured: 'json_object', extras: false }, 'anthropic:claude-opus-5-5': { ok: true, structured: 'json_schema' } },
  reading_limits: { [KEY]: { rpm: 100 } }, ...PAID,
};
const supabase = fakeSupabase(db);
const ctx = (over = {}) => ({ supabase, userId: U, meta: { assistant_config: { ...config, ...over } }, store, secret: SECRET });
const deps = { call: callModel, now: () => clock, sleep: async (ms) => { clock += ms; } };
const plan = async (over = {}, project = P) => (await arcsPlan({ projectId: project }, ctx(over))).body;
const go = (part, scenes, project = P, model = KEY) => ({ arcs_go: { [project]: { model, part, scenes, at: 'x' } } });
// The run log is stamped by the database's clock, and this test keeps its own.
const stamped = new Set();
async function stamp() {
  for (const { id } of await q('select id from assistant_runs')) if (!stamped.has(id)) { stamped.add(id); await db.query('update assistant_runs set started_at = $2 where id = $1', [id, new Date(clock).toISOString()]); }
}
async function run(part, over, body = {}, project = P) {
  const out = [];
  for (let i = 0; i < 60; i++) {
    const r = await arcsNext({ projectId: project, part, ...body }, ctx(over), deps);
    out.push(r); body = {}; await stamp();
    if (r.status !== 200 || r.body.done) return out;
    clock += (r.body.waitMs ?? 0) + 1000;
  }
  return out;
}
const total = (rs, k) => rs.reduce((n, r) => n + (r.body[k] ?? 0), 0);

// ---------------------------------------------------------------- A. before anything is sent
console.log('A. the plan, and nothing sent without a go-ahead');
const p0 = await plan();
const inBook = (b) => saga.scenes.filter((s) => s.book === b && s.id !== gone.id);
const B1 = p0.parts.find((x) => x.part === 'B1'), B2 = p0.parts.find((x) => x.part === 'B2');
ok(p0.model === KEY && p0.parts.length === 2 && B1.scenes === inBook(1).length && B2.scenes === inBook(2).length, 'the plan goes part by part, and leaves out the scene that is set aside', J(p0.parts));
ok(B1.notReady === 1 && B1.due === inBook(1).length - 1 && B2.notReady === 0, 'a scene with nothing confirmed in it is not offered, and is counted');
const est = p0.estimates.find((e) => e.current).parts.find((x) => x.part === 'B1'), opus = p0.estimates.find((e) => e.key === 'anthropic:claude-opus-5-5');
ok(est.pieces >= 1 && est.input > 0 && est.output > 0 && est.basis === 'assumed' && est.usd === null && opus.parts.every((x) => x.usd > 0), `each tested model has an estimate before anything is sent (Book 1: ${est.scenes} scenes in ${est.pieces} request(s), about ${est.input} tokens)`);
ok(sent.length === 0, 'and asking for the plan sends nothing');
const noGo = await arcsNext({ projectId: P, part: 'B1' }, ctx(), deps);
ok(noGo.status === 400 && noGo.body.needsGoAhead && sent.length === 0, 'without a go-ahead nothing goes');
for (const [why, over] of [['for the other part', go('B2', 999)], ['for another model', go('B1', 999, P, 'anthropic:claude-opus-5-5')], ['for another project', go('B1', 999, PY)], ['for fewer scenes than are due', go('B1', B1.due - 1)]]) {
  const r = await arcsNext({ projectId: P, part: 'B1' }, ctx(over), deps);
  ok(r.status === 400 && r.body.needsGoAhead && sent.length === 0, `a go-ahead ${why} does not count`);
}

// ---------------------------------------------------------------- B. the privacy gate
console.log('B. the privacy gate');
for (const [why, terms] of [['no terms recorded', { provider_terms: {} }], ['terms that allow training', { provider_terms: { custom: { tier: 'free', training: 'allowed' } } }], ['training not known', { provider_terms: { custom: { tier: 'paid', training: 'unknown' } } }]]) {
  const r = await arcsNext({ projectId: P, part: 'B1' }, ctx({ ...go('B1', 999), ...terms }), deps);
  ok(r.status === 400 && /manuscript is not sent/.test(r.body.error) && r.body.stop && sent.length === 0, `${why}: refused, nothing sent, no pass left open`);
}
ok((await one("select count(*)::int n from arc_passes")).n === 0, 'and nothing is marked as asked about');
const label = 'Custom (OpenAI-compatible)';

// ---------------------------------------------------------------- C. one part, then the next
console.log('C. what comes back, held to the scenes');
const first = await run('B1', go('B1', 999));
ok(first.at(-1).body.done && first.at(-1).body.notReady === 1, 'Book 1 runs to its end, and says one scene was not ready');
const bodies = sent.map((s) => s.all).join('\n');
ok(inBook(1).filter((s) => s.id !== quiet.id).every((s) => bodies.includes(s.content.slice(0, 120))) && !bodies.includes(quiet.content) && !bodies.includes(gone.content) && !inBook(2).some((s) => bodies.includes(s.content)), 'sent: every ready scene of that part once, and no other scene');
ok(sent.every((s) => s.user.length < PIECE_CHARS * 1.5 && s.max <= 6000), 'in pieces of bounded size');
ok(/The author has confirmed:/.test(sent[0].user) && /In it: /.test(sent[0].user), 'with what the writer confirmed in each scene beside its text');
const asked = first.filter((r) => r.body.scene).length;
ok(total(first, 'discarded') === asked * 4 && J(first.find((r) => r.body.reasons).body.reasons) === J({ 'quote not in the scene': 1, 'a scene it was not given': 1, 'an arc it was not told of': 1, 'an arc with no name': 1 }), `four faults were planted in each of ${asked} answers: all thrown away, and counted by reason`, J(first.map((r) => r.body.reasons)));
const stored = await q('select b.quote, b.source_id, b.confirmed from arc_beats b where b.project_id = $1', [P]);
const textOf = new Map(saga.scenes.map((s) => [s.id, s.content]));
ok(stored.length > 0 && stored.every((b) => textOf.get(b.source_id).includes(b.quote) && !b.confirmed) && !stored.some((b) => b.quote.includes(INVENTED)), `every one of the ${stored.length} lines kept is in its scene, word for word, and none is confirmed`);
const before2 = sent.length;
const second = await run('B2', go('B2', 999));
ok(second.at(-1).body.done && sent.slice(before2).every((s) => /Known arcs:\nA1: /.test(s.all)), 'Book 2 is asked with the arcs found in Book 1 beside it');
// Against what the generator planted. Lines in the two scenes left out cannot come back.
const want = answers.arcs.map((a) => ({ title: a.title, kind: a.kind, beats: a.beats.filter((b) => b.scene_id !== quiet.id && b.scene_id !== gone.id) })).filter((a) => a.beats.length);
const list = await q('select * from arcs_list($1, null)', [P]);
const linesOf = async (id) => (await q('select role, quote, source_id from arc_timeline($1, null, $2)', [P, id])).map((b) => `${b.source_id}|${b.role}|${b.quote}`).sort().join('\n');
let whole = 0; // a quote ends at its last word, without the full stop
for (const a of want) { const l = list.find((x) => x.title === a.title && x.kind === a.kind); if (l && (await linesOf(l.id)) === [...new Set(a.beats.map((b) => `${b.scene_id}|${b.role}|${b.quote.replace(/\.$/, '')}`))].sort().join('\n')) whole++; }
ok(whole === want.length && list.length === want.length, `all ${want.length} planted arcs are proposed, each once, with exactly its planted lines, including those that run from one book into the next`, `${whole} whole, ${list.length} on the list`);
const across = want.filter((a) => new Set(a.beats.map((b) => saga.scenes.find((s) => s.id === b.scene_id).book)).size === 2).length;
ok(across > 0, `${across} of them run across the two books`);
const p1 = await plan();
ok(p1.parts.every((x) => x.due === 0) && p1.quality[0].found === total([...first, ...second], 'found') && p1.quality[0].discarded === (sent.length) * 4, 'the plan then says nothing is due, and how much was thrown away');
const n1 = sent.length;
await run('B1', go('B1', 999));
ok(sent.length === n1, 'asking again sends nothing and costs nothing');

// ---------------------------------------------------------------- D. afterwards
console.log('D. an edit, a refusal, and the other project');
const target = list.find((x) => x.kind === 'symbol'), refuse = list.find((x) => x.kind === 'character_arc');
await one('select decide_arcs($1, null, $2::jsonb)', [P, J([{ table: 'arc', id: refuse.id, decision: 'retire' }, { table: 'arc', id: target.id, decision: 'confirm' }])]);
const edited = inBook(1).find((s) => want.some((a) => a.title === refuse.title && a.beats.some((b) => b.scene_id === s.id))) ?? inBook(2).find((s) => want.some((a) => a.title === refuse.title && a.beats.some((b) => b.scene_id === s.id)));
await db.query("update treatment_versions set content = content || ' The gate is shut.' where treatment_id = $1", [edited.id]);
const part = `B${edited.book}`, n2 = sent.length;
const p2 = (await plan()).parts.find((x) => x.part === part);
ok(p2.due === 1 && p2.changed === 1, 'an edited scene, alone, is due again');
const third = await run(part, go(part, 1));
ok(sent.length === n2 + 1 && sent.at(-1).user.split('\n\n---\n\n').length === 1 && /^1 scenes, in order/.test(sent.at(-1).user), 'and it goes alone');
ok(/Set aside by the author:/.test(sent.at(-1).all) && third[0].body.setAsideBefore === 1 && (await q('select * from arcs_list($1, null)', [P])).find((x) => x.id === refuse.id).retired_at, 'the model is told what was refused; proposed all the same, it stays refused');
ok((await q('select * from arcs_list($1, null)', [PY])).length === 0 && (await plan({}, PY)).parts.every((x) => x.read === 0), 'the other project has no arcs from this, and nothing in it counts as asked about');

// ---------------------------------------------------------------- E. when the provider misbehaves
console.log('E. trouble');
const Y = (extra = {}) => ({ ...go('B1', 999, PY), ...extra });
mode = 'limited';
let r = await arcsNext({ projectId: PY, part: 'B1' }, ctx(Y()), deps);
ok(r.status === 200 && r.body.slowed && r.body.waitMs === 60_000 && (await plan(Y(), PY)).parts[0].due > 0, 'told to slow down: it waits, and the scenes stay due');
clock += 61_000; mode = 'badkey';
r = await arcsNext({ projectId: PY, part: 'B1' }, ctx(Y()), deps);
ok(r.status === 502 && r.body.stop && !/placeholder-key/.test(r.body.error), 'a refused key stops the run, and the key is not in the message');
clock += 61_000; mode = 'prose';
const n3 = sent.length;
const bent = await run('B1', Y(), {}, PY);
const sizes = sent.slice(n3).map((s) => s.user.length);
ok(bent.at(-1).body.done && bent.some((x) => x.body.failed) && sizes.at(-1) < sizes[0], 'an answer that is never in shape: fewer scenes each time, then given up on, and the loop ends');
const failed = (await plan(Y(), PY)).parts.find((x) => x.part === 'B1');
ok(failed.failed > 0 && failed.due === 0, 'those scenes are counted as failed, not as read', J(failed));
mode = 'good';
const retry = await run('B1', Y(), { retry: true }, PY);
ok(retry.at(-1).body.done && (await plan(Y(), PY)).parts.find((y) => y.part === 'B1').read === failed.failed, 'and "try again" asks about them once more, all of them', J(retry.map((y) => y.body)));
clock += 61_000; await stamp();
const tiny = await arcsNext({ projectId: PY, part: 'B2' }, ctx({ ...go('B2', 999, PY), reading_limits: { [KEY]: { tpm: 7_000 } } }), deps);
ok(tiny.status === 400 && /limit/.test(tiny.body.error), 'a model whose limit leaves no room is refused in words, before anything is sent', J(tiny));
const n4 = sent.length;
const small = await run('B2', { ...go('B2', 999, PY), reading_limits: { [KEY]: { tpm: 13_000 } } }, {}, PY);
const windows = sent.slice(n4);
ok(small.at(-1).body.done && windows.length > 1 && windows.every((s, i) => i === 0 || s.at - windows[i - 1].at >= 59_000), `a small limit makes it smaller pieces (${windows.length}), a minute apart`, J(small.map((y) => y.body)));
const busy = (await one("select claim_arc_pass($1, null, 'B1', 'x', '[]'::jsonb, 1) as id", [P])).id;
await db.query("update treatment_versions set content = content || ' Again.' where treatment_id = $1", [edited.id]);
r = await arcsNext({ projectId: P, part }, ctx(go(part, 9)), deps);
ok(busy && r.body.busy === 1 && r.body.waitMs > 0, 'while another device is at it, this one waits');

// ---------------------------------------------------------------- F. the parts that are only arithmetic
console.log('F. the checks by themselves');
const card = (id, text) => ({ type: 'chapter', id, title: id, text, hash: 'h', here: [], characters: [{ id: 'n1', name: 'Character-001' }], happens: [] });
const cards = [card('s1', 'Character-001 hides Object-001 beneath Place-001. “The lamp — needs oil.”'), card('s2', 'Character-001 recovers Object-001.')];
const beat = (scene, quote, role = 'setup') => ({ scene, role, quote, note: '' });
const arc = (beats, over = {}) => ({ known: '', kind: 'thread', title: 'Object-001', owner: 'character-001', beats, ...over });
const b = (arcs, known = new Map()) => buildArcs({ arcs }, cards, known);
let x = b([arc([beat('S1', 'the lamp needs oil')])]);
ok(x.kept === 1 && x.arcs[0].beats[0].quote === 'The lamp — needs oil' && x.arcs[0].owner_id === 'n1', 'a quote is kept as the scene has it, and an owner by the name in the record');
x = b([arc([beat('S2', 'Character-001 hides Object-001')])]);
ok(x.kept === 0 && x.reasons['quote not in the scene'] === 1 && x.arcs.length === 0, 'true of another scene is not true of this one; an arc with no line left is no arc');
x = b([arc([beat('S1', 'hides Object-001 beneath Place-001'), beat('S1', 'Hides Object-001, beneath Place-001')]), arc([beat('S1', 'The lamp', 'payoff'), beat('S2', 'Character-001 recovers Object-001', 'payoff')], { title: ' object-001 ' })]);
ok(x.arcs.length === 1 && x.arcs[0].beats.length === 2 && x.found === 3 && x.reasons['quote too short to check'] === 1, 'one arc reported twice is one, the same line twice is one, and two words prove nothing', J(x));
x = b([arc([beat('S1', 'hides Object-001 beneath')], { known: 'a2', title: 'Something new', owner: 'Nobody' })], new Map([['A2', { id: 'k2', kind: 'symbol', title: 'Known', owner: null, setAside: false }]]));
ok(x.arcs[0].arc_id === 'k2' && x.arcs[0].title === 'Known' && x.arcs[0].owner_id === null, 'a known arc keeps its own name, kind and owner, whatever the model called it');
ok(pack([{ chars: 100 }, { chars: 50_000 }, { chars: 100 }, { chars: 100 }]).map((y) => y.length).join() === '1,1,2', 'a scene longer than a piece goes alone, and the order is kept');

// ---------------------------------------------------------------- G. more than a thousand scenes
console.log('G. past the thousand the API stops at');
await db.exec('reset role');
const PB = '77777777-7777-7777-7777-777777777777';
await db.query("insert into projects values ($1, $2, 'Big')", [PB, U]);
await actAs(db, U);
await db.query(`insert into treatments (id, user_id, project_id, title, position) select gen_random_uuid(), $1, $2, case when n <= 900 then 'B1 · ' else 'B2 · ' end || n, n from generate_series(1, 1250) n`, [U, PB]);
await db.query(`insert into treatment_versions (treatment_id, user_id, project_id, content, status) select id, $1, $2, 'Scene text ' || title, 'live' from treatments where project_id = $2`, [U, PB]);
await db.query(`insert into graph_nodes (user_id, project_id, node_type, label, source, status, source_type, source_id, properties) select $1, $2, 'fact', 'x', 'manual', 'confirmed', 'treatment', id, jsonb_build_object('fact_key', id::text, 'description', 'x') from treatments where project_id = $2`, [U, PB]);
const bigPlan = await plan({}, PB);
ok(bigPlan.parts.map((y) => `${y.part}:${y.scenes}:${y.due}`).join() === 'B1:900:900,B2:350:350', 'all 1,250 scenes are in the plan, the last 250 among them', J(bigPlan.parts));
const cut = { rpc: async (f, a) => { const g = await supabase.rpc(f, a); return f === 'arc_sources' && a.p_offset > 0 ? { data: [], error: null } : g; } };
const half = await arcsPlan({ projectId: PB }, { ...ctx(), supabase: cut });
ok(half.status === 502 && /Only 1000 of 1250/.test(half.body.error), 'planted failure: if the rest does not come it is an error, never a short plan');
ok(overrideRisk(label).length > 0, 'the gate\'s override words are unchanged');
done();
