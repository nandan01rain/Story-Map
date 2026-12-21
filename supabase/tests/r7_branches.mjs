// Impact build R7, the database half: what 20261221_branches.sql holds, whoever calls it. In memory, synthetic text only.
// Run: cd supabase/tests && node r7_branches.mjs   (the main story: r7_main.mjs; adopting: r7_adopt.mjs)
//
// The proof of the effective view is a twin. The same story is put in two databases. The same edits are made in a branch
// of the one and in the main story of the other. Then every reading function must answer the same, letter for letter:
// the branch is the main story with those differences, and nothing else.
import { randomUUID } from 'node:crypto';
import { actAs, P, tally, U } from './r3_db.mjs';
import { all, one } from './r6_db.mjs';
import { base, copyOf, everythingRead, firstDifference, planted, says, tidy } from './r7_db.mjs';

const { ok, done } = tally();
const J = JSON.stringify;

const made = await base({ r7: true }), { db, saga, answers, named, arcIds, extra } = made;
const S = saga.scenes, NAME = answers.change.entity, X = named(NAME), T = answers.change.from_story_time;
const twin = await copyOf(db);
await actAs(twin, U);
const q = (sql, params) => all(db, sql, params), row = (sql, params) => one(db, sql, params);
const say = async (fn, args, d = db) => (await one(d, `select ${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as r`, args.map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? J(a) : a)))).r;
const decide = (items, branch = null, d = db, project = P) => say('decide_arcs', [project, branch, J(items)], d);

// ---------------------------------------------------------------- A. beginning one
console.log('A. beginning one');
const list = async (project = P) => q('select * from branches_list($1)', [project]);
const change = extra.change;
const B = await say('start_branch', [P, 'Placeholder branch 1', 'What it tries.', null]);
ok((await list()).length === 1 && (await list())[0].status === 'active' && (await list())[0].differences === 0, 'a branch begins with nothing in it');
ok(/already a branch called/.test(await says(say('start_branch', [P, ' placeholder BRANCH 1 ', '', null]))) && /Give the branch a name/.test(await says(say('start_branch', [P, '  ', '', null]))), 'two cannot have one name, nor one none');
const few = await everythingRead(db, null, made);
ok((await everythingRead(db, B, made)).quiet === few.quiet, 'and it sees the main story, letter for letter');
ok(/set_branch/.test(await says(db.query("update branches set status = 'adopted' where id = $1", [B]))) && (await db.query('delete from branches where id = $1', [B])).affectedRows === 0, 'its state is not set by hand, and it cannot be deleted');

const flagsBefore = (await q('select * from impact_flags($1, null, $2)', [P, change])).length;
const C = await say('start_branch', [P, 'Placeholder branch 2', '', change]);
const inC = await q('select * from impact_flags($1, $2, $3)', [P, C, change]);
ok(flagsBefore > 3 && inC.length === flagsBefore && (await q('select * from impact_flags($1, null, $2)', [P, change])).length === 0, 'a change that is branched takes its flags with it');
ok((await q('select * from changes_list($1, $2)', [P, C]))[0]?.id === change && !(await q('select * from changes_list($1, null)', [P])).some((r) => r.id === change), 'and is in the branch, not in the main story');
ok(inC.filter((f) => f.stands !== 'open').every((f) => f.reason) && inC.some((f) => f.stands !== 'open'), 'a flag closed before keeps its reason');
ok(/not in the main story/.test(await says(say('start_branch', [P, 'Another', '', change]))), 'a change is branched once');
ok(/kept as you wrote it/.test(await says(db.query("update changes set words = 'x' where id = $1", [change]))) && /kept as you wrote it/.test(await says(db.query('update changes set branch_id = null where id = $1', [change]))), 'its words still cannot change, nor can it be moved by hand');
ok(/What a flag says is not changed/.test(await says(db.query('update impact_hits set branch_id = null where change_id = $1', [change]))), 'nor can its flags');

// ---------------------------------------------------------------- B. the twin
console.log('B. a branch is the main story with its differences, and nothing else');
const mainRows = async (d = db) => J(await all(d, `select 'n' as t, to_jsonb(x) as r from graph_nodes x where branch_id is null union all select 'e', to_jsonb(x) from graph_edges x where branch_id is null
  union all select 'a', to_jsonb(x) from arcs x where branch_id is null union all select 'b', to_jsonb(x) from arc_beats x where branch_id is null union all select 'l', to_jsonb(x) from arc_links x where branch_id is null
  union all select 'i', to_jsonb(x) from intent_notes x where branch_id is null order by 1, 2`));
const rowsThen = await mainRows();
const { A1, A2, A3, lineOf, gone, edits } = await planted(made, db);
const began = (await row('select max(created_at) as t from arcs')).t;
const [N, Ntwin] = [await edits(db, B), await edits(twin, null)];
// What was added has another id in each of the two: those are put as one.
const added = async (d) => (await all(d, `select id from (select id, created_at from arcs union all select id, created_at from arc_beats union all select id, created_at from arc_links union all select id, updated_at from intent_notes) x
  where created_at > $1 and id not in (select id from arcs where supersedes_id is not null union all select id from arc_beats where supersedes_id is not null union all select id from arc_links where supersedes_id is not null union all select id from intent_notes where supersedes_id is not null)`, [began])).map((r) => r.id);
const known = [...await added(db), ...await added(twin)];
const inB = await everythingRead(db, B, { ...made, more: [N], known, noChanges: true, whole: true }), inTwin = await everythingRead(twin, null, { ...made, more: [Ntwin], known, noChanges: true, whole: true });
const branchText = tidy(inB.text, known), twinText = tidy(inTwin.text, known);
ok(branchText === twinText, `every reading function, asked in the branch, answers as the main story does where the same was done: ${inB.calls} answers`, firstDifference(branchText, twinText));
ok(branchText !== tidy(few.quiet, known), 'and not as the main story it came from does');
ok(await mainRows() === rowsThen, 'and not one of its rows was touched');
{
  const cc = await everythingRead(db, C, made), mm = await everythingRead(db, null, made);
  ok(cc.quiet === mm.quiet && cc.quiet === few.quiet, 'the main story answers as before, letter for letter, and another branch sees none of it');
}
ok((await q('select 1 from arcs where branch_id = $1 and supersedes_id = $2', [B, A1])).length === 1, 'however often a thing is changed there, the branch has one copy of it');
const raw = (await row('select id from arcs where branch_id = $1 and supersedes_id = $2', [B, A1])).id;
ok(!inB.text.includes(raw), "the copy's own id is told to nobody: the thing has one id everywhere");

// A name changed in a branch.
{
  const id = await say('branch_row', ['graph_nodes', P, B, X]);
  await db.query("update graph_nodes set label = 'Character-950', properties = properties || '{\"aliases\": [\"Character-951\"]}' where id = $1", [id]);
  const met = (await q("select * from entity_timeline($1, null, $2) where what = 'acts'", [P, X])).find((r) => !gone.some((g) => g.source_id === r.source_id));
  const seen = await q('select with_label from entity_timeline($1, $2, $3) where edge_id = $4', [P, B, met.with_id, met.edge_id]);
  ok(seen[0]?.with_label === 'Character-950' && (await q('select with_label from entity_timeline($1, null, $2) where edge_id = $3', [P, met.with_id, met.edge_id]))[0].with_label === NAME, 'a name changed in a branch is the new one there and the old one here');
  ok((await q('select label from change_names($1, $2, $3)', [P, B, 'Then Character-951 leaves.'])).map((r) => r.label).join() === 'Character-950' && !(await q('select label from change_names($1, null, $2)', [P, 'Then Character-951 leaves.'])).length, 'and is found by what the branch calls them');
  const once = await q('select id, count(*)::int as n, max(label) as label from record_nodes($1, $2) group by id having count(*) > 1 or id = $3', [P, B, X]);
  ok(once.length === 1 && once[0].n === 1 && once[0].label === 'Character-950', 'it is there once, not beside what it replaced', J(once));
  const lesson = await q('select * from change_lessons($1, $2, $3::uuid[])', [P, B, [X]]);
  ok(lesson.length === 0 && (await q('select * from change_lessons($1, null, $2::uuid[])', [P, [X]])).length > 0, 'the check looks for them in the lines by the names of that branch');
  await say('branch_let_go', [P, B, 'graph_nodes', X]);
  ok((await q('select label from record_nodes($1, $2) where id = $3', [P, B, X]))[0].label === NAME, 'let go, they are as in the main story again');
}

// ---------------------------------------------------------------- C. letting go, and following
console.log('C. what a branch has not changed follows the main story');
{
  const d = await copyOf(db); await actAs(d, U);
  const titles = async (b) => Object.fromEntries((await all(d, 'select id, title from arcs_list($1, $2)', [P, b])).map((r) => [r.id, r.title]));
  await decide([{ table: 'arc', id: A3, decision: 'edit', edit: { status: 'dormant' } }, { table: 'arc', id: A1, decision: 'edit', edit: { title: 'Renamed In Main-001' } }, { table: 'arc', new: { kind: 'theme', title: 'New In Main-001', owner_id: null } }], null, d);
  const [m, b, c] = [await titles(null), await titles(B), await titles(C)];
  ok(b[A1] === 'Renamed In The Branch-001' && m[A1] === 'Renamed In Main-001' && c[A1] === 'Renamed In Main-001', 'what it replaced stays its own; a branch that did not follows');
  ok(Object.values(b).includes('New In Main-001'), 'what is added to the main story later is in the branch too');
  await say('branch_let_go', [P, B, 'arcs', A1], d);
  ok((await titles(B))[A1] === 'Renamed In Main-001', 'let go, it is as the main story has it now');
  await decide([{ table: 'arc', id: A1, decision: 'edit', edit: { title: 'Taken Up Again-001' } }], B, d);
  ok((await titles(B))[A1] === 'Taken Up Again-001' && (await all(d, 'select 1 from arcs where branch_id = $1 and title like $2', [B, '%Again%'])).length === 1 && (await one(d, "select count(*)::int n from arcs where branch_id = $1 and (supersedes_id = $2 or base ->> 'let_go' = $2::text)", [B, A1])).n === 1, 'taken up again, it is the same copy and not a second');
  await say('branch_let_go', [P, B, 'arcs', N], d);
  ok((await all(d, 'select retired_at from arcs_list($1, $2) where id = $3', [P, B, N]))[0].retired_at !== null, 'something only the branch has is set aside, not lost');
  const scene = async () => all(d, 'select * from branch_scene($1, $2, $3, $4)', [P, B, gone[0].source_type, gone[0].source_id]);
  const was = await scene();
  ok(was.some((r) => !r.here) && was.every((r) => r.here === ![r.from_id, r.to_id].includes(X)), 'a scene in the branch says which of its relations do not hold there', J(was.map((r) => [r.from_label, r.to_label, r.here])));
  await say('set_in_branch', [P, B, J([{ entity: X, source_type: gone[0].source_type, source_id: gone[0].source_id, here: true }])], d);
  ok((await scene()).every((r) => r.here), 'and one press puts them back');
  await d.close();
}
ok(/That is for a branch/.test(await says(say('set_in_branch', [P, null, '[]']))) && /Not a decision/.test(await says(say('set_in_branch', [P, B, J([{ id: randomUUID() }])]))), 'that way of saying it is for a branch only, and must say which way');
ok(/already has that name/.test(await says(decide([{ table: 'arc', id: A3, decision: 'edit', edit: { title: 'Only In The Branch-001', kind: 'symbol' } }], B))) && /already on the list/.test(await says(decide([{ table: 'arc', new: { kind: answers.arcs[2].kind, title: answers.arcs[2].title } }], B))), 'in a branch too, two arcs cannot have one name, one of them being the main story\'s');
ok(/Arcs are proposed in the main story/.test(await says(say('claim_arc_pass', [P, B, 'B1', 'm', '[]', 1]))), 'no model is asked to propose arcs in a branch: the scenes are the same');

// ---------------------------------------------------------------- D. side by side
console.log('D. side by side');
const compare = (a, b, { arc = null, who = null } = {}, d = db) => all(d, 'select * from branch_compare($1, $2, $3, $4, $5)', [P, a, b, arc, who]);
const diff = await compare(null, B);
const kinds = (rows, k) => rows.filter((r) => r.kind === k);
{
  const arcs = kinds(diff, 'arcs');
  ok(arcs.length === 4 && arcs.find((r) => r.id === A1).a.title === answers.arcs[0].title && arcs.find((r) => r.id === A1).b.title === 'Renamed In The Branch-001' && arcs.find((r) => r.id === N).a === null && arcs.find((r) => r.id === N).b.owner === NAME, 'the arcs that differ, and what each side says', J(arcs.map((r) => r.title)));
  ok(arcs.find((r) => r.id === A2).b.gone === true && arcs.find((r) => r.id === A2).a.gone === false, 'one set aside in the branch says so');
  const edges = kinds(diff, 'graph_edges');
  const relations = (await q('select id from graph_edges where project_id = $1 and branch_id is null and source_id = any ($2) and $3 in (from_node_id, to_node_id)', [P, gone.map((g) => g.source_id), X])).length;
  ok(edges.length === relations && edges.every((r) => r.a.gone === false && r.b.gone === true && [r.from_label, r.to_label].includes(NAME) && r.scene_title), `every relation taken out there, and no other: ${relations}`);
  ok(!kinds(diff, 'graph_nodes').length, 'what was changed and let go is not a difference');
  ok(kinds(diff, 'intent_notes').some((r) => r.b?.text === 'In the branch it is for something else.' && r.a === null) && kinds(diff, 'arc_links').length >= 2, 'the notes and the links too');
  const flip = await compare(B, null);
  ok(J(flip.map((r) => [r.kind, r.id, r.a, r.b]).sort()) === J(diff.map((r) => [r.kind, r.id, r.b, r.a]).sort()), 'the other way round it is the same, the other way round');
  ok(!(await compare(B, B)).length && !(await compare(null, null)).length && J(await compare(C, B)) === J(diff), 'nothing differs from itself; and against a branch with no differences it is as against the main story');
  const one1 = await compare(null, B, { arc: A1 });
  ok(one1.length > 3 && one1.length < diff.length && one1.every((r) => r.arcs.includes(A1)) && diff.filter((r) => r.arcs.includes(A1)).length === one1.length, `one arc alone: ${one1.length} of ${diff.length}`);
  const him = await compare(null, B, { who: X });
  ok(him.length >= edges.length + 1 && him.some((r) => r.id === N) && him.every((r) => r.people.includes(X)), 'one character alone, with the arcs they own');
  ok(!(await compare(null, B, { who: named('Character-003') === X ? X : [...new Set(S.flatMap((s) => s.content.match(/Character-\d{3}/g) ?? []))].map(named).find((id) => id !== X && !diff.some((r) => r.people.includes(id))) })).length, 'and nothing for somebody nothing changed for');
  const other = await say('start_branch', [P, 'Placeholder branch 3', '', null]);
  await decide([{ table: 'arc', id: A1, decision: 'edit', edit: { title: 'Third way-001' } }], other);
  const both = (await compare(other, B, { arc: A1 })).find((r) => r.kind === 'arcs');
  ok(both.a.title === 'Third way-001' && both.b.title === 'Renamed In The Branch-001', 'two branches are laid beside each other the same way');
}
ok((await list()).find((b) => b.id === B).differences === diff.length, 'the list says how many differences there are');

done();
