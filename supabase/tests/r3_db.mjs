// Shared by the R3 suites: an in-memory Postgres holding the real migrations the reading record stands on, and a
// small stand-in for supabase-js over it. Touches no real database. Not a suite itself.
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MIG = fileURLToPath(new URL('../migrations/', import.meta.url));
export const sqlFile = (f) => fs.readFileSync(MIG + f, 'utf8');
const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const R3 = '20261219_reading_record.sql';
export const reverseSql = () => fs.readFileSync(ROOT + 'reverse/20261219_reading_record_reverse.sql', 'utf8');
export const precheckSql = () => fs.readFileSync(ROOT + 'checks/20261219_precheck.sql', 'utf8');

export const U = '11111111-1111-1111-1111-111111111111';
export const U2 = '11111111-1111-1111-1111-222222222222';
export const P = '22222222-2222-2222-2222-222222222222';
export const PY = '33333333-3333-3333-3333-333333333333';
export const PX = '44444444-4444-4444-4444-444444444444'; // another account's

/** Everything up to, and not including, R3's migration. */
export async function freshDb(options = {}) {
  const db = new PGlite(options);
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create role anon; create role authenticated;
    -- The tables that predate the migrations, with the columns these need.
    create table public.projects (id uuid primary key, user_id uuid, name text);
    create table public.project_settings (project_id uuid primary key references public.projects(id) on delete cascade, act_labels jsonb default '{}'::jsonb);
    create table public.chapters (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid, book int default 0, act int default 1, "order" int default 0,
      title text default '', status text, content text default '', notes text default '', annotations jsonb default '[]', updated_at timestamptz default now());
    create table public.scenes (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid, chapter_id uuid, "order" int default 0, title text default '', status text,
      summary text default '', notes text default '', pov text default '', requires jsonb default '[]', provides jsonb default '[]', deferred_requires jsonb default '[]', updated_at timestamptz default now());
    create table public.documents (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid, title text default '', type text, content text default '', updated_at timestamptz default now());
    create table public.sticky_notes (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid, content varchar(2000), created_at timestamptz default now(), rotation numeric default 0);
    insert into auth.users values ('${U}'), ('${U2}');
    insert into public.projects values ('${P}', '${U}', 'Test'), ('${PY}', '${U}', 'Other'), ('${PX}', '${U2}', 'Someone else''s');
    alter table public.projects enable row level security;
    create policy own on public.projects for all using (user_id = auth.uid());
    alter table public.chapters enable row level security;
    create policy own on public.chapters for all using (user_id = auth.uid());
  `);
  const wall = sqlFile('20261011b_storyboard_wall.sql');
  // The storyboard migration needs the storyboard tables; the cast table and its policy are all R3 stands on.
  const cast = wall.slice(wall.indexOf('create table if not exists public.storyboard_cast'), wall.indexOf('alter table public.storyboard_events\n  add column if not exists cast_id'.replace(/\n/g, wall.includes('\r\n') ? '\r\n' : '\n')));
  for (const f of ['20260821b_character_graph.sql', '20260826_pages.sql', '20260827_search_ownership.sql', '20260830b_treatments.sql']) await db.exec(sqlFile(f));
  await db.exec(cast + `
    alter table public.storyboard_cast enable row level security;
    create policy own on public.storyboard_cast for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
    alter table public.storyboard_cast add column if not exists set_aside_at timestamptz;`);
  await db.exec(sqlFile('20260825_spine_support.sql'));
  await db.exec(sqlFile('20261213_assistant_keys.sql').replaceAll('service_role', 'authenticated')); // the run log
  return db;
}

export async function grantAll(db) {
  await db.exec(`reset role;
    grant usage on schema public, auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;
    grant select, insert, update, delete on all tables in schema public to authenticated;`);
}

/** Act as a signed-in account, through row-level security, as the apps and the function do. */
export async function actAs(db, uid) {
  await db.exec(`reset role; select set_config('test.uid', '${uid ?? ''}', false); set role authenticated;`);
}

/**
 * The part of supabase-js the reading code uses, over PGlite: rpc(), and from().select/insert/update/upsert with
 * eq, is, in, gte, order, limit. Errors come back as { error }, as PostgREST's do. And as there, a list of more than
 * 1,000 rows comes back cut to 1,000 with nothing said.
 */
const API_ROWS = 1000;
export function fakeSupabase(db, log = []) {
  const lit = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : v);
  return {
    log,
    async rpc(name, args = {}) {
      log.push(`rpc ${name}`);
      const keys = Object.keys(args);
      try {
        const r = await db.query(`select * from public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, keys.map((k) => (args[k] !== null && typeof args[k] === 'object' && !(Array.isArray(args[k]) && typeof args[k][0] !== 'number') ? JSON.stringify(args[k]) : args[k])));
        // A function returning one value comes back bare; one returning rows comes back as a list.
        const cols = r.fields.map((f) => f.name);
        return { data: cols.length === 1 && cols[0] === name ? r.rows[0]?.[name] : r.rows.slice(0, API_ROWS), error: null };
      } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
    },
    from(table) {
      const q = { op: 'select', cols: '*', where: [], params: [], order: '', limit: '', single: false };
      const add = (sql, v) => { q.params.push(v); q.where.push(sql.replace('?', `$${q.params.length}`)); return b; };
      const b = {
        select(cols = '*') { if (q.op === 'select') q.cols = cols; else q.returning = cols; return b; },
        insert(rows) { q.op = 'insert'; q.rows = [].concat(rows); return b; },
        update(row) { q.op = 'update'; q.row = row; return b; },
        eq(c, v) { return add(`${c} = ?`, v); },
        is(c, v) { q.where.push(`${c} is ${v === null ? 'null' : v}`); return b; },
        in(c, list) { return add(`${c} = any (?)`, list); },
        gte(c, v) { return add(`${c} >= ?`, v); },
        not(c, op, v) { q.where.push(`${c} is not ${v === null ? 'null' : v}`); return b; },
        order(c, o = {}) { q.order += `${q.order ? ', ' : ' order by '}"${c}"${o.ascending === false ? ' desc' : ''}`; return b; },
        limit(n) { q.limit = ` limit ${n}`; return b; },
        range(a, z) { q.limit = ` limit ${z - a + 1} offset ${a}`; return b; },
        maybeSingle() { q.single = true; return b; },
        then(res, rej) { return run().then(res, rej); },
      };
      async function run() {
        log.push(`${q.op} ${table}`);
        const where = q.where.length ? ` where ${q.where.join(' and ')}` : '';
        try {
          let sql, params = q.params;
          if (q.op === 'select') sql = `select ${q.cols} from public.${table}${where}${q.order}${q.limit}`;
          else if (q.op === 'insert') {
            const cols = Object.keys(q.rows[0]); params = q.rows.flatMap((r) => cols.map((c) => lit(r[c])));
            sql = `insert into public.${table} (${cols.join(', ')}) values ${q.rows.map((_, i) => `(${cols.map((__, j) => `$${i * cols.length + j + 1}`).join(', ')})`).join(', ')}`;
          } else {
            const cols = Object.keys(q.row); params = [...q.params, ...cols.map((c) => lit(q.row[c]))];
            sql = `update public.${table} set ${cols.map((c, j) => `${c} = $${q.params.length + j + 1}`).join(', ')}${where}`;
          }
          const r = await db.query(sql, params);
          return { data: q.single ? r.rows[0] ?? null : r.rows.slice(0, API_ROWS), error: null };
        } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
      }
      return b;
    },
  };
}

export function tally() {
  let pass = 0, fail = 0;
  const ok = (c, label, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
  return { ok, done() { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); } };
}
