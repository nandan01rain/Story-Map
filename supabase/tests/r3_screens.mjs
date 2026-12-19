// Impact build R3, step 7: what both confirmation screens share (mobile/src/lib/readingRecord.ts, and reading-kit.js
// generated from it), run against the real migration in an in-memory Postgres. Synthetic names only.
// Run: cd supabase/tests && node --experimental-transform-types --no-warnings r3_screens.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import * as RK from '../../mobile/src/lib/readingRecord.ts';
import { actAs, fakeSupabase, freshDb, grantAll, P, R3, sqlFile, tally, U } from './r3_db.mjs';

const { ok, done } = tally();
let same = true; try { execFileSync(process.execPath, ['../../scripts/build-reading-kit.mjs', '--check'], { stdio: 'pipe' }); } catch { same = false; }
ok(same, 'reading-kit.js (the web) is exactly what the phone\'s file builds to');

const db = await freshDb(); await db.exec(sqlFile(R3));
const T = ['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002'];
const TEXT = 'Character-101 waits at Place-101.\n\nCharacter-102 strikes Character-101 hard. Character-103 learns that the gate\nis open.';
for (const [i, id] of T.entries()) {
  await db.query('insert into public.treatments (id, user_id, project_id, title, position) values ($1, $2, $3, $4, $5)', [id, U, P, `Scene ${i + 1}`, i]);
  await db.query("insert into public.treatment_versions (treatment_id, user_id, project_id, content, status) values ($1, $2, $3, $4, 'live')", [id, U, P, TEXT]);
}
await db.query("insert into public.storyboard_cast (user_id, project_id, name) values ($1, $2, 'Character-101')", [U, P]);
await grantAll(db); await actAs(db, U);
const sb = fakeSupabase(db);
const q = async (sql) => (await db.query(sql)).rows;
const cast = (await q('select id from public.storyboard_cast'))[0].id;
const read = async (id, roster = {}) => {
  const hash = (await q(`select source_hash from public.reading_sources('${P}', '${id}')`))[0].source_hash;
  const ent = (kind, name, quote) => ({ kind, name, quote, confidence: 0.9, node_id: null, cast_id: null, ...(roster[name] ?? {}) });
  return (await sb.rpc('record_reading', { p: {
    project_id: P, branch_id: null, source_type: 'treatment', source_id: id, source_hash: hash, model: 'custom:m', title: 'x', found: 7, kept: 7, discarded: 0,
    entities: [ent('character', 'Character-101', 'Character-101 waits at Place-101'), ent('character', 'Character-102', 'Character-102 strikes Character-101'), ent('character', 'Character-103', 'Character-103 learns that the gate'), ent('location', 'Place-101', 'waits at Place-101')],
    interactions: [{ from: 'Character-102', to: 'Character-101', type: 'other', valence: 'ambiguous', description: 'A blow.', quote: 'Character-102 strikes Character-101 hard', confidence: 0.9 }],
    facts: [{ kind: 'learned', description: 'The gate is open.', quote: 'Character-103 learns that the gate\nis open', fact_key: 'learned:1', known_by: ['Character-103', 'Character-102'], certainty: 'confirmed', confidence: 0.9 }],
  } })).error;
};
const mine = { 'Character-101': { cast_id: cast } };
ok(!(await read(T[0], mine)) && !(await read(T[1], mine)), 'two scenes recorded');

console.log('A. what the screen shows');
let s = await RK.loadScene(sb, P, { type: 'treatment', id: T[0] });
ok(s.text === TEXT && s.title === 'Scene 1' && !s.error, 'the scene\'s own text beside it');
ok(JSON.stringify(s.groups.map((g) => [g.kind, g.items.length])) === JSON.stringify([['character', 3], ['location', 1], ['interaction', 1], ['learned', 1]]), 'grouped: people, places, what passes, what is learnt', JSON.stringify(s.groups.map((g) => [g.kind, g.items.length])));
const item = (text, scene = s) => scene.groups.flatMap((g) => g.items).find((i) => i.text.startsWith(text));
ok(item('Character-101').newName === null && item('Character-102 and').description === 'A blow.' && item('Character-102').newName.name === 'Character-102', 'the writer\'s own character is not called new; an unknown one is');
ok(item('The gate').learners.map((l) => l.name).sort().join() === 'Character-102,Character-103', 'and who learnt it');
let w = (await RK.loadWaiting(sb, P)).waiting;
ok(w[T[0]].waiting === 6 && w[T[1]].waiting === 6 && s.groups.flatMap((g) => g.items).length === 6, 'the count beside a scene is the number of things on its screen');
const marked = RK.paragraphs(TEXT, 'Character-103 learns that the gate\nis open');
ok(marked.filter((x) => x.has).length === 2 && marked.flatMap((x) => x.parts).filter((x) => x.on).map((x) => x.text).join('|') === 'Character-103 learns that the gate|is open', 'a quote that runs over a line break is marked on both lines');
ok(RK.paragraphs(TEXT, '').every((x) => !x.has) && RK.paragraphs(TEXT, 'not in it').every((x) => !x.has) && RK.paragraphs('', '').length === 0, 'nothing chosen, nothing marked');

console.log('B. what is sent');
const marks = {
  [item('Character-102').id]: { decision: 'confirm', edit: { label: 'Character-202' } },
  [item('Character-102 and').id]: { decision: 'confirm', edit: { interaction_type: 'confrontation', valence: 'negative' } },
  [item('Place-101').id]: { decision: 'dismiss', notAName: true, edit: { label: 'ignored' } },
};
const batch = RK.decisionsFor(s.groups, marks);
ok(batch.length === 4 && !JSON.stringify(batch).includes('ignored'), 'a rename is sent with the yes; what is dropped takes its edits with it', JSON.stringify(batch));
const changed = item('Character-102 and').id;
ok(JSON.stringify(RK.decisionsFor(s.groups, { [changed]: { decision: 'dismiss', edit: { valence: 'positive' } } })) === JSON.stringify([{ table: 'edge', id: changed, decision: 'dismiss' }]), 'changed and then dropped: only the drop is sent');
ok(await RK.saveDecisions(sb, P, batch) === null, 'saved together');
s = await RK.loadScene(sb, P, { type: 'treatment', id: T[0] });
ok(item('Character-202').kept && item('Character-202 and').type === 'confrontation' && item('Character-202 and').kept && !item('Place-101'), 'the screen then shows what was decided');
ok(!item('The gate').kept && !item('Character-103').kept, 'and what was not marked still waits: nothing else was confirmed');
const roster = (await sb.rpc('reading_roster', { p_project_id: P, p_branch_id: null })).data;
ok(roster.find((r) => r.name === 'Character-202')?.aliases.includes('Character-102') && !roster.some((r) => r.name === 'Place-101'), 'a renamed character keeps the name the scenes use, so it is not offered again; a refused name is gone');
const lone = item('The gate').learners.find((l) => l.name === 'Character-202');
ok(await RK.saveDecisions(sb, P, [{ table: 'edge', id: lone.id, decision: 'dismiss' }]) === null && await RK.saveDecisions(sb, P, [{ table: 'node', id: item('The gate').id, decision: 'confirm' }]) === null, 'one learner taken off, then the fact kept');
s = await RK.loadScene(sb, P, { type: 'treatment', id: T[0] });
ok(item('The gate').learners.map((l) => l.name).join() === 'Character-103' && item('Character-103').newName === null, 'the one taken off stays off; keeping the fact makes the other somebody');
ok(/Same as/.test(await RK.saveDecisions(sb, P, [{ table: 'node', id: (await q("select id from public.graph_nodes where label = 'Character-103'"))[0].id, decision: 'confirm', edit: { label: 'Character-202' } }])), 'renaming onto a name already taken says to fold them instead');
ok(await RK.foldName(sb, P, (await q("select id from public.graph_nodes where label = 'Character-103'"))[0].id, { node_id: null, cast_id: cast }) === null, 'folding a name into one of the writer\'s characters');
s = await RK.loadScene(sb, P, { type: 'treatment', id: T[0] });
ok(!item('Character-103') && item('The gate').learners.map((l) => l.name).join() === 'Character-101', 'what was read about it is now about them');
await db.exec("update public.graph_nodes set needs_review = true where node_type = 'fact' and status = 'confirmed'");
s = await RK.loadScene(sb, P, { type: 'treatment', id: T[0] }); w = (await RK.loadWaiting(sb, P)).waiting;
ok(item('The gate').gone && w[T[0]].gone === 1, 'a kept item whose line has gone is brought back to the writer');

console.log('C. the trial: what was thrown away');
ok(s.trial === null, 'a scene read without a trial has nothing to show');
const hash0 = (await q(`select source_hash from public.reading_sources('${P}', '${T[0]}')`))[0].source_hash;
await sb.rpc('claim_reading', { p_project_id: P, p_branch_id: null, p_source_type: 'treatment', p_source_id: T[0], p_hash: hash0, p_model: 'custom:m' });
const dropped = [
  { part: 'characters', item: { name: 'Character-104', known_as: '', quote: 'Character-104 stands there' }, why: 'quote not in the scene' },
  { part: 'interactions', item: { from: 'Character-101', to: 'Character-102', what: 'A look.', quote: 'x' }, why: 'a second one between the same two people' },
  { part: 'facts', item: { what: 'The gate is shut.', quote: 'the gate is shut' }, why: 'quote not in the scene' },
  { part: 'facts', item: { what: '', quote: '' }, why: 'says nothing' },
];
await sb.from('scene_reads').update({ status: 'read', trial: { replies: ['{"as":"it came"}'], dropped } }).eq('source_id', T[0]);
s = await RK.loadScene(sb, P, { type: 'treatment', id: T[0] });
ok(s.trial.dropped.length === 4 && RK.droppedWords(s.trial.dropped[0]).text === 'Character-104' && RK.droppedWords(s.trial.dropped[1]).text === 'Character-101 and Character-102: A look.' && RK.droppedWords(s.trial.dropped[2]).quote === 'the gate is shut', 'a trial scene shows each, in words, with the quote it gave');
const a1 = await RK.saveShouldHave(sb, s.trial, 2, true);
const a2 = await RK.saveShouldHave(sb, a1.trial, 1, true);
s = await RK.loadScene(sb, P, { type: 'treatment', id: T[0] });
ok(!a1.error && !a2.error && s.trial.dropped.map((d) => !!d.shouldHave).join() === 'false,true,true,false' && s.trial.replies[0] === '{"as":"it came"}', 'the writer\'s "should have been kept" is saved, beside the answer as it came');
ok(!s.groups.flatMap((g) => g.items).some((i) => i.text.includes('shut')), 'and puts nothing in the record');
const file = await RK.trialFile(sb, P, 'custom:m'), got = JSON.parse(file.body);
ok(file.name === 'trial-custom_m.json' && got.scenes.length === 1 && got.scenes[0].text === TEXT && got.scenes[0].replies.length === 1 && got.scenes[0].thrown_away.filter((d) => d.shouldHave).length === 2 && got.scenes[0].taken.some((i) => i.writer === 'refused') && got.scenes[0].taken.some((i) => i.writer === 'kept'), 'the private file has the scene, the answer, what was kept, refused and thrown away', JSON.stringify(got.counts));
ok(got.counts.shouldHave === 2 && got.counts.lostToWording === 1 && Math.abs(got.counts.share - 1 / (got.counts.kept + 2)) < 1e-9 && !/Character|gate/.test(JSON.stringify(got.counts) + file.line), 'its counts separate what the word check lost, and hold no text at all', file.line);
const kept1 = { groups: [{ items: [{ kept: true }, { kept: true }] }], trial: { dropped: [{ why: 'quote not in the scene', shouldHave: true }] } };
ok(/More than a quarter/.test(RK.trialLine(RK.trialCounts([kept1]))) && !/More than a quarter/.test(RK.trialLine(RK.trialCounts([{ ...kept1, groups: [{ items: Array(9).fill({ kept: true }) }] }]))), 'over a quarter of the real items lost is said; under it is not');
ok(/No trial scenes/.test((await RK.trialFile(sb, P, 'custom:other')).error), 'another model has no file');
const bw = RK.bulkWords(17);
ok(/\b17 items\b/.test(bw.ask) && /\b17\b/.test(bw.yes) && /without looking/.test(bw.ask) && /Nothing is saved/.test(bw.why), 'marking many at once gives the count first, and says nobody has looked');
const phone = fs.readFileSync('../../mobile/src/screens/SceneRecordScreen.tsx', 'utf8'), page = fs.readFileSync('../../studio.html', 'utf8');
ok(/onPress=\{keepRest\}/.test(phone) && /text: 'Cancel', style: 'cancel' \},\s*\{ text: w\.yes/.test(phone) && /rest\.onclick = \(\) => \{ RD\.bulk = true; drawRecord\(\); \$\('#rs-no'\)\.focus\(\)/.test(page) && !/btn solid" id="rs-(rest|yes)/.test(page), 'both apps ask before doing it, with Cancel to hand, and it is never the main button');

console.log('D. the loop');
const run = async (replies, over = {}) => {
  const said = [], sent = []; let i = 0;
  const end = await RK.runReading({ body: {}, stopped: () => false, sleep: async () => {}, tick: (x) => said.push(x.line), ...over, next: async (b) => { sent.push(b); const r = replies[Math.min(i++, replies.length - 1)]; return r.error ? { data: null, error: r.error } : { data: r, error: null }; } });
  return { end, said, sent };
};
const sc = { type: 'treatment', id: 'x', title: 'Scene 1' };
let r = await run([{ scene: sc, kept: 6, discarded: 1, left: 1, waitMs: 0 }, { left: 1, waitMs: 3000, why: 'minute' }, { scene: sc, failed: 'too long', left: 0, waitMs: 0 }, { done: true, left: 0 }]);
ok(r.end.line === 'Done: 1 scene read, 1 not (the reason is beside each).' && !r.end.running && r.said.includes('Waiting 3 seconds, to stay inside the limits.') && r.said.includes('Waiting 2 seconds, to stay inside the limits.'), 'reads, waits with a countdown, says what failed, and ends');
r = await run([{ error: 'The key was refused.' }]);
ok(r.sent.length === 1 && r.end.line === 'The key was refused.', 'an error stops it and is said as it is');
r = await run([{ left: 9, waitMs: 5_400_000, why: 'day' }]);
ok(r.sent.length === 1 && /daily limit.*1 hour 30 minutes/.test(r.end.line), 'a daily limit stops it and says when to come back', r.end.line);
r = await run([{ left: 9, waitMs: 60_000, why: 'minute', slowed: true }]);
ok(r.sent.length === 5 && /too fast/.test(r.end.line), 'a provider that keeps refusing is left alone after five');
let stop = false; r = await run([{ scene: sc, kept: 1, left: 5, waitMs: 60_000 }], { stopped: () => stop, sleep: async () => { stop = true; } });
ok(r.sent.length === 1 && /Paused/.test(r.end.line), 'pause is heard within a second, even in a long wait');
r = await run([{ scene: sc, failed: 'no', left: 1 }, { done: true }], { body: { retry: true, picks: [sc] } });
ok(r.sent[0].retry === true && r.sent[1].retry === false, '"try again" covers one call, never a loop');

console.log('E. without the migration');
const bare = fakeSupabase(await freshDb());
ok(/20261219_reading_record\.sql/.test((await RK.loadWaiting(bare, P)).error) && /20261219_reading_record\.sql/.test((await RK.loadScene(bare, P, { type: 'treatment', id: T[0] })).error), 'the screens say which file to paste');
done();
