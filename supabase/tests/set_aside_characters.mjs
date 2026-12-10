// Proof for 20261211b_set_aside_characters.sql, in an in-memory Postgres (PGlite): the columns, that
// characters and segments can be set aside and restored, that no account can delete them any more,
// and that deleting a whole project still removes them. Run: node set_aside_characters.mjs
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import fs from 'node:fs';

const MIG = new URL('../migrations/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const db = new PGlite({ extensions: { vector } });
let pass = 0, fail = 0;
const ok = (c, label, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
const q = async (sql) => (await db.query(sql)).rows;
const U = '11111111-1111-1111-1111-111111111111', P = '22222222-2222-2222-2222-222222222222';

await db.exec(`
  create extension if not exists vector;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create role authenticated;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;
  create table public.projects (id uuid primary key, user_id uuid, name text);
  create table public.chapters (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid references public.projects (id) on delete cascade, book int default 0, act int default 1, "order" int default 0,
    title text default '', status text, content text default '', notes text default '', annotations jsonb default '[]', updated_at timestamptz default now());
  create table public.scenes (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid, chapter_id uuid, title text default '', summary text default '',
    notes text default '', pov text default '', updated_at timestamptz default now());
  create table public.documents (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid references public.projects (id) on delete cascade, title text default '', type text, content text default '',
    updated_at timestamptz default now());
  create table public.sticky_notes (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid, content varchar(2000), created_at timestamptz default now(), rotation numeric default 0);
  insert into auth.users values ('${U}');
  insert into public.projects values ('${P}', '${U}', 'Test');
`);
for (const f of ['20260826_pages.sql', '20260827_search_ownership.sql', '20260830b_treatments.sql', '20260821_assistant_retrieval.sql',
  '20261012_assistant_library.sql', '20260924_storyboard.sql', '20261011b_storyboard_wall.sql', '20261011c_characters.sql',
  '20261210_retired_versions.sql']) await db.exec(fs.readFileSync(MIG + f, 'utf8'));
await db.exec(`
  insert into public.storyboard_cast (id, user_id, project_id, name, color, position, fields) values ('${'a'.repeat(8)}-0000-0000-0000-000000000001', '${U}', '${P}', 'Kal', '#fff', 1, '{"f1": "Tall"}');
  insert into public.character_fields (id, user_id, project_id, name, position) values ('${'b'.repeat(8)}-0000-0000-0000-000000000001', '${U}', '${P}', 'Appearance', 1);
`);
const K = `${'a'.repeat(8)}-0000-0000-0000-000000000001`, F = `${'b'.repeat(8)}-0000-0000-0000-000000000001`;
for (let i = 0; i < 2; i++) await db.exec(fs.readFileSync(MIG + '20261211b_set_aside_characters.sql', 'utf8'));
console.log('ran 20261211b twice');

await db.exec(`grant usage on schema public, auth to authenticated; grant all on all tables in schema public to authenticated; grant execute on all functions in schema public, auth to authenticated; set test.uid = '${U}'; set role authenticated;`);
await db.exec(`update public.storyboard_cast set set_aside_at = now() where id = '${K}'; update public.character_fields set set_aside_at = now() where id = '${F}';`);
ok((await q(`select set_aside_at from public.storyboard_cast where id = '${K}'`))[0].set_aside_at, 'a character can be set aside');
ok((await q(`select set_aside_at from public.character_fields where id = '${F}'`))[0].set_aside_at, 'a segment can be set aside');
ok((await q(`select fields from public.storyboard_cast where id = '${K}'`))[0].fields.f1 === 'Tall', "what was written in the segment is kept");
await db.exec(`delete from public.storyboard_cast; delete from public.character_fields;`);
ok((await q(`select count(*)::int n from public.storyboard_cast`))[0].n === 1, 'deleting a character is refused (the row stays)');
ok((await q(`select count(*)::int n from public.character_fields`))[0].n === 1, 'deleting a segment is refused (the row stays)');
await db.exec(`update public.storyboard_cast set set_aside_at = null where id = '${K}'; update public.character_fields set set_aside_at = null where id = '${F}';`);
ok(!(await q(`select set_aside_at from public.storyboard_cast where id = '${K}'`))[0].set_aside_at, 'a character can be restored');
ok(!(await q(`select set_aside_at from public.character_fields where id = '${F}'`))[0].set_aside_at, 'a segment can be restored');
await db.exec(`set test.uid = '33333333-3333-3333-3333-333333333333'`);
ok((await q(`select * from public.storyboard_cast`)).length === 0 && (await q(`select * from public.character_fields`)).length === 0, 'another account sees neither');
await db.exec(`update public.storyboard_cast set set_aside_at = now()`);
await db.exec(`reset role`);
ok(!(await q(`select set_aside_at from public.storyboard_cast where id = '${K}'`))[0].set_aside_at, 'another account cannot set them aside');
await db.exec(`delete from public.projects where id = '${P}'`);
ok((await q(`select count(*)::int n from public.storyboard_cast`))[0].n === 0, 'deleting a whole project still removes them');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
