// Stage 2 proof: rulings, retired terms and the sweep, in an in-memory Postgres (PGlite). The
// applied migration chain is replayed, then 20261210b twice, then the sweep is exercised the way
// the impact summary uses it. Touches no real database. Run: node stage2_rulings.mjs
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import fs from 'node:fs';

const MIG = new URL('../migrations/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const db = new PGlite({ extensions: { vector } });
let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => { if (cond) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
const run = async (f) => { await db.exec(fs.readFileSync(MIG + f, 'utf8')); console.log('ran', f); };
const q = async (sql, params) => (await db.query(sql, params)).rows;

const U = '11111111-1111-1111-1111-111111111111', P = '22222222-2222-2222-2222-222222222222';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

await db.exec(`
  create extension if not exists vector;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create role authenticated;
  -- Supabase's storage schema, as far as the migrations use it.
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;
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
for (const f of ['20260826_pages.sql', '20260827_search_ownership.sql', '20260830b_treatments.sql', '20260821_assistant_retrieval.sql',
  '20261012_assistant_library.sql', '20260924_storyboard.sql', '20261011b_storyboard_wall.sql', '20261011c_characters.sql',
  '20261210_retired_versions.sql']) await run(f);
await run('20261210b_rulings.sql');
await run('20261210b_rulings.sql'); // safe to run twice

// The project as it stands: the name "Kael" retired in favour of another, and a phrase.
await db.exec(`
  insert into public.chapters (id, user_id, project_id, book, act, "order", title, content) values
    ('${id(1)}', '${U}', '${P}', 0, 1, 1, 'The Ditch', 'Dev met Old Kael at the ford. Kael''s knife was bronze. The silver
     ford ran cold.'),
    ('${id(2)}', '${U}', '${P}', 0, 1, 2, 'The Gate', 'The KAELS gathered. Skael was not Kael, and Kaelith is another name. Under grey skies.'),
    ('${id(3)}', '${U}', '${P}', 1, 1, 1, 'After', 'Nothing of him here. Climb Mt. Ash, not MtX Ash (or Ash).');
  insert into public.scenes (id, user_id, project_id, chapter_id, title, summary) values ('${id(10)}', '${U}', '${P}', '${id(2)}', 'Gathering', 'kael speaks first');
  insert into public.documents (id, user_id, project_id, title, type, content) values
    ('${id(20)}', '${U}', '${P}', 'Master Bible', 'Master Bible', 'KAEL: a ferryman.'),
    ('${id(21)}', '${U}', '${P}', 'Older drafts', 'Archive', 'Kael, in an old draft.');
  insert into public.sticky_notes (id, user_id, project_id, content) values ('${id(30)}', '${U}', '${P}', 'What if Kael’s boat sank?');
  insert into public.treatments (id, user_id, project_id, title, position) values ('${id(40)}', '${U}', '${P}', 'Ferry', 1), ('${id(41)}', '${U}', '${P}', 'Old ferry', 2);
  insert into public.treatment_versions (treatment_id, user_id, project_id, content, status) values
    ('${id(40)}', '${U}', '${P}', 'The Kaels'' boats.', 'live'),
    ('${id(41)}', '${U}', '${P}', 'Kael at the oars.', 'stale');
  insert into public.storyboard_events (id, user_id, project_id, book, position, title, summary, chapter_id) values
    ('${id(50)}', '${U}', '${P}', 0, 1, 'Kael returns', 'He comes back.', '${id(2)}');
  insert into public.storyboard_cast (id, user_id, project_id, name, color, position, description, fields) values
    ('${id(60)}', '${U}', '${P}', 'Kael', '#fff', 1, 'The ferryman', '{"f1": "Brother of nobody"}');
  insert into public.rulings (id, user_id, project_id, label, statement, applies_from) values
    ('${id(70)}', '${U}', '${P}', 'R1 — the ferryman', 'The ferryman is not Kael.', 'always');
  insert into public.retired_terms (user_id, project_id, ruling_id, term, note) values
    ('${U}', '${P}', '${id(70)}', 'Kael', 'the old name'),
    ('${U}', '${P}', '${id(70)}', 'silver ford', 'a place that is gone'),
    ('${U}', '${P}', '${id(70)}', 'sky', 'test of y to ies'),
    ('${U}', '${P}', '${id(70)}', 'Mt. Ash', 'regex characters taken literally'),
    ('${U}', '${P}', '${id(70)}', '(or Ash)', 'brackets taken literally');
`);
await db.exec(`set test.uid = '${U}'`);

const sweep = () => q(`select * from public.sweep_ruling('${id(70)}')`);
let hits = await sweep();
const where = (k) => hits.filter((h) => h.source_kind === k);
const kael = hits.filter((h) => h.term === 'Kael');
console.log('\nThe sweep finds the term everywhere current');
ok(where('chapter').filter((h) => h.term === 'Kael').length === 4, 'chapters: "Kael", "Kael\'s", "KAELS", "Kael" -- four', JSON.stringify(where('chapter').map((h) => h.match_text)));
ok(!kael.some((h) => /Skael|Kaelith/i.test(h.match_text)), 'not inside other words (Skael, Kaelith)');
ok(where('scene').length === 1 && where('scene')[0].match_text === 'kael', 'a chapter scene\'s summary, lower case');
ok(where('document').length === 1 && where('document')[0].title === 'Master Bible', 'the current document; not the Archive one (history)');
ok(where('page').length === 1 && where('page')[0].match_text === 'Kael’s', 'a page, with a curly possessive');
ok(where('sketch').length === 1 && where('sketch')[0].match_text === "Kaels'", 'the live sketch version (plural possessive); not the set-aside one');
ok(where('storyboard').length === 1 && where('storyboard')[0].field === 'title', 'a storyboard note title');
ok(where('character').length === 1 && where('character')[0].field === 'name', 'a character\'s name');
ok(hits.some((h) => h.term === 'silver ford' && /silver\s+ford/.test(h.match_text)), 'a two-word term across a line break');
ok(hits.some((h) => h.term === 'sky' && h.match_text === 'skies'), 'sky finds skies');
ok(hits.filter((h) => h.term === 'Mt. Ash').length === 1 && hits.find((h) => h.term === 'Mt. Ash').match_text === 'Mt. Ash', '"Mt. Ash" matches itself only, not "MtX Ash"');
ok(hits.filter((h) => h.term === '(or Ash)').length === 1, 'a term with brackets is taken literally');
ok(hits.every((h) => h.snippet.includes(h.match_text) && h.hit_key && !h.dismissed), 'every hit has a snippet holding the match, a key, and is not dismissed');
ok(hits.filter((h) => h.source_kind === 'chapter').every((h) => h.book === (h.source_id === id(3) ? 1 : 0) && h.title), 'chapter hits carry their own book and title');

console.log('\nDismissing one hit, with a reason');
const one = where('storyboard')[0];
await db.exec(`insert into public.sweep_dismissals (user_id, project_id, ruling_id, hit_key, term, source_kind, source_id, snippet, reason)
  values ('${U}', '${P}', '${id(70)}', '${one.hit_key}', '${one.term}', '${one.source_kind}', '${one.source_id}', 'x', 'This note is about the old ferryman on purpose.')`);
hits = await sweep();
const again = hits.find((h) => h.hit_key === one.hit_key);
ok(again && again.dismissed && again.reason === 'This note is about the old ferryman on purpose.', 'a re-run marks it dismissed, with the reason');
ok(hits.filter((h) => !h.dismissed).length === hits.length - 1, 'and only that one');
const before = hits.length;

console.log('\nAn edit next to a hit brings it back to be looked at');
const ch1 = hits.find((h) => h.source_kind === 'chapter' && h.match_text === "Kael's");
await db.exec(`insert into public.sweep_dismissals (user_id, project_id, ruling_id, hit_key, term, source_kind, source_id, snippet, reason)
  values ('${U}', '${P}', '${id(70)}', '${ch1.hit_key}', 'Kael', 'chapter', '${ch1.source_id}', 'x', 'fine for now')`);
await db.exec(`update public.chapters set content = replace(content, 'knife was bronze', 'knife was iron') where id = '${id(1)}'`);
hits = await sweep();
const moved = hits.find((h) => h.source_kind === 'chapter' && h.match_text === "Kael's");
ok(moved && !moved.dismissed && moved.hit_key !== ch1.hit_key, 'the hit is undismissed under a new key', JSON.stringify(moved));
ok(hits.length === before, 'nothing else changed');

console.log('\nApplies from a chapter');
await db.exec(`update public.rulings set applies_from = 'chapter', applies_chapter_id = '${id(2)}' where id = '${id(70)}'`);
hits = await sweep();
const chHits = hits.filter((h) => h.source_kind === 'chapter');
ok(chHits.filter((h) => h.source_id === id(1)).every((h) => h.before_ruling) && chHits.filter((h) => h.source_id === id(2)).every((h) => !h.before_ruling),
  'hits in chapters before the anchor are marked before_ruling; from the anchor on, they are not');

console.log('\nA withdrawn term is not swept');
await db.exec(`update public.retired_terms set status = 'withdrawn' where term = 'sky'`);
ok(!(await sweep()).some((h) => h.term === 'sky'), 'withdrawn: gone from the sweep, still in the table');

console.log('\nThe wording is never silently overwritten');
await db.exec(`update public.rulings set statement = 'The ferryman is Kal.', label = 'R1 — the ferryman (revised)' where id = '${id(70)}'`);
let r1 = (await q(`select label, statement, history from public.rulings where id = '${id(70)}'`))[0];
ok(r1.statement === 'The ferryman is Kal.' && r1.history.length === 1 && r1.history[0].statement === 'The ferryman is not Kael.' && r1.history[0].label === 'R1 — the ferryman' && !!r1.history[0].replaced_at,
  'an edit keeps the old label and statement in history, dated', JSON.stringify(r1.history));
await db.exec(`update public.rulings set statement = 'The ferryman is Kal, always.' where id = '${id(70)}'`);
r1 = (await q(`select history from public.rulings where id = '${id(70)}'`))[0];
ok(r1.history.length === 2 && r1.history[1].statement === 'The ferryman is Kal.', 'a second edit keeps both earlier versions, oldest first');
await db.exec(`update public.rulings set history = '[]'::jsonb where id = '${id(70)}'`);
ok((await q(`select history from public.rulings where id = '${id(70)}'`))[0].history.length === 2, 'an update cannot rewrite or empty the history');
await db.exec(`update public.rulings set status = 'active' where id = '${id(70)}'`);
ok((await q(`select history from public.rulings where id = '${id(70)}'`))[0].history.length === 2, 'a change that leaves the wording alone adds nothing');

console.log('\nNothing is deleted; no one else can see it');
await db.exec(`grant usage on schema public, auth to authenticated; grant all on all tables in schema public to authenticated; grant execute on all functions in schema public, auth to authenticated; set role authenticated;`);
for (const t of ['rulings', 'retired_terms', 'sweep_dismissals']) {
  await db.exec(`delete from public.${t}`);
  const n = (await q(`select count(*)::int as n from public.${t}`))[0].n;
  ok(n > 0, `delete from ${t}: refused (rows still there: ${n})`);
}
ok((await q(`update public.rulings set status = 'withdrawn' where id = '${id(70)}' returning id`)).length === 1, 'a ruling can be marked withdrawn instead');
await db.exec(`set test.uid = '33333333-3333-3333-3333-333333333333'`);
ok((await q(`select * from public.sweep_ruling('${id(70)}')`)).length === 0, "another account's sweep of this ruling returns nothing");
ok((await q(`select * from public.rulings`)).length === 0, "another account sees no rulings");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
