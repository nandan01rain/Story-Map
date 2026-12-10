// Stage 1 proof: the real migrations, replayed in an in-memory Postgres (PGlite + pgvector),
// then the retired-versions migration run twice, then the searches. Touches no real database.
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import fs from 'node:fs';

const MIG = new URL('../migrations/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const db = new PGlite({ extensions: { vector } });
let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => { if (cond) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
const run = async (f) => { await db.exec(fs.readFileSync(MIG + f, 'utf8')); console.log('ran', f); };

const U = '11111111-1111-1111-1111-111111111111', P = '22222222-2222-2222-2222-222222222222';

// The tables that predate the migrations (created in the sandbox era), with the columns used.
await db.exec(`
  create extension if not exists vector;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create table public.projects (id uuid primary key, user_id uuid, name text);
  create table public.chapters (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid, book int default 0, act int default 1, "order" int default 0,
    title text default '', status text, content text default '', notes text default '', annotations jsonb default '[]', updated_at timestamptz default now());
  create table public.scenes (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid, chapter_id uuid, title text default '', summary text default '',
    notes text default '', pov text default '', updated_at timestamptz default now());
  create table public.documents (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid, title text default '', type text, content text default '',
    updated_at timestamptz default now());
  create table public.sticky_notes (id uuid primary key default gen_random_uuid(), user_id uuid, project_id uuid, content varchar(2000), created_at timestamptz default now(), rotation numeric default 0);
  insert into auth.users values ('${U}');
  insert into public.projects values ('${P}', '${U}', 'Test');
`);

for (const f of ['20260826_pages.sql', '20260827_search_ownership.sql', '20260830b_treatments.sql', '20260821_assistant_retrieval.sql', '20261012_assistant_library.sql']) await run(f);

// Data as it would stand BEFORE the new migration: one current document, one Archive document,
// a sketch with a live version, a sketch whose only version is set aside, and chunks for each.
const vec = (i) => `[${Array.from({ length: 1024 }, (_, k) => (k === i ? 1 : k === 0 ? 0.01 : 0)).join(',')}]`;
await db.exec(`
  insert into public.documents (id, user_id, project_id, title, type, content) values
    ('aaaaaaaa-0000-0000-0000-000000000001', '${U}', '${P}', 'Master Bible', 'Master Bible', 'The bronze gate opens at dawn.'),
    ('aaaaaaaa-0000-0000-0000-000000000002', '${U}', '${P}', 'Older drafts · the gate', 'Archive', 'The obsidian lantern key opens it.');
  insert into public.treatments (id, user_id, project_id, title, position) values
    ('bbbbbbbb-0000-0000-0000-000000000001', '${U}', '${P}', 'River', 1000),
    ('bbbbbbbb-0000-0000-0000-000000000002', '${U}', '${P}', 'Ferry', 2000);
  insert into public.treatment_versions (id, treatment_id, user_id, project_id, content, status) values
    (gen_random_uuid(), 'bbbbbbbb-0000-0000-0000-000000000001', '${U}', '${P}', 'The river crossing at night.', 'live'),
    (gen_random_uuid(), 'bbbbbbbb-0000-0000-0000-000000000002', '${U}', '${P}', 'The quicksilver ferryman waits.', 'stale');
  insert into public.content_chunks (user_id, project_id, source_type, source_id, source_title, chunk_index, content, content_hash, embedding) values
    ('${U}', '${P}', 'document', 'aaaaaaaa-0000-0000-0000-000000000001', 'Master Bible', 0, 'The bronze gate opens at dawn.', 'h1', '${vec(1)}'),
    ('${U}', '${P}', 'document', 'aaaaaaaa-0000-0000-0000-000000000002', 'Older drafts · the gate', 0, 'The obsidian lantern key opens it.', 'h2', '${vec(2)}'),
    ('${U}', '${P}', 'scene', 'bbbbbbbb-0000-0000-0000-000000000001', 'River', 0, 'The river crossing at night.', 'h3', '${vec(3)}'),
    ('${U}', '${P}', 'scene', 'bbbbbbbb-0000-0000-0000-000000000002', 'Ferry', 0, 'The quicksilver ferryman waits.', 'h4', '${vec(4)}');
`);

await run('20261210_retired_versions.sql');
await run('20261210_retired_versions.sql'); // safe to run twice
await db.exec(`set test.uid = '${U}'`);

const q = async (sql) => (await db.query(sql)).rows;
console.log('\nBackfill');
const docs = await q(`select title, type, status, retired_on is not null as dated from public.documents order by title`);
ok(docs.find((d) => d.type === 'Archive').status === 'retired' && docs.find((d) => d.type === 'Archive').dated, 'the Archive document is retired, with a date');
ok(docs.find((d) => d.type === 'Master Bible').status === 'current', 'the Master Bible stays current');

console.log('\nExact-word search (search_everything)');
const kw = async (term, hist) => q(`select kind, title, status, retired from public.search_everything('${P}', '${term}'${hist === undefined ? '' : `, ${hist}`})`);
ok((await kw('obsidian lantern')).length === 0, 'text only in an Archive document: nothing by default (old two-argument call)');
ok((await kw('obsidian lantern', false)).length === 0, 'the same with p_include_history = false');
const h1 = await kw('obsidian lantern', true);
ok(h1.length === 1 && h1[0].retired === true && h1[0].status === 'retired', 'with p_include_history: found, marked retired', JSON.stringify(h1));
ok((await kw('quicksilver')).length === 0, 'text only in a stale sketch version: nothing by default');
const h2 = await kw('quicksilver', true);
ok(h2.length === 1 && h2[0].retired === true && h2[0].status === 'stale', 'with p_include_history: found, marked retired', JSON.stringify(h2));
const cur = await kw('bronze gate');
ok(cur.length === 1 && cur[0].retired === false, 'current text is still found, not marked');
const live = await kw('river crossing');
ok(live.length === 1 && live[0].retired === false, 'a live sketch version is still found, not marked');

console.log('\nSemantic search (match_content_chunks)');
const sem = async (hist) => q(`select source_title, retired from public.match_content_chunks('${P}', '${vec(2)}', 10${hist === undefined ? '' : `, null, ${hist}`})`);
const d1 = await sem();
ok(!d1.some((r) => r.source_title.startsWith('Older drafts')) && !d1.some((r) => r.source_title === 'Ferry'), 'by default: no retired document, no stale-only sketch', JSON.stringify(d1));
ok(d1.some((r) => r.source_title === 'Master Bible') && d1.some((r) => r.source_title === 'River'), 'by default: current document and live sketch present');
const d2 = await sem(true);
ok(d2.length === 4 && d2.find((r) => r.source_title.startsWith('Older drafts')).retired && d2.find((r) => r.source_title === 'Ferry').retired, 'with history: all four, the two old ones marked retired', JSON.stringify(d2));

console.log('\nThe trigger');
await db.exec(`insert into public.documents (id, user_id, project_id, title, type, content) values ('aaaaaaaa-0000-0000-0000-000000000003', '${U}', '${P}', 'New archive', 'Archive', 'x')`);
ok((await q(`select status from public.documents where id = 'aaaaaaaa-0000-0000-0000-000000000003'`))[0].status === 'retired', 'a new document typed Archive is retired');
await db.exec(`update public.documents set type = 'Other' where id = 'aaaaaaaa-0000-0000-0000-000000000003'`);
const back = (await q(`select status, retired_on from public.documents where id = 'aaaaaaaa-0000-0000-0000-000000000003'`))[0];
ok(back.status === 'current' && back.retired_on === null, 'typed out of Archive again, it is current');
await db.exec(`update public.documents set type = 'Archive' where id = 'aaaaaaaa-0000-0000-0000-000000000003';
               update public.documents set retired_by = gen_random_uuid() where id = 'aaaaaaaa-0000-0000-0000-000000000003';
               update public.documents set type = 'Other' where id = 'aaaaaaaa-0000-0000-0000-000000000003'`);
ok((await q(`select status from public.documents where id = 'aaaaaaaa-0000-0000-0000-000000000003'`))[0].status === 'retired', 'retired by a ruling: changing its type does not bring it back');
await db.exec(`update public.documents set title = 'Master Bible (edited)' where id = 'aaaaaaaa-0000-0000-0000-000000000001'`);
ok((await q(`select status from public.documents where id = 'aaaaaaaa-0000-0000-0000-000000000001'`))[0].status === 'current', 'editing a current document leaves it current');

console.log('\nOwnership still holds');
await db.exec(`set test.uid = '33333333-3333-3333-3333-333333333333'`);
ok((await kw('bronze gate', true)).length === 0, "another account's search returns nothing, history or not");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
