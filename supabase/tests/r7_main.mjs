// Impact build R7: the migration itself, and the main story under it. With no branch, every function that knows about
// branches must answer, refuse and write exactly as it did before 20261221_branches.sql; and it can be backed out.
// In memory, synthetic text only. Run: cd supabase/tests && node r7_main.mjs
import { randomUUID } from 'node:crypto';
import { actAs, grantAll, P, sqlFile, tally, U } from './r3_db.mjs';
import { all, changesDb, one, read } from './r6_db.mjs';
import { base, copyOf, dump, everythingRead, firstDifference, R7, says } from './r7_db.mjs';

const { ok, done } = tally();
const J = JSON.stringify;

// ---------------------------------------------------------------- A. the migration, and the main story under it
console.log('A. the migration, and the main story under it');
{
  const bare = await changesDb({ without: '20261220c_change_check.sql' });
  ok(/Run 20261220c_change_check.sql first/.test(await says(bare.exec(sqlFile(R7)))) && (await one(bare, "select to_regclass('public.branches') as t")).t === null, 'without R6 it stops, and nothing was changed');
  await bare.close();
}
const made = await base();
const { db } = made;
const { saga, answers, named, arcIds } = made;
const S = saga.scenes, X = named(answers.change.entity);
const before = await everythingRead(db, null, { ...made, whole: true });
ok(before.calls > 200 && before.rows > 2000, `every reading function was asked about every name, arc and change: ${before.calls} answers, ${before.rows} rows`);
const old = await copyOf(db); // the same story in a database that never had R7
await db.exec('reset role');
ok((await says(db.exec(sqlFile(R7)))) === '', 'it goes in');
ok((await says(db.exec(sqlFile(R7)))) === '', 'a second run changes nothing and does not fail');
await grantAll(db);
for (const d of [db, old]) await actAs(d, U);
ok((await everythingRead(db, null, { ...made, whole: true })).text === before.text, 'with no branch, every one of them answers as it did before it, letter for letter');
const say = async (fn, args, d = db) => (await one(d, `select ${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as r`, args.map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? J(a) : a)))).r;
const decide = (items, branch = null, d = db, project = P) => say('decide_arcs', [project, branch, J(items)], d);

// The writer's own work in the main story: the same, with and without R7.
{
  const work = async (d) => {
    const [A1, A2, A3, A4] = answers.arcs.map((a) => arcIds[a.id]);
    const b = await all(d, "select id from arc_beats where arc_id = $1 and branch_id is null order by quote", [A1]);
    const mine = await decide([{ table: 'arc', new: { kind: 'theme', title: 'Placeholder theme 9', owner_id: X } }, { table: 'arc', id: A1, decision: 'edit', edit: { title: 'Another name', status: 'dormant', books: ['B1'] } }, { table: 'beat', id: b[0].id, decision: 'retire' },
      { table: 'beat', id: b[1].id, decision: 'edit', edit: { role: 'echo', note: 'a note' } }], null, d);
    const line = S[3].content.split(/(?<=\.)\s+/)[1];
    await decide([{ table: 'beat', new: { arc_id: mine.made[0], role: 'setup', source_type: 'treatment', source_id: S[3].id, quote: line, note: '' } }, { table: 'beat', new: { arc_id: A2, role: 'setup', source_type: 'treatment', source_id: S[3].id, quote: line, note: 'twice' } },
      { table: 'link', new: { from_arc: A3, to_arc: A1, kind: 'mirrors', note: '' } }, { table: 'link', new: { from_arc: A3, to_arc: mine.made[0], kind: 'threatens', note: 'why' } }], null, d);
    for (const [text, keep] of [['It is for this.', null], ['No, for that.', 'new'], ['And for this too.', 'both'], ['It was once for this.', 'old'], ['', null]]) await say('save_intent', [P, null, 'arc', A3, text, keep], d);
    await say('merge_arcs', [P, null, A3, A4], d);
    await say('merge_arcs', [P, null, mine.made[0], A2], d);
    const out = [];
    for (const items of [[{ table: 'arc', id: A2, decision: 'edit', edit: { title: 'Another name', kind: answers.arcs[0].kind } }], [{ table: 'arc', new: { kind: answers.arcs[0].kind, title: 'another NAME', owner_id: null } }], [{ table: 'arc', id: A3, decision: 'restore' }],
      [{ table: 'link', new: { from_arc: A3, to_arc: A1, kind: 'mirrors' } }], [{ table: 'arc', id: randomUUID(), decision: 'retire' }], [{ table: 'beat', id: randomUUID(), decision: 'retire' }], [{ table: 'link', id: randomUUID(), decision: 'retire' }]]) out.push(await says(decide(items, null, d)));
    return out;
  };
  const a = await copyOf(db), b = await copyOf(old);
  for (const d of [a, b]) await actAs(d, U);
  const [ra, rb] = [await work(a), await work(b)];
  ok(J(ra) === J(rb) && ra.every(Boolean), 'deciding about arcs in the main story is refused in the same words as before', J([ra, rb]));
  const [da, dv] = [await dump(a), await dump(b)];
  ok(da.text === dv.text && da.rows > 60, `and leaves the same rows as before: ${da.rows}`, firstDifference(da.text, dv.text));
  await a.close(); await b.close();
}
await old.close();

// ---------------------------------------------------------------- B. backing it out
console.log('B. backing it out');
{
  const d = made.pristine;
  await d.exec('reset role');
  const bodies = async () => J(await all(d, "select proname, prosrc, pg_get_function_identity_arguments(oid) a from pg_proc where pronamespace = 'public'::regnamespace order by 1, 3"));
  const cols = async () => J(await all(d, "select table_name, column_name from information_schema.columns where table_schema = 'public' order by 1, 2"));
  const idx = async () => J(await all(d, "select indexname from pg_indexes where schemaname = 'public' order by 1"));
  const was = [await bodies(), await cols(), await idx()];
  await d.exec(sqlFile(R7));
  ok(await bodies() !== was[0], 'the migration changes functions');
  await d.exec(read('reverse/20261221_branches_reverse.sql'));
  const now = [await bodies(), await cols(), await idx()];
  ok(now[0] === was[0], 'with none, it puts every function back exactly as it was');
  ok(now[1] === was[1] && now[2] === was[2], 'and leaves no column and no index behind');
  await grantAll(d); await actAs(d, U);
  ok((await everythingRead(d, null, { ...made, whole: true })).text === before.text, 'the main story answers as it did before the migration');
  await d.exec('reset role');
  ok((await says(d.exec(sqlFile(R7)))) === '', 'and it can go in again');
}
done();
