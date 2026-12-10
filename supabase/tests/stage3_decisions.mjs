// Stage 3 proof: the decision record, in an in-memory Postgres (PGlite). The applied migration chain
// is replayed with rulings already in use, then 20261211 twice: the one-time copy, the logging
// triggers, open questions and their settling, and the rule that nothing is rewritten or deleted.
// Touches no real database. Run: node stage3_decisions.mjs
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import fs from 'node:fs';

const MIG = new URL('../migrations/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const db = new PGlite({ extensions: { vector } });
let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => { if (cond) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
const run = async (f) => { await db.exec(fs.readFileSync(MIG + f, 'utf8')); console.log('ran', f); };
const q = async (sql, params) => (await db.query(sql, params)).rows;
const fails = async (sql) => { try { await db.exec(sql); return null; } catch (e) { return e.message; } };

const U = '11111111-1111-1111-1111-111111111111', P = '22222222-2222-2222-2222-222222222222', OTHER = '33333333-3333-3333-3333-333333333333';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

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
  insert into auth.users values ('${U}'), ('${OTHER}');
  insert into public.projects values ('${P}', '${U}', 'Test');
`);
for (const f of ['20260826_pages.sql', '20260827_search_ownership.sql', '20260830b_treatments.sql', '20260821_assistant_retrieval.sql',
  '20261012_assistant_library.sql', '20260924_storyboard.sql', '20261011b_storyboard_wall.sql', '20261011c_characters.sql',
  '20261210_retired_versions.sql', '20261210b_rulings.sql']) await run(f);

// Rulings already in use before the decision record exists: one edited, then superseded; a term
// withdrawn; a place marked fine.
await db.exec(`
  insert into public.chapters (id, user_id, project_id, title, content) values ('${id(1)}', '${U}', '${P}', 'The Ditch', 'Kael at the ford.');
  insert into public.rulings (id, user_id, project_id, label, statement, ruled_on) values
    ('${id(70)}', '${U}', '${P}', 'R1 — the ferryman', 'The ferryman is not Kael.', '2026-12-01');
  update public.rulings set statement = 'The ferryman is Kal.' where id = '${id(70)}';
  update public.rulings set status = 'superseded' where id = '${id(70)}';
  insert into public.retired_terms (id, user_id, project_id, ruling_id, term, note) values
    ('${id(80)}', '${U}', '${P}', '${id(70)}', 'Kael', 'the old name'),
    ('${id(81)}', '${U}', '${P}', '${id(70)}', 'oarsman', 'mistyped');
  update public.retired_terms set status = 'withdrawn' where id = '${id(81)}';
  insert into public.sweep_dismissals (id, user_id, project_id, ruling_id, hit_key, term, source_kind, source_id, snippet, reason) values
    ('${id(90)}', '${U}', '${P}', '${id(70)}', 'k1', 'Kael', 'chapter', '${id(1)}', 'Kael at the ford.', 'A flashback; the old name is right here.');
`);

await run('20261211_decisions.sql');
await run('20261211_decisions.sql'); // safe to run twice

const kinds = async (ruling) => (await q(`select kind from public.decisions where ruling_id = '${ruling}' order by created_at, kind`)).map((r) => r.kind);

console.log('\nThe one-time copy');
const copied = await q(`select kind, subject, reason, decided_on::text, quote, detail from public.decisions where ruling_id = '${id(70)}' order by kind`);
const by = (k) => copied.filter((r) => r.kind === k);
ok(by('ruling').length === 1 && by('ruling')[0].reason === 'The ferryman is not Kael.' && by('ruling')[0].decided_on === '2026-12-01',
  'the ruling, with its wording as first made and its own date', JSON.stringify(by('ruling')));
ok(by('ruling_wording').length === 1 && by('ruling_wording')[0].detail.from.statement === 'The ferryman is not Kael.' && by('ruling_wording')[0].detail.to.statement === 'The ferryman is Kal.',
  'its earlier wording, as a change from the old to the new', JSON.stringify(by('ruling_wording')));
ok(by('ruling_status').length === 1 && by('ruling_status')[0].detail.to === 'superseded', 'its status, superseded');
ok(by('term_retired').length === 2 && by('term_withdrawn').length === 1 && by('term_withdrawn')[0].subject === 'oarsman', 'both terms retired, one withdrawn');
ok(by('marked_fine').length === 1 && by('marked_fine')[0].reason === 'A flashback; the old name is right here.' && by('marked_fine')[0].quote === 'Kael at the ford.',
  'the place marked fine, with the reason and the quoted text');
ok(copied.length === 7, 'seven entries in all: ruling, wording, status, two terms, a withdrawal, a fine mark', String(copied.length));
const dup = await q(`select origin, count(*)::int as n from public.decisions where origin is not null group by origin having count(*) > 1`);
ok(dup.length === 0, 'running the file twice copied nothing twice', JSON.stringify(dup));

console.log('\nNew changes are logged by the database');
await db.exec(`set test.uid = '${U}'`);
await db.exec(`grant usage on schema public, auth to authenticated; grant all on all tables in schema public to authenticated; grant execute on all functions in schema public, auth to authenticated; set role authenticated;`);
await db.exec(`insert into public.rulings (id, user_id, project_id, label, statement, replaces_refs) values ('${id(71)}', '${U}', '${P}', 'R2 — the ford', 'There is no ford; it is a bridge.', '[{"type":"ruling","id":"${id(70)}"}]')`);
ok(JSON.stringify(await kinds(id(71))) === '["ruling"]', 'a new ruling is logged as it is saved');
await db.exec(`insert into public.retired_terms (user_id, project_id, ruling_id, term) values ('${U}', '${P}', '${id(71)}', 'ford')`);
await db.exec(`update public.rulings set label = 'R2 — the bridge' where id = '${id(71)}'`);
await db.exec(`update public.rulings set status = 'withdrawn' where id = '${id(71)}'`);
await db.exec(`update public.rulings set status = 'withdrawn' where id = '${id(71)}'`); // no change, nothing logged
await db.exec(`insert into public.sweep_dismissals (user_id, project_id, ruling_id, hit_key, term, source_kind, source_id, snippet, reason) values
  ('${U}', '${P}', '${id(71)}', 'k2', 'ford', 'chapter', '${id(1)}', 'Kael at the ford.', 'Before the bridge was built.')`);
const k2 = await kinds(id(71));
ok(['ruling', 'term_retired', 'ruling_wording', 'ruling_status', 'marked_fine'].every((k) => k2.filter((x) => x === k).length === 1) && k2.length === 5,
  'a term, a wording edit, a status change and a place marked fine each log once', JSON.stringify(k2));
const w = (await q(`select detail from public.decisions where ruling_id = '${id(71)}' and kind = 'ruling_wording'`))[0].detail;
ok(w.from.label === 'R2 — the ford' && w.to.label === 'R2 — the bridge', 'the wording entry keeps the old and the new');

console.log('\nIf the record cannot be written, the change is not made');
await db.exec(`reset role; revoke insert on public.decisions from authenticated; set role authenticated;`);
const blocked = await fails(`insert into public.rulings (id, user_id, project_id, label, statement) values ('${id(72)}', '${U}', '${P}', 'R3', 'x')`);
ok(!!blocked && (await q(`select count(*)::int as n from public.rulings where id = '${id(72)}'`))[0].n === 0, 'the ruling is refused with it, not saved unrecorded', blocked ?? '');
await db.exec(`reset role; grant insert on public.decisions to authenticated; set role authenticated;`);

console.log('\nOpen questions');
await db.exec(`insert into public.decisions (id, user_id, project_id, kind, subject, source_kind, source_id, status) values
  ('${id(100)}', '${U}', '${P}', 'undecided', 'Does Kal know the river before Book Two?', 'chapter', '${id(1)}', 'settled')`);
let qn = (await q(`select status, settled_by from public.decisions where id = '${id(100)}'`))[0];
ok(qn.status === 'open' && qn.settled_by === null, 'a question starts open, whatever the app sends');
ok(!!(await fails(`insert into public.decisions (user_id, project_id, kind, reason) values ('${U}', '${P}', 'settled', 'no question named')`)), 'a settling entry must name its question');
await db.exec(`insert into public.decisions (id, user_id, project_id, kind, subject, reason, refers_to) values
  ('${id(101)}', '${U}', '${P}', 'settled', 'Does Kal know the river before Book Two?', 'No: he learns it from Zia.', '${id(100)}')`);
qn = (await q(`select status, settled_by, settled_on from public.decisions where id = '${id(100)}'`))[0];
ok(qn.status === 'settled' && qn.settled_by === id(101) && !!qn.settled_on, 'settling marks the question settled, by that entry');
ok(!!(await fails(`insert into public.decisions (user_id, project_id, kind, reason, refers_to) values ('${U}', '${P}', 'settled', 'again', '${id(100)}')`)),
  'a settled question cannot be settled a second time');
ok((await q(`select count(*)::int as n from public.decisions where kind = 'settled'`))[0].n === 1, 'and the refused settling left no entry');

console.log('\nNothing is rewritten');
ok(!!(await fails(`update public.decisions set reason = 'changed my mind' where id = '${id(101)}'`)), "an entry's reason cannot be changed");
ok(!!(await fails(`update public.decisions set status = 'open', settled_by = null where id = '${id(100)}'`)), 'a settled question cannot be quietly reopened');
ok(!!(await fails(`update public.decisions set kind = 'correction' where kind = 'ruling' and ruling_id = '${id(70)}'`)), "a logged ruling's entry cannot be altered");
ok(!(await fails(`update public.decisions set reason = reason where id = '${id(101)}'`)), 'writing back exactly what is there is allowed (a restore into the same project)');
await db.exec(`insert into public.decisions (user_id, project_id, kind, reason, refers_to) values ('${U}', '${P}', 'correction', 'He learns it from Zia in Book Three, not Two.', '${id(101)}')`);
ok((await q(`select count(*)::int as n from public.decisions where refers_to = '${id(101)}' and kind = 'correction'`))[0].n === 1, 'a correction is added beside the entry it corrects');

console.log('\nNothing is deleted; no one else can see it');
const before = (await q(`select count(*)::int as n from public.decisions`))[0].n;
await db.exec(`delete from public.decisions`);
ok((await q(`select count(*)::int as n from public.decisions`))[0].n === before, `delete refused (still ${before})`);
await db.exec(`set test.uid = '${OTHER}'`);
ok((await q(`select * from public.decisions`)).length === 0, 'another account sees no decisions');
ok(!!(await fails(`insert into public.decisions (user_id, project_id, kind, subject) values ('${U}', '${P}', 'undecided', 'x')`)), "another account cannot write into this account's record");

console.log('\nA restore brings the record back without doubling it');
await db.exec(`reset role; set test.uid = '${U}'; set role authenticated;`);
// A ruling whose record already exists (restored first, the way restore.ts orders it): saving the
// ruling afterwards keeps the restored entry rather than adding a second.
await db.exec(`insert into public.decisions (user_id, project_id, kind, subject, reason, source_kind, source_id, ruling_id, origin) values
  ('${U}', '${P}', 'ruling', 'R4 — restored', 'As first made.', 'ruling', '${id(73)}', '${id(73)}', 'ruling:${id(73)}')`);
await db.exec(`insert into public.rulings (id, user_id, project_id, label, statement) values ('${id(73)}', '${U}', '${P}', 'R4 — restored', 'As it reads now.')`);
const r4 = await q(`select reason from public.decisions where ruling_id = '${id(73)}' and kind = 'ruling'`);
ok(r4.length === 1 && r4[0].reason === 'As first made.', 'one ruling entry, the restored one', JSON.stringify(r4));

// A settled question and its settling, restored in one statement the way restore.ts writes a chunk
// (oldest first, conflicts skipped): the question comes back settled, by the restored entry.
await db.exec(`insert into public.decisions (id, user_id, project_id, kind, subject, status, settled_by) values
  ('${id(110)}', '${U}', '${P}', 'undecided', 'Restored question', 'settled', '${id(999)}') on conflict (id) do nothing`);
const rq = (await q(`select status, settled_by from public.decisions where id = '${id(110)}'`))[0];
ok(rq.status === 'open' && rq.settled_by === null, 'a question claiming to be settled, with nothing settling it, arrives open', JSON.stringify(rq));
await db.exec(`insert into public.decisions (id, user_id, project_id, kind, subject, reason, refers_to, created_at) values
  ('${id(112)}', '${U}', '${P}', 'undecided', 'Second restored', '', null, '2026-12-01'),
  ('${id(113)}', '${U}', '${P}', 'settled', 'Second restored', 'Answered.', '${id(112)}', '2026-12-02')
  on conflict (id) do nothing`);
const rq2 = (await q(`select status, settled_by from public.decisions where id = '${id(112)}'`))[0];
ok(rq2.status === 'settled' && rq2.settled_by === id(113), 'a question and its settling restored in one statement come back settled', JSON.stringify(rq2));
await db.exec(`insert into public.decisions (id, user_id, project_id, kind, subject, reason, refers_to) values
  ('${id(113)}', '${U}', '${P}', 'settled', 'Second restored', 'Answered.', '${id(112)}') on conflict (id) do nothing`);
ok((await q(`select count(*)::int as n from public.decisions where id = '${id(113)}'`))[0].n === 1, 'restoring the same backup again adds nothing and refuses nothing');

console.log('\nDeleting a whole project still works');
await db.exec(`reset role; delete from public.projects where id = '${P}'`);
ok((await q(`select count(*)::int as n from public.decisions`))[0].n === 0, "the project's decisions go with it (as its rulings do)");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
