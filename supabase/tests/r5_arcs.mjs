// Impact build R5, the database half: what 20261220b_arcs.sql holds, whoever calls it. In memory, synthetic text only.
// Run: cd supabase/tests && node r5_arcs.mjs
import { randomUUID } from 'node:crypto';
import { TABLES, upsertOptions } from '../../mobile/src/lib/restoreTables.ts';
import { makeSaga } from '../../scripts/make-synthetic-saga.mjs';
import { actAs, grantAll, P, PX, PY, sqlFile, tally, U, U2 } from './r3_db.mjs';
import { arcsDb, propose, R5, read } from './r5_db.mjs';
import { loadSaga } from './synthetic_record.mjs';

const { ok, done } = tally();
const says = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
const J = JSON.stringify;

// ---------------------------------------------------------------- A. the migration
console.log('A. the migration itself');
{
  const bare = await arcsDb({ r5: false });
  await bare.exec('drop function public.record_edges(uuid, uuid, uuid) cascade');
  ok(/Run 20261220_query_layer.sql first/.test(await says(bare.exec(sqlFile(R5)))) && (await bare.query("select to_regclass('public.arcs') as t")).rows[0].t === null, 'without R4 it stops, and nothing was changed');
  await bare.close();
}
const db = await arcsDb();
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
ok((await says(db.exec(sqlFile(R5)))) === '', 'a second run changes nothing and does not fail');
const after = await q(read('checks/20261220b_after.sql'));
ok(after.length === 5 && after.every((r) => r.ok), 'the after-paste check says true on every row', J(after));

// ---------------------------------------------------------------- the stories
const { saga, answers } = makeSaga({ words: 9000, seed: 'r5', books: 2 });
await grantAll(db); // deleting is granted here, so that what stops it is the missing policy
await actAs(db, U);
const main = await loadSaga(db, saga, { project: P, user: U });                                 // as chapters, with story times
const other = await loadSaga(db, saga, { project: PY, user: U, as: 'treatment', fresh: true }); // the same story elsewhere, as sketches
const named = (n) => main.get(n.toLowerCase());
const S = saga.scenes;
const src = (id) => ({ type: 'chapter', id });
const planted = answers.arcs.map((a) => ({
  arc_id: null, kind: a.kind, title: a.title, owner_id: a.owner ? named(a.owner) : null,
  beats: a.beats.map((b) => ({ role: b.role, source_type: 'chapter', source_id: b.scene_id, quote: b.quote, note: '' })),
}));
const all = S.map((s) => src(s.id));
const list = (branch = null, project = P) => q('select * from arcs_list($1, $2)', [project, branch]);
const beatsOf = (arc, branch = null, project = P) => q('select * from arc_timeline($1, $2, $3)', [project, branch, arc]);
const decide = async (items, branch = null, project = P) => (await one('select decide_arcs($1, $2, $3::jsonb) as r', [project, branch, J(items)])).r;
const counted = async (project = P, branch = null) => (await one('select arc_counts($1, $2) as c', [project, branch])).c;

// ---------------------------------------------------------------- B. what a pass may write
console.log('B. what a proposal may write');
const got = await propose(db, { project: P, scenes: all, arcs: planted });
const beatsPlanted = new Set(planted.flatMap((a, i) => a.beats.map((b) => `${i}|${b.source_id}|${b.quote}`))).size;
ok(got.new_arcs === planted.length && got.new_beats === beatsPlanted, `${planted.length} planted arcs and ${beatsPlanted} lines go in`, J(got));
ok((await one('select count(*)::int n from arcs where confirmed')).n === 0 && (await one('select count(*)::int n from arc_beats where confirmed')).n === 0, 'none of it is confirmed: only the writer does that');
const again = await propose(db, { project: P, scenes: all, arcs: planted });
ok(again.new_arcs === 0 && again.new_beats === 0 && again.already_there === beatsPlanted, 'the same proposals again add nothing', J(again));
const bent = await propose(db, { project: P, scenes: all, arcs: [{ ...planted[0], title: 'Bent', beats: [{ ...planted[0].beats[0], quote: 'words nobody wrote in this scene' }] }] });
ok(bent.new_beats === 0 && bent.new_arcs === 0 && !(await list()).some((r) => r.title === 'Bent'), 'a line that is not in the scene is refused by the database too, not only by the code before it, and no empty arc is left behind');
const wrongScene = await propose(db, { project: P, scenes: [src(S[0].id)], arcs: [{ ...planted[0], title: 'Bent', beats: [planted[0].beats[1]] }] });
ok(wrongScene.new_beats === 0, 'nor a true line of a scene the pass was not given');
{
  const old = J([{ ...src(S[0].id), hash: 'the text as it was' }]);
  const { id } = await one("select claim_arc_pass($1, null, 'B1', 'stand-in:m', $2::jsonb, 1) as id", [P, old]);
  const { r } = await one('select record_arcs($1::jsonb) as r', [J({ project_id: P, branch_id: null, pass_id: id, model: 'm', scenes: JSON.parse(old), arcs: [{ ...planted[0], title: 'Too late' }], found: 1, kept: 1, discarded: 0, input_tokens: 7, output_tokens: 3 })]);
  const row = await one('select status, input_tokens from arc_passes where id = $1', [id]);
  ok(r.stale === true && row.status === 'waiting' && row.input_tokens === 7 && !(await list()).some((x) => x.title === 'Too late'), 'a scene edited while the model was at it: nothing written, what it cost is kept, and it is due again');
}
{
  const claim = async (project, model) => (await one("select claim_arc_pass($1, null, 'B1', $2, '[]'::jsonb, 1) as id", [project, model])).id;
  const a = await claim(P, 'stand-in:m');
  ok(a && !(await claim(P, 'other:m')), 'one pass at a time: a second device is told no');
  ok(!!(await claim(PY, 'stand-in:m')), 'another project is not held up by it');
  await db.query("update arc_passes set started_at = now() - interval '6 minutes' where status = 'reading'");
  ok(!!(await claim(P, 'other:m')) && (await one('select status from arc_passes where id = $1', [a])).status === 'waiting', 'one cut off six minutes ago is let go');
  await db.query("update arc_passes set status = 'waiting' where status = 'reading'");
}

// ---------------------------------------------------------------- C. deciding
console.log('C. keeping, changing, setting aside, folding together');
let rows = await list();
const byTitle = (t) => rows.find((r) => r.title === t);
const A1 = byTitle(planted[0].title), A2 = byTitle(planted[1].title);
const b1 = await beatsOf(A1.id);
ok(A1.waiting === 3 && A1.kept === 0 && A1.owner_label === answers.change.entity && A1.total === rows.length, 'the list says who owns an arc and how many lines wait', J(A1));
ok(b1.map((b) => b.role).join() === 'setup,development,payoff' && b1.every((b) => b.quote_there && !b.confirmed && b.time_basis === 'marked'), 'the timeline gives its lines in the order they happen, with the scene each is from', J(b1));
await decide([{ table: 'arc', id: A1.id, decision: 'confirm' }, ...b1.slice(0, 2).map((b) => ({ table: 'beat', id: b.id, decision: 'confirm' })), { table: 'beat', id: b1[2].id, decision: 'retire' }]);
rows = await list();
ok(byTitle(A1.title).confirmed && byTitle(A1.title).kept === 2 && byTitle(A1.title).waiting === 0, 'a batch: the arc kept, two lines kept, one refused');
ok((await beatsOf(A1.id)).length === 3, 'the refused line is still there to see');
await propose(db, { project: P, scenes: all, arcs: [planted[0]] });
const b2 = await beatsOf(A1.id);
ok(b2.length === 3 && b2.find((b) => b.id === b1[2].id).retired_at !== null && b2.filter((b) => b.confirmed).length === 2, 'proposed again, a refused line stays refused and a kept one stays kept');
await decide([{ table: 'beat', id: b1[2].id, decision: 'confirm' }]);

const RENAMED = 'Named By The Writer-001';
await decide([{ table: 'arc', id: A1.id, decision: 'edit', edit: { title: RENAMED, status: 'dormant', books: ['B2'] } }]);
const renamed = await propose(db, { project: P, scenes: all, arcs: [planted[0]] });
rows = await list();
ok(renamed.new_arcs === 0 && byTitle(RENAMED).status === 'dormant' && byTitle(RENAMED).parts.join() === 'B2' && byTitle(RENAMED).own_parts, 'renamed by the writer, it is found again under its old name, not proposed twice');
await decide([{ table: 'arc', id: A2.id, decision: 'retire' }]);
const refusedAgain = await propose(db, { project: P, scenes: all, arcs: [planted[1]] });
rows = await list();
ok(refusedAgain.set_aside_before === 1 && refusedAgain.new_arcs === 0 && rows.find((r) => r.id === A2.id)?.retired_at, 'an arc set aside is not proposed again, and is still on the list as set aside');
ok(/That arc is not in this project/.test(await says(decide([{ table: 'arc', id: A1.id, decision: 'retire' }], null, PY))), 'another project cannot decide it');
const halfway = await says(decide([{ table: 'arc', id: A2.id, decision: 'restore' }, { table: 'arc', id: randomUUID(), decision: 'confirm' }]));
ok(/not in this project/.test(halfway) && (await list()).find((r) => r.id === A2.id).retired_at, 'a batch is all or none');
await decide([{ table: 'arc', id: A2.id, decision: 'restore' }]);
ok(!(await list()).find((r) => r.id === A2.id).retired_at, 'and it can be brought back');
ok(/Merge the two/.test(await says(decide([{ table: 'arc', id: A2.id, decision: 'edit', edit: { title: RENAMED } }]))), 'two arcs cannot take one name: the message says what to do');

// By hand.
const lineOf = (i) => S[i].content.split('. ')[1];
const T1 = (await decide([{ table: 'arc', new: { kind: 'theme', title: 'Theme-001' } }])).made[0];
await decide([{ table: 'beat', new: { arc_id: T1, role: 'echo', source_type: 'chapter', source_id: S[3].id, quote: lineOf(3), note: 'a note' } }]);
ok((await beatsOf(T1))[0].confirmed && (await list()).find((r) => r.id === T1).confirmed, 'what the writer makes by hand is confirmed as it is made');
ok(/not in that scene/.test(await says(decide([{ table: 'beat', new: { arc_id: T1, role: 'echo', source_type: 'chapter', source_id: S[3].id, quote: 'not a line of it' } }]))), 'even by hand, a line must be in its scene');
ok(/already on the list/.test(await says(decide([{ table: 'arc', new: { kind: 'theme', title: ' theme-001 ' } }]))), 'the same name twice is refused in words');

// Links.
ok(/two arcs you have kept/.test(await says(decide([{ table: 'link', new: { from_arc: A1.id, to_arc: A2.id, kind: 'depends_on' } }]))), 'a link joins only arcs the writer has kept');
await decide([{ table: 'arc', id: A2.id, decision: 'confirm' }]);
await decide([{ table: 'link', new: { from_arc: A1.id, to_arc: A2.id, kind: 'mirrors' } }, { table: 'link', new: { from_arc: A2.id, to_arc: A1.id, kind: 'mirrors' } }, { table: 'link', new: { from_arc: T1, to_arc: A2.id, kind: 'depends_on' } }]);
const links = (branch = null) => q('select * from branch_links($1, $2)', [P, branch]);
ok((await links()).length === 2, 'mirrors is one link whichever way round it was said');

// Folding together.
const M = (await decide([{ table: 'arc', new: { kind: 'thread', title: 'Thread-001' } }])).made[0];
await decide([{ table: 'beat', new: { arc_id: M, role: 'setup', source_type: 'chapter', source_id: S[3].id, quote: lineOf(3) } }, { table: 'beat', new: { arc_id: M, role: 'payoff', source_type: 'chapter', source_id: S[4].id, quote: lineOf(4) } },
  { table: 'link', new: { from_arc: M, to_arc: A2.id, kind: 'threatens' } }]);
await one('select save_intent($1, null, $2, $3, $4)', [P, 'arc', M, 'The writer says this.']);
const beatCount = async () => (await one('select count(*)::int n from arc_beats where project_id = $1', [P])).n;
const had = await beatCount();
await one('select merge_arcs($1, null, $2, $3)', [P, M, T1]);
rows = await list();
ok((await beatsOf(T1)).filter((b) => !b.retired_at).length === 2 && rows.find((r) => r.id === M).merged_into === T1 && rows.find((r) => r.id === M).retired_at, 'folded together: both lines on the one left, the shared line once, and the other says where it went');
ok((await beatCount()) === had, 'no line was lost');
ok((await q("select * from intent_for($1, null, 'arc', $2)", [P, T1]))[0]?.text === 'The writer says this.', 'what it is for went with it');
ok((await links()).some((l) => l.from_arc === T1 && l.kind === 'threatens'), 'and so did its link');
await propose(db, { project: P, scenes: all, arcs: [{ kind: 'thread', title: 'Thread-001', beats: [{ role: 'echo', source_type: 'chapter', source_id: S[5].id, quote: lineOf(5) }] }] });
const folded = await beatsOf(T1);
ok(folded.filter((b) => !b.retired_at).length === 3 && folded.filter((b) => !b.confirmed && !b.retired_at).length === 1, 'proposed under the old name, a new line waits under the arc it was folded into');
ok(/folded into another/.test(await says(decide([{ table: 'arc', id: M, decision: 'restore' }]))) && /folded into another/.test(await says(decide([{ table: 'arc', id: M, decision: 'confirm' }]))), 'a folded arc cannot be brought back beside what it became');

// ---------------------------------------------------------------- D. the line has gone
console.log('D. when the scene changes underneath');
const gone = (await beatsOf(A1.id))[0];
const was = (await one('select content from chapters where id = $1', [gone.source_id])).content;
await db.query('update chapters set content = $2 where id = $1', [gone.source_id, was.split(gone.quote).join('It went otherwise.')]);
ok((await beatsOf(A1.id)).find((b) => b.id === gone.id).quote_there === false && (await list()).find((r) => r.id === A1.id).gone === 1, 'a kept line whose words have gone is still there, and says so at once, with no pass');
await db.query(`insert into arc_beats (project_id, arc_id, role, source_type, source_id, source_hash, quote, source) values ($1, $2, 'echo', 'chapter', $3, 'h', 'proposed once, and gone since', 'proposed')`, [P, T1, gone.source_id]);
await propose(db, { project: P, scenes: [src(gone.source_id)], arcs: [] });
const kept = (await beatsOf(A1.id)).find((b) => b.id === gone.id);
ok(kept.confirmed && !kept.retired_at && (await beatsOf(T1)).find((b) => b.quote.startsWith('proposed once')).retired_at, 'a new pass leaves what the writer kept, and sets aside only a waiting line whose words have gone');
await db.query('update chapters set content = $2 where id = $1', [gone.source_id, was]);

// ---------------------------------------------------------------- E. what a change check is given
console.log('E. what a change check is given');
const check = (entity, { time = null, source = null, hints = false, branch = null, project = P } = {}) => q('select * from arcs_for_check($1, $2, $3, $4, $5, $6)', [project, branch, entity, time, source, hints]);
const X = named(answers.change.entity), T = answers.change.from_story_time;
const before = await check(null);
ok(before.length > 0 && before.every((r) => r.confirmed && r.arc_confirmed), 'unconfirmed arcs and lines are not in what a check is given');
const unconfirmed = (await list()).filter((r) => !r.confirmed && !r.retired_at);
const hints = await check(null, { hints: true });
ok(unconfirmed.length > 0 && unconfirmed.every((u) => hints.some((r) => r.arc_id === u.id) && hints.filter((r) => r.arc_id === u.id).every((r) => r.confirmed === false)) && !before.some((r) => unconfirmed.some((u) => u.id === r.arc_id)), `asked for as hints, the ${unconfirmed.length} unconfirmed ones come, every row marked as not confirmed`);
ok(hints.some((r) => r.arc_id === T1 && r.arc_confirmed && !r.confirmed) && !before.some((r) => r.arc_id === T1 && r.beat_id && folded.find((b) => b.id === r.beat_id)?.confirmed === false), 'an unconfirmed line of a confirmed arc is a hint too, and not in the check');
// Confirm everything proposed, as the writer might, and ask about the planted change.
await decide((await list()).filter((r) => !r.retired_at).map((r) => ({ table: 'arc', id: r.id, decision: 'confirm' })));
await decide((await q('select id from arc_beats where project_id = $1 and not confirmed and retired_at is null', [P])).map((b) => ({ table: 'beat', id: b.id, decision: 'confirm' })));
const mine = (await check(X, { time: T })).filter((r) => r.via === 'owner');
const affected = [...new Set(mine.filter((r) => r.side !== null && r.side >= 0).map((r) => r.arc_id))];
const want = answers.change.affected.arcs.map((id) => answers.arcs.find((a) => a.id === id).title).map((t) => (t === planted[0].title ? RENAMED : t));
rows = await list();
ok(want.length > 0 && affected.map((id) => rows.find((r) => r.id === id).title).sort().join() === want.sort().join(), `the planted change touches the arcs the saga says it does (${want.length}), and not the one that was over before it`);
ok(new Set(mine.map((r) => r.arc_id)).size === 2 && mine.filter((r) => r.arc_id === A2.id).every((r) => r.side === -1), 'the arc it leaves alone is given too, every line of it before the change, so a check can say why', J(mine.map((r) => [r.title, r.role, r.story_time, r.side, T])));
const byX = await check(X);
ok(byX.some((r) => r.via === 'linked' && r.arc_id === T1), 'an arc linked to one of theirs comes as linked');
const place = planted[2].beats[0].quote.match(/Place-\d{3}/)[0];
const atPlace = await check(named(place));
ok(atPlace.some((r) => r.via === 'named' && r.quote?.includes(place)) && !atPlace.some((r) => r.via === 'owner'), 'and one with a line that names them comes as named');
await decide([{ table: 'arc', id: A2.id, decision: 'retire' }]);
ok(!(await check(null)).some((r) => r.arc_id === A2.id) && !(await check(X)).some((r) => r.arc_id === A2.id), 'a set-aside arc is not in what a check is given');
const c1 = await counted();
rows = await list();
ok(c1.arcs.confirmed === rows.filter((r) => r.confirmed && !r.retired_at).length && c1.arcs.unconfirmed === 0 && c1.arcs.set_aside === rows.filter((r) => r.retired_at).length, 'the counts agree with the list', J(c1));
ok(c1.scenes.total === S.length && c1.scenes.marked === S.length && c1.scenes.carried === 0 && c1.scenes.unknown === 0 && c1.scenes.flashbacks === answers.flashbacks.length, 'every scene is marked here, and the flashbacks are counted', J(c1.scenes));
await db.query('update chapters set story_time = null where project_id = $1 and "order" in (1, 2, 10, 11, 12)', [P]);
const c2 = (await counted()).scenes;
ok(c2.marked === S.length - 5 && c2.unknown === 2 && c2.carried === 3, 'scenes with a carried time, and with none, are counted apart from the marked ones', J(c2));
await decide([{ table: 'beat', new: { arc_id: T1, role: 'setup', source_type: 'chapter', source_id: S[0].id, quote: lineOf(0) } }]);
const untimed = (await check(null, { time: T })).filter((r) => r.time_basis === 'reading order');
ok(untimed.length > 0 && untimed.every((r) => r.side === null), 'a line whose time is not known comes back as "cannot be told", never dropped');
for (const s of S) await db.query('update chapters set story_time = $2 where id = $1', [s.id, s.story_time]);

// ---------------------------------------------------------------- F. parts of the saga, and what can be asked about
console.log('F. which part a scene is in, and what is due');
const part = async (b, t) => (await one('select source_part($1, $2) as p', [b, t])).p;
ok((await part(0, 'B4 · anything')) === 'B1' && (await part(null, 'B12 · x')) === 'B12' && (await part(null, 'Backstory · x')) === 'Backstory' && (await part(null, 'Back to B1 · x')) === 'Unsorted' && (await part(null, '⟦synthetic-saga⟧ B2 · Scene')) === 'B2', 'a chapter by its book, a sketch by its title, as the Scenes screens group them');
const sources = (model = 'stand-in:m') => q('select * from arc_sources($1, null, $2)', [P, model]);
let sr = await sources();
ok(sr.length === S.length && sr.every((r) => r.state === 'read') && (await sources('other:m')).every((r) => r.state === 'due'), 'what one model has been given is not due on it, and is on another');
await db.query("update chapters set content = content || ' More.' where id = $1", [S[7].id]);
sr = await sources();
ok(sr.filter((r) => r.state === 'changed').map((r) => r.source_id).join() === S[7].id && sr.filter((r) => r.state !== 'read').length === 1, 'an edited scene, and only that one, is due again');
await db.query("update graph_edges set status = 'candidate' where project_id = $1 and source_id = $2", [P, S[8].id]);
await db.query("update graph_nodes set status = 'candidate' where project_id = $1 and source_id = $2 and node_type = 'fact'", [P, S[8].id]);
ok((await sources('other:m')).filter((r) => r.state === 'not_ready').map((r) => r.source_id).join() === S[8].id, 'a scene with nothing confirmed in it is not asked about, and is counted as not ready');
const cards = (await one('select arc_scene_cards($1, null, $2::jsonb) as c', [P, J([src(S[2].id), src(S[0].id)])])).c;
ok(cards.length === 2 && cards[0].id === S[2].id && cards[0].text.includes(S[2].content.slice(0, 80)) && cards[0].characters.length > 0 && cards[0].characters.every((c) => c.id && /^Character-/.test(c.name)), 'scenes are given with their text and what is confirmed in them, in the order asked');
ok((await one('select arc_scene_cards($1, null, $2::jsonb) as c', [P, J([src(S[8].id)])])).c[0].characters.length === 0, 'and nothing that is not confirmed');

// ---------------------------------------------------------------- G. branches, projects, accounts
console.log('G. branches, projects and accounts stay apart');
const BR = randomUUID();
const everything = async () => J([await list(), await check(null), await counted(), await beatsOf(A1.id), await links()]);
const inMain = await everything();
const copy = await one(`insert into arcs (project_id, branch_id, supersedes_id, kind, title, owner_id, confirmed) select project_id, $2, id, kind, 'Only In The Branch-001', owner_id, true from arcs where id = $1 returning id`, [A1.id, BR]);
await db.query(`insert into arc_beats (project_id, branch_id, arc_id, role, source_type, source_id, source_hash, quote, confirmed) values ($1, $2, $3, 'reversal', 'chapter', $4, 'h', $5, true)`, [P, BR, A1.id, S[6].id, lineOf(6)]);
await db.query(`insert into arc_beats (project_id, branch_id, supersedes_id, arc_id, role, source_type, source_id, source_hash, quote, confirmed, retired_at) select project_id, $2, id, arc_id, role, source_type, source_id, source_hash, quote, true, now() from arc_beats where id = $1`, [b1[1].id, BR]);
ok((await everything()) === inMain, 'a branch\'s rows change nothing in the main story: the same answers, letter for letter');
const inBranch = await beatsOf(copy.id, BR);
ok((await list(BR)).some((r) => r.id === copy.id) && !(await list(BR)).some((r) => r.id === A1.id), 'in the branch, its version stands in place of the main one');
ok(inBranch.filter((b) => !b.retired_at).map((b) => b.role).sort().join() === 'payoff,reversal,setup' && J(await beatsOf(A1.id, BR)) === J(inBranch), 'with the main lines it did not change, its own, and without the one it set aside', J(inBranch.map((b) => [b.role, b.retired_at])));
await decide([{ table: 'link', new: { from_arc: A1.id, to_arc: T1, kind: 'depends_on' } }]);
ok((await links(BR)).some((l) => l.from_arc === copy.id && l.to_arc === T1), 'a link of the main arc reads as its version\'s');
ok((await check(X, { branch: BR })).some((r) => r.arc_id === copy.id && r.role === 'reversal') && !(await check(X)).some((r) => r.role === 'reversal'), 'a check inside the branch is given the branch\'s version, and one in the main story is not');
ok(J(await list(randomUUID())) === J(await list()), 'another branch sees the main story only');
ok(/belongs to the main story/.test(await says(decide([{ table: 'arc', id: T1, decision: 'retire' }], BR))) && /belongs to the main story/.test(await says(decide([{ table: 'beat', id: b1[0].id, decision: 'retire' }], BR))), 'deciding a main arc or line inside a branch is refused, so a branch cannot reach the main story');
ok((await list(null, PY)).length === 0 && (await check(null, { project: PY })).length === 0, 'the other project, with the same story, has none of these arcs');
ok(/not in this project/.test(await says(one('select save_intent($1, null, $2, $3, $4)', [PY, 'arc', A1.id, 'x']))), 'and cannot say what one of them is for');
ok((await check(other.get('character-017'))).length === 0, 'asked about the other project\'s person, this one gives nothing');
await actAs(db, U2);
ok((await list()).length === 0 && (await q('select * from arc_beats')).length === 0 && (await q('select * from intent_notes')).length === 0, 'another account sees none of it');
ok(/row-level security/.test(await says(db.query(`insert into arcs (project_id, kind, title) values ($1, 'theme', 'x')`, [P]))), 'and cannot add to a project that is not theirs');
ok((await says(db.query(`insert into arcs (project_id, kind, title) values ($1, 'theme', 'theirs')`, [PX]))) === '', 'in their own, they can');
await actAs(db, U);
await db.query('delete from arcs where id = $1', [A1.id]);
ok((await list()).some((r) => r.id === A1.id), 'a delete takes nothing away, even where deleting is granted');
await db.exec('reset role; set role anon');
ok(/permission denied/.test(await says(q('select * from arcs_list($1, null)', [P]))) && /permission denied/.test(await says(q('select * from arcs'))), 'signed out, neither the functions nor the tables answer');
await actAs(db, U);

// ---------------------------------------------------------------- H. what it is for
console.log('H. what the writer says things are for');
const sketch = (await one('select id from treatments where project_id = $1 order by position limit 1', [PY])).id;
const say = async (text, keep = null) => (await one("select save_intent($1, null, 'treatment', $2, $3, $4) as r", [PY, sketch, text, keep])).r;
const notes = () => q("select * from intent_for($1, null, 'treatment', $2)", [PY, sketch]);
ok((await say('')).saved && (await notes())[0].status === 'not_answered' && (await say('  ')).same, '"not now" is remembered, once');
const first = await say('It shows   what Character-001 wants.');
ok(first.saved && (await notes()).find((n) => n.id === first.saved).text === 'It shows   what Character-001 wants.', 'their words are kept exactly, spaces and all');
ok((await say('it shows what character-001 wants.')).same === first.saved, 'the same thing said again is not a second note');
const asked = await say('It shows what Character-001 fears.');
ok(asked.ask?.length === 1 && asked.ask[0].id === first.saved && asked.ask[0].text.includes('wants') && (await notes()).filter((n) => n.status === 'current').length === 1, 'a different answer is not saved until they say which is current, and the older one is shown');
const second = await say('It shows what Character-001 fears.', 'new');
let now = await notes();
ok(now.find((n) => n.id === first.saved).status === 'superseded' && now.find((n) => n.id === second.saved).status === 'current', '"the new one": the older is superseded, and kept');
await say('A third reading.', 'old');
now = await notes();
ok(now.filter((n) => n.status === 'current').map((n) => n.id).join() === second.saved && now.some((n) => n.text === 'A third reading.' && n.status === 'superseded'), '"the old one": the new words are kept as superseded');
await say('Both are true.', 'both');
ok((await notes()).filter((n) => n.status === 'current').length === 2 && (await say('And another.')).ask.length === 2, '"both": both stand, and both are shown the next time');
ok(/kept as you said it/.test(await says(db.query("update intent_notes set text = 'changed' where id = $1", [first.saved]))), 'nobody can change the words afterwards');
ok(/new, old or both/.test(await says(say('x', 'whichever'))), 'an answer it does not know is refused');

// ---------------------------------------------------------------- I. past a thousand
console.log('I. more than the API gives at once');
await db.query(`insert into arcs (project_id, kind, title, confirmed) select $1, 'thread', 'Many-' || lpad(n::text, 4, '0'), true from generate_series(1, 1100) n`, [PY]);
const big = (await one("select id from arcs where project_id = $1 and title = 'Many-0001'", [PY])).id;
await db.query(`insert into arc_beats (project_id, arc_id, role, source_type, source_id, source_hash, quote, confirmed) select $1, $2, 'echo', 'treatment', gen_random_uuid(), 'h', 'line ' || n, true from generate_series(1, 2101) n`, [PY, big]);
for (const [name, sql, total] of [
  ['arcs_list', 'select id, total from arcs_list($1, null, $2)', 1100], ['arc_timeline', `select id, total from arc_timeline($1, null, '${big}', $2)`, 2101],
  ['arcs_for_check', "select arc_id::text || coalesce(beat_id::text, '') as id, total from arcs_for_check($1, null, null, null, null, false, $2)", 3200]]) {
  const seen = new Set(), said = new Set();
  let pages = 0, at = 0;
  for (;;) {
    const page = await q(sql, [PY, at]);
    if (!page.length) break;
    pages++; at += page.length;
    page.forEach((r) => { seen.add(r.id); said.add(r.total); });
    if (at >= total) break;
  }
  ok(seen.size === total && pages === Math.ceil(total / 1000) && [...said].join() === String(total), `${name}: all ${total} come, in ${pages} pages of at most 1,000, each row saying how many there are`, J([seen.size, pages, [...said]]));
}

// ---------------------------------------------------------------- J. back from a backup, and the way out
console.log('J. a backup put back under new ids, and the way out');
{
  // What restore.ts does: every row, parents first, each old id swapped for a fresh one wherever it stands.
  const PN = '99999999-9999-9999-9999-999999999999';
  await db.exec('reset role');
  await db.query("insert into projects values ($1, $2, 'Restored')", [PN, U]);
  await actAs(db, U);
  const tables = TABLES.map(([t]) => t).filter((t) => ['chapters', 'graph_nodes', 'graph_edges', 'arcs', 'arc_beats', 'arc_links', 'intent_notes', 'arc_passes'].includes(t));
  const snap = {}, ids = new Map([[P, PN]]);
  for (const t of tables) snap[t] = (await q(`select to_jsonb(x) as r from ${t} x where project_id = $1`, [P])).map((x) => x.r);
  for (const t of tables) for (const r of snap[t]) ids.set(r.id, randomUUID());
  const swap = (r) => JSON.parse(J(r).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => ids.get(m) ?? m));
  const put = async () => {
    for (const t of tables) for (let i = 0; i < snap[t].length; i += 100) {
      const { onConflict, ignoreDuplicates } = upsertOptions(t), cols = Object.keys(snap[t][0]).filter((c) => c !== 'search').map((c) => `"${c}"`);
      await db.query(`insert into ${t} (${cols.join()}) select ${cols.join()} from jsonb_populate_recordset(null::${t}, $1::jsonb)
        on conflict (${onConflict}) ${ignoreDuplicates ? 'do nothing' : `do update set ${cols.filter((c) => c !== '"id"').map((c) => `${c} = excluded.${c}`).join()}`}`, [J(snap[t].slice(i, i + 100).map(swap))]);
    }
  };
  await put();
  // As sets without their ids: rows made in the same instant have no order of their own.
  const bare = (l) => J(l.map(({ id, arc_id, beat_id, owner_id, source_id, merged_into, ...r }) => J({ ...r, parts: r.parts && [...r.parts].sort() })).sort());
  ok(bare(await list(null, PN)) === bare(await list()) && bare(await check(null, { project: PN })) === bare(await check(null)), 'restored into a new project, the list and the check say the same, word for word');
  ok(bare(await list(BR, PN)) === bare(await list(BR)), 'and so does a branch');
  ok((await q('select id from intent_notes where project_id = $1', [PN])).length === snap.intent_notes.length && J(await counted(PN)) === J(await counted()), 'with what the writer said, and the same counts');
  await decide([{ table: 'arc', id: ids.get(T1), decision: 'edit', edit: { title: 'Changed Since-001' } }], null, PN);
  await put();
  rows = await list(null, PN);
  ok(rows.find((r) => r.id === ids.get(T1)).title === 'Changed Since-001' && rows.length === (await list()).length, 'put back twice: nothing doubled, and what was changed since is not undone');
}
await db.exec('reset role');
ok(/hold the writer's own decisions/.test(await says(db.exec(read('reverse/20261220b_arcs_reverse.sql')))), 'the way out refuses while the writer\'s decisions are in there');
await db.exec('rollback');
{
  const clean = await arcsDb();
  await clean.exec(`insert into arcs (user_id, project_id, kind, title, source) values ('${U}', '${P}', 'theme', 'Proposed-001', 'proposed')`);
  await clean.exec(read('reverse/20261220b_arcs_reverse.sql'));
  const left = (await clean.query(`select table_name as n from information_schema.tables where table_schema = 'public' and table_name in ('arcs', 'arc_beats', 'arc_links', 'intent_notes', 'arc_passes')
    union all select proname from pg_proc where pronamespace = 'public'::regnamespace and (proname ~ '(^|_)arcs?(_|$)' or proname ~ 'intent' or proname in ('branch_links', 'branch_beats', 'record_names', 'source_part'))`)).rows;
  ok(left.length === 0, 'with only proposals in it, it takes everything of R5 away', J(left));
  ok((await says(clean.exec(sqlFile(R5)))) === '', 'and the migration can be run again after that');
  await clean.close();
}
done();
