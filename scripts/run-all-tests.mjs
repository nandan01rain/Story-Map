#!/usr/bin/env node
// Every proof suite in the repo, one line each, plus both typechecks. In-memory and stand-in only:
// nothing here touches the live project or calls a real model provider.
// Run from the repo root: node scripts/run-all-tests.mjs   (exit 1 if anything fails)
//   --repeat 20    the whole thing that many times, then how many were clean
//   --only r3_     only the suites whose name contains this
// Whatever a bad suite printed, and how it ended, is kept in test-output/ (git-ignored), so a failure that does not
// come back can still be read (R3 review fix 2).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const arg = (name) => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
const repeat = Number(arg('--repeat') ?? 1), only = arg('--only');

// r4_queries.mjs at 2x and 10x takes another seven minutes: run it on its own for those (its header says how).
process.env.R4_SIZES ??= 'current';
const run = (cwd, cmd, args, shell = false) => spawnSync(cmd, args, { cwd, encoding: 'utf8', shell, maxBuffer: 64 << 20 });
// npx finds (or fetches) this Deno once; after that it is started directly. Through npx, every Deno suite's ending was
// also npx's ending, and one bad ending could not be told from the other (R3 review fix 2).
const found = run('.', 'npx', ['-y', 'deno@2.9.6', 'eval', '"console.log(Deno.execPath())"'], true);
const deno = found.stdout.trim().split('\n').at(-1)?.trim();
if (!deno || !fs.existsSync(deno)) { console.error(`Deno could not be found through npx (exit ${found.status}).\n${found.stderr}`); process.exit(2); }
const DENO = ['run', '--sloppy-imports', '--allow-read', '--allow-env', '--allow-net'];
const suites = [
  ['supabase/tests', process.execPath, ['stage1_retired_versions.mjs']],
  ['supabase/tests', process.execPath, ['stage2_rulings.mjs']],
  ['supabase/tests', process.execPath, ['stage3_decisions.mjs']],
  ['supabase/tests', process.execPath, ['set_aside_characters.mjs']],
  ['supabase/tests', process.execPath, ['stage7_provenance.mjs']],
  ['supabase/tests', process.execPath, ['stageA_keys.mjs']],
  ['supabase/tests', process.execPath, ['r1_backup_tables.mjs']],
  ['supabase/tests', process.execPath, ['r3_record.mjs']],
  ['supabase/tests', process.execPath, ['--experimental-transform-types', '--no-warnings', 'r3_reading.mjs']],
  ['supabase/tests', process.execPath, ['--experimental-transform-types', '--no-warnings', 'r3_screens.mjs']],
  ['supabase/tests', process.execPath, ['r4_queries.mjs']],
  ['supabase/tests', process.execPath, ['--no-warnings', 'r5_arcs.mjs']],
  ['supabase/tests', process.execPath, ['--experimental-transform-types', '--no-warnings', 'r5_pass.mjs']],
  ['supabase/tests', process.execPath, ['--experimental-transform-types', '--no-warnings', 'r5_screens.mjs']],
  ['supabase/tests', process.execPath, ['--no-warnings', 'r6_changes.mjs']],
  ['supabase/tests', process.execPath, ['--experimental-transform-types', '--no-warnings', 'r6_check.mjs']],
  ['supabase/tests', process.execPath, ['--experimental-transform-types', '--no-warnings', 'r6_screens.mjs']],
  ['supabase/tests', deno, [...DENO, 'stage1_guard.ts']],
  ['supabase/tests', deno, [...DENO, 'stage3_tool.ts']],
  ['supabase/tests', deno, [...DENO, 'stage7_authorship.ts']],
  ['supabase/tests', deno, [...DENO, 'web_assistant.ts']],
  ['supabase/tests', deno, [...DENO, 'stageA_provider.ts']],
  ['supabase/tests', deno, [...DENO, 'r1_privacy_gate.ts']],
  ['supabase/tests', deno, [...DENO, 'r2_model_test_set.ts']],
  ['supabase/tests', deno, [...DENO, '--no-lock', '--node-modules-dir=none', 'r3_old_app.ts']],
  ['supabase/tests', deno, [...DENO, '--no-lock', '--node-modules-dir=none', 'r6_chat.ts']],
  ['.', process.execPath, ['impact-tests/selftest.mjs']],
  ['.', process.execPath, ['scripts/test-synthetic-saga.mjs']],
];
const checks = [
  ['supabase/functions/assistant', deno, ['check', 'index.ts']],
  ['mobile', process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit']],
];
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
// Windows gives a crash as a large number; its usual spelling is easier to look up.
const ending = (r) => `exit ${r.status}${r.status > 255 ? ` = 0x${r.status.toString(16).toUpperCase()}` : ''}${r.signal ? `, ${r.signal}` : ''}${r.error ? `, ${r.error.message}` : ''}`;
function keep(n, name, r) {
  fs.mkdirSync('test-output', { recursive: true });
  const file = `test-output/${stamp}-run${n}-${name.replace(/\W+/g, '_')}.txt`;
  fs.writeFileSync(file, `${name}: ${ending(r)}\n\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}\n`);
  return file;
}

function once(n) {
  let total = 0, failed = 0, bad = false;
  for (const [cwd, cmd, args] of suites) {
    const name = args.at(-1);
    if (only && !name.includes(only)) continue;
    if (!fs.existsSync(`${cwd}/${name}`)) { console.log(`${name}: (not present yet)`); continue; }
    const r = run(cwd, cmd, args);
    const m = [...`${r.stdout}\n${r.stderr}`.matchAll(/(\d+) passed, (\d+) failed/g)].at(-1);
    if (m) { total += +m[1]; failed += +m[2]; }
    const wrong = !m || +m[2] > 0 || r.status !== 0;
    if (wrong) bad = true;
    const line = m ? `${m[1]} passed, ${m[2]} failed` : 'no result line';
    if (wrong || repeat === 1) console.log(`${name}: ${line}${r.status === 0 ? '' : ` -- but ended badly (${ending(r)})`}${wrong ? ` -- see ${keep(n, name, r)}` : ''}`);
  }
  for (const [cwd, cmd, args] of only ? [] : checks) {
    const r = run(cwd, cmd, args), name = `${cwd} ${args.slice(-2).join(' ')}`;
    if (r.status !== 0) bad = true;
    if (r.status !== 0 || repeat === 1) console.log(`${name}: ${ending(r)}${r.status === 0 ? '' : ` -- see ${keep(n, name, r)}`}`);
  }
  console.log(`${repeat === 1 ? '\n' : `run ${n}: `}TOTAL ${total} passed, ${failed} failed${bad ? ' -- SOMETHING FAILED' : ''}`);
  return !bad;
}
let clean = 0;
for (let n = 1; n <= repeat; n++) if (once(n)) clean++;
if (repeat > 1) console.log(`\n${clean} of ${repeat} runs clean`);
process.exit(clean === repeat ? 0 : 1);
