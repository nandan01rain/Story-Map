#!/usr/bin/env node
// Self-test for the known-answer runner. The cases here are TEST FIXTURES with placeholder refs
// (scene:S-001 ...), held in memory only; they never go into known_answers.json, which is the writer's.
// Run: node impact-tests/selftest.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { report, runCases, score, standIn, validateCases } from './run.mjs';

let pass = 0, fail = 0;
const ok = (cond, name) => { cond ? pass++ : fail++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); };
const throws = (fn, re, name) => { try { fn(); ok(false, name); } catch (e) { ok(re.test(e.message), `${name} (${e.message.split('\n')[0]})`); } };

const caseA = { id: 'T-1', change: 'Placeholder change: Character-017 never reaches Place-004.', applies_from: 'always',
  must_flag: [{ ref: 'scene:S-001', why: 'placeholder setup' }, { ref: 'scene:S-002', why: 'placeholder payoff' }],
  must_not_flag: ['scene:S-009'] };
const caseB = { id: 'T-2', change: 'Placeholder change two.', applies_from: 'chapter:C-003', must_flag: [], must_not_flag: [] };

// 1. The real file: schema-valid and empty.
const runner = fileURLToPath(new URL('./run.mjs', import.meta.url));
const out = execFileSync('node', [runner], { encoding: 'utf8' });
ok(/^0 cases$/m.test(out), 'the writer\'s known_answers.json runs and reports "0 cases"');

// 2. Scoring.
let s = score(caseA, ['scene:S-001', 'scene:S-009']);
ok(s.found.join() === 'scene:S-001', 'a required flag raised is counted found');
ok(s.missed.map((m) => m.ref).join() === 'scene:S-002', 'a required flag not raised is counted missed, with its why');
ok(s.forbidden.join() === 'scene:S-009', 'a forbidden flag raised is reported');
ok(s.passed === false, 'a case with a miss or a forbidden flag fails');
s = score(caseA, [{ ref: 'scene:S-001' }, { ref: 'scene:S-002' }]);
ok(s.passed === true, 'every required flag raised, nothing forbidden: passes');
ok(score(caseB, ['scene:S-005']).passed === true, 'a flag outside both lists neither helps nor fails a case');

// 3. The stand-in finds nothing, and recall says so.
const r = await runCases([caseA, caseB], standIn);
ok(r.recall === 0 && r.required === 2 && r.found === 0, 'stand-in: recall 0 of 2 (it finds nothing)');
ok(r.passed === 1, 'stand-in: the case with no required flags passes, the other fails');
ok(/recall 0\/2/.test(report(r)) && /missed scene:S-002/.test(report(r)), 'the report names each miss');
const r2 = await runCases([caseA], { name: 'fake', async check() { return { flags: ['scene:S-001', 'scene:S-002', 'scene:S-009'] }; } });
ok(r2.recall === 1 && r2.falseFlags === 1, 'a checker that over-flags: recall 1, false flags 1');

// 4. Validation refuses malformed files with every problem listed.
throws(() => validateCases({ schema_version: 1, cases: [{ ...caseA, extra: 1 }] }), /unknown field "extra"/, 'an unknown field is refused');
throws(() => validateCases({ schema_version: 1, cases: [caseA, { ...caseA }] }), /repeats an earlier case/, 'a repeated id is refused');
throws(() => validateCases({ schema_version: 1, cases: [{ ...caseA, change: '' }] }), /change .* is required/, 'a case without the writer\'s words is refused');
throws(() => validateCases({ schema_version: 1, cases: [{ ...caseA, must_flag: [{ ref: 'S-001', why: 'x' }] }] }), /needs a ref like/, 'a ref without a kind is refused');
throws(() => validateCases({ schema_version: 1, cases: [{ ...caseA, must_not_flag: ['scene:S-001'] }] }), /both required and forbidden/, 'a ref both required and forbidden is refused');
throws(() => validateCases({ schema_version: 2, cases: [] }), /schema_version/, 'an unknown schema version is refused');

// 5. The command line: a bad file exits 2, a failing case exits 1.
const dir = mkdtempSync(join(tmpdir(), 'impact-selftest-'));
const bad = join(dir, 'bad.json'); writeFileSync(bad, JSON.stringify({ schema_version: 1, cases: [{ id: 'x' }] }));
const failing = join(dir, 'failing.json'); writeFileSync(failing, JSON.stringify({ schema_version: 1, cases: [caseA] }));
const code = (file) => { try { execFileSync('node', [runner, file], { stdio: 'pipe' }); return 0; } catch (e) { return e.status; } };
ok(code(bad) === 2, 'a malformed cases file exits 2');
ok(code(failing) === 1, 'a case the stand-in cannot pass exits 1');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
