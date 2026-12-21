// Impact build R6: the change check end to end, on a STAND-IN model and synthetic text. The real function code (impact.ts,
// change-check.ts, engineFor, the privacy gate, callModel) runs against the real migrations in an in-memory Postgres;
// only fetch is replaced, so no model is ever called and nothing leaves this machine. Net 1 is proved for what it is.
// For net 3 it shows the machinery (what is asked, held to the text, refused), never how well a real model reads.
// Run: cd supabase/tests && node --experimental-transform-types --no-warnings r6_check.mjs
import { makeSaga } from '../../scripts/make-synthetic-saga.mjs';
import { runCases } from '../../impact-tests/run.mjs';
import { liveChecker } from '../../impact-tests/live.mjs';
import { buildHits, scenesSharing, wordingProblem } from '../functions/assistant/change-check.ts';
import { impactNext, impactPlan, impactStart } from '../functions/assistant/impact.ts';
import { callModel } from '../functions/assistant/call-model.ts';
import { setKey } from '../functions/assistant/keys.ts';
import { actAs, fakeSupabase, P, PY, tally, U } from './r3_db.mjs';
import { asBranch, all, one, readyDb, storyIn } from './r6_db.mjs';
import { checkLikeAModel, INVENTED } from './r6_standin.mjs';

const { ok, done } = tally();
const J = JSON.stringify, NAME = 'Character-017';
const sorted = (x) => [...new Set(x)].sort().join();

// ---------------------------------------------------------------- the stand-in providers
let mode = 'good', clock = Date.now();
const sent = [], embedded = [];
const reply = (status, body, headers = {}) => new Response(typeof body === 'string' ? body : J(body), { status, headers });
/** Words to a direction: texts that share words point the same way. No meaning in it, which is all a stand-in may claim. */
const vector = (text) => {
  const v = new Array(1024).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]+(?:-\d+)?/g) ?? []) { let h = 7; for (const c of w) h = (h * 31 + c.charCodeAt(0)) % 1021; v[h] += /-\d/.test(w) ? 4 : 0.3; }
  const n = Math.hypot(...v) || 1; return v.map((x) => x / n);
};
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  if (String(url).includes('voyageai')) {
    if (mode === 'novoyage') return reply(500, 'down, key placeholder-voyage-not-real');
    embedded.push(...body.input); return reply(200, { data: body.input.map((t) => ({ embedding: vector(t) })) });
  }
  sent.push({ raw: init.body, system: body.messages[0].content, user: body.messages.at(-1).content });
  if (mode === 'slow') await new Promise((r) => setTimeout(r, 400));
  if (mode === 'limited') return reply(429, 'slow down', { 'retry-after': '0' });
  if (mode === 'badkey') return reply(401, 'no such key placeholder-key-not-real');
  if (mode === 'down') return reply(503, 'try later');
  const answer = (content) => reply(200, { choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: Math.ceil(init.body.length / 4), completion_tokens: Math.ceil(content.length / 4) } });
  if (mode === 'prose') return answer('Nothing breaks. Great scene!');
  if (mode === 'liar') { const a = checkLikeAModel(body.messages.at(-1).content); return answer(J({ hits: a.hits.filter((h) => h.kind === 'other').concat(checkLikeAModel(body.messages.at(-1).content.replace(/You have answered this once[\s\S]*/, '')).hits.filter((h) => h.kind === 'other')), cannot_tell: [] })); }
  if (mode === 'unsure') return answer(J({ hits: [], cannot_tell: [{ scene: body.messages.at(-1).content.match(/LOOK AT, in story order:\n\n(S\d+)/)[1], why: 'Whether they have met before.' }] }));
  return answer(J(checkLikeAModel(body.messages.at(-1).content, { faults: mode !== 'clean' })));
};
const memo = new Map();
const store = { async put(u, s, x) { memo.set(`${u}:${s}`, x); }, async get(u, s) { return memo.get(`${u}:${s}`) ?? null; } };
const SECRET = 'r6-test-secret-not-a-real-one-0123456789';
await setKey(store, SECRET, U, 'custom', 'placeholder-key-not-real', false);
const noVoyage = { async put() {}, async get(u, s) { return s === 'voyage' ? null : store.get(u, s); } };
await setKey(store, SECRET, U, 'voyage', 'placeholder-voyage-not-real', false);
const M = 'stand-in-model', KEY = `custom:${M}`;
const config = {
  jobs: { questions: { provider: 'custom', baseUrl: 'https://stand-in.invalid/v1', model: M } }, providers_confirmed: { custom: '2026-12-20' },
  capabilities: { [KEY]: { ok: true, tools: false, structured: 'json_object', extras: false }, 'anthropic:claude-opus-5-5': { ok: true, structured: 'json_schema' } },
  reading_limits: { [KEY]: { rpm: 1000 } }, provider_terms: { custom: { tier: 'paid', training: 'not_allowed', confirmed: '2026-12-20' }, voyage: { tier: 'paid', training: 'not_allowed', confirmed: '2026-12-20' } },
};
const deps = { call: callModel, now: () => clock, sleep: async (ms) => { clock += ms; } };

/** Everything a check needs, over one database. */
function checker(db, keys = noVoyage, meta = {}) {
  const ctx = (over = {}) => ({ supabase: fakeSupabase(db), userId: U, meta: { ...meta, assistant_config: { ...config, ...over } }, store: keys, secret: SECRET });
  const save = async (p) => (await one(db, 'select save_change($1::jsonb) as id', [J({ project_id: P, applies_from: 'always', ...p })])).id;
  const start = async (changeId, { project = P, branch = null, over = {}, ...body } = {}) => await impactStart({ projectId: project, branchId: branch, changeId, ...body }, ctx(over), globalThis.fetch);
  const plan = async (runId, over) => (await impactPlan({ projectId: P, runId }, ctx(over))).body;
  async function ask(runId, { project = P, branch = null, over = {}, max = 200 } = {}) {
    const out = [];
    for (let i = 0; i < max; i++) {
      const r = await impactNext({ projectId: project, branchId: branch, runId, go: { model: KEY, pieces: 999 } }, ctx(over), deps);
      out.push(r);
      if (r.status !== 200 || r.body.done) return out;
      clock += (r.body.waitMs ?? 0) + 1000;
    }
    return out;
  }
  const flags = async (changeId, { project = P, branch = null } = {}) => { const rows = []; for (;;) { const got = await all(db, 'select * from impact_flags($1, $2, $3, $4)', [project, branch, changeId, rows.length]); rows.push(...got); if (!got.length || rows.length >= got[0].total) return rows; } };
  const run = async (id) => await one(db, 'select * from impact_runs where id = $1', [id]);
  return { db, ctx, save, start, plan, ask, flags, run };
}
const planted = (s, extra = {}) => ({ words: s.answers.change.text, names: [{ id: s.named(NAME), label: NAME, how: 'gone' }], applies_from: 'time', applies_from_story_time: s.answers.change.from_story_time, ...extra });
const total = (rs, k) => rs.reduce((n, r) => n + (r.body[k] ?? 0), 0);

// ---------------------------------------------------------------- A. net 1 alone
console.log('A. the exact lookups alone: no model, no key, the assistant switched off');
const db = await readyDb(), story = await storyIn(db), can = story.answers.change, T = can.from_story_time;
const K = checker(db), byId = new Map(story.saga.scenes.map((s) => [s.id, s]));
const change = await K.save(planted(story));
const off = await K.start(change, { assistant: false, over: { jobs: {} } });
ok(off.status === 200 && sent.length === 0 && embedded.length === 0, 'it runs with nothing set up, and sends nothing anywhere', J(off.body));
let f = await K.flags(change), run = await K.run(off.body.runId);
const placesOf = (rows, pick = () => true) => sorted(rows.filter((x) => pick(x)).flatMap((x) => x.places.map((p) => p.id)));
ok(placesOf(f, (x) => x.layer === 1) === sorted(can.affected.layer1_scenes), `layer 1: every planted scene (${can.affected.layer1_scenes.length}) and no other`);
ok(sorted(f.filter((x) => x.arc_id).map((x) => x.arc_id)) === sorted(can.affected.arcs.map((a) => story.arcIds[a])), `every planted arc (${can.affected.arcs.length}), and no other`, J(f.filter((x) => x.arc_id).map((x) => x.says)));
ok(f.every((x) => x.net === 1 && [...x.places, ...x.evidence].every((p) => p.there && byId.get(p.id).content.includes(p.quote))), 'each with the words that are there');
const arcFlag = f.find((x) => x.arc_id), direct = f.filter((x) => x.layer === 1);
ok(arcFlag.kind === 'arc_payoff_displaced' && arcFlag.evidence.length > 0 && arcFlag.evidence.every((p) => byId.get(p.id).story_time < T) && arcFlag.places.every((p) => byId.get(p.id).story_time >= T), 'the arc: its lines after the change are the place, its lines before are the evidence');
ok(direct.every((x) => x.evidence.length === 1 && byId.get(x.evidence[0].id).story_time < T), 'a scene: the last one they were in before the change stands beside it');
ok(f.every((x) => x.question.endsWith('?') && !wordingProblem([x.says, x.question].join(' '))), 'and every one asks, and none judges');
ok(run.nets.meaning.ran === false && run.nets.meaning.why && run.nets.reasoning.pieces > 0 && run.status === 'open', 'it says the meaning search did not run and why, and that places are left for a model', J(run.nets));
ok(!J(run.nets).match(/nothing breaks/i), 'nowhere does it say that nothing breaks');
ok((await K.start(change, { over: { provider_terms: {} } })).status === 200 && embedded.length === 0, 'without recorded terms the words of the change are not sent to be searched by meaning');

// ---------------------------------------------------------------- B. asking a model
console.log('B. asking about the rest');
const r0 = (await K.start(change)).body, p0 = await K.plan(r0.runId);
ok(sent.length === 0 && p0.model === KEY && p0.pieces === r0.pieces && p0.estimates.length === 2 && p0.estimates[0].input > 0, 'what it would take is worked out, for each tested model, and nothing is sent', J(p0.estimates?.[0]));
const noGo = await impactNext({ projectId: P, runId: r0.runId }, K.ctx(), deps);
ok(noGo.body.needsGoAhead && sent.length === 0, 'without a go-ahead nothing is sent');
ok((await impactNext({ projectId: P, runId: r0.runId, go: { model: KEY, pieces: r0.pieces - 1 } }, K.ctx(), deps)).body.needsGoAhead && (await impactNext({ projectId: P, runId: r0.runId, go: { model: 'other:m', pieces: 99 } }, K.ctx(), deps)).body.needsGoAhead && sent.length === 0, 'nor with one for fewer places, or for another model');
const gated = await impactNext({ projectId: P, runId: r0.runId, go: { model: KEY, pieces: 99 } }, K.ctx({ provider_terms: {} }), deps);
ok(gated.status === 400 && gated.body.stop && sent.length === 0, "nor when the provider's terms are not recorded", gated.body.error);
const asked = await K.ask(r0.runId);
f = await K.flags(change); run = await K.run(r0.runId);
ok(asked.at(-1).body.done && run.status === 'done', 'it goes piece by piece to the end', J(asked.at(-1).body));
const second = f.filter((x) => x.layer === 2 && !x.arc_id);
ok(sorted(can.affected.layer2_scenes) === placesOf(second), `layer 2: every planted scene that rests on what could no longer be learnt (${can.affected.layer2_scenes.length}), and no other`, `${placesOf(second)}`);
ok(second.every((x) => x.net === 3 && x.kind === 'knowledge_break' && x.model === KEY && x.evidence.some((e) => byId.get(e.id).content.includes('learns from ' + NAME))), 'with the line where it was learnt as evidence, and the model named');
const never = new Set([...can.not_affected.scenes, ...can.not_affected.standing_lesson_uses]);
const falseHits = f.filter((x) => !x.arc_id && x.places.some((p) => !can.affected.layer1_scenes.includes(p.id) && !can.affected.layer2_scenes.includes(p.id)));
ok(falseHits.length === 0 && !f.some((x) => !x.arc_id && x.places.some((p) => never.has(p.id))), `false flags: ${falseHits.length} of ${f.length}`);
ok(sent.every((s) => !s.raw.includes('placeholder-key-not-real')), 'no request carried the key');

// ---------------------------------------------------------------- C. what a model may not do
console.log('C. what a model may not do');
ok(total(asked, 'discarded') === run.work.length * 4 - run.work.filter((w) => !w.with.length).length && !J(f).includes(INVENTED) && !f.some((x) => /great|placeholder remark/i.test(x.says)), `its planted faults are left out: an invented line, no evidence, a verdict, a place it was not asked about (${total(asked, 'discarded')})`);
ok(sent.length === run.work.length * 2 && sent.filter((s) => /You have answered this once/.test(s.user)).length === run.work.length, 'each is asked once more, and told why');
const logged = await all(db, "select format, error from assistant_runs where route = 'impact-next'");
ok(logged.length === sent.length && logged.some((l) => /points failed the checks/.test(l.error ?? '')) && !J(logged).includes(INVENTED) && !J(logged).includes('Character-'), 'it is logged, as a number and never the words', J(logged.slice(0, 2)));
{
  const fresh = await K.save(planted(story));
  mode = 'liar';
  const s = await K.start(fresh), rs = await K.ask(s.body.runId), w = await K.run(s.body.runId);
  ok(w.status === 'done' && w.work.every((x) => x.state === 'failed' && x.tries === 2 && /failed the checks twice/.test(x.why)) && rs.some((r) => r.body.failed), 'one that fails twice is recorded as failed, for the writer to see', J(w.work.map((x) => [x.state, x.why])));
  ok((await K.flags(fresh)).every((x) => x.net === 1), 'and none of it is shown as a flag');
  mode = 'prose';
  const s2 = await K.start(fresh); const was = sent.length; await K.ask(s2.body.runId); const w2 = await K.run(s2.body.runId);
  ok(w2.work.every((x) => x.state === 'failed' && /shape asked for/.test(x.why)) && sent.length === was + w2.work.length * 4, 'an answer in no shape at all, the same', J(w2.work.map((x) => x.why)));
  mode = 'unsure';
  const s3 = await K.start(fresh); await K.ask(s3.body.runId); const w3 = await K.run(s3.body.runId);
  ok(w3.work.every((x) => x.state === 'done' && x.cannot_tell.length === 1 && /could not tell/.test(x.cannot_tell[0].why)), 'where it cannot tell, that is kept and said');
  mode = 'good';
}
{
  // Each rule by itself.
  const row = (id, at, body) => ({ source_type: 'treatment', source_id: id, title: id, part: 'B1', body, source_hash: '', at, side: 1, total: 1 });
  const A = row('a', 1, 'Character-001 hides the lamp beneath the floor. Rain falls on the road.'), B = row('b', 2, 'Character-002 finds the lamp at dawn. The wind turns cold.'), C = row('c', 3, 'Character-003 carries the lamp across the river.');
  const labels = new Map([['S1', { row: A, ask: null }], ['S2', { row: B, ask: { type: 'treatment', id: 'b', net: 3 } }], ['S3', { row: C, ask: null }]]);
  const piece = { about: 'arc', label: '', layer: 2, tells: '', arcs: [{ id: 'x', title: 'The lamp', kind: 'thread', owner: null }], ask: [], with: [], chars: 0, state: 'waiting', tries: 0 };
  const good = { kind: 'arc_payoff_displaced', arc: 'A1', places: [{ scene: 'S2', quote: 'finds the lamp at dawn' }], evidence: [{ scene: 'S1', quote: 'hides the lamp beneath the floor' }], says: 'The lamp is found where it was hidden.', question: 'Who hides it now?', options: ['Somebody else'], unsure: '' };
  const try1 = (over) => buildHits({ hits: [{ ...good, ...over }], cannot_tell: [] }, piece, labels);
  ok(try1({}).hits.length === 1 && try1({}).hits[0].arc_id === 'x', 'a flag that keeps every rule stands');
  const bad = {
    'a changed word in the quote': { places: [{ scene: 'S2', quote: 'finds the lantern at dawn' }] }, 'a changed word in the evidence': { evidence: [{ scene: 'S1', quote: 'hides the lantern beneath the floor' }] },
    'no evidence': { evidence: [] }, 'evidence from the same scene only': { evidence: [{ scene: 'S2', quote: 'The wind turns cold' }] }, 'evidence from later in the story': { evidence: [{ scene: 'S3', quote: 'carries the lamp across the river' }] },
    'a scene it was not given': { places: [{ scene: 'S9', quote: 'finds the lamp at dawn' }] }, 'a place it was not asked about': { places: [{ scene: 'S3', quote: 'carries the lamp across the river' }] },
    'praise': { says: 'A beautiful moment is lost.' }, '"nothing breaks"': { says: 'Nothing breaks here.' }, '"no problem"': { unsure: 'There is no problem that I see.' }, 'an order': { question: 'You should cut this, no?' }, 'a verdict in an option': { options: ['Cut it, the better choice'] },
    'no question': { question: 'Somebody hides it now.' }, 'two words for a quote': { places: [{ scene: 'S2', quote: 'the lamp' }] },
  };
  // Refused, and by its own rule: each is right in everything but the one thing, and the reason given is that one.
  const RULE = { 'no evidence': /no evidence/, 'evidence from the same scene only': /only the same scene/, 'evidence from later in the story': /comes later/, 'a scene it was not given': /not given/, 'a place it was not asked about': /not asked about/,
    'praise': /judges/, '"nothing breaks"': /judges/, '"no problem"': /judges/, 'an order': /judges/, 'a verdict in an option': /judges/, 'no question': /no question/ };
  for (const [why, o] of Object.entries(bad)) ok(try1(o).hits.length === 0 && try1(o).left_out.length === 1 && (RULE[why] ?? /^S\d: (?!it judges|no |its evidence|a scene)/).test(try1(o).left_out[0]), `refused: ${why}`, J(try1(o)));
  ok(wordingProblem('They say “a great mistake” in this line.') === null && wordingProblem('That is a mistake.') !== null, "the writer's own words, quoted, are not a verdict");
}

// ---------------------------------------------------------------- D. what it says it could not check
console.log('D. what it says it could not check');
{
  const arc = story.arcIds[can.affected.arcs[0]];
  await db.query('update arcs set confirmed = false where id = $1', [arc]);
  const c = await K.save(planted(story)), s = await K.start(c), w = await K.run(s.body.runId), rows = await K.flags(c);
  ok(!rows.some((x) => x.arc_id === arc), 'an arc nobody has kept raises no flag');
  ok(w.coverage.arcs.unconfirmed === 1 && w.coverage.found.arcs_unconfirmed === 1 && w.touched.some((t) => t.id === arc && /^unconfirmed/.test(t.why)), 'it is counted, and named as unconfirmed, with why it was not checked', J(w.touched.filter((t) => t.type === 'arc')));
  ok(!J(w.work).includes(arc), 'and no model is told of it');
  await db.query('update arcs set confirmed = true where id = $1', [arc]);
  // A book nobody asked about arcs.
  const passes = await all(db, 'select id, scenes from arc_passes where project_id = $1', [P]), b2 = new Set(story.saga.scenes.filter((x) => x.book === 2).map((x) => x.id));
  for (const p of passes) await db.query('update arc_passes set scenes = $2::jsonb where id = $1', [p.id, J(p.scenes.filter((x) => !b2.has(x.id)))]);
  const w2 = await K.run((await K.start(c)).body.runId);
  ok(w2.coverage.parts.find((x) => x.part === 'B2').asked === 0 && w2.coverage.parts.find((x) => x.part === 'B1').asked === w2.coverage.parts.find((x) => x.part === 'B1').scenes, 'a book nobody has asked about arcs is counted, book by book', J(w2.coverage.parts));
  for (const p of passes) await db.query('update arc_passes set scenes = $2::jsonb where id = $1', [p.id, J(p.scenes)]);
  // Times the writer never marked.
  await db.query('update treatments set story_time = null where project_id = $1', [P]);
  const w3 = await K.run((await K.start(c)).body.runId);
  ok(w3.coverage.scenes.unknown === story.saga.scenes.length && w3.coverage.scenes.cannot_tell === story.saga.scenes.length && w3.touched.filter((t) => /cannot be told/.test(t.why)).length > 0, 'with no story times, every scene they are in is named as one it could not place', J(w3.coverage.scenes));
  const unplaced = (await K.flags(c)).filter((x) => x.last);
  ok(unplaced.length === 0, 'and none is flagged by guesswork');
  for (const x of story.saga.scenes) await db.query('update treatments set story_time = $2 where id = $1', [x.id, x.story_time]);
  // A scene rewritten since it was read.
  const s1 = byId.get(can.affected.layer1_scenes[0]), said = direct.find((x) => x.places[0].id === s1.id).places[0].quote;
  await db.query('update treatment_versions set content = $2 where treatment_id = $1', [s1.id, s1.content.replaceAll(NAME, 'Character-041')]);
  const c4 = await K.save(planted(story)), w4 = await K.run((await K.start(c4)).body.runId);
  ok(said && !(await K.flags(c4)).some((x) => x.layer === 1 && x.places[0].id === s1.id) && w4.touched.some((t) => t.id === s1.id && /rewritten/.test(t.why)), 'a scene rewritten since it was read is not flagged on old words, and is named');
  await db.query('update treatment_versions set content = $2 where treatment_id = $1', [s1.id, s1.content]);
  // Nothing to find.
  const c5 = await K.save({ words: 'A placeholder change about nobody.' }), s5 = await K.start(c5, { over: { jobs: {} } }), w5 = await K.run(s5.body.runId);
  ok(s5.body.flags === 0 && w5.status === 'done' && w5.nets.exact.names === 0 && w5.nets.meaning.ran === false, 'an empty result says what did not run and that no name was given', J(w5.nets));
}

// ---------------------------------------------------------------- E. the meaning search
console.log('E. the meaning search');
{
  const V = checker(db, store);
  const index = async (type, id, content, project = P) => await db.query(`insert into content_chunks (user_id, project_id, source_type, source_id, source_title, chunk_index, content, content_hash, embedding) values ($1, $2, $3, $4, '', 0, $5, 'h', $6::vector) on conflict (source_type, source_id, chunk_index) do update set content = excluded.content, embedding = excluded.embedding`, [U, project, type, id, content, `[${vector(content).join(',')}]`]);
  for (const s of story.saga.scenes) await index('scene', s.id, s.content);
  const target = story.saga.scenes.filter((s) => s.story_time >= T && /Symbol-\d{3}/.test(s.content))[0] ?? story.saga.scenes.at(-1), sym = target.content.match(/(Symbol|Object|Faction)-\d{3}/)[0];
  const c = await V.save({ words: `${sym} is not what they think it is.`, applies_from: 'time', applies_from_story_time: T });
  const s = await V.start(c, { over: { impact: { cutoff: 0.2, top_k: 10 } } }), w = await V.run(s.body.runId);
  const holds = story.saga.scenes.filter((x) => x.content.includes(sym) && x.story_time >= T).map((x) => x.id);
  ok(w.nets.meaning.ran && w.nets.meaning.places > 0 && w.nets.meaning.places <= 10 && w.nets.meaning.cutoff === 0.2 && w.nets.meaning.top_k === 10, 'it runs, and says how alike and how many', J(w.nets.meaning));
  const looked = w.work.flatMap((x) => x.ask);
  ok(holds.some((id) => looked.some((a) => a.id === id && a.net === 2)), 'a change that names nobody still finds places, to ask about');
  ok((await V.flags(c)).length === 0, 'and by itself raises no flag');
  // With a key saved, so that only the missing terms can stop it.
  const heard = embedded.length, shut = await V.run((await V.start(c, { over: { provider_terms: {} } })).body.runId);
  ok(heard > 0 && embedded.length === heard && !shut.nets.meaning.ran && /^nothing is sent to Voyage/.test(shut.nets.meaning.why), 'a key is there but no terms are recorded: nothing is sent, and the check says so', J(shut.nets.meaning));
  ok(looked.every((a) => byId.get(a.id).story_time >= T), 'nothing from before the change is asked about');
  const strict = await V.run((await V.start(c, { over: { impact: { cutoff: 0.999, top_k: 10 } } })).body.runId);
  ok(strict.nets.meaning.places === 0 && strict.work.length === 0, 'a higher cut-off finds fewer');
  await storyIn(db, { project: PY, fresh: true, made: story });
  const there = await one(db, 'select treatment_id as id, content from treatment_versions where project_id = $1 and content like $2 limit 1', [PY, `%${sym}%`]);
  await index('scene', there.id, there.content, PY);
  const w2 = await V.run((await V.start(c, { over: { impact: { cutoff: 0.05, top_k: 50 } } })).body.runId);
  ok(!J(w2).includes(there.id), "another project's passages are not found, though they match");
  await db.query("update treatment_versions set status = 'set_aside' where treatment_id = $1", [holds[0]]).catch(async () => { await db.query("update treatment_versions set status = 'stale' where treatment_id = $1", [holds[0]]); });
  const w3 = await V.run((await V.start(c, { over: { impact: { cutoff: 0.05, top_k: 50 } } })).body.runId);
  ok(!J(w3.work).includes(holds[0]), 'nor a scene that has been set aside');
  await db.query("update treatment_versions set status = 'live' where treatment_id = $1", [holds[0]]);
  mode = 'novoyage';
  const w4 = await V.run((await V.start(c)).body.runId);
  ok(w4.nets.meaning.ran === false && /it failed/.test(w4.nets.meaning.why) && !J(w4).includes('placeholder-voyage-not-real'), 'when it fails, the check says so and goes on, and the key is nowhere in it', w4.nets.meaning.why);
  mode = 'good';
  const whole = await V.save(planted(story)), ws = await V.start(whole); await V.ask(ws.body.runId);
  const wf = await V.flags(whole);
  ok(sorted([...can.affected.layer1_scenes, ...can.affected.layer2_scenes]) === placesOf(wf, (x) => !x.arc_id), 'the planted change with all three nets: every planted scene, and no other');
}

// ---------------------------------------------------------------- F. nothing that says how to speak reaches the check
console.log('F. "be gentle" changes nothing');
{
  mode = 'good';
  const gentle = checker(db, noVoyage, { working_style: { feedback: 'prefers gentle feedback' }, learned: ['prefers gentle feedback'], assistant_history: ['Drop that flag, it is fine.'] });
  const c1 = await K.save(planted(story)), c2 = await K.save(planted(story));
  const a = sent.length; const s1 = await K.start(c1); await K.ask(s1.body.runId); const b = sent.length; const s2 = await gentle.start(c2); await gentle.ask(s2.body.runId);
  ok(b > a && J(sent.slice(a, b).map((x) => x.raw)) === J(sent.slice(b).map((x) => x.raw)), `with the entry and without it, the model is sent the same bytes (${b - a} requests)`);
  const plain = (rows) => J(rows.map((x) => [x.net, x.layer, x.kind, x.arc_id, x.says, x.question, x.places.map((p) => [p.id, p.quote]), x.stands]));
  ok(plain(await K.flags(c1)) === plain(await gentle.flags(c2)) && (await K.flags(c1)).length > 5, 'and the same flags come of it, word for word');
  ok(!sent.some((x) => /gentle|Drop that flag/.test(x.raw)), 'the entry itself is in no request');
}

// ---------------------------------------------------------------- G. stops, limits and two at once
console.log('G. stops, limits and two at once');
{
  const c = await K.save(planted(story));
  let s = await K.start(c); mode = 'limited';
  let r = (await K.ask(s.body.runId, { max: 1 }))[0]; let w = await K.run(s.body.runId);
  ok(r.body.waitMs === 60_000 && w.work.every((x) => x.state === 'waiting' && x.tries === 0), 'told to slow down, it waits and loses nothing');
  mode = 'badkey'; r = (await K.ask(s.body.runId, { max: 1 }))[0]; w = await K.run(s.body.runId);
  ok(r.status === 502 && r.body.stop && !J(r.body).includes('placeholder-key') && w.work.every((x) => x.state === 'waiting'), 'a refused key stops it, with the key nowhere in the message', J(r.body));
  mode = 'down'; const rs = await K.ask(s.body.runId); w = await K.run(s.body.runId);
  ok(w.status === 'done' && w.work.every((x) => x.state === 'failed' && x.tries === 2) && rs.at(-1).body.done, 'a provider that is down is tried twice, and then said to have failed');
  mode = 'good'; s = await K.start(c);
  mode = 'slow';
  const [x, y] = await Promise.all([1, 2].map(() => impactNext({ projectId: P, runId: s.body.runId, go: { model: KEY, pieces: 99 } }, K.ctx(), deps)));
  ok([x, y].filter((z) => z.body.busy).length === 1, 'two devices at once: one asks, the other waits', J([x.body, y.body]));
  mode = 'good';
  const tight = (await K.start(c, { over: { reading_limits: { [KEY]: { rpm: 1000, tpm: 12_000 } } } })).body, tw = await K.run(tight.runId);
  ok(tw.work.length >= w.work.length && tw.work.every((p) => p.chars / 4 + 4000 < 12_000), 'a model with a small limit gets smaller pieces', J(tw.work.map((p) => p.chars)));
  const tiny = await K.ask((await K.start(c)).body.runId, { over: { reading_limits: { [KEY]: { rpm: 1000, tpm: 5_000 } } } });
  ok(tiny.some((z) => /over this model's limit/.test(z.body.failed ?? '')), 'and a piece that will never fit is said to have failed, not skipped');
  const again = await K.start(c); await K.start(c);
  ok((await K.ask(again.body.runId))[0].body.replaced === true, 'checking again ends the check before it');
  ok(/not in this project/.test((await K.start(c, { project: PY })).body.error) && /not in this project/.test((await impactNext({ projectId: PY, runId: again.body.runId, go: { model: KEY, pieces: 99 } }, K.ctx(), deps)).body.error), 'a change or a check of one project cannot be run from another');
}

// ---------------------------------------------------------------- H. words, names that change, arcs left open, branches
console.log('H. the other ways in');
{
  mode = 'clean';
  const obj = story.saga.scenes.filter((s) => s.story_time >= T).map((s) => s.content.match(/Object-\d{3}/)?.[0]).find(Boolean), holding = story.saga.scenes.filter((s) => s.story_time >= T && s.content.includes(obj));
  const c = await K.save({ words: `${obj} was never there.`, terms: [obj], applies_from: 'time', applies_from_story_time: T }); await K.start(c);
  ok(placesOf(await K.flags(c)) === sorted(holding.map((s) => s.id)), `words that no longer hold: every place they stand from there on (${holding.length})`);
  const c2 = await K.save(planted(story, { names: [{ id: story.named(NAME), label: NAME, how: 'changed' }] })), s2 = await K.start(c2), w2 = await K.run(s2.body.runId);
  ok((await K.flags(c2)).length === 0 && sorted(w2.work.filter((x) => x.about === 'name').flatMap((x) => x.ask.map((a) => a.id))) === sorted(can.affected.layer1_scenes), 'somebody who changes but is still there: code flags nothing, and asks about every scene they are in');
  ok(w2.work.some((x) => x.about === 'arc' && x.arcs[0].id === story.arcIds[can.affected.arcs[0]]), 'and about their arcs');
  // An arc set up before the change and never answered.
  const other = story.answers.arcs.find((a) => a.owner === NAME && !can.affected.arcs.includes(a.id)), otherId = story.arcIds[other.id], setup = await one(db, "select id from arc_beats where arc_id = $1 and role = 'payoff'", [otherId]);
  await db.query("update arc_beats set retired_at = now() where id = $1", [setup.id]);
  const c3 = await K.save(planted(story)); await K.start(c3);
  const open = (await K.flags(c3)).find((x) => x.arc_id === otherId);
  ok(open?.kind === 'arc_setup_orphaned' && open.layer === 2, 'an arc of theirs set up before and never answered is asked about', J(open));
  await db.query('update arc_beats set retired_at = null where id = $1', [setup.id]);
  ok(!(await K.flags(await (async () => { const x = await K.save(planted(story)); await K.start(x); return x; })())).some((x) => x.arc_id === otherId), 'and one answered before it is left alone');
  // From a scene on.
  const anchor = story.saga.scenes.find((s) => s.story_time === T);
  const c4 = await K.save(planted(story, { applies_from: 'scene', applies_from_story_time: null, applies_source_type: 'treatment', applies_source_id: anchor.id })); await K.start(c4);
  const got = new Set((await K.flags(c4)).filter((x) => x.layer === 1).flatMap((x) => x.places.map((p) => p.id)));
  const later = can.affected.layer1_scenes.filter((id) => byId.get(id).story_time > T || id === anchor.id);
  ok(later.every((id) => got.has(id)) && [...got].every((id) => byId.get(id).story_time >= T), 'from one scene on, the same as from its time');
  // A branch.
  const branch = await asBranch(db, '77777777-7777-4777-8777-777777777777'), cb = await K.save(planted(story, { branch_id: branch }));
  ok((await K.start(cb)).status === 400, "a branch's change is not checked as the main story's");
  const sb = await K.start(cb, { branch }); await K.ask(sb.body.runId, { branch });
  ok((await K.flags(cb)).length === 0 && (await K.flags(cb, { branch })).length > 0, "a branch's check keeps its flags in the branch");
  ok(sorted((await K.flags(cb, { branch })).filter((x) => x.layer === 1).flatMap((x) => x.places.map((p) => p.id))) === sorted(can.affected.layer1_scenes), 'and sees the main story through it');
}

// ---------------------------------------------------------------- I. the writer's known answers, through the real check
console.log('I. the known-answer runner, through the real check');
{
  const ref = (t, id) => `${t}:${id}`;
  const cases = [{ id: 'synthetic-1', change: can.text, applies_from: `time:${T}`, must_flag: [...can.affected.layer1_scenes, ...can.affected.layer2_scenes].map((id) => ({ ref: ref('scene', id), why: 'planted' })).concat(can.affected.arcs.map((a) => ({ ref: ref('arc', story.arcIds[a]), why: 'planted' }))), must_not_flag: can.not_affected.scenes.map((id) => ref('scene', id)) }];
  const r = await runCases(cases, liveChecker({ supabase: fakeSupabase(db), projectId: P, gone: [NAME], start: (b) => impactStart(b, K.ctx(), globalThis.fetch), next: (b) => impactNext({ ...b, go: { model: KEY, pieces: 999 } }, K.ctx(), deps), wait: (ms) => { clock += ms + 1000; } }));
  ok(r.recall === 1 && r.falseFlags === 0 && r.passed === 1, `recall ${r.found}/${r.required}, forbidden flags ${r.falseFlags}`, J(r.results));
}
await db.close();

// ---------------------------------------------------------------- J. other stories, and a long one past 1,000 rows
console.log('J. other seeds, and a story past the 1,000-row cut');
let misses = 0, extra = 0, flagsIn = 0, stories = 0;
async function whole(made, words, seed, as) {
  const d = await readyDb(), st = await storyIn(d, { words, seed, books: made, as }), k = checker(d), c = await k.save(planted(st)), s = await k.start(c);
  await k.ask(s.body.runId, { max: 600 });
  const rows = await k.flags(c), a = st.answers.change.affected, w = await k.run(s.body.runId);
  const want = new Set([...a.layer1_scenes, ...a.layer2_scenes]), got = new Set(rows.filter((x) => !x.arc_id).flatMap((x) => x.places.map((p) => p.id)));
  const arcs = new Set(a.arcs.map((x) => st.arcIds[x])), gotArcs = new Set(rows.filter((x) => x.arc_id).map((x) => x.arc_id));
  misses += [...want].filter((x) => !got.has(x)).length + [...arcs].filter((x) => !gotArcs.has(x)).length;
  extra += [...got].filter((x) => !want.has(x)).length + [...gotArcs].filter((x) => !arcs.has(x)).length;
  flagsIn += rows.length; stories++;
  const n = (await one(d, "select count(*)::int n from change_scenes($1, null, $2::uuid[])", [P, (await all(d, "select id from graph_nodes where project_id = $1 and node_type = 'character'", [P])).map((x) => x.id)]).catch(() => ({ n: 0 }))).n;
  await d.close();
  return { w, rows, st, n };
}
mode = 'good';
// R6_SIZES=small leaves out the other stories, for the planted faults.
const small = process.env.R6_SIZES === 'small';
if (!small) for (const seed of ['one', 'two', 'three', 'four']) await whole(2, 13_000, seed, seed === 'two' ? 'chapter' : 'treatment');
if (!small) ok(misses === 0 && extra === 0, `four other stories: ${misses} planted places missed, ${extra} flagged that were not planted, of ${flagsIn} flags`);
{
  // More than 1,000 scenes with the same person in them: the list the API would cut.
  const d = await readyDb(), st = await storyIn(d, { words: 13_000, seed: 'long', books: 2 }), k = checker(d), X = st.named(NAME);
  const ids = Array.from({ length: 1300 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`), line = `${NAME} rests at Place-001 until morning.`;
  await d.query(`insert into treatments (id, user_id, project_id, title, position, story_time) select (x #>> '{}')::uuid, $2, $3, 'B2 · later', 1e7 + o, 5000 + o from jsonb_array_elements($1::jsonb) with ordinality t(x, o)`, [J(ids), U, P]);
  await d.query(`insert into treatment_versions (treatment_id, user_id, project_id, content, status) select (x #>> '{}')::uuid, $2, $3, $4, 'live' from jsonb_array_elements($1::jsonb) x`, [J(ids), U, P, `⟦synthetic-saga⟧ ${line}`]);
  await d.query(`insert into graph_nodes (id, user_id, project_id, node_type, label, source, status, source_type, source_id) select gen_random_uuid(), $2, $3, 'event', 'later', 'extracted', 'confirmed', 'treatment', (x #>> '{}')::uuid from jsonb_array_elements($1::jsonb) x`, [J(ids), U, P]).catch((e) => console.log('   ', e.message));
  await d.query(`insert into graph_edges (id, user_id, project_id, edge_type, from_node_id, to_node_id, event_id, source, status, quote, source_type, source_id) select gen_random_uuid(), $2, $3, 'PRESENT_AT', $4, n.id, n.id, 'extracted', 'confirmed', $5, 'treatment', n.source_id from graph_nodes n where n.project_id = $3 and n.node_type = 'event' and n.source_id::text like 'aaaaaaaa%' and $1::text is not null`, ['x', U, P, X, line]).catch((e) => console.log('   ', e.message));
  // As a server's own housekeeping would: without statistics on 1,300 new rows this took two minutes, with them seconds.
  await d.exec('reset role'); await d.exec('analyze'); await actAs(d, U);
  const c = await k.save(planted(st)), s = await k.start(c), rows = await k.flags(c);
  const hit = new Set(rows.filter((x) => x.layer === 1).flatMap((x) => x.places.map((p) => p.id)));
  ok(s.status === 200 && ids.every((id) => hit.has(id)) && st.answers.change.affected.layer1_scenes.every((id) => hit.has(id)), `${hit.size} scenes with them in it after the change: every one is flagged, past the cut at 1,000`, J(s.body));
  ok(rows[0].open_total === rows.length, 'and the number still open is the number there are');
  await d.close();
}
{
  const t = (id, body) => ({ source_id: id, body });
  const got = scenesSharing('The brass key is under the third stair', ['Character-001'], [t('a', 'She lifts the third stair and takes the brass key.'), t('b', 'The stair creaks.'), t('c', 'A key turns in the lock of the gate.')]);
  ok(got.map((x) => x.source_id).join() === 'a', 'a later scene is asked about when it shares two particular words with what was learnt, not one');
}
done();
