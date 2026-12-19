#!/usr/bin/env node
// Every proof suite in the repo, one line each, plus both typechecks. In-memory and stand-in only:
// nothing here touches the live project or calls a real model provider.
// Run from the repo root: node scripts/run-all-tests.mjs   (exit 1 if anything fails)
import { spawnSync } from 'node:child_process';

const DENO = ['-y', 'deno@2.9.6', 'run', '--sloppy-imports', '--allow-read', '--allow-env', '--allow-net'];
const suites = [
  ['supabase/tests', 'node', ['stage1_retired_versions.mjs']],
  ['supabase/tests', 'node', ['stage2_rulings.mjs']],
  ['supabase/tests', 'node', ['stage3_decisions.mjs']],
  ['supabase/tests', 'node', ['set_aside_characters.mjs']],
  ['supabase/tests', 'node', ['stage7_provenance.mjs']],
  ['supabase/tests', 'node', ['stageA_keys.mjs']],
  ['supabase/tests', 'node', ['r1_backup_tables.mjs']],
  ['supabase/tests', 'node', ['r3_record.mjs']],
  ['supabase/tests', 'node', ['--experimental-transform-types', '--no-warnings', 'r3_reading.mjs']],
  ['supabase/tests', 'node', ['--experimental-transform-types', '--no-warnings', 'r3_screens.mjs']],
  ['supabase/tests', 'npx', [...DENO, 'stage1_guard.ts']],
  ['supabase/tests', 'npx', [...DENO, 'stage3_tool.ts']],
  ['supabase/tests', 'npx', [...DENO, 'stage7_authorship.ts']],
  ['supabase/tests', 'npx', [...DENO, 'web_assistant.ts']],
  ['supabase/tests', 'npx', [...DENO, 'stageA_provider.ts']],
  ['supabase/tests', 'npx', [...DENO, 'r1_privacy_gate.ts']],
  ['supabase/tests', 'npx', [...DENO, 'r2_model_test_set.ts']],
  ['.', 'node', ['impact-tests/selftest.mjs']],
  ['.', 'node', ['scripts/test-synthetic-saga.mjs']],
];
const checks = [
  ['supabase/functions/assistant', 'npx', ['-y', 'deno@2.9.6', 'check', 'index.ts']],
  ['mobile', 'npx', ['tsc', '--noEmit']],
];
let total = 0, failed = 0, bad = false;
const run = (cwd, cmd, args) => spawnSync(cmd, args, { cwd, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 << 20 });
for (const [cwd, cmd, args] of suites) {
  const name = args.at(-1);
  if (!(await import('node:fs')).existsSync(`${cwd}/${name}`)) { console.log(`${name}: (not present yet)`); continue; }
  const r = run(cwd, cmd, args);
  const out = `${r.stdout}\n${r.stderr}`;
  const m = [...out.matchAll(/(\d+) passed, (\d+) failed/g)].at(-1);
  if (m) { total += +m[1]; failed += +m[2]; }
  const line = m ? `${m[1]} passed, ${m[2]} failed` : `no result line (exit ${r.status})`;
  if (!m || +m[2] > 0 || r.status !== 0) bad = true;
  console.log(`${name}: ${line}${r.status === 0 ? '' : ` (exit ${r.status}${r.error ? `, ${r.error.message}` : ''}: ${r.stderr.trim().split('\n').at(-1) ?? ''})`}`);
}
for (const [cwd, cmd, args] of checks) {
  const r = run(cwd, cmd, args);
  if (r.status !== 0) bad = true;
  console.log(`${cwd} ${args.slice(-2).join(' ')}: exit ${r.status}`);
}
console.log(`\nTOTAL ${total} passed, ${failed} failed${bad ? ' -- SOMETHING FAILED' : ''}`);
process.exit(bad ? 1 : 0);
