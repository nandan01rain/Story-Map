// Impact build R3, step 2: the reading record's migration, proven in an in-memory Postgres (PGlite) holding the
// real migrations it stands on. Touches no real database.
// Run: cd supabase/tests && node r3_record.mjs
//
//  A. Existing rows: the pre-check agrees with the migration; duplicates are refused with nothing changed;
//     legacy rows are backfilled; running it twice changes nothing.
//  B. The key: the same item upserted on main twice is one row; on main and on a branch, two (R0 review fix 1).
//  C. character_graph: the same answer as before for legacy rows; nothing dismissed, superseded, on a branch or
//     read from a sketch gets in. Its text is 20260825's plus added lines only.
//  D. record_reading: one scene's items, twice is once; an edit supersedes only candidates; confirmed, dismissed
//     and corrected items are never touched; a changed scene writes nothing.
//  E. decide_reading and merge_graph_entity: the writer's side.
//  F. Accounts and projects: row-level security holds through every function; the pair view now obeys it too.
//  G. The reverse script: the schema comes back as it was, and running the migration again recovers everything.
import { actAs, freshDb, grantAll, P, precheckSql, PX, PY, R3, reverseSql, sqlFile, tally, U, U2 } from './r3_db.mjs';

const { ok, done } = tally();
const id = (n) => `aaaaaaaa-0000-0000-0000-${String(n).padStart(12, '0')}`;
const B = 'bbbbbbbb-0000-0000-0000-000000000001'; // a branch
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let db = await freshDb();
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => Object.values((await q(sql, params))[0] ?? {})[0];

// ---------------------------------------------------------------- legacy rows, as the demo pack and the old pass wrote them
await db.exec(`
  insert into public.chapters (id, user_id, project_id, book, act, "order", title, content, story_time) values
    ('${id(1)}', '${U}', '${P}', 0, 1, 1, 'Chapter one', 'Character-001 waits at Place-001 until dark.', 5), ('${id(2)}', '${U}', '${P}', 0, 1, 2, 'Chapter two', '', null);
  insert into public.graph_nodes (id, user_id, project_id, node_type, label, properties, source) values
    ('${id(11)}', '${U}', '${P}', 'character', 'Character-001', '{"aliases": ["the first"]}', 'manual'),
    ('${id(12)}', '${U}', '${P}', 'character', 'Character-002', '{}', 'extracted'),
    ('${id(13)}', '${U}', '${P}', 'event', 'Chapter one', '{"chapter_id": "${id(1)}", "scene_id": null, "order": 1}', 'manual'),
    ('${id(14)}', '${U}', '${P}', 'fact', 'An old fact', '{"description": "An old fact"}', 'extracted');
  insert into public.graph_edges (id, user_id, project_id, from_node_id, to_node_id, edge_type, event_id, properties, source) values
    ('${id(21)}', '${U}', '${P}', '${id(11)}', '${id(13)}', 'PRESENT_AT', '${id(13)}', '{}', 'manual'),
    ('${id(22)}', '${U}', '${P}', '${id(12)}', '${id(13)}', 'PRESENT_AT', '${id(13)}', '{}', 'extracted'),
    ('${id(23)}', '${U}', '${P}', '${id(11)}', '${id(12)}', 'INTERACTS_WITH', '${id(13)}', '{"interaction_type": "alliance", "valence": "positive"}', 'manual_override'),
    ('${id(24)}', '${U}', '${P}', '${id(11)}', '${id(12)}', 'INTERACTS_WITH', null, '{"interaction_type": "other"}', 'manual');
`);

console.log('A. existing rows');
const before = await one(`select public.character_graph('${P}')`);
const schemaOf = async () => ({
  cols: await q(`select table_name, column_name, data_type, is_nullable from information_schema.columns where table_schema = 'public' and table_name like 'graph%' order by 1, 2`),
  idx: await q(`select indexdef from pg_indexes where schemaname = 'public' and tablename like 'graph%' order by 1`),
  cons: await q(`select conrelid::regclass::text t, conname, pg_get_constraintdef(oid) d from pg_constraint where conrelid in ('public.graph_nodes'::regclass, 'public.graph_edges'::regclass) order by 1, 2`),
  trg: await q(`select tgname from pg_trigger where not tgisinternal order by 1`),
  fns: await q(`select p.proname, replace(p.prosrc, chr(13), '') as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1, 2`),
  view: await one(`select pg_get_viewdef('public.character_pair_edges'::regclass)`),
});
const schemaBefore = await schemaOf();
const pre1 = await q(precheckSql());
ok(pre1.every((r) => r.ok) && pre1.length === 5, 'the pre-check passes on rows that fit', JSON.stringify(pre1));

// planted failure: a second event for the same chapter, which the old index allowed (null scene_id)
await db.exec(`insert into public.graph_nodes (id, user_id, project_id, node_type, label, properties) values ('${id(19)}', '${U}', '${P}', 'event', 'Again', '{"chapter_id": "${id(1)}"}')`);
const pre2 = await q(precheckSql());
ok(pre2.filter((r) => !r.ok).length === 1 && /event twice/.test(pre2.find((r) => !r.ok).what), 'planted duplicate: the pre-check names it');
let refused = '';
try { await db.exec(sqlFile(R3)); } catch (e) { refused = e.message; await db.exec('rollback'); }
ok(/do not fit the new key.*Nothing was changed/s.test(refused), 'planted duplicate: the migration refuses in plain words', refused);
ok(same(await schemaOf(), schemaBefore), 'and the database is exactly as it was');
await db.exec(`delete from public.graph_nodes where id = '${id(19)}'`);

await db.exec(sqlFile(R3));
const n1 = await q(`select id, status, source_type, source_id, item_key, story_time from public.graph_nodes order by id`);
const st = Object.fromEntries(n1.map((r) => [r.id, r]));
ok(st[id(11)].status === 'confirmed' && st[id(12)].status === 'candidate' && st[id(14)].status === 'candidate', 'made by hand is confirmed; extracted is a candidate');
ok(st[id(13)].source_type === 'chapter' && st[id(13)].source_id === id(1) && Number(st[id(13)].story_time) === 5, 'a chapter\'s event knows its chapter and its story time');
const e1 = await q(`select id, status, source_id, story_time from public.graph_edges order by id`);
ok(e1[0].source_id === id(1) && Number(e1[0].story_time) === 5 && e1[2].status === 'confirmed' && e1[1].status === 'candidate', 'relations take their event\'s source and time, and their status');
ok(e1[3].source_id === null, 'a saga-wide relation has no source');
const snap = async () => JSON.stringify([await q('select * from public.graph_nodes order by id'), await q('select * from public.graph_edges order by id')]);
const s1 = await snap(); await db.exec(sqlFile(R3));
ok(s1 === await snap(), 'running it a second time changes no row');
await db.exec(`update public.chapters set story_time = 9 where id = '${id(1)}'`);
ok(Number(await one(`select story_time from public.graph_edges where id = '${id(21)}'`)) === 9, 'changing when a chapter happens moves what was read from it');
await db.exec(`update public.chapters set story_time = 5 where id = '${id(1)}'`);

console.log('B. one key, main and branch');
const up = (branch, label) => db.query(`insert into public.graph_nodes (user_id, project_id, branch_id, node_type, label, source) values ($1, $2, $3, 'character', $4, 'extracted')
  on conflict (project_id, branch_id, item_key) do update set updated_at = now()`, [U, P, branch, label]);
const howMany = (label) => one(`select count(*)::int from public.graph_nodes where lower(label) = lower($1) and project_id = '${P}'`, [label]);
await up(null, 'Character-050'); await up(null, 'CHARACTER-050');
ok(await howMany('Character-050') === 1, 'the same name on main twice (any capitals): one row');
await up(B, 'Character-050');
ok(await howMany('Character-050') === 2, 'on main and on a branch: two rows');
await up(B, 'Character-050');
ok(await howMany('Character-050') === 2, 'on the branch again: still two');
let dup = ''; try { await db.query(`insert into public.graph_nodes (user_id, project_id, node_type, label) values ('${U}', '${P}', 'character', 'character-050')`); } catch (e) { dup = e.code; }
ok(dup === '23505', 'a plain insert of a name already there is refused, as the app expects (23505)');
await db.query(`update public.graph_nodes set label = 'Character-051' where branch_id is null and lower(label) = 'character-050'`);
await up(null, 'Character-050');
ok(await howMany('Character-050') === 2 && await howMany('Character-051') === 1, 'after a rename the key follows the name');
await db.exec(`delete from public.graph_nodes where label like 'Character-05%'`);

console.log('C. the braid');
ok(same(await one(`select public.character_graph('${P}')`), before), 'character_graph gives exactly the answer it gave before, for the same rows');
const after20 = sqlFile('20260825_spine_support.sql').replace(/\r\n/g, '\n'), now20 = sqlFile(R3).replace(/\r\n/g, '\n');
const cut = (s) => s.slice(s.indexOf('create or replace function public.character_graph')).split('$$;')[0].split('\n');
const oldL = cut(after20), newL = cut(now20);
let oi = 0; const added = []; for (const l of newL) { if (oi < oldL.length && l === oldL[oi]) oi++; else added.push(l); }
ok(oi === oldL.length && added.length === 11, `its text is 20260825's with ${added.length} lines added and none changed`, added.join('\n'));
await db.exec(`update public.graph_edges set status = 'dismissed' where id = '${id(22)}'`);
ok((await one(`select public.character_graph('${P}')`)).presence.length === 1, 'a dismissed relation leaves the braid');
await db.exec(`update public.graph_edges set status = 'candidate' where id = '${id(22)}'`);

console.log('D. recording one scene');
await db.exec(`
  insert into public.storyboard_cast (id, user_id, project_id, name) values ('${id(31)}', '${U}', '${P}', 'Character-003');
  insert into public.treatments (id, user_id, project_id, title, position) values ('${id(41)}', '${U}', '${P}', 'Sketch A', 1000), ('${id(42)}', '${U}', '${P}', 'Sketch B', 2000),
    ('${id(43)}', '${U}', '${P}', 'Put away', 3000), ('${id(44)}', '${U}', '${PY}', 'Other project', 1000), ('${id(45)}', '${U}', '${P}', 'Now a chapter', 4000);
  update public.treatments set became_type = 'chapter', became_id = '${id(1)}' where id = '${id(45)}';
  insert into public.treatment_versions (id, treatment_id, user_id, project_id, content, status, created_at) values
    ('${id(51)}', '${id(41)}', '${U}', '${P}', 'An older live reading of the scene.', 'live', '2026-01-01'),
    ('${id(52)}', '${id(41)}', '${U}', '${P}', 'Character-003 meets Character-060 at Place-001. Character-003 learns where Object-001 is kept.', 'live', '2026-02-01'),
    ('${id(53)}', '${id(41)}', '${U}', '${P}', 'Newest of all, but set aside.', 'stale', '2026-03-01'),
    ('${id(54)}', '${id(42)}', '${U}', '${P}', 'Character-060 waits alone.', 'live', '2026-02-01'),
    ('${id(55)}', '${id(43)}', '${U}', '${P}', 'Put away.', 'stale', '2026-02-01'),
    ('${id(56)}', '${id(44)}', '${U}', '${PY}', 'Character-060 belongs to another project here.', 'live', '2026-02-01'),
    ('${id(57)}', '${id(45)}', '${U}', '${P}', 'This one became chapter one.', 'live', '2026-02-01');
`);
await grantAll(db); await actAs(db, U);
const M = 'custom:stand-in';
const queue = async (project = P, model = M) => q(`select * from public.reading_queue($1, null, $2)`, [project, model]);
let qu = await queue(); const row = (n) => qu.find((r) => r.source_id === id(n));
ok(qu.length === 6, 'the queue lists every sketch and chapter of this project, and no other\'s', String(qu.length));
ok(row(41).state === 'unread' && row(41).other_live === 1 && row(41).chars === 94, 'the newest live version is the one to read; the other live one is counted as not read', JSON.stringify(row(41)));
ok(/set aside/.test(row(43).why_not) && /became a chapter/.test(row(45).why_not) && row(2).why_not === 'empty', 'what is left out says why: set aside, became a chapter, empty');
ok(qu[0].source_id === id(41) && qu.at(-1).source_type === 'chapter', 'sketches first, in their saga order, then chapters');

const claim = async (n, hash, type = 'treatment') => one(`select public.claim_reading('${P}', null, $1, $2, $3, $4)`, [type, id(n), hash, M]);
const hashOf = async (n) => (await queue()).find((r) => r.source_id === id(n)).source_hash;
const h41 = await hashOf(41);
ok(await claim(41, h41) === true && await claim(41, h41) === false, 'one device takes a scene; a second is told no');
const Q1 = 'Character-003 meets Character-060 at Place-001', Q2 = 'Character-003 learns where Object-001 is kept';
const items = {
  entities: [
    { kind: 'character', name: 'Character-003', cast_id: id(31), quote: Q1, confidence: 0.9 },
    { kind: 'character', name: 'Character-060', quote: Q1, confidence: 0.9 },
    { kind: 'location', name: 'Place-001', quote: Q1, confidence: 0.9 },
  ],
  interactions: [{ from: 'Character-003', to: 'Character-060', type: 'other', valence: 'ambiguous', description: 'They meet.', quote: Q1, confidence: 0.8 }],
  facts: [{ kind: 'learned', description: 'Where Object-001 is kept.', quote: Q2, fact_key: 'learned:k1', known_by: ['Character-003'], certainty: 'confirmed', confidence: 0.8 }],
};
const record = async (n, hash, over = {}, project = P) => one(`select public.record_reading($1)`, [JSON.stringify({
  project_id: project, branch_id: null, source_type: 'treatment', source_id: id(n), source_hash: hash, model: M, title: 'Sketch A', chars: 94, found: 6, kept: 5, discarded: 1, reasons: { 'quote not in the scene': 1 }, input_tokens: 100, output_tokens: 50, ...items, ...over })]);
const r1 = await record(41, h41);
ok(r1.written === 5 && r1.stale === false, 'five items written (three names present, one interaction, one fact)', JSON.stringify(r1));
const fromA = () => q(`select 'node' t, id, node_type k, label, status, quote, source, needs_review from public.graph_nodes where source_id = '${id(41)}' union all
  select 'edge', id, edge_type, '', status, quote, source, needs_review from public.graph_edges where source_id = '${id(41)}' order by 3, 4`);
const a1 = await fromA();
ok(a1.filter((r) => r.status === 'confirmed').every((r) => r.k === 'event') && a1.filter((r) => r.status !== 'confirmed').every((r) => r.status === 'candidate'), 'nothing that was read is confirmed; only the scene\'s own anchor is', JSON.stringify(a1.map((r) => [r.k, r.status])));
ok(a1.filter((r) => r.k !== 'event').every((r) => r.quote), 'every item carries its quote');
const mir = (await q(`select status, source, cast_id from public.graph_nodes where label = 'Character-003'`))[0];
ok(mir.status === 'confirmed' && mir.source === 'manual' && mir.cast_id === id(31), 'a name on the writer\'s Characters list is tied to it, not made anew');
ok((await queue()).find((r) => r.source_id === id(41)).state === 'read', 'the scene is marked read');
ok(await claim(41, h41) === false, 'and cannot be taken again at the same text and model');
const totals = async () => [await one('select count(*)::int from public.graph_nodes'), await one('select count(*)::int from public.graph_edges')];
const t1 = await totals(); await record(41, h41);
ok(same(t1, await totals()), 'recording the same reading again adds no row');
const g2 = await one(`select public.character_graph('${P}')`);
ok(!g2.nodes.some((n) => ['Character-060', 'Place-001'].includes(n.label)) && !g2.events.some((e) => e.label === 'Sketch A') && g2.links.length === before.links.length && g2.interactions.length === before.interactions.length, 'none of it is on the braid: a sketch has no chapter');

// the writer decides some, then edits the scene
const find = async (k, label = '') => (await fromA()).find((r) => r.k === k && (!label || r.label === label));
const fact = await find('fact'), inter = await find('INTERACTS_WITH');
const decide = async (list, project = P) => one(`select public.decide_reading('${project}', $1)`, [JSON.stringify(list)]);
await decide([{ table: 'node', id: fact.id, decision: 'confirm' }, { table: 'edge', id: inter.id, decision: 'dismiss' }]);
await actAs(db, U);
await db.query(`update public.treatment_versions set content = 'Character-003 walks to Place-001 alone.' where id = '${id(52)}'`);
ok((await queue()).find((r) => r.source_id === id(41)).state === 'changed', 'editing the scene makes it due again');
ok((await queue()).filter((r) => r.state === 'changed').length === 1 && (await queue()).find((r) => r.source_id === id(42)).state === 'unread', 'and only that scene');
const stale = await record(41, h41);
ok(stale.stale === true && same(await totals(), t1), 'a reading of the old text writes nothing once the scene has changed');
const h41b = await hashOf(41); await claim(41, h41b);
const Q3 = 'Character-003 walks to Place-001 alone';
const r2 = await record(41, h41b, { entities: [{ kind: 'character', name: 'Character-003', cast_id: id(31), quote: Q3 }, { kind: 'location', name: 'Place-001', quote: Q3 }], interactions: [], facts: [], quote_gone: [fact.id] });
const a2 = await fromA(), st2 = (k, label = '') => a2.find((r) => r.k === k && (!label || r.label === label));
ok(st2('character', 'Character-060').status === 'superseded', 'a new name the scene no longer has is superseded, not deleted', JSON.stringify(a2));
ok(st2('location', 'Place-001').quote === Q3, 'a name still there rests on the new words');
ok(st2('fact').status === 'confirmed' && st2('fact').needs_review === true, 'the fact the writer confirmed stays, marked to look at: its line has gone');
ok(st2('INTERACTS_WITH').status === 'dismissed', 'the interaction the writer dropped stays dropped');
ok(a2.filter((r) => r.status === 'candidate').every((r) => r.quote === Q3), 'every candidate left quotes the scene as it now stands');
ok(r2.superseded >= 1 && (await totals())[0] === t1[0], 'no row was deleted or doubled');

console.log('E. the writer\'s side');
const hB = await hashOf(42); await claim(42, hB);
await record(42, hB, { title: 'Sketch B', entities: [{ kind: 'character', name: 'Character-060', quote: 'Character-060 waits alone' }], interactions: [], facts: [{ kind: 'happens', description: 'Character-060 waits.', quote: 'Character-060 waits alone', fact_key: 'happens:k2', known_by: ['Character-060'], certainty: 'suspected' }] });
const c60 = (await q(`select * from public.graph_nodes where label = 'Character-060'`))[0];
ok(c60.status === 'candidate' && c60.source_id === id(42) && c60.quote === 'Character-060 waits alone', 'a superseded name met in another scene comes back as a candidate, resting there');
const fB = (await q(`select id from public.graph_nodes where node_type = 'fact' and source_id = '${id(42)}'`))[0];
await decide([{ table: 'node', id: fB.id, decision: 'confirm', edit: { description: 'Character-060 waits, by their own choice.' } }]);
const fb2 = (await q(`select status, source, properties, quote from public.graph_nodes where id = '${fB.id}'`))[0];
ok(fb2.status === 'confirmed' && fb2.source === 'manual_override' && /own choice/.test(fb2.properties.description) && fb2.quote === 'Character-060 waits alone', 'an edit keeps the writer\'s words and the quote, and confirms');
ok(await one(`select status from public.graph_edges where edge_type = 'KNOWS_ABOUT' and to_node_id = '${fB.id}'`) === 'confirmed' && await one(`select status from public.graph_nodes where id = '${c60.id}'`) === 'confirmed', 'confirming a fact confirms who learnt it, and the name');
await record(42, hB, { title: 'Sketch B', entities: [{ kind: 'character', name: 'Character-060', quote: 'Character-060 waits alone' }], interactions: [], facts: [{ kind: 'happens', description: 'Different words.', quote: 'Character-060 waits alone', fact_key: 'happens:k2', known_by: [] }] });
ok(/own choice/.test((await q(`select properties from public.graph_nodes where id = '${fB.id}'`))[0].properties.description), 'a later reading never overwrites the correction');
let bad = ''; try { await decide([{ table: 'node', id: fB.id, decision: 'dismiss' }, { table: 'node', id: fB.id, decision: 'delete' }]); } catch (e) { bad = e.message; }
ok(/Not a decision/.test(bad) && await one(`select status from public.graph_nodes where id = '${fB.id}'`) === 'confirmed', 'a batch with one bad decision changes nothing');
const into = await one(`select public.merge_graph_entity('${P}', '${c60.id}', null, '${id(31)}')`);
const m = (await q(`select status, properties from public.graph_nodes where id = '${c60.id}'`))[0], sv = (await q(`select properties, cast_id from public.graph_nodes where id = '${into}'`))[0];
ok(m.status === 'dismissed' && m.properties.merged_into === into && sv.cast_id === id(31) && sv.properties.aliases.includes('Character-060'), '"the same as": the name becomes an alias, the old row stays and says where it went');
ok(await one(`select count(*)::int from public.graph_edges where status in ('candidate', 'confirmed') and (from_node_id = '${c60.id}' or to_node_id = '${c60.id}')`) === 0
  && await one(`select count(*)::int from public.graph_edges where from_node_id = '${into}' and source_id = '${id(42)}' and status in ('candidate', 'confirmed')`) === 2, 'and everything read about it moved across');

console.log('F. accounts and projects');
ok((await queue(PY)).length === 1 && (await queue(PY))[0].source_id === id(44), 'another project\'s queue holds only its own scene');
ok(await decide([{ table: 'node', id: fB.id, decision: 'dismiss' }], PY) === 0, 'a decision sent under the wrong project changes nothing');
let wrong = ''; try { await record(41, h41b, {}, PX); } catch (e) { wrong = e.message; }
ok(/not this account/.test(wrong), 'recording into another account\'s project is refused');
await actAs(db, U2);
ok((await queue()).length === 0 && (await q('select 1 from public.scene_reads')).length === 0 && (await q('select 1 from public.graph_nodes')).length === 0, 'another account sees nothing');
ok((await q('select 1 from public.character_pair_edges')).length === 0, 'nor through the pair view, which before this obeyed no one');
await db.exec('reset role; set role anon;');
let anon = ''; try { await q(`select * from public.reading_queue('${P}', null, 'm')`); } catch (e) { anon = e.message; }
ok(/permission denied/.test(anon), 'signed out: refused');

console.log('G. undoing it');
await actAs(db, U); const keep = async () => q(`select id, status, quote, source_type, source_id, source_hash, model, story_time, cast_id, item_key, properties from public.graph_nodes order by id`);
const keepE = async () => q(`select id, status, quote, source_type, source_id, source_hash, model, story_time, item_key, properties from public.graph_edges order by id`);
await db.exec('reset role');
const kn = await keep(), ke = await keepE();
await db.exec(reverseSql());
const schemaBack = await schemaOf();
for (const k of ['cols', 'idx', 'cons', 'trg', 'view']) ok(same(schemaBack[k], schemaBefore[k]), `the reverse script puts back the ${({ cols: 'columns', idx: 'indexes', cons: 'checks', trg: 'triggers', view: 'pair view' })[k]} exactly`, JSON.stringify([schemaBack[k], schemaBefore[k]]).slice(0, 600));
ok(same(schemaBack.fns, schemaBefore.fns), 'and the functions, word for word');
await db.exec(sqlFile(R3));
ok(same(kn, await keep()) && same(ke, await keepE()), 'running the migration again recovers every status, quote and source');
await db.exec(`insert into public.graph_nodes (user_id, project_id, branch_id, node_type, label) values ('${U}', '${P}', '${B}', 'character', 'Character-070')`);
let rv = ''; try { await db.exec(reverseSql()); } catch (e) { rv = e.message; await db.exec('rollback'); }
ok(/belong to a branch.*Nothing was changed/s.test(rv) && (await keep()).length === kn.length + 1, 'with rows on a branch it refuses, and changes nothing');

done();
