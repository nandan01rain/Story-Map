// Do R3's proofs notice when a rule is taken out? Each fault is planted in a COPY of the function and tests in a temp
// folder, never in the repo. Every line must say "caught". Run: node scripts/r3-planted-faults.mjs   (repo root)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const faults = [
  ['quotes are not checked', 'supabase/functions/assistant/extract.ts', "return findWords(text, quote) ? null : 'quote not in the scene';", 'return null;', 'r3_reading.mjs'],
  ['new names are not looked for in the scene', 'supabase/functions/assistant/extract.ts', '(!match && !findWords(text, name) ?', '(false ?', 'r3_reading.mjs'],
  ['no pacing', 'supabase/functions/assistant/pace.ts', "  if (minute > 0) return", '  if (false) return', 'r3_reading.mjs'],
  ['no go-ahead needed', 'supabase/functions/assistant/reading.ts', '    if (problem) return bad(problem, { needsGoAhead: true });', '', 'r3_reading.mjs'],
  ['known names not gated', 'supabase/functions/assistant/reading.ts', "...(bare.every(isPlaceholderName) ? [] : [bare.join('\\n')])", '', 'r3_reading.mjs'],
  ['failures retried for ever', 'supabase/functions/assistant/reading.ts', ': due(q).filter(picked)) : due(q);', ": q.filter((r) => picked(r) && r.state !== 'read')) : due(q);", 'r3_reading.mjs'],
  ['read scenes are due again', 'supabase/functions/assistant/reading.ts', "r.state === 'unread' ||", "r.state === 'unread' || r.state === 'read' ||", 'r3_reading.mjs'],
  ['a reading confirms what it finds', 'supabase/migrations/20261219_reading_record.sql', "'PRESENT_AT', v_event, jsonb_build_object('as', x ->> 'kind'), 'extracted', 'candidate'", "'PRESENT_AT', v_event, jsonb_build_object('as', x ->> 'kind'), 'extracted', 'confirmed'", 'r3_reading.mjs'],
  ['a rename forgets the old name', 'supabase/migrations/20261219_reading_record.sql', " || to_jsonb(label))", ')', 'r3_screens.mjs'],
  ['dropping keeps its edits', 'mobile/src/lib/readingRecord.ts', "m.decision === 'confirm' ? m.edit ?? {} : {}", 'm.edit ?? {}', 'r3_screens.mjs'],
  ['the trial loses what it threw away', 'supabase/functions/assistant/extract.ts', 'out.dropped.push({ part, item, why });', '', 'r3_reading.mjs'],
  ['the full read keeps scene text too', 'supabase/functions/assistant/reading.ts', 'const judging = trial && goAheadProblem(ctx, projectId, model, q) !== null;', 'const judging = true;', 'r3_reading.mjs'],
  ['an older phone app can start a reading', 'supabase/functions/assistant/index.ts', 'await readingNext({ projectId: body.projectId, picks:', "await readingNext({ projectId: body.projectId, scope: 'trial', picks:", 'r3_old_app.ts'],
];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r3-faults-'));
for (const d of ['supabase', 'scripts', 'impact-tests']) fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true, filter: (p) => !p.includes('node_modules') });
fs.mkdirSync(path.join(tmp, 'mobile/src/lib'), { recursive: true });
for (const f of ['readingRecord.ts', 'arcRecord.ts', 'restoreTables.ts']) fs.copyFileSync(path.join(root, 'mobile/src/lib', f), path.join(tmp, 'mobile/src/lib', f));
fs.mkdirSync(path.join(tmp, 'mobile/src/screens'), { recursive: true });
for (const f of ['reading-kit.js', 'arc-kit.js', 'studio.html', 'mobile/src/screens/SceneRecordScreen.tsx']) fs.copyFileSync(path.join(root, f), path.join(tmp, f));
fs.symlinkSync(path.join(root, 'supabase/tests/node_modules'), path.join(tmp, 'supabase/tests/node_modules'), 'junction');
const at = { cwd: path.join(tmp, 'supabase/tests'), encoding: 'utf8', timeout: 240_000 };
const run = (t) => (t.endsWith('.ts')
  ? spawnSync('npx', ['-y', 'deno@2.9.6', 'run', '--sloppy-imports', '--allow-read', '--allow-env', '--allow-net', '--no-lock', '--node-modules-dir=none', t], { ...at, shell: process.platform === 'win32' })
  : spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', t], at));
let missed = 0;
for (const t of ['r3_reading.mjs', 'r3_screens.mjs', 'r3_old_app.ts']) { const r = run(t); console.log(`unchanged, ${t}: ${r.stdout.trim().split('\n').at(-1)}`); if (r.status !== 0) { console.log(`The unchanged copy does not pass, so nothing can be judged.\n${r.stdout.slice(-600)}\n${r.stderr.slice(-600)}`); process.exit(2); } }
for (const [name, file, from, to, test] of faults) {
  const p = path.join(tmp, file), was = fs.readFileSync(p, 'utf8');
  if (was.split(from).length !== 2) { console.log(`NOT PLANTED: ${name}`); missed++; continue; }
  fs.writeFileSync(p, was.replace(from, () => to));
  const r = run(test), failed = [...r.stdout.matchAll(/^ {2}FAIL (.{0,90})/gm)].map((m) => m[1].trim()).filter((l) => !l.startsWith('reading-kit.js'));
  const crashed = r.status !== 0 && !/passed, \d+ failed/.test(r.stdout);
  const caught = failed.length > 0 || crashed;
  if (!caught) missed++;
  console.log(`${caught ? 'caught' : 'MISSED'}: ${name}${failed.length ? ` -- ${failed.length} failed, first: "${failed[0]}"` : crashed ? ` -- the suite stopped (${(r.stderr.trim().split('\n').find((l) => /Error/.test(l)) ?? 'timeout').slice(0, 100)})` : ''}`);
  fs.writeFileSync(p, was);
}
fs.rmSync(path.join(tmp, 'supabase/tests/node_modules')); // the link, not what it points at
fs.rmSync(tmp, { recursive: true, force: true });
console.log(missed ? `\n${missed} NOT CAUGHT` : `\nall ${faults.length} caught`);
process.exit(missed ? 1 : 0);
