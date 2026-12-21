// Impact build R8, the database: summaries that go out of date only up their own chain, a scene read once whichever
// model read it, what each model made, what a day has taken, handoff notes; and that it goes in, twice, and out again.
// In memory, synthetic text only. Run: cd supabase/tests && node r8_memory.mjs
import { createHash } from 'node:crypto';
import { actAs, grantAll, P, PX, PY, sqlFile, tally, U, U2 } from './r3_db.mjs';
import { all, changesDb, one, read, storyIn } from './r6_db.mjs';
import { propose } from './r5_db.mjs';
import { copyOf, R7, says } from './r7_db.mjs';
import { TABLES, upsertOptions } from '../../mobile/src/lib/restoreTables.ts';
import { makeSaga } from '../../scripts/make-synthetic-saga.mjs';

const { ok, done } = tally();
const J = JSON.stringify, md5 = (t) => createHash('md5').update(t).digest('hex');
const R8 = '20261222_summaries.sql';

console.log('A. the migration');
{
  const bare = await changesDb();
  ok(/Run 20261221_branches.sql first/.test(await says(bare.exec(sqlFile(R8)))) && (await one(bare, "select to_regclass('public.summaries') as t")).t === null, 'without R7 it stops, and nothing was changed');
  await bare.close();
}
const db = await changesDb();
await db.exec(sqlFile(R7)); await grantAll(db); await actAs(db, U);
const story = await storyIn(db, { words: 26_000, seed: 'r8' }), { saga } = story, S = saga.scenes;
const q = (sql, params) => all(db, sql, params);
const say = async (fn, args) => (await one(db, `select ${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as r`, args.map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? J(a) : a)))).r;
// loadSaga writes the record and not the reading; two scenes were read, by a model, before this migration.
const X = 'stand-in:x', Y = 'stand-in:y';
const hashOf = async (id) => (await one(db, 'select source_hash as h from reading_sources($1, $2)', [P, id])).h;
const readIt = async (id, model, prompt) => {
  const h = await hashOf(id), args = [P, null, 'treatment', id, h, model, ...(prompt ? [prompt] : [])];
  if (await say('claim_reading', args) !== true) return false;
  await say('record_reading', [{ project_id: P, branch_id: null, source_type: 'treatment', source_id: id, source_hash: h, model, title: 't', entities: [], interactions: [], facts: [], found: 5, kept: 4, discarded: 1, input_tokens: 100, output_tokens: 10, ...(prompt ? { prompt_version: prompt } : {}) }]);
  return true;
};
await readIt(S[0].id, X); await readIt(S[1].id, X);
await db.exec('reset role');
const bodies = () => q("select proname, regexp_replace(prosrc, '\\r', '', 'g') as prosrc, pg_get_function_identity_arguments(oid) a from pg_proc where pronamespace = 'public'::regnamespace order by 1, 3");
const idx = () => q("select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename in ('scene_reads', 'arc_passes') order by 1");
const was = J(await bodies()), wasIdx = J(await idx());
{ const why = await says(db.exec(sqlFile(R8))); ok(why === '', 'it goes in', why); if (why) process.exit(1); }
const first = J(await bodies());
ok((await says(db.exec(sqlFile(R8)))) === '' && J(await bodies()) === first, 'a second run changes nothing and does not fail');
const rows = async () => (await db.query(read('checks/20261222_after.sql'))).rows;
let r = await rows();
ok(r.length === 8 && r.every((x) => x.ok === true), `the after-check says true, ${r.length} times`, J(r.filter((x) => !x.ok)));
{
  const c = await copyOf(db); await c.exec('reset role');
  await c.exec('drop function public.usage_since(timestamptz); create policy "no" on public.summaries for delete using (true);');
  const bad = (await c.query(read('checks/20261222_after.sql'))).rows.filter((x) => !x.ok).length;
  ok(bad === 2, 'planted: a missing function and a way to delete are two rows of false', String(bad));
  await c.close();
}
{
  const c = await copyOf(db); await c.exec('reset role');
  await c.exec(read('reverse/20261222_summaries_reverse.sql'));
  const back = (await c.query("select proname, regexp_replace(prosrc, '\\r', '', 'g') as prosrc, pg_get_function_identity_arguments(oid) a from pg_proc where pronamespace = 'public'::regnamespace order by 1, 3")).rows;
  const ix = (await c.query("select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename in ('scene_reads', 'arc_passes') order by 1")).rows;
  ok(J(back) === was, 'backed out, every function is as it was');
  ok(J(ix) === wasIdx, 'and so are the indexes');
  ok(Number((await one(c, "select count(*)::int n from pg_class where relname in ('summaries', 'handoff_notes')")).n) === 2, 'the two tables stay, with what is in them');
  ok((await says(c.exec(sqlFile(R8)))) === '', 'and it can go in again');
  await c.close();
}
await grantAll(db); await actAs(db, U);

console.log('B. read is read, whichever model read it');
const queue = async (model, prompt = 1) => new Map((await q('select * from reading_queue($1, null, $2, 0, $3)', [P, model, prompt])).map((x) => [x.source_id, x]));
let Q = await queue(Y);
ok(Q.get(S[0].id).state === 'read' && Q.get(S[1].id).state === 'read' && Q.get(S[2].id).state === 'unread', 'another model is chosen: what was read stays read, and nothing becomes due');
ok(Q.get(S[0].id).mine === null && J(Q.get(S[0].id).read_by) === J([X]) && Q.get(S[0].id).found === 5, 'and it says which model read it, with its counts');
Q = await queue(X, 2);
ok(Q.get(S[0].id).state === 'read' && Q.get(S[0].id).mine === null, 'new instructions for the same model make nothing due either');
Q = await queue(X);
ok(Q.get(S[0].id).mine === 'read' && Q.get(S[0].id).attempts === 1, 'for the model that read it, it is its own');
ok(await readIt(S[0].id, X) === false, 'the same words, model and instructions are never claimed twice');
ok(await readIt(S[0].id, X, 2) === true && await readIt(S[0].id, Y) === true, 'the writer may have it read again: by newer instructions, or by another model');
const reads = await q('select model, prompt_version, status from scene_reads where source_id = $1 order by 1, 2', [S[0].id]);
ok(J(reads.map((x) => [x.model, x.prompt_version, x.status])) === J([[X, 1, 'read'], [X, 2, 'read'], [Y, 1, 'read']]), 'three readings of it, each finished under its own model and version', J(reads));
ok(J((await queue(Y)).get(S[0].id).read_by) === J([X, Y]), 'both models are named');
{ // a failure is the model's own
  const h = await hashOf(S[1].id);
  await say('claim_reading', [P, null, 'treatment', S[1].id, h, Y]);
  await q("update scene_reads set status = 'failed', error = 'it failed' where source_id = $1 and model = $2", [S[1].id, Y]);
  const y = (await queue(Y)).get(S[1].id), x = (await queue(X)).get(S[1].id), z = (await queue('stand-in:z')).get(S[1].id);
  ok(y.state === 'read' && y.mine === 'failed' && y.attempts === 1 && x.mine === 'read' && z.mine === null && z.attempts === 0, 'a second model that failed on it leaves it read, and counts against no other model');
}
const edit = (id, text) => q('update treatment_versions set content = $2 where treatment_id = $1', [id, text]);
await edit(S[0].id, `${S[0].content} One more line.`);
Q = await queue(Y);
ok(Q.get(S[0].id).state === 'changed' && Q.get(S[0].id).read_by.length === 0 && [...Q.values()].filter((x) => x.state === 'changed').length === 1, 'an edited scene is due for any model, and only that scene');
await edit(S[0].id, S[0].content);
ok((await queue(Y)).get(S[0].id).state === 'read', 'put back as it was, it is read again without being sent');
{ // arcs
  const asked = async (model, prompt = 1) => new Map((await q('select * from arc_sources($1, null, $2, 0, $3)', [P, model, prompt])).map((x) => [x.source_id, x]));
  const a = await asked('stand-in:m'), b = await asked(Y), c = await asked('stand-in:m', 2);
  ok([...a.values()].every((x) => x.state === 'read' && x.mine) && a.size === S.length, 'arcs: every scene was asked about, by one model');
  ok([...b.values()].every((x) => x.state === 'read' && !x.mine && x.read_by[0] === 'stand-in:m') && [...c.values()].every((x) => x.state === 'read' && !x.mine), 'another model or newer instructions: nothing is due, and it says who was asked');
  await edit(S[2].id, `${S[2].content} Another line.`);
  ok(J([...(await asked(Y)).values()].filter((x) => x.state === 'changed').map((x) => x.source_id)) === J([S[2].id]), 'an edited scene is asked about again, and only that one');
  await edit(S[2].id, S[2].content);
}

console.log('C. summaries go out of date up their own chain and nowhere else');
const tree = async (project = P) => { const out = []; for (;;) { const page = await q('select * from summary_tree($1, $2)', [project, out.length]); out.push(...page); if (!page.length || out.length >= page[0].total) return out; } };
const key = (n) => [n.level, n.source_id ?? '', n.part].join('|');
let T = await tree();
const lv = (l) => T.filter((n) => n.level === l);
ok(lv('scene').length === S.length && lv('book').length >= 2 && lv('saga').length === 1 && lv('stretch').length >= 4 && T.every((n) => n.state === 'missing'), `one for every scene, ${lv('stretch').length} stretches, ${lv('book').length} parts and the saga; none is made yet`);
ok(lv('scene').every((n) => n.source_hash === md5(S.find((s) => s.id === n.source_id).content)), "a scene's hash is of its words");
{ // the levels, worked out here a second time
  const parts = Map.groupBy(lv('scene'), (n) => n.part);
  let same = true;
  for (const [part, list] of parts) {
    const groups = [];
    for (const [i, n] of list.entries()) { if (!i || parseInt(md5(n.source_id).slice(0, 2), 16) % 16 === 0) groups.push([]); groups.at(-1).push(n); }
    const hs = groups.map((g) => md5(g.map((n) => n.source_hash).join(',')));
    const st = lv('stretch').filter((n) => n.part === part);
    same &&= groups.length === 1 ? st.length === 0 && list.every((n) => n.stretch === null) : J(st.map((n) => [n.source_id, n.source_hash, n.things])) === J(groups.map((g, i) => [g[0].source_id, hs[i], g.length])) && groups.every((g) => g.every((n) => n.stretch === g[0].source_id));
    same &&= lv('book').find((n) => n.part === part).source_hash === md5(list.map((n) => n.source_hash).join(','));
  }
  same &&= lv('saga')[0].source_hash === md5([...lv('book')].sort((a, b) => (a.part < b.part ? -1 : 1)).map((n) => n.source_hash).join(','));
  ok(same, 'the stretches, the parts and every hash above a scene are what a second working-out gives');
}
const save = (nodes, model = X, version = 1) => say('save_summaries', [{ project_id: P, model, prompt_version: version, items: nodes.map((n) => ({ level: n.level, source_type: n.source_type, source_id: n.source_id, part: n.part, source_hash: n.source_hash, text: `Of ${key(n)} by ${model}.`, chars: n.chars })) }]);
let s1 = await save(T);
ok(s1.saved === T.length && s1.changed_underneath === 0, `all ${T.length} are saved`);
T = await tree();
ok(T.every((n) => n.state === 'current' && n.model === X && n.text === `Of ${key(n)} by ${X}.`), 'and all are current');
{
  const victim = lv('scene').find((n) => n.stretch), chain = new Set([key(victim), `stretch|${victim.stretch}|${victim.part}`, `book||${victim.part}`, 'saga||']);
  await edit(victim.source_id, 'Other words now.');
  const now = await tree(), stale = now.filter((n) => n.state !== 'current');
  ok(stale.length === 4 && stale.every((n) => chain.has(key(n)) && n.state === 'stale' && n.text === null), `one scene edited: that scene, its stretch, its part and the saga are out of date; ${now.length - 4} others are not`, J(stale.map(key)));
  const late = await save([T.find((n) => key(n) === key(victim))]);
  ok(late.saved === 0 && late.changed_underneath === 1, 'a summary of words that have changed since is not saved, and it says so');
  await save(stale, Y);
  const mixed = await tree();
  ok(mixed.every((n) => n.state === 'current') && mixed.filter((n) => n.model === Y).length === 4 && mixed.filter((n) => n.model === X).length === now.length - 4, 'made again by another model: those four are its, and every other one stays');
  await edit(victim.source_id, S.find((s) => s.id === victim.source_id).content);
  T = await tree();
  ok(T.every((n) => n.state === 'current' && n.model === X), 'the words put back: the first four are current again, with nothing sent');
}
{
  const at = lv('stretch')[1], before = new Map(T.map((n) => [key(n), n.source_hash]));
  const mid = T.filter((n) => n.stretch === at.source_id)[1] ?? T.find((n) => n.source_id === at.source_id && n.level === 'scene');
  const pos = Number((await one(db, 'select position p from treatments where id = $1', [mid.source_id])).p);
  // An id that does not open a stretch of its own.
  let id; do { id = crypto.randomUUID(); } while (parseInt(md5(id).slice(0, 2), 16) % 16 === 0);
  await q('insert into treatments (id, user_id, project_id, title, position) values ($1, $2, $3, $4, $5)', [id, U, P, `${at.part} · Added`, pos + 1]);
  await q("insert into treatment_versions (treatment_id, user_id, project_id, content, status) values ($1, $2, $3, 'Added words.', 'live')", [id, U, P]);
  const now = await tree(), moved = now.filter((n) => before.get(key(n)) !== n.source_hash).map((n) => n.level).sort();
  ok(J(moved) === J(['book', 'saga', 'scene', 'stretch']), 'a scene added in the middle: itself, one stretch, one part and the saga; the stretches after it stay as they are', J(moved));
  await q('delete from treatment_versions where treatment_id = $1', [id]); await db.exec('reset role'); await q('delete from treatments where id = $1', [id]); await actAs(db, U);
}
ok(/not this account's/.test(await says(say('save_summaries', [{ project_id: PX, model: X, items: [] }]))), "another account's project is refused");
ok((await tree(PY)).length === 0, 'another project of the same account has none of these');

console.log('D. what each model made, and what a day has taken');
{
  const change = await say('save_change', [{ project_id: P, branch_id: null, words: 'A change.', names: [], applies_from: 'always' }]).catch((e) => e.message);
  const place = { type: 'treatment', id: S[4].id, quote: S[4].content.split(/(?<=\.)\s+/)[1] };
  const hit = (model, i) => ({ net: model ? 3 : 1, layer: 1, kind: 'direct_contradiction', arc_id: null, places: [place], evidence: model ? [place] : [], says: 's', question: `Q${i}?`, options: [], ...(model ? { model } : {}) });
  await say('start_impact_run', [{ project_id: P, branch_id: null, change_id: change, nets: {}, coverage: {}, touched: [], work: [], hits: [hit(null, 0)] }]);
  await q("insert into impact_hits (project_id, change_id, run_id, net, layer, kind, places, evidence, says, question, model, hit_key) select project_id, change_id, run_id, 3, 1, 'timeline', places, places, 's', 'Q?', $2, 'k1' from impact_hits where project_id = $1 limit 1", [P, X]);
  await q("update graph_nodes set status = 'candidate' where id in (select id from graph_nodes where project_id = $1 and node_type = 'fact' and model = 'stand-in' order by id limit 3)", [P]);
  await q("update graph_nodes set model = null where id = (select id from graph_nodes where project_id = $1 and node_type = 'fact' and model = 'stand-in' and status = 'confirmed' order by id limit 1)", [P]);
  await propose(db, { project: P, model: Y, scenes: [{ type: 'treatment', id: S[3].id }], arcs: [{ arc_id: null, kind: 'theme', title: 'Placeholder theme-7', owner_id: null, beats: [{ role: 'setup', source_type: 'treatment', source_id: S[3].id, quote: S[3].content.split(/(?<=\.)\s+/)[1], note: '' }, { role: 'payoff', source_type: 'treatment', source_id: S[3].id, quote: S[3].content.split(/(?<=\.)\s+/)[2], note: '' }] }] });
  const by = new Map((await q('select * from made_by_model($1, null)', [P])).map((x) => [x.model, x]));
  const n = async (sql) => Number((await one(db, sql, [P])).n);
  const st = by.get('stand-in'), arc = by.get('stand-in:m'), x = by.get(X), y = by.get(Y);
  const waits = 3 + await n("select count(*)::int n from graph_edges where project_id = $1 and to_node_id in (select id from graph_nodes where project_id = $1 and status = 'candidate' and node_type = 'fact')");
  ok(st.items_waiting === waits && st.items_kept === await n("select (select count(*) from graph_nodes where project_id = $1 and source = 'extracted' and node_type <> 'event' and status = 'confirmed' and model = 'stand-in') + (select count(*) from graph_edges where project_id = $1 and source = 'extracted' and status = 'confirmed' and model = 'stand-in' and from_node_id <> all (array(select id from graph_nodes where status = 'candidate')) and to_node_id <> all (array(select id from graph_nodes where status = 'candidate'))) as n"), `what was read, by model: ${st.items_kept} kept, ${waits} waiting`);
  ok(by.get('not recorded').items_kept === 1, 'something made before models were noted is said to be not recorded');
  ok(arc.arcs_kept === story.answers.arcs.length && arc.lines_kept === await n("select count(*) n from arc_beats where project_id = $1 and model = 'stand-in:m'") && y.arcs_waiting === 1 && y.lines_waiting === 2, 'arcs and their lines, by model');
  ok(x.flags_open === 1 && x.summaries === T.length && x.scenes_read === 3 && y.scenes_read === 1, 'flags, summaries and scenes read, by model', J([x, y, T.length]));
  const ch = await q('select * from changes_by_model($1, null, $2)', [P, X]);
  ok(ch.length === 1 && ch[0].flags === 1 && (await q('select * from changes_by_model($1, null, $2)', [P, Y])).length === 0, 'and where to look at its flags again');
}
await q(`insert into assistant_runs (user_id, project_id, job, route, provider, model, requests, input_tokens, output_tokens, outcome, format, started_at) values
  ($1, $2, 'reading', 'r', 'groq', 'a', 1, 100, 10, 'ok', 'ok', now()), ($1, $2, 'reading', 'r', 'groq', 'a', 2, 200, 20, 'error', 'failed', now()), ($1, $2, 'search', 'index', 'voyage', 'v', 1, 50, 0, 'ok', null, now()),
  ($1, $2, 'reading', 'r', 'groq', 'a', 9, 9000, 900, 'ok', 'ok', now() - interval '2 days')`, [U, P]);
{
  const u = await q("select * from usage_since(now() - interval '1 hour')");
  ok(u.length === 2 && Number(u[0].input_tokens) === 300 && Number(u[0].output_tokens) === 30 && u[0].requests === 3 && u[0].runs === 2 && u[0].errors === 1 && u[0].shape_failed === 1, 'the day is added up from every call in it, and not the day before', J(u));
  ok(u[1].job === 'search' && Number(u[1].input_tokens) === 50, 'what the meaning search was sent is counted too');
}

console.log('E. handoff notes, and whose they are');
await q("insert into handoff_notes (project_id, text) values ($1, 'Working on placeholder scene 4.')", [P]);
ok(/violates check/.test(await says(q("insert into handoff_notes (project_id, text) values ($1, '  ')", [P]))) && /violates check/.test(await says(q('insert into handoff_notes (project_id, text) values ($1, $2)', [P, 'x'.repeat(501)]))), 'a note is a line: not empty, and not a page');
ok(/row-level security/.test(await says(q("insert into handoff_notes (project_id, text) values ($1, 'n')", [PX]))), "not in another account's project");
await q('delete from handoff_notes'); await q('delete from summaries');
ok((await q('select 1 from handoff_notes')).length === 1 && (await q('select 1 from summaries')).length > T.length, 'neither a note nor a summary can be deleted');
await actAs(db, U2);
ok((await q('select 1 from summaries')).length === 0 && (await q('select 1 from handoff_notes')).length === 0 && (await tree()).length === 0 && (await q('select * from made_by_model($1, null)', [P])).length === 0 && (await q("select * from usage_since('2020-01-01')")).length === 0, 'another account sees none of any of it');
await db.exec("reset role; select set_config('test.uid', '', false); set role anon;");
{
  let shut = 0;
  for (const f of [`summary_tree('${P}')`, `summary_nodes('${P}')`, `made_by_model('${P}', null)`, `changes_by_model('${P}', null, 'm')`, "usage_since(now())", `reading_queue('${P}', null, 'm')`, `arc_sources('${P}', null, 'm')`]) if (/permission denied/.test(await says(q(`select * from ${f}`)))) shut++;
  ok(shut === 7, 'and nobody signed out may ask');
}

console.log('F. past a thousand');
{
  await db.exec('reset role'); await actAs(db, U);
  const more = makeSaga({ words: 260_000, seed: 'r8-big', books: 3 }).saga.scenes;
  await q(`insert into treatments (id, user_id, project_id, title, position) select (x ->> 'id')::uuid, $2, $3, x ->> 'title', (x ->> 'position')::numeric * 1000 from jsonb_array_elements($1::jsonb) x`, [J(more), U, PY]);
  await q(`insert into treatment_versions (treatment_id, user_id, project_id, content, status) select (x ->> 'id')::uuid, $2, $3, x ->> 'content', 'live' from jsonb_array_elements($1::jsonb) x`, [J(more), U, PY]);
  const n = more.length;
  const big = await tree(PY), scenes = big.filter((x) => x.level === 'scene').length;
  ok(n > 1000 && scenes === n && new Set(big.map(key)).size === big.length, `${n} scenes: every one comes back, a thousand at a time, none twice`, `${n} ${scenes}`);
  const r8 = await say('save_summaries', [{ project_id: PY, model: X, items: [big.find((x) => x.level === 'saga'), big.filter((x) => x.level === 'scene').at(-1)].map((x) => ({ level: x.level, source_type: x.source_type, source_id: x.source_id, part: x.part, source_hash: x.source_hash, text: 'Text.' })) }]);
  ok(r8.saved === 2, 'and one from past the first thousand can be saved');
}

console.log('G. a copy of a project, put back');
{
  ok(['summaries', 'handoff_notes'].every((t) => TABLES.some(([x]) => x === t) && upsertOptions(t).ignoreDuplicates), 'both are in the backup, and one already there is left as it is');
  const tables = TABLES.filter(([t]) => ['treatments', 'treatment_versions', 'scene_reads', 'arc_passes', 'summaries', 'handoff_notes'].includes(t));
  const ids = new Map(), PN = crypto.randomUUID(), snap = {};
  const fresh = (v) => J(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids.get(id) ?? id);
  for (const [t] of tables) { snap[t] = (await q(`select to_jsonb(x) as r from ${t} x where project_id = $1 order by id`, [P])).map((r) => r.r); for (const r of snap[t]) ids.set(r.id, crypto.randomUUID()); }
  ids.set(P, PN);
  await db.exec('reset role'); await q("insert into projects values ($1, $2, 'Copy')", [PN, U]); await actAs(db, U);
  for (const [t] of tables) {
    const cols = (await q("select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER'", [t])).map((c) => `"${c.c}"`).join(', ');
    for (const r of snap[t]) await q(`insert into ${t} (${cols}) select ${cols} from jsonb_populate_record(null::${t}, $1::jsonb)`, [fresh(r)]);
  }
  ok(tables.every(([t]) => snap[t].length > 0), 'every row of every table goes in, none of them empty here', J(tables.map(([t]) => [t, snap[t].length])));
  const copy = await tree(PN), states = (l) => [...new Set(copy.filter((n) => n.level === l).map((n) => n.state))].join();
  ok(copy.length > 100 && states('scene') === 'current' && states('book') === 'current' && states('saga') === 'current', 'in the copy every scene, part and the saga still has its summary: nothing is sent again', J(['scene', 'stretch', 'book', 'saga'].map(states)));
  ok(copy.filter((n) => n.level === 'scene').every((n) => n.source_id !== null && n.text.includes(`by ${X}`)) && (await q('select * from reading_queue($1, null, $2)', [PN, Y])).filter((r) => r.state === 'read').length === 2, 'and what was read stays read');
}
done();
