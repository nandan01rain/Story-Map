#!/usr/bin/env node
// Does any suite pass every check and still end badly? Runs each suite many times, several at once, and reports every
// ending that is not a clean exit 0, with what it printed kept in test-output/ (R3 review fix 2). Nothing here leaves
// this machine. Run: node scripts/stress-suites.mjs [times] [at once] [name contains]      (repo root)
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const times = Number(process.argv[2] ?? 25), atOnce = Number(process.argv[3] ?? 4), only = process.argv[4];
const suites = fs.readdirSync('supabase/tests').filter((f) => /^(stage|set_aside|r\d|web_).*\.(mjs|ts)$/.test(f) && !/_(db|standin)\.mjs$/.test(f) && (!only || f.includes(only)));
const jobs = suites.flatMap((s) => Array.from({ length: times }, (_, i) => [s, i + 1]));
const tally = new Map(suites.map((s) => [s, { clean: 0, bad: [] }]));
const one = ([suite, n]) => new Promise((done) => {
  // node straight, and deno through npx, as run-all-tests.mjs does.
  const [cmd, args, shell] = suite.endsWith('.ts')
    ? ['npx', ['-y', 'deno@2.9.6', 'run', '--sloppy-imports', '--allow-read', '--allow-env', '--allow-net', ...(suite === 'r3_old_app.ts' ? ['--no-lock', '--node-modules-dir=none'] : []), suite], process.platform === 'win32']
    : [process.execPath, ['--experimental-transform-types', '--no-warnings', suite], false];
  let out = '';
  const p = spawn(cmd, args, { cwd: 'supabase/tests', shell });
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code, signal) => {
    const t = tally.get(suite), passed = /(\d+) passed, 0 failed/.test(out);
    if (code === 0 && passed) t.clean++;
    else {
      fs.mkdirSync('test-output', { recursive: true });
      const file = `test-output/stress-${suite.replace(/\W/g, '_')}-${n}.txt`;
      const ending = `exit ${code}${code > 255 ? ` = 0x${code.toString(16).toUpperCase()}` : ''}${signal ? ` ${signal}` : ''}, ${passed ? 'every check passed' : 'checks did not all pass'}`;
      fs.writeFileSync(file, `${suite} #${n}: ${ending}\n\n${out}`);
      t.bad.push(`${ending} (${file})`);
      console.log(`  ${suite} #${n}: ${ending}`);
    }
    done();
  });
});
await Promise.all(Array.from({ length: atOnce }, async () => { while (jobs.length) await one(jobs.shift()); }));
for (const [s, t] of tally) console.log(`${s}: ${t.clean} of ${t.clean + t.bad.length} ended cleanly`);
process.exit([...tally.values()].some((t) => t.bad.length) ? 1 : 0);
