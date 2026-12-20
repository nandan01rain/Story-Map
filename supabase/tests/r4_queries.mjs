// Impact build R4: the exact lookups (20261220_query_layer.sql), in an in-memory Postgres. Touches no real database and
// no model. The synthetic saga goes in through R3's own record_reading, and every lookup is held against the answers
// the generator planted, at three sizes; then ordering, branches, projects, accounts and the reverse script.
//   node r4_queries.mjs                 all three sizes
//   R4_SIZES=current node r4_queries.mjs   one of them
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { P, PX, PY, R3, U, U2, actAs, freshDb, grantAll, sqlFile, tally } from './r3_db.mjs';
import { loadSaga } from './synthetic_record.mjs';
import { SIZES as ALL, makeSaga } from '../../scripts/make-synthetic-saga.mjs';

const R4 = '20261220_query_layer.sql';
// The sweep's word matcher, cut from its own migration: the one thing R4 takes from it.
const matcher = sqlFile('20261210b_rulings.sql').match(/create or replace function public\.retired_term_pattern[\s\S]*?\$fn\$;/)[0];
const { ok, done } = tally();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (a) => [...a].sort();
const SIZES = { ...ALL, small: 8600 }; // small: for r4-planted-faults.mjs
const sizes = (process.env.R4_SIZES ?? Object.keys(ALL).join(',')).split(',');
const pct = (list, p) => { const s = [...list].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

async function build() {
  const db = await freshDb();
  await db.exec(sqlFile(R3));
  await db.exec(matcher);
  await db.exec(sqlFile(R4));
  await db.exec(sqlFile(R4)); // safe to run twice
  await grantAll(db);
  return db;
}
const rows = async (db, sql, params = []) => (await db.query(sql, params)).rows;

// ---------------------------------------------------------------- the planted answers, at each size
const timings = [];
for (const size of sizes) {
  console.log(`\n${size}: ${SIZES[size]} words`);
  const db = await build();
  const { saga, answers } = makeSaga({ words: SIZES[size], label: size });
  await actAs(db, U);
  const t0 = Date.now();
  const nodes = await loadSaga(db, saga, { project: P, user: U, as: 'chapter' });
  await db.exec('reset role; analyze; set role authenticated;');
  const [{ n, e }] = await rows(db, `select (select count(*) from graph_nodes)::int as n, (select count(*) from graph_edges)::int as e`);
  console.log(`  ${saga.scenes.length} scenes, ${n} nodes, ${e} relations, loaded in ${((Date.now() - t0) / 1000).toFixed(0)} s`);

  const scene = new Map(saga.scenes.map((s) => [s.id, s]));
  const inStoryOrder = (ids) => [...ids].sort((a, b) => scene.get(a).story_time - scene.get(b).story_time || scene.get(a).position - scene.get(b).position);
  const times = new Map();
  const ask = async (name, sql, params) => {
    const s = performance.now(); const r = await rows(db, sql, params);
    times.set(name, [...(times.get(name) ?? []), performance.now() - s]); return r;
  };
  const scenesOf = (tokenName, time = null) => ask('entity_scenes', 'select * from entity_scenes($1, null, $2, $3)', [P, nodes.get(tokenName.toLowerCase()), time]);

  const people = Object.keys(answers.entity_scenes).filter((t) => /^(Character|Place|Faction)-/.test(t));
  const things = Object.keys(answers.entity_scenes).filter((t) => /^(Object|Symbol)-/.test(t));
  const some = (list, k) => list.filter((_, i) => i % Math.max(1, Math.ceil(list.length / k)) === 0);
  const last = Math.max(...saga.scenes.map((s) => s.story_time));

  let bad = [];
  for (const t of size === 'current' ? people : some(people, 120)) if (!same((await scenesOf(t)).map((r) => r.source_id), inStoryOrder(answers.entity_scenes[t]))) bad.push(t);
  ok(!bad.length, `entity_scenes: ${size === 'current' ? `all ${people.length}` : `${some(people, 120).length} of ${people.length}`} characters, places and factions match, in story order`, bad.slice(0, 4).join());

  const { change } = answers;
  const hit = await scenesOf(change.entity, change.from_story_time);
  ok(same(hit.map((r) => r.source_id), inStoryOrder(change.affected.layer1_scenes)), `the planted change: its ${hit.length} scenes, no more and no fewer`);
  ok(!hit.some((r) => change.not_affected.scenes.includes(r.source_id)), 'and none of the scenes set before it, the decoy flashback among them');
  ok(hit.every((r) => r.side >= 0 && r.time_basis === 'marked'), 'each says it is at or after that time, by its own story time');

  bad = [];
  for (const t of some(people, 40)) for (const at of [0.25, 0.6, 0.9].map((f) => Math.floor(f * last))) {
    const want = inStoryOrder(answers.entity_scenes[t].filter((id) => scene.get(id).story_time >= at));
    if (!same((await scenesOf(t, at)).map((r) => r.source_id), want)) bad.push(`${t}@${at}`);
  }
  ok(!bad.length, 'entity_scenes from three other points in the story', bad.slice(0, 4).join());

  bad = [];
  const learners = [...new Set(answers.knowledge.map((k) => k.character))];
  for (const who of some(learners, 60)) for (const at of [Math.floor(last / 3), Math.floor(last / 1.5), last]) {
    const want = sorted(answers.knowledge.filter((k) => k.character === who && k.story_time <= at).map((k) => `${k.scene_id}|${k.quote}`));
    const got = await ask('knowledge_as_of', 'select * from knowledge_as_of($1, null, $2, $3)', [P, nodes.get(who.toLowerCase()), at]);
    if (!same(sorted(got.map((r) => `${r.source_id}|${r.quote}`)), want)) bad.push(`${who}@${at}`);
  }
  ok(!bad.length, `knowledge_as_of: ${some(learners, 60).length} of ${learners.length} characters, at three times each`, bad.slice(0, 4).join());

  bad = [];
  for (const t of some(people, 40)) {
    const got = await ask('entity_timeline', 'select * from entity_timeline($1, null, $2)', [P, nodes.get(t.toLowerCase())]);
    if (!same(got.filter((r) => r.what === 'present').map((r) => r.source_id), inStoryOrder(answers.entity_scenes[t]))) bad.push(t);
    if (!got.every((r, i) => !i || Number(got[i - 1].story_time) <= Number(r.story_time))) bad.push(`${t} order`);
  }
  ok(!bad.length, 'entity_timeline: every appearance once, in the order it happens', bad.slice(0, 4).join());
  const lessons = answers.knowledge.filter((k) => k.character === learners[0]);
  const line = await rows(db, 'select * from entity_timeline($1, null, $2)', [P, nodes.get(learners[0].toLowerCase())]);
  ok(same(sorted(line.filter((r) => r.what === 'learns').map((r) => r.quote)), sorted(lessons.map((k) => k.quote))), 'and what they learn, with the words it came from');

  const told = inStoryOrder(saga.scenes.map((s) => s.id));
  const order = await ask('story_order', 'select * from story_order($1) order by story_time, reading_rank', [P]);
  ok(same(order.map((r) => r.source_id), told), 'story_order: every scene, in the order it happens');
  const wantBack = saga.scenes.filter((s, i) => i && s.story_time < saga.scenes[i - 1].story_time).map((s) => s.id);
  ok(same(sorted(order.filter((r) => r.flashback).map((r) => r.source_id)), sorted(wantBack)) && wantBack.length > 0, `${wantBack.length} scenes set earlier than the one told just before them, reported as flashbacks and nothing else`);

  bad = [];
  const terms = [...some(things, 8), ...some(people, 4)];
  const found = await ask('terms_scenes (12 terms)', 'select * from terms_scenes($1, null, $2)', [P, terms]);
  for (const t of terms) if (!same(found.filter((r) => r.term === t).map((r) => r.source_id), inStoryOrder(answers.entity_scenes[t]))) bad.push(t);
  ok(!bad.length, 'terms_scenes: twelve words, every scene that uses each', bad.join());
  const late = await ask('terms_scenes (1 term)', 'select * from terms_scenes($1, null, $2, $3)', [P, [change.entity], change.from_story_time]);
  ok(same(late.map((r) => r.source_id), inStoryOrder(change.affected.layer1_scenes)), 'terms_scenes from a point onward finds the same scenes the record does');
  for (let i = 0; i < 4; i++) {
    await ask('story_order', 'select * from story_order($1)', [P]);
    await ask('terms_scenes (12 terms)', 'select * from terms_scenes($1, null, $2)', [P, terms]);
    await ask('terms_scenes (1 term)', 'select * from terms_scenes($1, null, $2, $3)', [P, [change.entity], change.from_story_time]);
  }
  for (const [name, list] of times) timings.push({ size, name, calls: list.length, median: pct(list, 0.5), worst: Math.max(...list) });
  await db.close();
}

// ---------------------------------------------------------------- ordering, where story times are few, absent or mixed
console.log('\nordering');
{
  const db = await build();
  const { saga, answers } = makeSaga({ words: 8600, seed: 'r4-order', books: 2 });
  await actAs(db, U);
  // Scene sketches, as the writer's own scenes are: P with their story times, PY with none at all.
  const nodes = await loadSaga(db, saga, { project: P, user: U, as: 'treatment' });
  const { saga: other } = makeSaga({ words: 8600, seed: 'r4-other', books: 2 });
  const nodesY = await loadSaga(db, { ...other, scenes: other.scenes.map((s) => ({ ...s, story_time: null })) }, { project: PY, user: U, as: 'treatment' });
  const X = answers.change.entity, T = answers.change.from_story_time;
  const at = async (project, ns, t, time, source) => rows(db, 'select * from entity_scenes($1, null, $2, $3, $4)', [project, ns.get(t.toLowerCase()), time, source]);

  ok(same(sorted((await at(P, nodes, X, T, null)).map((r) => r.source_id)), sorted(answers.change.affected.layer1_scenes)), 'the change on scene sketches, by treatments.story_time');
  // From a scene instead of a number.
  const from = saga.scenes.find((s) => s.story_time === T);
  const bySource = await at(P, nodes, X, null, from.id);
  ok(same(bySource.map((r) => r.source_id), (await at(P, nodes, X, T, null)).filter((r) => r.story_time > T || r.reading_rank >= from.position).map((r) => r.source_id)), 'asked from a scene, it is that scene and what happens after it');
  ok(!bySource.some((r) => r.source_id === answers.change.not_affected.decoy_flashback), 'the flashback told later stays out');

  const C = Object.entries((await import('./synthetic_record.mjs')).mentions(other)).filter(([t]) => t.startsWith('Character')).sort((a, b) => b[1].length - a[1].length)[0];
  const mid = other.scenes[Math.floor(other.scenes.length / 2)];
  const read = await at(PY, nodesY, C[0], null, mid.id);
  ok(read.length && same(read.map((r) => r.source_id), C[1].filter((id) => other.scenes.find((s) => s.id === id).position >= mid.position)) && read.every((r) => r.time_basis === 'reading order'), 'no story times at all: reading order decides, and says so');
  const unknown = await at(PY, nodesY, C[0], 50, null);
  ok(unknown.length === C[1].length && unknown.every((r) => r.side === null), 'a story time asked of scenes that have none: every one comes back as "cannot be told"');

  // Carried: only every fourth scene is marked; the rest take the last mark before them, as the Chronology screen does.
  await db.exec('reset role');
  await rows(db, `update treatments t set story_time = case when r.rn % 4 = 1 then r.rn * 10 end from (select id, row_number() over (order by position) as rn from treatments where project_id = $1) r where r.id = t.id`, [PY]);
  const carried = await rows(db, 'select * from story_order($1) order by reading_rank', [PY]);
  ok(carried.every((r, i) => Number(r.story_time) === (i - (i % 4) + 1) * 10 && r.time_basis === (i % 4 ? 'carried' : 'marked')), 'a scene with no time of its own carries the last one before it');
  // The same rule, word for word, as mobile/src/lib/chronology.ts.
  const chrono = (list) => { let c = -Infinity, prev = -Infinity; return list.map((t) => { const m = t !== null; if (m) c = Number(t); const f = m && Number.isFinite(prev) && c < prev; prev = c; return { time: c, f }; }); };
  const marks = [null, null, 5, null, 9, 2, null, 12, 12, 3];
  await rows(db, `update treatments t set story_time = (select m from unnest($2::numeric[]) with ordinality u(m, i) where u.i = r.rn) from (select id, row_number() over (order by position) as rn from treatments where project_id = $1) r where r.id = t.id`, [PY, marks]);
  const mine = (await rows(db, 'select * from story_order($1) order by reading_rank limit 10', [PY])).map((r) => ({ time: r.story_time === null ? -Infinity : Number(r.story_time), f: r.flashback }));
  ok(mine.length === marks.length && mine.every((m, i) => m.time === chrono(marks)[i].time && m.f === chrono(marks)[i].f), 'and agrees with the Chronology screen on a mixed list, flashbacks included');

  // A chapter and a sketch with no times between them cannot be ordered; with times they can.
  await rows(db, `insert into chapters (id, user_id, project_id, book, act, "order", title, content) values ('aaaaaaaa-0000-4000-8000-000000000001', $1, $2, 1, 1, 1, 'A chapter', 'x')`, [U, PY]);
  const sideOf = async (source, id) => (await rows(db, 'select side from story_side($1, null, $2) where source_id = $3', [PY, source, id]))[0].side;
  const chapter = 'aaaaaaaa-0000-4000-8000-000000000001';
  ok(await sideOf(chapter, other.scenes[4].id) === null, 'a sketch against a chapter with no story time: cannot be told');
  await rows(db, 'update chapters set story_time = 6 where id = $1', [chapter]);
  ok(await sideOf(chapter, other.scenes[4].id) === 1 && await sideOf(chapter, other.scenes[2].id) === -1, 'with story times on both, it can');

  // Text no longer in the story, and the Characters id.
  await actAs(db, U);
  const all = (await at(P, nodes, X, null, null)).map((r) => r.source_id);
  await rows(db, `update treatment_versions set status = 'stale' where treatment_id = $1`, [all[0]]);
  ok(same((await at(P, nodes, X, null, null)).map((r) => r.source_id), all.slice(1)), 'a scene whose versions are all set aside is out');
  ok(!(await rows(db, 'select * from terms_scenes($1, null, $2)', [P, [X]])).some((r) => r.source_id === all[0]), 'for the words too');
  await db.exec('reset role'); await rows(db, 'delete from treatments where id = $1', [all[1]]); await actAs(db, U);
  ok(same((await at(P, nodes, X, null, null)).map((r) => r.source_id), all.slice(2)), 'so is one that has gone to the trash');
  const [cast] = await rows(db, `insert into storyboard_cast (user_id, project_id, name) values ($1, $2, 'Character-900') returning id`, [U, P]);
  await rows(db, 'update graph_nodes set cast_id = $1 where id = $2', [cast.id, nodes.get(X.toLowerCase())]);
  ok((await rows(db, 'select * from entity_scenes($1, null, $2)', [P, cast.id])).length === all.length - 2, 'a character can be asked for by its Characters id');
  const [a, b] = Object.entries(answers.entity_scenes).filter(([t]) => t.startsWith('Character') && t !== X).sort((p, q) => q[1].length - p[1].length).map(([t]) => t);
  const union = new Set([...answers.entity_scenes[a], ...answers.entity_scenes[b]].filter((id) => ![all[0], all[1]].includes(id)));
  await rows(db, 'select merge_graph_entity($1, $2, $3)', [P, nodes.get(a.toLowerCase()), nodes.get(b.toLowerCase())]);
  ok((await rows(db, 'select * from entity_scenes($1, null, $2)', [P, nodes.get(a.toLowerCase())])).length === union.size, 'a name folded into another answers as the one it became');

  // The matcher itself: plurals, a y that turns, possessives, two words, and not inside another word.
  const body = 'The City fell. Cities rise. A  lamp  bearer came; the lamp bearers left. Boxes, the fox\u2019s den. Incapacity. A cat.';
  const vid = saga.scenes.find((s) => ![all[0], all[1]].includes(s.id)).id;
  await rows(db, `update treatment_versions set content = $1 where treatment_id = $2`, [body, vid]);
  const words = await rows(db, 'select term, hits from terms_scenes($1, null, $2) where source_id = $3', [P, ['city', 'lamp bearer', 'BOX', 'fox', 'cat', 'lam', ' ', null], vid]);
  ok(same(Object.fromEntries(words.map((w) => [w.term, w.hits])), { BOX: 1, cat: 1, city: 2, fox: 1, 'lamp bearer': 2 }), 'whole words, any case, plurals, possessives and spaces, as the sweep matches', JSON.stringify(words));

  // Unconfirmed, dismissed, and a timeline's other half.
  const pres = (await rows(db, `select id from graph_edges where project_id = $1 and edge_type = 'PRESENT_AT' and from_node_id = $2 order by id`, [P, nodes.get(X.toLowerCase())])).map((r) => r.id);
  await rows(db, `update graph_edges set status = 'candidate' where project_id = $1 and (from_node_id = $2 or to_node_id = $2)`, [P, nodes.get(X.toLowerCase())]);
  ok((await at(P, nodes, X, null, null)).length === 0, 'nothing the writer has not kept is in an answer');
  const maybe = await rows(db, 'select * from entity_scenes($1, null, $2, null, null, true)', [P, nodes.get(X.toLowerCase())]);
  ok(maybe.length === all.length - 2 && maybe.every((r) => !r.confirmed), 'unless asked for, and then it says so');
  await rows(db, `update graph_edges set status = 'dismissed' where id = any ($1)`, [pres]);
  ok((await rows(db, `select * from entity_scenes($1, null, $2, null, null, true)`, [P, nodes.get(X.toLowerCase())])).every((r) => !r.how.includes('present')), 'and what was dismissed never comes back');
  await db.close();
}

// ---------------------------------------------------------------- branches, projects, accounts
console.log('\nbranches, projects and accounts');
{
  const db = await build();
  const { saga, answers } = makeSaga({ words: 8600, seed: 'r4-branch', books: 2 });
  await actAs(db, U);
  const nodes = await loadSaga(db, saga, { project: P, user: U, as: 'chapter' });
  const nodesY = await loadSaga(db, saga, { project: PY, user: U, as: 'chapter', fresh: true }); // the same story again, in another project
  const B = 'bbbbbbbb-0000-4000-8000-000000000001', B2 = 'bbbbbbbb-0000-4000-8000-000000000002';
  const X = answers.change.entity, x = nodes.get(X.toLowerCase());
  const snapshot = async (branch) => JSON.stringify([
    await rows(db, 'select * from entity_scenes($1, $2, $3)', [P, branch, x]), await rows(db, 'select * from entity_timeline($1, $2, $3)', [P, branch, x]),
    await rows(db, 'select * from knowledge_as_of($1, $2, $3)', [P, branch, nodes.get(answers.knowledge[0].character.toLowerCase())])]);
  const main = await snapshot(null);
  ok(await snapshot(B) === main, 'a branch with nothing in it sees exactly the main story');

  const scenes = await rows(db, 'select * from entity_scenes($1, null, $2)', [P, x]);
  const gone = scenes[0], moved = scenes[1];
  const insert = (table, row) => rows(db, `insert into ${table} (${Object.keys(row).join(', ')}) values (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row).map((v) => (v && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : v)));
  const copy = async (table, id, change) => { const [r] = await rows(db, `select * from ${table} where id = $1`, [id]); delete r.id; delete r.created_at; delete r.updated_at; return (await insert(table, { ...r, branch_id: B, supersedes_id: id, ...change }))[0]; };
  // In the branch: X is not in one scene, and X goes by another name.
  for (const id of gone.edge_ids) await copy('graph_edges', id, { status: 'dismissed' });
  const renamed = await copy('graph_nodes', x, { label: 'Character-950', cast_id: null });
  const inB = await rows(db, 'select * from entity_scenes($1, $2, $3)', [P, B, x]);
  ok(same(inB.map((r) => r.source_id), scenes.slice(1).map((r) => r.source_id)), 'what a branch changes is changed there, and only that');
  ok(same(inB.map((r) => r.event_id), (await rows(db, 'select * from entity_scenes($1, $2, $3)', [P, B, renamed.id])).map((r) => r.event_id)), 'the replaced name and its replacement are one character in the branch');
  const other = (await rows(db, `select * from entity_timeline($1, null, $2) where what = 'acts' and event_id <> $3`, [P, x, gone.event_id]))[0];
  ok((await rows(db, 'select with_label from entity_timeline($1, $2, $3) where edge_id = $4', [P, B, other.with_id, other.edge_id]))[0]?.with_label === 'Character-950', 'and others meet them under the new name');
  ok(await snapshot(null) === main, 'the main story answers exactly as before, row for row');
  ok((await rows(db, 'select * from entity_scenes($1, null, $2)', [P, renamed.id])).length === 0, 'and does not know the branch\'s row');
  ok(await snapshot(B2) === main, 'nor does another branch');
  // A row only the branch has.
  const [extra] = await insert('graph_nodes', { user_id: U, project_id: P, branch_id: B, node_type: 'character', label: 'Character-951', source: 'manual' });
  await insert('graph_edges', { user_id: U, project_id: P, branch_id: B, from_node_id: extra.id, to_node_id: moved.event_id, event_id: moved.event_id, edge_type: 'PRESENT_AT', source: 'manual' });
  ok((await rows(db, 'select * from entity_scenes($1, $2, $3)', [P, B, extra.id])).length === 1 && !(await rows(db, 'select * from entity_scenes($1, null, $2)', [P, extra.id])).length, 'somebody who exists only in the branch is found only there');
  const [late] = await insert('graph_nodes', { user_id: U, project_id: P, node_type: 'character', label: 'Character-952', source: 'manual' });
  await insert('graph_edges', { user_id: U, project_id: P, from_node_id: late.id, to_node_id: moved.event_id, event_id: moved.event_id, edge_type: 'PRESENT_AT', source: 'manual' });
  ok((await rows(db, 'select * from entity_scenes($1, $2, $3)', [P, B, late.id])).length === 1, 'what is added to the main story later is in the branch too');
  await copy('graph_nodes', late.id, { status: 'dismissed' });
  ok(!(await rows(db, 'select * from entity_scenes($1, $2, $3)', [P, B, late.id])).length && (await rows(db, 'select * from entity_scenes($1, null, $2)', [P, late.id])).length === 1, 'unless the branch lets them go, and then their scenes go with them');

  // Projects: the same names, the same text, two projects.
  const y = nodesY.get(X.toLowerCase());
  const calls = [['entity_scenes', [PY, null, x]], ['entity_timeline', [PY, null, x]], ['knowledge_as_of', [PY, null, nodes.get(answers.knowledge[0].character.toLowerCase())]]];
  let leaked = 0;
  for (const [fn, args] of calls) leaked += (await rows(db, `select * from ${fn}($1, $2, $3)`, args)).length;
  ok(leaked === 0, 'a character asked for in the wrong project: nothing');
  const own = await rows(db, 'select source_id from entity_scenes($1, null, $2)', [PY, y]);
  const inP = new Set(saga.scenes.map((s) => s.id));
  ok(own.length === scenes.length && !own.some((r) => inP.has(r.source_id)), 'in the right one, only that project\'s scenes');
  ok(!(await rows(db, 'select source_id from terms_scenes($1, null, $2)', [PY, [X]])).some((r) => inP.has(r.source_id)), 'for the words too');
  const stray = await rows(db, 'select side from entity_scenes($1, null, $2, null, $3)', [PY, y, saga.scenes[0].id]);
  ok(stray.length === own.length && stray.every((r) => r.side === null), 'a starting scene from another project orders nothing, and says so');
  const foreign = (await rows(db, `select (select count(*) from record_nodes($1, null) r where r.project_id <> $1)
    + (select count(*) from record_edges($1, null) r join graph_edges e on e.id = r.id where e.project_id <> $1) as n,
    (select count(*) from record_nodes($1, null)) as own`, [PY]))[0];
  ok(Number(foreign.n) === 0 && Number(foreign.own) > 0, 'the record itself holds one project\'s rows only');
  await actAs(db, U2);
  let seen = 0;
  for (const [fn, args] of [['story_order', [P]], ['entity_scenes', [P, null, x]], ['entity_timeline', [P, null, x]], ['terms_scenes', [P, null, [X]]], ['record_nodes', [P, null]], ['record_edges', [P, null]]]) seen += (await rows(db, `select * from ${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args)).length;
  ok(seen === 0, 'another account sees nothing of it');
  ok((await rows(db, 'select * from story_order($1)', [PX])).length === 0, 'and an empty project is empty');

  // Read only: no lookup writes a row.
  await db.exec('reset role');
  const after0 = (await rows(db, fs.readFileSync(fileURLToPath(new URL('../checks/20261220_after.sql', import.meta.url)), 'utf8').replace(/from pg_indexes[^;]*?hnsw%'/, 'from generate_series(1, 1)'))).map((r) => r.ok);
  ok(after0.length === 5 && after0.every(Boolean), 'the check to run after pasting says ok (its index row is not testable here)');
  const vol = await rows(db, `select proname from pg_proc where pronamespace = 'public'::regnamespace and proname in ('story_order','story_side','record_nodes','record_edges','record_entity','entity_scenes','knowledge_as_of','entity_timeline','terms_scenes') and provolatile = 's' and not prosecdef`);
  ok(vol.length === 9, 'all nine are read-only and run as the caller');
  const open = await rows(db, `select proname from pg_proc where pronamespace = 'public'::regnamespace and proname = any ($1) and has_function_privilege('anon', oid, 'execute')`, [vol.map((r) => r.proname)]);
  ok(open.length === 0, 'and nobody signed out may call any of them');

  // ---- backing it out
  const reverse = fs.readFileSync(fileURLToPath(new URL('../reverse/20261220_query_layer_reverse.sql', import.meta.url)), 'utf8');
  ok(await db.exec(reverse).then(() => false, (e2) => db.exec('rollback').then(() => /belong to a branch|replace/.test(e2.message))), 'the reverse script refuses while a branch replaces something');
  await db.exec(`delete from graph_edges where branch_id is not null; delete from graph_nodes where branch_id is not null`);
  const [before] = await rows(db, 'select (select count(*) from graph_nodes)::int n, (select count(*) from graph_edges)::int e');
  await db.exec(reverse);
  const [after] = await rows(db, 'select (select count(*) from graph_nodes)::int n, (select count(*) from graph_edges)::int e');
  ok(same(before, after) && (await rows(db, `select 1 from pg_proc where proname = 'entity_scenes'`)).length === 0, 'and otherwise takes the functions away and no rows');
  await db.exec(sqlFile(R4));
  ok((await rows(db, `select 1 from pg_proc where proname = 'entity_scenes'`)).length === 1, 'and the migration goes back on');
  await db.close();
}
{
  const db = await freshDb();
  ok(await db.exec(sqlFile(R4)).then(() => false, (e) => /Run 20261219/.test(e.message)), 'without the reading record it stops, and says what to run first');
  await db.exec(sqlFile(R3));
  ok(await db.exec(sqlFile(R4)).then(() => false, (e) => /Run 20261210b/.test(e.message)), 'the same without the rulings');
  await db.close();
}

if (timings.length) {
  console.log('\ntimings in ms (PGlite: Postgres compiled to run inside Node on this machine, through row-level security)');
  for (const t of timings) console.log(`  ${t.size.padEnd(8)} ${t.name.padEnd(24)} ${String(t.calls).padStart(4)} calls   median ${t.median.toFixed(0).padStart(5)}   worst ${t.worst.toFixed(0).padStart(5)}${t.median > 1000 ? '   OVER ONE SECOND' : ''}`);
}
done();
