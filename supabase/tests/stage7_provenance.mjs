// Proof for 20261212_provenance.sql, in an in-memory Postgres (PGlite): it runs twice; add_provenance
// adds up (two devices counting at once do not overwrite each other), appends marks, never subtracts;
// nobody reads or adds to another account's record; nothing can be deleted from the apps; deleting
// a project removes its rows. Run: node stage7_provenance.mjs
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';

const MIG = new URL('../migrations/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const db = new PGlite();
let pass = 0, fail = 0;
const ok = (c, label, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
const q = async (sql, params) => (await db.query(sql, params)).rows;
const U = '11111111-1111-1111-1111-111111111111', OTHER = '33333333-3333-3333-3333-333333333333';
const P = '22222222-2222-2222-2222-222222222222', C = '44444444-4444-4444-4444-444444444444';

await db.exec(`
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create role authenticated;
  create table public.projects (id uuid primary key, user_id uuid, name text);
  insert into auth.users values ('${U}'), ('${OTHER}');
  insert into public.projects values ('${P}', '${U}', 'Test');
`);
const sql = fs.readFileSync(MIG + '20261212_provenance.sql', 'utf8');
await db.exec(sql);
await db.exec(sql);
ok(true, 'the migration runs twice');
await db.exec(`grant usage on schema public, auth to authenticated; grant execute on function auth.uid() to authenticated; grant select, insert, update, delete on all tables in schema public to authenticated;`);
const as = async (uid) => db.exec(`reset role; select set_config('test.uid', '${uid}', false); set role authenticated;`);

await as(U);
const call = (typed, pasted, ai, polished, marks = '[]') =>
  q(`select * from public.add_provenance($1, 'chapter', $2, $3, $4, $5, $6, $7::jsonb)`, [P, C, typed, pasted, ai, polished, marks]);
const mark = JSON.stringify([{ kind: 'ai_text', chars: 120, text: 'a pasted passage', at: '2026-12-12T10:00:00Z', matched_at: '2026-12-11T09:00:00Z', share: 1 }]);
let r = (await call(100, 0, 0, 0))[0];
ok(r.typed === 100 && r.user_id === U && r.project_id === P, 'the first call makes the row, owned by the caller');
r = (await call(20, 0, 120, 0, mark))[0];
ok(r.typed === 120 && r.ai_pasted === 120 && r.marks.length === 1 && r.marks[0].kind === 'ai_text', 'the next adds to it and keeps the mark');
// Two devices at once: both increments land.
await Promise.all([call(5, 0, 0, 0), call(7, 90, 0, 3, JSON.stringify([{ kind: 'pasted_unknown', chars: 90, text: 'x', at: '2026-12-12' }]))]);
r = (await q(`select * from public.text_provenance where target_id = $1`, [C]))[0];
ok(r.typed === 132 && r.pasted === 90 && r.polished === 3 && r.marks.length === 2, 'two counts arriving together both land', JSON.stringify(r));
r = (await call(-50, -1, -1, -1, '"not an array"'))[0];
ok(r.typed === 132 && r.marks.length === 2, 'a negative count or a malformed mark changes nothing');
ok((await q(`select count(*)::int n from public.text_provenance`))[0].n === 1, 'one row per chapter');

await db.exec(`delete from public.text_provenance`);
ok((await q(`select count(*)::int n from public.text_provenance`))[0].n === 1, 'the apps cannot delete the record (the row stays)');
await db.exec(`insert into public.assistant_output_hashes (project_id, agent, hashes, chars) values ('${P}', 'daedalus', array[1, 9007199254740991]::bigint[], 300)`);
const h = await q(`select hashes, user_id from public.assistant_output_hashes`);
ok(h.length === 1 && h[0].user_id === U && Number(h[0].hashes[1]) === 9007199254740991, 'a reply fingerprint is kept, owned by the caller, 53-bit hashes intact');
await db.exec(`delete from public.assistant_output_hashes`);
ok((await q(`select count(*)::int n from public.assistant_output_hashes`))[0].n === 1, 'nor delete a fingerprint');
let refused = false;
try { await db.exec(`update public.assistant_output_hashes set chars = 1`); refused = (await q(`select chars from public.assistant_output_hashes`))[0].chars === 300; } catch { refused = true; }
ok(refused, 'nor change one');

await as(OTHER);
ok((await q(`select * from public.text_provenance`)).length === 0 && (await q(`select * from public.assistant_output_hashes`)).length === 0, 'another account sees neither');
let blocked = false;
try { await call(999, 0, 0, 0); } catch { blocked = true; }
await as(U);
ok(blocked && (await q(`select typed from public.text_provenance`))[0].typed === 132, 'another account cannot add to the record');

await db.exec(`reset role; delete from public.projects where id = '${P}'`);
ok((await q(`select count(*)::int n from public.text_provenance`))[0].n === 0 && (await q(`select count(*)::int n from public.assistant_output_hashes`))[0].n === 0, 'deleting the project removes its rows');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
