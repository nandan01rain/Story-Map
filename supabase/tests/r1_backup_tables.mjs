// Impact build R1 step 3: the backup's table list, the restore's conflict rules, and the index's
// project filter. In-memory only (PGlite); nothing touches the live project.
// Run: cd supabase/tests && node r1_backup_tables.mjs   (Node 22.6+ for the .ts imports)
//
//  A. Every table a migration creates is either backed up or listed as deliberately not, with a reason.
//  B. backup.ts reads every table restore writes, and puts each in the snapshot.
//  C. Each new table's restore rule, run as the SQL PostgREST issues for supabase-js `upsert`, against
//     the real migrations: twice is the same as once; an older backup never lowers a typed/pasted count
//     or reopens a decided proposal. Two planted failures show the test catches the old rule.
//  D. content_chunks reads and deletes stay inside the project asked for.
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import fs from 'node:fs';
import { allRows, CONFLICT, keyOf, KEEP_EXISTING, NOT_BACKED_UP, TABLES, upsertOptions } from '../../mobile/src/lib/restoreTables.ts';
import { dropChunksPast, storedChunks } from '../functions/assistant/chunk-store.ts';

const ROOT = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const MIG = ROOT + 'supabase/migrations/';
let pass = 0, fail = 0;
const ok = (c, label, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };

// ---------------------------------------------------------------- A. coverage
console.log('A. every migration table is backed up or excluded with a reason');
const created = new Set();
for (const f of fs.readdirSync(MIG).filter((f) => f.endsWith('.sql'))) {
  for (const m of fs.readFileSync(MIG + f, 'utf8').matchAll(/create table (?:if not exists )?(?:public\.)?([a-z_]+)/gi)) created.add(m[1].toLowerCase());
}
const restored = new Set(TABLES.map(([t]) => t));
const missing = [...created].filter((t) => !restored.has(t) && !NOT_BACKED_UP[t]);
ok(created.size >= 22, `migrations create ${created.size} tables`);
ok(missing.length === 0, 'none is forgotten', missing.join(', '));
ok(Object.keys(NOT_BACKED_UP).every((t) => !restored.has(t) && NOT_BACKED_UP[t].length > 10), 'each exclusion has a reason and is not also restored');
for (const t of ['project_settings', 'health_marks', 'text_provenance', 'assistant_output_hashes', 'assistant_proposals', 'scene_reads', 'arcs', 'arc_beats', 'arc_links', 'intent_notes', 'arc_passes', 'changes', 'impact_runs', 'impact_hits', 'branches', 'summaries', 'handoff_notes']) ok(restored.has(t), `${t} is restored`);

// ---------------------------------------------------------------- B. backup.ts agrees with restore
console.log('B. backup.ts reads what restore writes');
const backupSrc = fs.readFileSync(ROOT + 'mobile/src/lib/backup.ts', 'utf8');
const fetched = new Set([...backupSrc.matchAll(/table\('([a-z_]+)', projectId, incomplete\)/g)].map((m) => m[1]));
fetched.add('documents'); // documentsIncremental
fetched.add('chapters'); fetched.add('sticky_notes'); // from the stores, cache-backed
const notFetched = [...restored].filter((t) => !fetched.has(t));
ok(notFetched.length === 0, 'every restored table is read by the backup', notFetched.join(', '));
const ret = backupSrc.slice(backupSrc.indexOf('snapshotVersion: SNAPSHOT_VERSION'));
const notReturned = TABLES.map(([, k]) => k).filter((k) => !new RegExp(`\\b${k},`).test(ret));
ok(notReturned.length === 0, 'every snapshot key is in the returned snapshot', notReturned.join(', '));
ok(/SNAPSHOT_VERSION = 12;/.test(backupSrc), 'snapshot version is 12');
const restoreSrc = fs.readFileSync(ROOT + 'mobile/src/lib/restore.ts', 'utf8');
ok(/from '\.\/restoreTables'/.test(restoreSrc) && !/onConflict: 'id'/.test(restoreSrc), 'restore.ts uses the shared rules, no inline onConflict left');

// The server's cap (R3): 2,350 rows behind a server that never gives more than 1,000, and one that gives 400.
const many = Array.from({ length: 2350 }, (_, i) => i);
for (const cap of [1000, 400]) {
  const got = await allRows(async (from, to) => ({ data: many.slice(from, Math.min(to + 1, from + cap)), count: many.length, error: null }));
  ok(got.rows.length === 2350 && new Set(got.rows).size === 2350 && !got.error, `all 2,350 rows come back past a cap of ${cap}`);
}
const short = await allRows(async (from, to) => ({ data: from === 0 ? many.slice(0, 1000) : [], count: 2350, error: null }));
ok(!!short.error && short.rows.length === 0, 'planted failure: rows that stop coming are an error, not a short backup');
ok(/allRows\(/.test(backupSrc) && keyOf('health_marks').length === 3 && keyOf('graph_edges')[0] === 'id', 'backup.ts pages every table, in the order of its own key');

// ---------------------------------------------------------------- C. the rules, against the real tables
console.log('C. restore rules against the real migrations');
const db = new PGlite({ extensions: { vector } });
const q = async (sql, params) => (await db.query(sql, params)).rows;
const U = '11111111-1111-1111-1111-111111111111', P = '22222222-2222-2222-2222-222222222222', P2 = '55555555-5555-5555-5555-555555555555';
await db.exec(`
  create extension if not exists vector;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create role authenticated;
  create table public.projects (id uuid primary key, user_id uuid, name text);
  -- The base table predates supabase/migrations/. Its key is project_id: probed live 2026-12-18,
  -- project_settings has project_id and no id and no user_id (audits/R1_AUDIT.md 2).
  create table public.project_settings (project_id uuid primary key references public.projects(id) on delete cascade,
    act_labels jsonb default '{}'::jsonb, chapter_word_targets jsonb default '[]'::jsonb);
  insert into auth.users values ('${U}');
  insert into public.projects values ('${P}', '${U}', 'Test'), ('${P2}', '${U}', 'Restored');
`);
for (const f of ['20260821_assistant_retrieval.sql', '20261012_assistant_library.sql', '20261212_provenance.sql']) {
  await db.exec(fs.readFileSync(MIG + f, 'utf8'));
}
// health_marks: the real DDL, cut from its migration (the rest of that file needs the whole graph schema).
const spine = fs.readFileSync(MIG + '20260825_spine_support.sql', 'utf8');
await db.exec(spine.slice(spine.indexOf('create table if not exists public.health_marks'), spine.indexOf('create index if not exists health_marks_project_idx')));
await db.exec(`grant usage on schema public, auth to authenticated; grant execute on function auth.uid() to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  reset role; select set_config('test.uid', '${U}', false); set role authenticated;`);

/** The statement PostgREST runs for supabase-js `upsert(rows, { onConflict, ignoreDuplicates })`. */
async function upsertLikePostgrest(table, rows, { onConflict, ignoreDuplicates }) {
  const cols = Object.keys(rows[0]);
  const values = rows.map((r, i) => `(${cols.map((_, j) => `$${i * cols.length + j + 1}`).join(', ')})`).join(', ');
  const params = rows.flatMap((r) => cols.map((c) => (r[c] !== null && typeof r[c] === 'object' && !Array.isArray(r[c]) ? JSON.stringify(r[c]) : r[c])));
  const key = onConflict.split(',');
  const action = ignoreDuplicates ? 'do nothing' : `do update set ${cols.filter((c) => !key.includes(c)).map((c) => `${c} = excluded.${c}`).join(', ') || `${key[0]} = excluded.${key[0]}`}`;
  await db.query(`insert into public.${table} (${cols.join(', ')}) values ${values} on conflict (${onConflict}) ${action}`, params);
}
const restoreRows = (table, rows) => upsertLikePostgrest(table, rows, upsertOptions(table));
const count = async (table, where = 'true') => (await q(`select count(*)::int n from public.${table} where ${where}`))[0].n;

// project_settings: no id; matched on project_id.
ok(upsertOptions('project_settings').onConflict === 'project_id', 'project_settings matches on project_id');
await restoreRows('project_settings', [{ project_id: P2, act_labels: { '0-1': 'Opening' } }]);
await restoreRows('project_settings', [{ project_id: P2, act_labels: { '0-1': 'Opening (later copy)' } }]);
ok(await count('project_settings', `project_id = '${P2}'`) === 1, 'project_settings restored twice: one row');
ok((await q(`select act_labels from public.project_settings where project_id = '${P2}'`))[0].act_labels['0-1'] === 'Opening (later copy)', 'a settings row takes the backup\'s values');
let refused = '';
try { await upsertLikePostgrest('project_settings', [{ project_id: P2 }], { onConflict: 'id', ignoreDuplicates: false }); } catch (e) { refused = e.message; }
ok(/id/.test(refused), 'planted failure: matching project_settings on "id" (the old rule) is refused', refused);

// health_marks: composite key.
ok(CONFLICT.health_marks === 'project_id,subject,kind', 'health_marks matches on its primary key');
const mark = { project_id: P2, subject: 'annotation-A', subject_kind: 'annotation', kind: 'deferred', note: 'later' };
await restoreRows('health_marks', [mark]);
await restoreRows('health_marks', [{ ...mark, note: 'later still' }]);
await restoreRows('health_marks', [{ ...mark, kind: 'deliberate' }]);
ok(await count('health_marks') === 2, 'health_marks: twice is once; another kind on the same subject is its own row');

// text_provenance: an older backup never lowers a count.
const prov = { id: '66666666-6666-6666-6666-666666666666', project_id: P, target_type: 'chapter', target_id: '77777777-7777-7777-7777-777777777777', typed: 500, pasted: 0, ai_pasted: 0, polished: 0, marks: [] };
await db.query(`insert into public.text_provenance (id, project_id, target_type, target_id, typed) values ($1, $2, $3, $4, 500)`, [prov.id, P, prov.target_type, prov.target_id]);
ok(KEEP_EXISTING.has('text_provenance'), 'text_provenance keeps an existing row');
await restoreRows('text_provenance', [{ ...prov, typed: 100 }]);
ok((await q(`select typed from public.text_provenance where id = $1`, [prov.id]))[0].typed === 500, 'restoring an older backup into the same project leaves typed at 500, not 100');
await upsertLikePostgrest('text_provenance', [{ ...prov, typed: 100 }], { onConflict: 'id', ignoreDuplicates: false });
const lowered = (await q(`select typed from public.text_provenance where id = $1`, [prov.id]))[0].typed;
ok(lowered === 100, 'planted failure: the old rule (update on id) would have lowered it to 100', String(lowered));
await db.query(`update public.text_provenance set typed = 500 where id = $1`, [prov.id]);

// assistant_proposals: a proposal decided after the backup is not reopened.
const prop = { id: '88888888-8888-8888-8888-888888888888', user_id: U, project_id: P, agent: 'daedalus', kind: 'edit_text', summary: 'placeholder', status: 'pending' };
await db.query(`insert into public.assistant_proposals (id, user_id, project_id, agent, kind, summary, status, decided_at) values ($1, $2, $3, 'daedalus', 'edit_text', 'placeholder', 'accepted', now())`, [prop.id, U, P]);
await restoreRows('assistant_proposals', [prop]);
ok((await q(`select status from public.assistant_proposals where id = $1`, [prop.id]))[0].status === 'accepted', 'an accepted proposal stays accepted when an older backup says pending');
await restoreRows('assistant_proposals', [{ ...prop, id: '99999999-9999-9999-9999-999999999999', project_id: P2 }]);
ok(await count('assistant_proposals', `project_id = '${P2}'`) === 1, 'a proposal under a fresh id lands in the new project');

// assistant_output_hashes: add-only (no update policy), so the restore must never try to update.
const fp = { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', user_id: U, project_id: P2, agent: 'icarus', hashes: [1, 9007199254740991], chars: 300 };
await restoreRows('assistant_output_hashes', [fp]);
await restoreRows('assistant_output_hashes', [{ ...fp, chars: 1 }]);
const h = await q(`select chars, hashes from public.assistant_output_hashes`);
ok(h.length === 1 && h[0].chars === 300 && Number(h[0].hashes[1]) === 9007199254740991, 'a fingerprint restored twice is one row, unchanged, 53-bit hash intact');

// ---------------------------------------------------------------- D. the index's project filter
console.log('D. content_chunks lookups stay inside the project');
/** A small stand-in for supabase-js over an in-memory table: select/delete with eq/in filters. */
function fakeDb(rows, log) {
  return {
    from(table) {
      const filters = [];
      let op = 'select';
      const b = {
        select() { op = 'select'; return b; },
        delete() { op = 'delete'; return b; },
        eq(c, v) { filters.push((r) => r[c] === v); log.push(`${table}.${c}`); return b; },
        in(c, vs) { filters.push((r) => vs.includes(r[c])); return b; },
        then(res, rej) {
          const hit = rows.filter((r) => filters.every((f) => f(r)));
          if (op === 'delete') for (const r of hit) rows.splice(rows.indexOf(r), 1);
          return Promise.resolve({ data: op === 'select' ? hit : null, error: null }).then(res, rej);
        },
      };
      return b;
    },
  };
}
const SRC = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const chunks = [0, 1, 2].map((i) => ({ id: `y${i}`, project_id: 'project-Y', source_type: 'chapter', source_id: SRC, chunk_index: i, content_hash: `h${i}` }));
const log = [];
const fdb = fakeDb(chunks, log);
ok((await storedChunks(fdb, 'project-X', 'chapter', SRC)).length === 0, 'a wrong project id finds none of another project\'s chunks');
await dropChunksPast(fdb, 'project-X', 'chapter', SRC, [0, 1, 2]);
ok(chunks.length === 3, 'and deletes none of them');
ok((await storedChunks(fdb, 'project-Y', 'chapter', SRC)).length === 3, 'the right project finds all three');
await dropChunksPast(fdb, 'project-Y', 'chapter', SRC, [2]);
ok(chunks.length === 2 && !chunks.some((c) => c.chunk_index === 2), 'a source that got shorter loses only its own tail');
ok(log.filter((l) => l === 'content_chunks.project_id').length === 4, 'every one of the four calls filtered on project_id');
// Planted failure: the query the index used before R1 (source only) does see the other project's rows.
const before = await new Promise((r) => fdb.from('content_chunks').select().eq('source_type', 'chapter').eq('source_id', SRC).then((x) => r(x.data)));
ok(before.length === 2, 'planted failure: the old unscoped query returns another project\'s chunks');
const indexSrc = fs.readFileSync(ROOT + 'supabase/functions/assistant/index.ts', 'utf8');
ok(!/from\('content_chunks'\)\s*\.(select|delete)/.test(indexSrc.replace(/\s+/g, ' ').replace(/\( '/g, "('")) && /storedChunks\(supabase, projectId/.test(indexSrc) && /dropChunksPast\(supabase, projectId/.test(indexSrc),
  'index.ts reads and deletes chunks only through the scoped helpers');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
