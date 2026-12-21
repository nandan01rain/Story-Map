// Impact build R6, the database half: what 20261220c_change_check.sql holds, whoever calls it. In memory, synthetic text only.
// Run: cd supabase/tests && node r6_changes.mjs
import { randomUUID } from 'node:crypto';
import { chunkText } from '../functions/assistant/chunk.ts';
import { TABLES, upsertOptions } from '../../mobile/src/lib/restoreTables.ts';
import { actAs, P, PX, PY, sqlFile, tally, U, U2 } from './r3_db.mjs';
import { all, asBranch, changesDb, one, R6, read, readyDb, storyIn } from './r6_db.mjs';

const { ok, done } = tally();
const says = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
const J = JSON.stringify;
const NAME = 'Character-017';

// ---------------------------------------------------------------- A. the migration
console.log('A. the migration itself');
{
  const bare = await changesDb({ without: R6 });
  await bare.exec('drop function public.arcs_for_check(uuid, uuid, uuid, numeric, uuid, boolean, int)');
  ok(/Run 20261220b_arcs.sql first/.test(await says(bare.exec(sqlFile(R6)))) && (await one(bare, "select to_regclass('public.changes') as t")).t === null, 'without R5 it stops, and nothing was changed');
  await bare.close();
}
const db = await readyDb();
const q = (sql, params) => all(db, sql, params), row = (sql, params) => one(db, sql, params);
await db.exec('reset role');
ok((await says(db.exec(sqlFile(R6)))) === '', 'a second run changes nothing and does not fail');
if (process.env.R7) await db.exec(sqlFile('20261221_branches.sql')); // an older one pasted again puts older functions back: its header says so
const after = await q(read('checks/20261220c_after.sql'));
ok(after.length === 6 && after.every((r) => r.ok), 'the after-paste check says true on every row', J(after));
await actAs(db, U);

const { saga, answers, named, arcIds } = await storyIn(db);
const away = await storyIn(db, { project: PY, fresh: true, made: { saga, answers } });
const S = saga.scenes, X = named(NAME), T = answers.change.from_story_time, can = answers.change;
const byId = new Map(S.map((s) => [s.id, s]));
const scenesOf = (rows) => [...new Set(rows.map((r) => r.source_id))].sort().join();
const sorted = (ids) => [...new Set(ids)].sort().join();
const planted = (extra = {}) => ({ project_id: P, branch_id: null, words: can.text, names: [{ id: X, label: NAME, how: 'gone' }], applies_from: 'time', applies_from_story_time: T, ...extra });
const save = async (p) => (await row('select save_change($1::jsonb) as id', [J(p)])).id;

// ---------------------------------------------------------------- B. a change, in the writer's words
console.log('B. writing a change down');
const change = await save(planted());
ok(!!change && (await row('select words from changes where id = $1', [change])).words === can.text, 'a change is kept in the words it was given');
ok((await row("select count(*)::int n from decisions where kind <> 'x'")).n === 0 && (await row('select count(*)::int n from rulings')).n === 0, 'it is not a ruling, and nothing is put in the decision record');
ok(/kept as you wrote it/.test(await says(db.query("update changes set words = 'other words' where id = $1", [change]))), 'its words cannot be changed afterwards');
ok((await says(db.query('update changes set retired_at = now() where id = $1', [change]))) === '' && (await says(db.query('update changes set retired_at = null where id = $1', [change]))) === '', 'it can be set aside and brought back');
ok((await db.query('delete from changes where id = $1', [change])).affectedRows === 0, 'it cannot be deleted');
ok(/not in this project/.test(await says(save(planted({ names: [{ id: away.named(NAME), label: NAME, how: 'gone' }] })))), "another project's character is refused");
ok(/not in this project/.test(await says(save(planted({ names: [{ id: X, label: NAME, how: 'dead' }] })))), 'so is a way of changing nobody defined');
ok((await says(save(planted({ words: '   ' })))) !== '' && (await says(save(planted({ applies_from_story_time: null })))) !== '', 'blank words are refused, and "from a story time" with no time');
ok(/not in this project/.test(await says(save(planted({ applies_from: 'scene', applies_from_story_time: null, applies_source_type: 'treatment', applies_source_id: randomUUID() })))), 'and a scene that is not there');
const who = await q('select * from change_names($1, null, $2)', [P, `${NAME} never goes back to Place-004.`]);
ok(who.map((r) => r.label).join() === `${NAME},Place-004` && who.every((r) => r.total === 2), 'the names in the words are found for the writer to mark', J(who));
ok((await q('select * from change_names($1, null)', [P])).length > 20, 'and every name can be listed to add one that is not in the words');

// ---------------------------------------------------------------- C. what the first net asks
console.log('C. what the first net asks');
const there = await q('select * from change_scenes($1, null, $2::uuid[], $3)', [P, [X], T]);
const from = there.filter((r) => r.side === null || r.side >= 0);
ok(scenesOf(from) === sorted(can.affected.layer1_scenes), `every scene they are in from there on, and no other (${can.affected.layer1_scenes.length})`, `${scenesOf(from)}`);
ok(can.not_affected.scenes.length > 5 && can.not_affected.scenes.includes(can.not_affected.decoy_flashback) && !can.not_affected.scenes.some((id) => there.some((r) => r.source_id === id)), 'none from before it, not even the flashback told later');
ok(there.every((r) => r.quotes.every((x) => byId.get(r.source_id).content.includes(x))), 'each with its own words');
const lessons = await q('select * from change_lessons($1, null, $2::uuid[], $3)', [P, [X], T]);
const taught = answers.knowledge.filter((k) => k.from === NAME && k.story_time >= T);
ok(taught.length > 0 && J(lessons.map((l) => `${l.knower_label}|${l.source_id}`).sort()) === J(taught.map((k) => `${k.character}|${k.scene_id}`).sort()), `who learns something from them after that: ${taught.length}`, J(lessons.map((l) => l.knower_label)));
ok(lessons.every((l) => l.knower_names.includes(l.knower_label) && byId.get(l.source_id).content.includes(l.quote)), 'with the line it is learnt in');
const OBJ = S.filter((s) => s.story_time >= T).map((s) => s.content.match(/Object-\d{3}/)?.[0]).find(Boolean), holds = new RegExp(`\\b${OBJ}\\b`);
const words = await q('select * from change_terms($1, null, $2::text[], $3)', [P, [OBJ, OBJ.toLowerCase()], T]);
const holding = S.filter((s) => s.story_time >= T && holds.test(s.content));
ok(holding.length > 0 && S.some((s) => s.story_time < T && holds.test(s.content)) && scenesOf(words) === sorted(holding.map((s) => s.id)) && words.every((r) => r.line.includes(OBJ) && byId.get(r.source_id).content.includes(r.line)), `where words still stand from there on (${holding.length}), each with its whole sentence, as it is written`, J(words.slice(0, 2)));
await db.query("insert into documents (id, user_id, project_id, title, type, content) values (gen_random_uuid(), $1, $2, 'Placeholder bible', 'Master Bible', $3 || ' lies in Place-001. It is old.'), (gen_random_uuid(), $1, $2, 'Old bible', 'Archive', $3 || ' is gone.')", [U, P, OBJ]);
await db.query("update documents set status = 'retired' where type = 'Archive'");
const withDocs = await q('select * from change_terms($1, null, $2::text[], $3)', [P, [OBJ], T]);
ok(withDocs.at(-1).source_type === 'document' && withDocs.at(-1).line === `${OBJ} lies in Place-001.` && withDocs.filter((r) => r.source_type === 'document').length === 1, 'documents are looked in too, last; a retired one is not');

// Known some other way as well: then it does not hang on them.
{
  const k = lessons[0], e = await row("select * from graph_edges where project_id = $1 and edge_type = 'KNOWS_ABOUT' and quote = $2 limit 1", [P, k.quote]);
  const other = S.find((s) => s.story_time < T), [node, edge] = [randomUUID(), randomUUID()];
  const copy = async (t, id, over, from) => {
    const r = { ...(await row(`select to_jsonb(x) as r from ${t} x where id = $1`, [from])).r, id, ...over };
    const cols = (await q("select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER'", [t])).map((c) => `"${c.c}"`).join(', ');
    await db.query(`insert into ${t} (${cols}) select ${cols} from jsonb_populate_record(null::${t}, $1::jsonb)`, [J(r)]);
  };
  await copy('graph_nodes', node, { source_id: other.id, item_key: `elsewhere-${node}` }, e.to_node_id);
  await copy('graph_edges', edge, { to_node_id: node, source_id: other.id, quote: 'A line that names nobody.', item_key: `elsewhere-${edge}` }, e.id);
  ok((await row('select count(*)::int n from graph_edges where id = $1', [edge])).n === 1 && (await q('select * from change_lessons($1, null, $2::uuid[], $3)', [P, [X], T])).find((l) => l.quote === k.quote).known_otherwise === true && lessons[0].known_otherwise === false, 'a thing the same person also learns in a line that does not name them is marked so');
  await db.exec('reset role'); await db.query('delete from graph_edges where id = $1', [edge]); await db.query('delete from graph_nodes where id = $1', [node]); await actAs(db, U);
}

// ---------------------------------------------------------------- D. coverage
console.log('D. what a check stands on');
const cover = async (time = T) => (await row('select change_coverage($1, null, $2) as c', [P, time])).c;
const c0 = await cover();
ok(c0.scenes.total === S.length && c0.parts.map((p) => p.part).join() === 'B1,B2' && c0.parts.reduce((n, p) => n + p.scenes, 0) === S.length, 'every scene is counted, book by book', J(c0.parts));
ok(c0.arcs.confirmed === answers.arcs.length && c0.arcs.unconfirmed === 0 && c0.parts.every((p) => p.asked === p.scenes && p.kept === p.scenes), 'arcs kept, and every scene asked about', J(c0.arcs));
const [a1] = Object.values(arcIds);
await db.query('update arcs set confirmed = false where id = $1', [a1]);
ok((await cover()).arcs.unconfirmed === 1, 'an arc nobody has kept yet is counted as that');
await db.query('update arcs set confirmed = true where id = $1', [a1]);
{
  // The second book asked about, then half rewritten; three scenes unmarked.
  const b2 = S.filter((s) => s.book === 2), edited = b2.slice(0, 3);
  for (const s of edited) await db.query("update treatment_versions set content = content || ' One more sentence.' where treatment_id = $1", [s.id]);
  const free = S.slice(2, 5);
  await db.query('update treatments set story_time = null where id = any ($1)', [free.map((s) => s.id)]);
  const c = await cover();
  ok(c.parts[1].asked === b2.length - 3 && c.parts[0].asked === c.parts[0].scenes, 'a scene rewritten since it was asked about counts as not asked', J(c.parts));
  ok(c.scenes.carried === 3 && c.scenes.marked === S.length - 3 && c.scenes.unknown === 0, 'a time carried on from the scene before is counted apart from one the writer marked', J(c.scenes));
  await db.query('update treatments set story_time = null where project_id = $1', [P]);
  const none = await cover();
  ok(none.scenes.unknown === S.length && none.scenes.cannot_tell === S.length && none.scenes.from_there === 0, 'with no times marked anywhere, every scene is one that cannot be told', J(none.scenes));
  for (const s of S) await db.query('update treatments set story_time = $2 where id = $1', [s.id, s.story_time]);
  for (const s of edited) await db.query('update treatment_versions set content = $2 where treatment_id = $1', [s.id, s.content]);
}
ok(c0.scenes.indexed === 0, 'no scene is in the meaning index yet');
const index = async (s, text) => { for (const c of chunkText(text)) await db.query(`insert into content_chunks (user_id, project_id, source_type, source_id, source_title, chunk_index, content, content_hash, embedding) values ($1, $2, 'scene', $3, '', $4, $5, 'h', ('[' || repeat('0,', 1023) || '1]')::vector)`, [U, P, s.id, c.index, c.content]); };
const long = { id: S[1].id, content: Array.from({ length: 40 }, (_, i) => `Paragraph ${i} has Character-001 in it.  ${'Placeholder words follow here. '.repeat(6)}`).join('\n\n') };
const rewrite = async (id, text) => await db.query('update treatment_versions set content = $2 where treatment_id = $1', [id, text]);
await rewrite(long.id, long.content); await index(S[0], S[0].content); await index(long, long.content);
ok(chunkText(long.content).length > 2 && (await cover()).scenes.indexed === 2, 'and once one is, it is counted, in one piece or several');
await rewrite(S[0].id, S[0].content + ' One more sentence.'); await rewrite(long.id, long.content.replace('Paragraph 20 has', 'Paragraph 20 had'));
ok((await cover()).scenes.indexed === 0, 'but not once it has been edited since, at its end or in the middle: the index still holds the old words');
await rewrite(S[0].id, S[0].content); await rewrite(long.id, S[1].content);

// ---------------------------------------------------------------- E. a check, piece by piece
console.log('E. a check, piece by piece');
const at = (id) => ({ type: 'treatment', id });
const s1 = byId.get(can.affected.layer1_scenes[0]), quoteOf = (s) => there.find((r) => r.source_id === s.id).quotes[0];
const hit1 = { net: 1, layer: 1, kind: 'direct_contradiction', places: [{ ...at(s1.id), quote: quoteOf(s1) }], question: `${NAME} is here. What happens to this scene?` };
const start = async (o = {}, p = P) => (await row('select start_impact_run($1::jsonb) as r', [J({ project_id: p, branch_id: null, change_id: change, nets: { 1: { ran: true } }, coverage: c0, touched: [], work: [], hits: [hit1], ...o })])).r;
const flags = (c = change, p = P, b = null) => q('select * from impact_flags($1, $2, $3)', [p, b, c]);
const r1 = await start();
let f = await flags();
ok(f.length === 1 && f[0].stands === 'open' && f[0].last && f[0].places[0].there && f[0].places[0].title === s1.title && f[0].open_total === 1, 'what the first net found is there at once, open, with its place and words', J(f));
ok((await row('select status from impact_runs where id = $1', [r1.run])).status === 'done', 'with nothing left to ask, the check is done');
ok(/changed while/.test(await says(start({ hits: [{ ...hit1, places: [{ ...at(s1.id), quote: 'words nobody wrote here' }] }] }))) && (await row('select count(*)::int n from impact_runs where change_id = $1', [change])).n === 1, 'a quote that is not there stops the check whole, and nothing of it is left');
await start();
ok((await flags()).length === 1, 'the same thing found again is the same flag');

const before = byId.get(can.not_affected.decoy_flashback), late = byId.get(can.affected.layer1_scenes[1]);
const piece = (n) => ({ label: `piece ${n}`, scenes: [at(late.id)], state: 'waiting' });
const r2 = await start({ work: [piece(1), piece(2)] });
const claim = async (id) => (await row('select claim_impact_piece($1) as r', [id])).r;
const end = async (p) => (await row('select end_impact_piece($1::jsonb) as r', [J(p)])).r;
const c1 = await claim(r2.run);
ok(c1.n === 0 && c1.piece.label === 'piece 1' && (await claim(r2.run)).busy === true, 'one piece at a time: a second taker is told to wait');
const good = { net: 3, layer: 2, kind: 'knowledge_break', places: [{ ...at(late.id), quote: quoteOf(late) }], evidence: [{ ...at(before.id), quote: before.content.split('. ')[0] }], says: 'They are here.', question: 'Who tells them?', options: ['Someone else'], unsure: '' };
const e1 = await end({ run_id: r2.run, n: 0, state: 'done', model: 'stand-in:m', result: { refused_by_code: 0 }, hits: [good, { ...good, places: [{ ...at(late.id), quote: 'invented words here' }] }, { ...good, evidence: [{ ...at(before.id), quote: 'invented evidence here' }] }] });
ok(e1.left === 1 && e1.refused === 2, 'a piece comes back: one flag kept, two refused for words that are not there', J(e1));
ok((await end({ run_id: r2.run, n: 0, state: 'done', model: 'stand-in:m', hits: [good] })).stale === true, 'a piece cannot come back twice');
ok(/violates check/.test(await (async () => { await claim(r2.run); return says(end({ run_id: r2.run, n: 1, state: 'done', model: 'stand-in:m', hits: [{ ...good, evidence: [], says: 'x' }] })); })()), 'a model with no evidence is refused by the table itself');
const e2 = await end({ run_id: r2.run, n: 1, state: 'failed', model: 'stand-in:m', result: { why: 'its reply did not fit' } });
const run2 = await row('select * from impact_runs where id = $1', [r2.run]);
ok(e2.left === 0 && run2.status === 'done' && run2.work[1].state === 'failed' && run2.work[1].why && run2.models.join() === 'stand-in:m', 'a piece that failed is kept as failed, and the check ends', J(run2.work));
ok((await claim(r2.run)).closed === true, 'a check that is done has no more pieces');
const r3 = await start({ work: [piece(1)] }), r4 = await start({ work: [piece(1)] });
ok((await row('select status from impact_runs where id = $1', [r3.run])).status === 'replaced' && (await claim(r3.run)).closed && (await claim(r4.run)).n === 0, 'checking again takes the place of an unfinished check');
f = await flags();
ok(f.length === 2 && f[0].layer === 1 && f[1].layer === 2 && f.find((x) => x.net === 3).last === false, 'flags an earlier check raised are still shown, and marked as not found this time', J(f.map((x) => [x.net, x.last])));

// ---------------------------------------------------------------- F. closing a flag
console.log("F. closing a flag is the writer's, with a reason");
const [A, B] = f;
const decide = (id, to, reason = '', p = P) => db.query('select decide_flag($1, $2, $3, $4)', [p, id, to, reason]);
const log = () => q("select * from decisions where source_kind = 'flag' order by created_at, kind");
ok(/Say why/.test(await says(decide(A.id, 'dismiss', '  '))) && /Say why/.test(await says(decide(A.id, 'go_ahead'))), 'no reason, no closing, and no going ahead');
ok(/Say why/.test(await says(db.query("update impact_hits set status = 'dismissed', reason = ' ' where id = $1", [A.id]))), 'not even straight on the table');
ok((await says(db.query("update impact_hits set status = 'dismissed' where id = $1", [A.id]))) !== '', 'not even by writing to the table');
ok(/not changed/.test(await says(db.query("update impact_hits set question = 'All is well.' where id = $1", [A.id]))) && (await db.query('delete from impact_hits where id = $1', [A.id])).affectedRows === 0, 'what it says cannot be changed, and it cannot be deleted');
await decide(A.id, 'go_ahead', 'I want them both there.');
f = await flags();
ok(f.find((x) => x.id === A.id).stands === 'open' && f.find((x) => x.id === A.id).going_ahead_reason === 'I want them both there.', '"I am doing it anyway" is kept with the flag, and the flag stays open');
ok((await log()).length === 1 && (await log())[0].kind === 'flag_overridden' && (await log())[0].reason === 'I want them both there.', 'and is in the decision record');
await decide(A.id, 'dismiss', 'They are a ghost here.');
f = await flags();
ok(f.at(-1).id === A.id && f.at(-1).stands === 'dismissed' && f.at(-1).reason === 'They are a ghost here.' && f[0].open_total === 1, 'dismissed with a reason, it goes below the open ones');
ok((await log()).at(-1).kind === 'flag_dismissed' && (await log()).at(-1).quote === quoteOf(s1) && (await log()).at(-1).detail.change === can.text, 'the decision has the reason, the line and the change');
ok(/keeps the reason/.test(await says(db.query("update impact_hits set reason = 'another' where id = $1", [A.id]))), 'the reason it was closed with cannot be rewritten');
await start();
ok((await flags()).find((x) => x.id === A.id).stands === 'dismissed', 'found again word for word, it stays dismissed');
await db.query("update treatment_versions set content = content || ' A far away change.' where treatment_id = $1", [s1.id]);
ok((await flags()).find((x) => x.id === A.id).stands === 'dismissed', 'a change elsewhere in the scene does not bring it back');
const ql = quoteOf(s1);
await db.query('update treatment_versions set content = replace(content, $2, $3) where treatment_id = $1', [s1.id, ql, ql.replace(NAME, `${NAME} slowly`)]);
f = await flags();
const back = f.find((x) => x.id === A.id);
ok(back.stands === 'open' && back.back && back.reason === 'They are a ghost here.' && !back.places[0].there && f[0].open_total === 2, 'a change to the words it rests on does, with the reason it was closed with beside it', J(back));
const listed = await row('select * from changes_list($1, null)', [P]);
ok(listed.open_flags === 2 && listed.closed_flags === 0 && listed.run_status === 'done', 'and the list of changes counts it as open');
await decide(A.id, 'resolve', 'I rewrote the scene.');
f = await flags();
ok(f.find((x) => x.id === A.id).stands === 'resolved' && !f.find((x) => x.id === A.id).back, 'closed again against the new words, it stays closed');
ok((await log()).slice(-2).map((d) => d.kind).sort().join() === 'correction,flag_dismissed' && (await log()).some((d) => d.detail.to === 'resolved' && d.reason === 'I rewrote the scene.'), 'and that is in the record too, as its own entry');
await decide(A.id, 'reopen');
ok((await flags()).find((x) => x.id === A.id).stands === 'open' && (await log()).at(-1).kind === 'correction', 'it can be opened again by hand');
await db.query('update treatment_versions set content = $2 where treatment_id = $1', [s1.id, s1.content]);

// ---------------------------------------------------------------- G. past the API's 1,000 rows
console.log("G. past the API's 1,000 rows");
{
  const big = await readyDb(), made = await storyIn(big, { words: 60_000, seed: 'r6-long', books: 2 });
  const people = (await all(big, "select id from graph_nodes where project_id = $1 and node_type = 'character'", [P])).map((r) => r.id);
  const pageAll = async (sql, params) => { const out = []; for (;;) { const rows = await all(big, sql, [...params, out.length]); out.push(...rows); if (!rows.length || out.length >= rows[0].total) return { out, first: rows.length, total: rows[0]?.total ?? out.length }; } };
  const sc = await pageAll('select * from change_scenes($1, null, $2::uuid[], null, null, $3)', [P, people]);
  ok(sc.total > 1000 && sc.out.length === sc.total && new Set(sc.out.map((r) => r.entity + r.source_id)).size === sc.total, `scenes: ${sc.total} rows, all there and none twice, 1,000 at a time`);
  const tm = await pageAll('select * from change_terms($1, null, $2::text[], null, null, $3)', [P, (await all(big, "select label from graph_nodes where project_id = $1 and node_type = 'character'", [P])).map((r) => r.label)]);
  ok(tm.total > 1000 && new Set(tm.out.map((r) => r.term + r.source_id)).size === tm.total, `words: ${tm.total} rows, the same`);
  const s = made.saga.scenes, cid = (await one(big, 'select save_change($1::jsonb) as id', [J({ project_id: P, words: 'A placeholder change.', applies_from: 'always' })])).id;
  const pairs = s.flatMap((x) => x.content.split(/(?<=\.)\s+/).slice(0, 12).map((l) => ({ net: 1, layer: 1, kind: 'other', places: [{ type: 'treatment', id: x.id, quote: l }], question: 'A placeholder question?' }))).slice(0, 1500);
  await one(big, 'select start_impact_run($1::jsonb) as r', [J({ project_id: P, change_id: cid, nets: {}, coverage: {}, touched: [], work: [], hits: pairs })]);
  const fl = await pageAll('select * from impact_flags($1, null, $2, $3)', [P, cid]);
  ok(fl.total > 1000 && fl.first < fl.total + 1 && new Set(fl.out.map((r) => r.id)).size === fl.total && fl.out[0].open_total === fl.total, `flags: ${fl.total}, every one reachable, and the number still open on every page`);
  await big.close();
}

// ---------------------------------------------------------------- H. other projects, other branches, other accounts
console.log('H. nothing from anywhere else');
const branch = await asBranch(db, randomUUID());
ok((await flags(change, PY)).length === 0 && (await flags(change, P, branch)).length === 0, "another project, or another branch, does not see this one's flags");
ok((await q('select * from changes_list($1, null)', [PY])).length === 0 && (await q('select * from changes_list($1, $2)', [P, branch])).length === 0, 'nor its changes');
ok(/not in this project/.test(await says(start({}, PY))) && /not in this project/.test(await says(start({ branch_id: branch }))), 'nor can a check be begun there');
ok(/not in this project/.test(await says(decide(B.id, 'dismiss', 'x', PY))), 'nor a flag closed from there');
const inPY = new Set((await q('select id from treatments where project_id = $1', [PY])).map((r) => r.id));
const foreign = await says(start({ hits: [{ ...hit1, places: [{ type: 'treatment', id: [...inPY][0], quote: (await row('select content from treatment_versions where treatment_id = $1', [[...inPY][0]])).content.split('. ')[0] }] }] }));
ok(/changed while/.test(foreign), "a flag cannot point at another project's scene, even with its true words");
const bChange = await save(planted({ branch_id: branch }));
ok((await row('select count(*)::int n from changes_list($1, null)', [P])).n === 1 && (await q('select * from changes_list($1, $2)', [P, branch]))[0].id === bChange, "a branch's change is its own");
await actAs(db, U2);
ok((await q('select id from changes')).length === 0 && (await q('select id from impact_hits')).length === 0 && (await flags()).length === 0, 'another account sees none of it');
ok((await says(db.query("insert into changes (user_id, project_id, words) values ($1, $2, 'x')", [U2, P]))) !== '', "and cannot write into somebody else's project");
await actAs(db, U);
const cut = await save(planted()), cutRun = await start({ change_id: cut });
ok((await flags(cut)).length === 1 && cutRun.run && (await flags()).length === 2, 'two changes keep their flags apart');

// ---------------------------------------------------------------- I. backup and restore
console.log('I. a copy in a new project, and back into its own');
{
  const ids = new Map(), keep = TABLES.map(([t]) => t).filter((t) => ['decisions', 'treatments', 'treatment_versions', 'graph_nodes', 'graph_edges', 'documents', 'arcs', 'arc_beats', 'changes', 'impact_runs', 'impact_hits'].includes(t));
  ok(keep.slice(-3).join() === 'changes,impact_runs,impact_hits', 'the three tables are restored after everything they point at, in their own order');
  await decide(A.id, 'dismiss', 'A placeholder reason.');
  const dump = {};
  for (const t of keep) { dump[t] = await q(`select * from ${t} where project_id = $1`, [P]); for (const r of dump[t]) ids.set(r.id, randomUUID()); }
  const swap = (v) => JSON.parse(J(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => (m === P ? PN : ids.get(m) ?? m)));
  const PN = randomUUID();
  await db.exec('reset role'); await db.query("insert into projects values ($1, $2, 'Copy')", [PN, U]); await actAs(db, U);
  const put = async (rows, t) => {
    const cols = (await q("select column_name c, is_generated g from information_schema.columns where table_schema = 'public' and table_name = $1", [t])).filter((c) => c.g === 'NEVER').map((c) => `"${c.c}"`).join(', ');
    const { ignoreDuplicates } = upsertOptions(t);
    for (let i = 0; i < rows.length; i += 400) await db.query(`insert into ${t} (${cols}) select ${cols} from jsonb_populate_recordset(null::${t}, $1::jsonb) on conflict (id) do ${ignoreDuplicates ? 'nothing' : 'update set project_id = excluded.project_id'}`, [J(rows.slice(i, i + 400))]);
  };
  for (const t of keep) await put(swap(dump[t]), t);
  const now = await flags(), then = await flags(ids.get(change), PN);
  const plain = (rows) => J(rows.map((r) => [r.stands, r.kind, r.reason, r.question, r.places.map((p) => [p.quote, p.there]), r.evidence.map((p) => p.quote), r.going_ahead_reason]));
  ok(then.length === now.length && plain(then) === plain(now), `every flag comes back as it stood, closed ones closed with their reasons (${then.length})`, `\n${plain(now)}\n${plain(then)}`);
  ok((await row("select count(*)::int n from decisions where project_id = $1 and source_kind = 'flag'", [PN])).n === (await row("select count(*)::int n from decisions where project_id = $1 and source_kind = 'flag'", [P])).n, 'and putting it back writes no new decisions');
  const again = (await row('select start_impact_run($1::jsonb) as r', [J({ project_id: PN, branch_id: null, change_id: ids.get(change), nets: {}, coverage: {}, touched: [], work: [], hits: swap([hit1]) })])).r;
  ok(!!again.run && (await flags(ids.get(change), PN)).length === then.length && (await flags(ids.get(change), PN)).some((x) => x.stands === 'dismissed' && x.last), 'checked again there, a dismissed flag is known and stays dismissed');
  const was = J((await flags()).map((x) => [x.id, x.stands, x.reason]));
  await decide(A.id, 'reopen'); const later = J((await flags()).map((x) => [x.id, x.stands]));
  for (const t of ['changes', 'impact_runs', 'impact_hits']) await put(dump[t], t);
  ok(J((await flags()).map((x) => [x.id, x.stands])) === later && was !== later, 'an older backup into its own project does not undo what the writer has decided since');
}

// ---------------------------------------------------------------- J. undoing it
console.log('J. backing it out');
await db.exec('reset role');
ok(/hold the writer's own words/.test(await says(db.exec(read('reverse/20261220c_change_check_reverse.sql')))), "it refuses while the writer's words are in there");
await db.exec('rollback');
{
  const bare = await changesDb();
  ok((await says(bare.exec(read('reverse/20261220c_change_check_reverse.sql')))) === '' && (await one(bare, "select to_regclass('public.impact_hits') as t")).t === null, 'with nothing in them, it goes');
  ok((await one(bare, "select count(*)::int n from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'change\\_%' or proname like 'impact\\_%' or proname in ('check_texts', 'words_around', 'decide_flag', 'flags_back', 'save_change', 'put_impact_hits'))")).n === 0, 'and leaves nothing behind');
  ok((await says(bare.exec(sqlFile(R6)))) === '', 'and it can be put in again');
  await bare.close();
}
done();
