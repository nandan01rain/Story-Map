// Do R4's proofs notice when a rule is taken out? Each fault is planted in a COPY of the migration in a temp folder, never
// in the repo. Every line must say "caught". Run: node scripts/r4-planted-faults.mjs   (repo root, about four minutes)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const FILE = 'supabase/migrations/20261220_query_layer.sql';
const faults = [
  ['any project\'s names', 'where n.project_id = p_project_id and n.status in', 'where n.status in'],
  ['a branch\'s rows show in the main story', '     and (n.branch_id is not distinct from p_branch_id\n', '     and (true\n'],
  ['a branch does not hide what it replaced', 'b.branch_id = p_branch_id and b.supersedes_id = n.id)))', 'false)))'],
  ['a relation keeps its old name in a branch', "where b.project_id = p_project_id and b.branch_id = p_branch_id and b.supersedes_id is not null\n  ),", 'where false\n  ),'],
  ['reading order instead of story time', 'when o.story_time <> a.story_time then sign(o.story_time - a.story_time)', 'when false then 0'],
  ['what comes after T leaves out T itself', 'where (h.source_id is null or (s.source_id is not null and s.left_out is null)) and coalesce(s.side, 0) >= 0', 'where (h.source_id is null or (s.source_id is not null and s.left_out is null)) and coalesce(s.side, 1) > 0'],
  ['what cannot be placed is dropped in silence', 'where (h.source_id is null or (s.source_id is not null and s.left_out is null)) and coalesce(s.side, 0) >= 0', 'where (h.source_id is null or (s.source_id is not null and s.left_out is null)) and s.side >= 0'],
  ['a scene without a time has none', 'max(r.marked) over (partition by r.place, r.run) as happens', 'r.marked as happens'],
  ['no flashbacks', 'coalesce(t.marked < lag(t.happens) over (partition by t.place order by t.rk), false)', 'false'],
  ['trashed scenes stay', 'where (h.source_id is null or (s.source_id is not null and s.left_out is null))', 'where true'],
  ['what the writer has not kept counts', "and (p_include_unconfirmed or e.status = 'confirmed')\n     group by", 'group by'],
  ['dismissed comes back', "where e.project_id = p_project_id and e.status in ('candidate', 'confirmed')", 'where e.project_id = p_project_id'],
  ['knowledge from the future', 'coalesce(s.side, 0) <= 0', 'true'],
  ['a folded name is lost', "g.id::text = was.properties ->> 'merged_into'", 'false'],
  ['anyone may ask', "execute format('revoke all on function public.%s from public', fn);", ''],
];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r4-faults-'));
for (const d of ['supabase', 'scripts']) fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true, filter: (p) => !p.includes('node_modules') });
fs.symlinkSync(path.join(root, 'supabase/tests/node_modules'), path.join(tmp, 'supabase/tests/node_modules'), 'junction');
const run = () => spawnSync(process.execPath, ['r4_queries.mjs'], { cwd: path.join(tmp, 'supabase/tests'), encoding: 'utf8', timeout: 240_000, env: { ...process.env, R4_SIZES: 'small' } });
const clean = run();
console.log(`unchanged: ${clean.stdout.trim().split('\n').at(-1)}`);
let missed = clean.status === 0 ? 0 : 1;
if (missed) console.log(`The unchanged copy does not pass, so nothing can be judged.\n${clean.stdout.slice(-600)}\n${clean.stderr.slice(-600)}`);
else for (const [name, from, to] of faults) {
  const p = path.join(tmp, FILE), was = fs.readFileSync(p, 'utf8'), text = was.replaceAll('\r\n', '\n');
  if (text.split(from).length !== 2) { console.log(`NOT PLANTED: ${name}`); missed++; continue; }
  fs.writeFileSync(p, text.replace(from, () => to));
  const r = run(), failed = [...r.stdout.matchAll(/^ {2}FAIL (.{0,90})/gm)].map((m) => m[1].trim());
  const crashed = r.status > 0 && !r.error && !/passed, \d+ failed/.test(r.stdout); // running out of time proves nothing
  if (!failed.length && !crashed) missed++;
  console.log(`${failed.length || crashed ? 'caught' : 'MISSED'}: ${name}${failed.length ? ` -- ${failed.length} failed, first: "${failed[0]}"` : crashed ? ` -- the suite stopped (${(r.stderr.trim().split('\n').find((l) => /rror/.test(l)) ?? `exit ${r.status}`).slice(0, 100)})` : ''}`);
  fs.writeFileSync(p, was);
}
fs.rmSync(path.join(tmp, 'supabase/tests/node_modules')); // the link, not what it points at
fs.rmSync(tmp, { recursive: true, force: true });
console.log(missed ? `\n${missed} NOT CAUGHT` : `\nall ${faults.length} caught`);
process.exit(missed ? 1 : 0);
