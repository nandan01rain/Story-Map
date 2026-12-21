// What branches cost (impact build R7): the same questions of R6's database, of R7's main story, and of a branch with
// changes in it. Synthetic text, an in-memory Postgres, through row-level security as a signed-in account. Prints
// medians and worsts in milliseconds; proves nothing by itself.
//   node --experimental-transform-types --no-warnings scripts/r7-timings.mjs [words]     (repo root; 40,000 words)
import { impactStart } from '../supabase/functions/assistant/impact.ts';
import { actAs, fakeSupabase, P, sqlFile, U } from '../supabase/tests/r3_db.mjs';
import { readyDb, storyIn } from '../supabase/tests/r6_db.mjs';

const words = Number(process.argv[2]) || 40_000, db = await readyDb(), { saga, answers, named, arcIds } = await storyIn(db, { words, seed: 'r7-timings', books: 5 });
const q = async (sql, params) => (await db.query(sql, params)).rows, J = JSON.stringify;
// A real server keeps statistics on its tables and plans by them; this one has to be told to.
const settle = async () => { await db.exec('reset role'); await db.exec('analyze'); await actAs(db, U); };
await settle();
const { text, from_story_time: T } = answers.change, label = 'Character-017', X = named(label);
const ctx = { supabase: fakeSupabase(db), userId: U, meta: {}, store: { get: async () => null, put: async () => {} }, secret: 'x'.repeat(40) };
const change = async (branch) => (await q('select save_change($1::jsonb) as id', [J({ project_id: P, branch_id: branch, words: text, names: [{ id: X, label, how: 'gone' }], terms: [], applies_from: 'time', applies_from_story_time: T })]))[0].id;
const start = async (branch, id) => { const r = await impactStart({ projectId: P, branchId: branch, changeId: id, assistant: false }, ctx); if (r.status !== 200) throw new Error(J(r.body)); return r.body; };
const asks = (b, id) => ({
  'the whole first step of a check (saved)': () => start(b, id),
  'change_scenes': () => q('select * from change_scenes($1, $2, $3::uuid[], $4)', [P, b, [X], T]),
  'arcs_for_check, one character': () => q('select * from arcs_for_check($1, $2, $3, $4, null, true)', [P, b, X, T]),
  'arcs_list': () => q('select * from arcs_list($1, $2)', [P, b]),
  'entity_scenes, one character': () => q('select * from entity_scenes($1, $2, $3)', [P, b, X]),
  'changes_list': () => q('select * from changes_list($1, $2)', [P, b]),
  'impact_flags': () => q('select * from impact_flags($1, $2, $3)', [P, b, id]),
});
const measure = async (list, times = 5) => { const out = {}; for (const [name, run] of Object.entries(list)) { const took = []; for (let i = 0; i < times; i++) { const t = performance.now(); await run(); took.push(performance.now() - t); } took.sort((a, b) => a - b); out[name] = `${Math.round(took[times >> 1])} (${Math.round(took.at(-1))})`; } return out; };

const main = await change(null); await start(null, main);
const r6 = await measure(asks(null, main));
await db.exec('reset role'); await db.exec(sqlFile('20261221_branches.sql')); await settle();
const r7 = await measure(asks(null, main));
const branch = (await q("select start_branch($1, 'Timed', '', null) as id", [P]))[0].id;
const arcs = Object.values(arcIds), scenes = saga.scenes.filter((s) => s.content.includes(label));
await q('select decide_arcs($1, $2, $3::jsonb)', [P, branch, J(arcs.slice(0, 10).map((id, i) => ({ table: 'arc', id, decision: 'confirm', edit: { title: `Another-${i}` } })))]);
await q('select set_in_branch($1, $2, $3::jsonb)', [P, branch, J(scenes.slice(0, Math.ceil(scenes.length / 4)).map((s) => ({ entity: X, source_type: 'treatment', source_id: s.id, here: false })))]);
const inside = await change(branch), did = await start(branch, inside); await settle();
const rows = (await q('select max(total) as n from branch_compare($1, null, $2)', [P, branch]))[0].n;
const there = await measure(asks(branch, inside));
const own = await measure({
  'branches_list': () => q('select * from branches_list($1)', [P]),
  'branch_compare, against the main story': () => q('select * from branch_compare($1, null, $2)', [P, branch]),
  'branch_compare, one character': () => q('select * from branch_compare($1, null, $2, null, $3)', [P, branch, X]),
  'branch_clashes': () => q('select * from branch_clashes($1, $2)', [P, branch]),
  'branch_scene': () => q("select * from branch_scene($1, $2, 'treatment', $3)", [P, branch, scenes[0].id]),
});
console.log(`${saga.scenes.reduce((n, s) => n + s.content.split(/\s+/).length, 0).toLocaleString('en-US')} words, ${saga.scenes.length} scenes, ${arcs.length} arcs. The branch differs in ${rows} things; its check raised ${did.flags} flags.\nMilliseconds, median of five (worst).\n`);
console.log(`  ${''.padEnd(42)} ${'before R7'.padStart(14)} ${'main story'.padStart(14)} ${'in the branch'.padStart(14)}`);
for (const name of Object.keys(r6)) console.log(`  ${name.padEnd(42)} ${r6[name].padStart(14)} ${r7[name].padStart(14)} ${there[name].padStart(14)}`);
console.log(''); for (const [name, t] of Object.entries(own)) console.log(`  ${name.padEnd(42)} ${t.padStart(14)}`);
let seen = Number((await q('select max(total) as n from branch_clashes($1, $2)', [P, branch]))[0].n ?? 0), t = performance.now();
await q("select set_branch($1, $2, 'adopted', 'Timed.', $3)", [P, branch, seen]); const up = performance.now() - t; t = performance.now();
await q("select set_branch($1, $2, 'active', 'Timed.', null)", [P, branch]);
console.log(`  ${'adopting it, and taking it back (once each)'.padEnd(42)} ${`${Math.round(up)}, ${Math.round(performance.now() - t)}`.padStart(13)}`);
await db.close();
