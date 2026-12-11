// Stage A proof (handoff §65): the key table and the run log, in an in-memory Postgres (PGlite).
// No client role -- not even the key's own account -- can read, write or see a sealed key; the
// status function tells an account only which of ITS slots are set; the run log is the account's
// own, readable and addable, never rewritten. The migration runs twice (re-runnable).
// Touches no real database. Run: cd supabase/tests; node stageA_keys.mjs
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';

const MIG = new URL('../migrations/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const db = new PGlite();
let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => { if (cond) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
const q = async (sql) => (await db.query(sql)).rows;
const fails = async (sql) => { try { await db.exec(sql); return null; } catch (e) { return e.message; } };
const U = '11111111-1111-1111-1111-111111111111', OTHER = '33333333-3333-3333-3333-333333333333';

await db.exec(`
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create role anon; create role authenticated; create role service_role bypassrls; -- as on Supabase
  insert into auth.users values ('${U}'), ('${OTHER}');
`);
const mig = fs.readFileSync(MIG + '20261213_assistant_keys.sql', 'utf8');
await db.exec(mig); console.log('ran 20261213_assistant_keys.sql');
await db.exec(mig); console.log('ran it again');
ok(true, 'the migration runs twice without error');

// The function's service role stores two sealed keys for U and one for OTHER.
await db.exec(`
  grant usage on schema public, auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to authenticated, anon, service_role;
  set role service_role;
  insert into public.assistant_keys (user_id, slot, ciphertext, iv, set_at) values
    ('${U}', 'gemini', 'SEALED-GEMINI', 'IV1', now()),
    ('${U}', 'groq', 'SEALED-GROQ', 'IV2', now()),
    ('${OTHER}', 'anthropic', 'SEALED-OTHER', 'IV3', now());
  reset role;
`);
ok((await q(`select count(*)::int n from public.assistant_keys`))[0].n === 3, 'the service role stores sealed keys');

const as = async (role, uid) => db.exec(`reset role; select set_config('test.uid', '${uid ?? ''}', false); set role ${role};`);

// ---- the owner's own account, signed in -------------------------------------------------------
await as('authenticated', U);
ok(/permission denied/.test(await fails(`select * from public.assistant_keys`) ?? ''), 'the owner cannot select their own sealed keys');
ok(/permission denied/.test(await fails(`select ciphertext from public.assistant_keys where user_id = '${U}'`) ?? ''), 'not even one column');
ok(/permission denied/.test(await fails(`insert into public.assistant_keys (user_id, slot, ciphertext, iv) values ('${U}', 'mistral', 'x', 'y')`) ?? ''), 'the owner cannot insert a key row directly');
ok(/permission denied/.test(await fails(`update public.assistant_keys set ciphertext = 'x'`) ?? ''), 'the owner cannot update a key row');
ok(/permission denied/.test(await fails(`delete from public.assistant_keys`) ?? ''), 'the owner cannot delete a key row');
const status = await q(`select * from public.assistant_key_status()`);
ok(status.length === 2 && status.map((r) => r.slot).join() === 'gemini,groq', 'status lists only the owner\'s set slots', JSON.stringify(status));
ok(Object.keys(status[0]).sort().join() === 'set_at,slot', 'status returns slot and set_at only, never sealed text', Object.keys(status[0]).join());
ok(!JSON.stringify(status).includes('SEALED'), 'no sealed text in the status');

// ---- another account ---------------------------------------------------------------------------
await as('authenticated', OTHER);
const other = await q(`select * from public.assistant_key_status()`);
ok(other.length === 1 && other[0].slot === 'anthropic', 'another account sees only its own slot');

// ---- signed out ----------------------------------------------------------------------------------
await as('anon', '');
ok(/permission denied/.test(await fails(`select * from public.assistant_keys`) ?? ''), 'signed out: no read');
ok(/permission denied/.test(await fails(`select * from public.assistant_key_status()`) ?? ''), 'signed out: no status');
ok(/permission denied/.test(await fails(`insert into public.assistant_runs (job, route, provider, model, outcome) values ('test','test','groq','m','ok')`) ?? ''), 'signed out: no run log');

// ---- removing a key leaves nothing behind -------------------------------------------------------
await as('service_role', '');
await db.exec(`update public.assistant_keys set ciphertext = null, iv = null, cleared_at = now() where user_id = '${U}' and slot = 'groq'`);
ok(/assistant_keys_sealed_whole/.test(await fails(`update public.assistant_keys set iv = null where user_id = '${U}' and slot = 'gemini'`) ?? ''), 'sealed text and nonce cannot be split');
ok(/check/.test(await fails(`insert into public.assistant_keys (user_id, slot) values ('${U}', 'openai')`) ?? ''), 'an unknown slot is refused');
await as('authenticated', U);
const after = await q(`select * from public.assistant_key_status()`);
ok(after.length === 1 && after[0].slot === 'gemini', 'a removed key is no longer listed as set');
await as('service_role', '');
ok((await q(`select ciphertext from public.assistant_keys where slot = 'groq'`))[0].ciphertext === null, 'and its sealed text is gone, not kept');

// ---- the run log ---------------------------------------------------------------------------------
await as('authenticated', U);
await db.exec(`insert into public.assistant_runs (job, route, provider, model, requests, rate_limited, outcome, retrieval, format)
  values ('questions', 'ask', 'gemini', 'gemini-flash-x', 3, 1, 'ok', 'words', 'retried_ok')`);
ok((await q(`select user_id from public.assistant_runs`))[0].user_id === U, 'a run is stamped with the signed-in account');
ok(/row-level security/.test(await fails(`insert into public.assistant_runs (user_id, job, route, provider, model, outcome) values ('${OTHER}', 'test', 'test', 'groq', 'm', 'ok')`) ?? ''), 'no run can be logged for another account');
ok(/permission denied/.test(await fails(`update public.assistant_runs set requests = 0`) ?? ''), 'the run log is not rewritten');
ok(/permission denied/.test(await fails(`delete from public.assistant_runs`) ?? ''), 'nor deleted');
ok(/check/.test(await fails(`insert into public.assistant_runs (job, route, provider, model, outcome, error) values ('test','test','groq','m','error', repeat('x', 301))`) ?? ''), 'an error longer than 300 characters is refused');
await as('authenticated', OTHER);
ok((await q(`select count(*)::int n from public.assistant_runs`))[0].n === 0, 'another account cannot read the run log');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
