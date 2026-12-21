// Impact build R7: where a branch and the main story collide, adopting one and taking it back, projects and accounts kept
// apart, and a project put back from a backup. In memory, synthetic text only. Run: cd supabase/tests && node r7_adopt.mjs
import { randomUUID } from 'node:crypto';
import { TABLES, upsertOptions } from '../../mobile/src/lib/restoreTables.ts';
import { actAs, P, PX, PY, tally, U, U2 } from './r3_db.mjs';
import { all, one, read, storyIn } from './r6_db.mjs';
import { base, copyOf, everythingRead, planted, says, tidy } from './r7_db.mjs';

const { ok, done } = tally();
const J = JSON.stringify;
const made = await base({ r7: true }), { db, saga, answers, named, extra } = made;
const S = saga.scenes, NAME = answers.change.entity, X = named(NAME), T = answers.change.from_story_time, change = extra.change;
const q = (sql, params) => all(db, sql, params);
const say = async (fn, args, d = db) => (await one(d, `select ${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as r`, args.map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? J(a) : a)))).r;
const decide = (items, branch = null, d = db, project = P) => say('decide_arcs', [project, branch, J(items)], d);
const list = async (project = P) => q('select * from branches_list($1)', [project]);
const B = await say('start_branch', [P, 'Placeholder branch 1', 'What it tries.', null]), C = await say('start_branch', [P, 'Placeholder branch 2', '', change]);
const { A1, A2, A3, A4, lineOf, beat, gone, edits } = await planted(made, db);
const N = await edits(db, B);

// ---------------------------------------------------------------- A. where the two have come apart
console.log('A. where a branch and the main story collide');
const clashes = (b, d = db) => all(d, 'select * from branch_clashes($1, $2)', [P, b]);
ok((await clashes(B)).length === 0, 'nothing collides while the main story has not moved');
{
  const d = await copyOf(db); await actAs(d, U);
  const mine = await decide([{ table: 'arc', id: A1, decision: 'edit', edit: { title: 'Renamed In Main-001' } }, { table: 'arc', id: A4, decision: 'retire' }, { table: 'arc', new: { kind: 'symbol', title: 'only in the branch-001', owner_id: null } },
    { table: 'arc', id: A2, decision: 'retire' }], null, d);
  const c = await clashes(B, d), of = (w) => c.filter((r) => r.why === w);
  ok(of('main_changed').some((r) => r.id === A1 && r.was.title === answers.arcs[0].title && r.main.title === 'Renamed In Main-001' && r.here.title === 'Renamed In The Branch-001'), 'both changed the same arc: what it was, and what each has now');
  ok(!c.some((r) => r.id === A2), 'both did the same: that is not a collision');
  ok(of('same_name').length === 1 && of('same_name')[0].id === mine.made[0], 'both added an arc of one name');
  ok(/Both have something called/.test(await says(say('set_branch', [P, B, 'adopted', 'because', c.length], d))), 'and until one is renamed the branch cannot be adopted');
  await decide([{ table: 'arc', id: mine.made[0], decision: 'edit', edit: { title: 'Moved out of the way-001' } }], null, d);
  const n = (await clashes(B, d)).length;
  ok(/There are now \d+ places/.test(await says(say('set_branch', [P, B, 'adopted', 'because', 0], d))) && n > 0, 'nor while there are collisions the writer has not been shown');
  ok((await says(say('set_branch', [P, B, 'adopted', 'because', n], d))) === '' && (await all(d, 'select title from arcs where id = $1', [A1]))[0].title === 'Renamed In The Branch-001', 'shown, it can be, and the branch\'s word stands');
  ok((await one(d, 'select title from arcs where branch_id = $1 and supersedes_id = $2', [B, A1])).title === 'Renamed In Main-001', 'what the main story said is kept');
  await d.close();
}
{
  // Things added to the main story about the person the branch's change is about, after it began.
  const d = await copyOf(db); await actAs(d, U);
  ok(!(await clashes(C, d)).length, 'a branch with a change in it begins with nothing to look at either');
  const late = S.findIndex((s) => s.story_time >= T && !s.content.includes(NAME)), early = S.findIndex((s) => s.story_time < T && s.content.includes(NAME)), later = S.findIndex((s) => s.story_time >= T && s.content.includes(NAME));
  const quoteWith = (i) => S[i].content.split(/(?<=\.)\s+/).find((x) => x.includes(NAME));
  const A = (await decide([{ table: 'arc', new: { kind: 'thread', title: 'Later thread-001', owner_id: null } }], null, d)).made[0];
  await decide([beat(A, late, 'setup'), { table: 'beat', new: { ...beat(A, early, 'setup').new, quote: quoteWith(early) } }, { table: 'beat', new: { ...beat(A, later, 'payoff').new, quote: quoteWith(later) } }], null, d);
  const c = await clashes(C, d);
  ok(c.length === 1 && c[0].why === 'touches' && c[0].scene_id === S[later].id && c[0].title === 'Later thread-001', 'a line added since that names them, from where the change holds, is shown; one before it, and one that does not name them, are not', J(c.map((r) => [r.why, r.scene_title])));
  const e = await one(d, "select id from graph_edges where project_id = $1 and branch_id is null and edge_type = 'PRESENT_AT' and from_node_id = $2 and source_id = $3", [P, X, S[later].id]);
  await say('decide_reading', [P, J([{ table: 'edge', id: e.id, decision: 'confirm' }])], d);
  ok((await clashes(C, d)).some((r) => r.kind === 'graph_edges' && r.id === e.id), 'and so is what was said of them in a scene since');
  // The same line added on both sides.
  await decide([beat(A3, 8, 'setup')], C, d); await decide([beat(A3, 8, 'echo')], null, d);
  ok((await clashes(C, d)).some((r) => r.why === 'both_added' && r.kind === 'arc_beats'), 'the same line added on both sides is shown');
  const n = (await clashes(C, d)).length;
  await say('set_branch', [P, C, 'adopted', 'because', n], d);
  const twice = await all(d, 'select role from arc_timeline($1, null, $2) where source_id = $3 and quote = $4', [P, A3, S[8].id, lineOf(8)]);
  ok(twice.length === 1 && twice[0].role === 'echo', "and on adopting, the main story's stands, once");
  await d.close();
}

// ---------------------------------------------------------------- B. adopt, shelve, reopen
console.log('B. adopt, take back, shelve, reopen: nothing lost');
{
  const exact = async () => tidy(J(await q(`select 'n' as t, to_jsonb(x) - 'updated_at' as r from graph_nodes x union all select 'e', to_jsonb(x) - 'updated_at' from graph_edges x union all select 'a', to_jsonb(x) - 'updated_at' from arcs x
    union all select 'b', to_jsonb(x) - 'updated_at' from arc_beats x union all select 'l', to_jsonb(x) - 'updated_at' from arc_links x union all select 'i', to_jsonb(x) - 'updated_at' from intent_notes x
    union all select 'c', to_jsonb(x) - 'updated_at' from changes x union all select 'r', to_jsonb(x) from impact_runs x union all select 'h', to_jsonb(x) - 'updated_at' from impact_hits x order by 1, 2`)), []);
  const own = await say('save_change', [J({ project_id: P, branch_id: B, words: `${NAME} is not there.`, names: [{ id: X, label: NAME, how: 'changed' }], applies_from: 'always' })]);
  const [rows0, main0, branch0] = [await exact(), (await everythingRead(db, null, { ...made, more: [N] })).text, (await everythingRead(db, B, { ...made, more: [N] })).text];
  ok(/Say why/.test(await says(say('set_branch', [P, B, 'adopted', ' ', 0]))), 'to adopt one the writer says why');
  const asked = (await q("select count(*)::int n from decisions where source_kind = 'branch'"))[0].n;
  await say('set_branch', [P, B, 'adopted', 'It is better.', 0]);
  ok((await everythingRead(db, null, { ...made, more: [N] })).text === branch0, 'adopted, the main story answers exactly as the branch did');
  ok((await q('select id from changes_list($1, null)', [P])).some((r) => r.id === own), 'and has its changes');
  ok((await everythingRead(db, B, { ...made, more: [N] })).text === branch0, 'a device that still asks for the branch is given the main story, not what was replaced');
  ok((await q('select title from arcs where branch_id = $1 and supersedes_id = $2', [B, A1]))[0].title === answers.arcs[0].title, 'what the main story said before is kept, on the branch');
  ok(/Reopen it before changing/.test(await says(decide([{ table: 'arc', id: A3, decision: 'edit', edit: { status: 'dormant' } }], B))), 'an adopted branch is not written in');
  ok((await list()).find((b) => b.id === B).status === 'adopted' && (await list()).find((b) => b.id === B).latest, 'the list says which one it was');
  await say('set_branch', [P, B, 'shelved', 'Not yet after all.']);
  ok(await exact() === rows0, 'taken back and shelved, every row is as it was before: not one lost, not one changed');
  ok((await everythingRead(db, null, { ...made, more: [N] })).text === main0, 'the main story answers as it did before');
  ok(/That branch is shelved/.test(await says(say('save_intent', [P, B, 'arc', A1, 'x', 'new']))) && /That branch is shelved/.test(await says(say('save_change', [J({ project_id: P, branch_id: B, words: 'x', names: [], applies_from: 'always' })]))), 'a shelved branch is not written in');
  ok(/Reopen the branch first/.test(await says(say('set_branch', [P, B, 'adopted', 'x', 0]))), 'nor adopted, until it is open again');
  await say('set_branch', [P, B, 'active', '']);
  ok(await exact() === rows0 && (await everythingRead(db, B, { ...made, more: [N] })).text === branch0, 'reopened, the branch answers as it did, with nothing lost');
  const said = await q("select * from decisions where source_kind = 'branch' order by created_at");
  ok(asked === 0 && said.length === 3 && said[0].kind === 'ruling' && said[0].reason === 'It is better.' && /now the main story/.test(said[0].subject) && /no longer the main story/.test(said[1].subject) && said[1].reason === 'Not yet after all.' && /open again/.test(said[2].subject), "each step is in the decision record, with the writer's reason", J(said.map((x) => x.subject)));

  // Work done in the main story while it was adopted goes back with it, where it belongs to the branch.
  const d = await copyOf(db); await actAs(d, U);
  await say('set_branch', [P, B, 'adopted', 'again', 0], d);
  const N2 = (await decide([beat(N, 9, 'echo'), { table: 'arc', id: A1, decision: 'edit', edit: { status: 'dormant' } }, { table: 'arc', new: { kind: 'theme', title: 'Made since-001', owner_id: null } }], null, d)).made.at(-1);
  const third = await say('start_branch', [P, 'Placeholder branch 4', '', null], d);
  await decide([{ table: 'arc', id: A3, decision: 'edit', edit: { title: 'By the fourth-001' } }], third, d);
  await say('set_branch', [P, third, 'adopted', 'and this', (await clashes(third, d)).length], d);
  ok(/Take back “Placeholder branch 4” first/.test(await says(say('set_branch', [P, B, 'active', 'x'], d))), 'two adopted one after the other come back the other way round');
  await say('set_branch', [P, third, 'active', 'x'], d); await say('set_branch', [P, B, 'active', 'x'], d);
  ok((await all(d, 'select role from arc_timeline($1, $2, $3)', [P, B, N])).length === 3 && !(await all(d, 'select 1 from arc_timeline($1, null, $2)', [P, N])).length, 'a line added meanwhile to an arc of the branch goes back with that arc');
  const st = async (b) => (await all(d, 'select status from arcs_list($1, $2) where id = $3', [P, b, A1]))[0].status;
  ok(await st(B) === 'dormant' && await st(null) === 'active' && (await all(d, 'select 1 from arcs_list($1, null) where id = $2', [P, N2])).length === 1, 'an edit made meanwhile to something the branch replaced stays with the branch, and what is new in the main story stays there');
  await d.close();

  // Two that change names with each other.
  const e = await copyOf(db); await actAs(e, U);
  const Q = await say('start_branch', [P, 'Placeholder branch 5', '', null], e);
  const two = (await decide([{ table: 'arc', new: { kind: 'theme', title: 'First-001', owner_id: null } }, { table: 'arc', new: { kind: 'theme', title: 'Second-001', owner_id: null } }], null, e)).made;
  const name = (id, title) => ({ table: 'arc', id, decision: 'edit', edit: { title } });
  await decide([name(two[0], 'Aside-001'), name(two[1], 'First-001'), name(two[0], 'Second-001'), { table: 'arc', new: { kind: 'theme', title: 'Aside-001', owner_id: null } }], Q, e);
  const titles = async () => (await all(e, 'select id, title from arcs_list($1, null) where id = any ($2)', [P, two])).sort((x, y) => two.indexOf(x.id) - two.indexOf(y.id)).map((r) => r.title).join();
  ok(!(await clashes(Q, e)).length && (await says(say('set_branch', [P, Q, 'adopted', 'x', 0], e))) === '' && await titles() === 'Second-001,First-001', 'two arcs that changed names with each other in a branch are adopted');
  await say('set_branch', [P, Q, 'active', 'x'], e);
  ok(await titles() === 'First-001,Second-001', 'and come back');
  await e.close();
}

// ---------------------------------------------------------------- C. other projects, other accounts, signed out
console.log('C. projects, branches and accounts stay apart');
{
  const away = await storyIn(db, { project: PY, fresh: true, made: { saga, answers } });
  const Y = away.named(NAME);
  const BY = await say('start_branch', [PY, 'Placeholder branch 1', '', null]);
  const here = (await everythingRead(db, null, made)).text;
  ok((await list(PY)).length === 1 && !(await list()).some((b) => b.id === BY), 'each project has its own branches');
  ok((await everythingRead(db, BY, made)).text === (await everythingRead(db, null, made)).text.replace('', ''), "another project's branch changes nothing here");
  ok(/not in this project/.test(await says(decide([{ table: 'arc', id: A1, decision: 'retire' }], BY))) && /not in this project/.test(await says(decide([{ table: 'arc', id: A1, decision: 'retire' }], B, db, PY))) && /not in this project/.test(await says(say('set_branch', [PY, B, 'shelved', 'x']))), 'and cannot be written in from here, nor shelved from there');
  await say('set_in_branch', [PY, BY, J([{ entity: X, source_type: gone[0].source_type, source_id: gone[0].source_id, here: false }])]);
  ok(!(await q('select 1 from graph_edges where branch_id = $1', [BY])).length, "a branch cannot take a copy of another project's row");
  ok((await q('select * from entity_scenes($1, $2, $3)', [PY, B, X])).length === 0 && (await q('select * from entity_scenes($1, $2, $3)', [PY, B, Y])).length > 0, 'a branch id from one project, asked about in the other, gives that other\'s main story');
  ok(!(await q('select * from branch_compare($1, $2, $3)', [PY, null, B])).length && !(await q('select * from branch_clashes($1, $2)', [PY, B])).length && !(await q('select * from branch_rows($1, $2)', [PY, B])).length, 'nothing of it shows in a comparison or a collision there');
  ok((await everythingRead(db, null, made)).text === here, 'and this project answers as before');
  await actAs(db, U2);
  ok(!(await list()).length && !(await q('select * from branch_rows($1, $2)', [P, B])).length && !(await q('select * from branch_compare($1, null, $2)', [P, B])).length, 'another account sees none of it');
  ok(/not in this project/.test(await says(say('set_branch', [P, B, 'shelved', 'x']))) && /row-level security/.test(await says(say('start_branch', [P, 'x', '', null]))), 'and can neither shelve one nor begin one');
  ok(!(await list(PX)).length, 'an empty project has none');
  await actAs(db, U);
}

// ---------------------------------------------------------------- D. backup and restore
{
  const change = (await q('select * from changes limit 1'))[0], names = ['changes', 'branches', 'decisions', 'projects', null];
  const was = J(await q('select * from changes order by id')), refused = [];
  for (const t of names) refused.push(await says(say('row_put', [t, change.id, { words: 'Placeholder' }])));
  ok(refused.every((m) => /A branch cannot differ in that/.test(m)) && J(await q('select * from changes order by id')) === was, 'the function that rewrites a row takes the six tables a branch can differ in, and no other', J(refused));
  ok((await q("select row_says('changes', '{\"words\": \"x\"}'::jsonb) as r"))[0].r === null, 'and the one that says what a row says knows only those six');
}

console.log('D. a copy of a project, put back');
{
  ok(TABLES.some(([t]) => t === 'branches') && upsertOptions('branches').ignoreDuplicates, 'branches are in the backup, and one already there is left as it is');
  const d = await copyOf(db); await actAs(d, U);
  await say('set_branch', [P, B, 'adopted', 'for the copy', 0], d); // the hardest state to carry: rows of both sides changed over
  const tables = TABLES.filter(([t]) => ['treatments', 'treatment_versions', 'storyboard_cast', 'decisions', 'branches', 'graph_nodes', 'graph_edges', 'arcs', 'arc_beats', 'arc_links', 'intent_notes', 'arc_passes', 'changes', 'impact_runs', 'impact_hits'].includes(t));
  const ids = new Map(), PN = randomUUID();
  const fresh = (v) => J(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids.get(id) ?? id);
  const snap = {};
  for (const [t] of tables) { snap[t] = (await all(d, `select to_jsonb(x) as r from ${t} x where project_id = $1 order by id`, [P])).map((r) => r.r); for (const r of snap[t]) ids.set(r.id, randomUUID()); }
  ids.set(P, PN);
  await d.exec('reset role'); await d.query("insert into projects values ($1, $2, 'Copy')", [PN, U]); await actAs(d, U);
  for (const [t] of tables) {
    const cols = (await all(d, "select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER'", [t])).map((c) => `"${c.c}"`).join(', ');
    for (const r of snap[t]) await d.query(`insert into ${t} (${cols}) select ${cols} from jsonb_populate_record(null::${t}, $1::jsonb)`, [fresh(r)]);
  }
  // A second project has just been loaded at once. A live server counts new rows by itself; this one has to be told to.
  await d.exec('reset role'); await d.exec('analyze'); await actAs(d, U);
  const counts = async (p) => J(await Promise.all(tables.map(async ([t]) => [t, (await one(d, `select count(*)::int n from ${t} where project_id = $1`, [p])).n])));
  ok(await counts(P) === await counts(PN) && JSON.parse(await counts(PN)).every(([, n]) => n > 0 ), 'every row of every table comes across, none of them empty here', await counts(PN));
  // In an order of their own: rows that tie are given by id, and the copy's ids are others.
  const as = async (p, b) => {
    const m = p === P ? (x) => x : (x) => ids.get(x) ?? x, out = [];
    for (const [sql, args] of [['select id, kind, title, status, retired_at from arcs_list($1, $2)', [p, b]], ['select * from arc_timeline($1, $2, $3)', [p, b, m(A1)]], ['select what, with_label, source_id from entity_timeline($1, $2, $3)', [p, b, m(X)]]]) out.push((await all(d, sql, args)).map((r) => tidyIds(J(r), p === P ? null : ids)).sort());
    return J(out);
  };
  ok(await as(P, null) === await as(PN, null), 'the copy answers as the project does', `\n${(await as(P, null)).slice(0, 700)}\n${(await as(PN, null)).slice(0, 700)}`);
  await say('set_branch', [PN, ids.get(B), 'active', 'in the copy'], d); await say('set_branch', [P, B, 'active', 'in the first'], d);
  ok(await as(P, null) === await as(PN, null) && await as(P, B) === await as(PN, ids.get(B)) && await as(P, B) !== await as(P, null), 'and an adopted branch can still be taken back in the copy');
  await d.close();
}
function tidyIds(text, ids) {
  if (!ids) return text;
  const back = new Map([...ids].map(([a, b]) => [b, a]));
  return text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => back.get(id) ?? id);
}

// ---------------------------------------------------------------- E. after pasting
console.log('E. after pasting');
await db.exec('reset role');
const after = await q(read('checks/20261221_after.sql'));
ok(after.length === 8 && after.every((r) => r.ok), 'the after-paste check says true on every row', J(after));
const reverse = read('reverse/20261221_branches_reverse.sql');
ok(/There are branches/.test(await says(db.exec(reverse))), 'the reverse script refuses while there is a branch');
await db.exec('rollback');
done();
