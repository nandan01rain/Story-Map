#!/usr/bin/env node
// Known-answer runner for the change check (impact build R1 step 2).
//
// Reads impact-tests/known_answers.json (the writer's cases; none are invented here), runs each case's
// change through a checker, and reports per case which required flags were found, which were missed,
// and which forbidden ones appeared. Until R6 builds the real change check, the only checker is the
// STAND-IN, which finds nothing -- so with cases present it reports every required flag as missed,
// which is the truth about a checker that does not exist yet.
//
// Usage: node impact-tests/run.mjs [path/to/cases.json] [--json]
// Exit: 0 when every case passed (or there are no cases), 1 when any case missed a required flag or
// raised a forbidden one, 2 when the cases file is malformed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REF = /^[a-z_]+:\S+$/;

/** Throws with every problem found, so the writer can fix a file in one pass. */
export function validateCases(doc) {
  const problems = [];
  if (!doc || typeof doc !== 'object') throw new Error('The cases file is not a JSON object.');
  if (doc.schema_version !== 1) problems.push('schema_version must be 1.');
  if (!Array.isArray(doc.cases)) problems.push('cases must be a list.');
  const seen = new Set();
  const allowed = new Set(['id', 'change', 'applies_from', 'must_flag', 'must_not_flag', 'note']);
  (Array.isArray(doc.cases) ? doc.cases : []).forEach((c, i) => {
    const at = `case ${i + 1}${c && c.id ? ` (${c.id})` : ''}`;
    if (!c || typeof c !== 'object') return problems.push(`${at}: not an object.`);
    for (const k of Object.keys(c)) if (!allowed.has(k)) problems.push(`${at}: unknown field "${k}".`);
    if (typeof c.id !== 'string' || !c.id.trim()) problems.push(`${at}: id is required.`);
    else if (seen.has(c.id)) problems.push(`${at}: id repeats an earlier case.`);
    else seen.add(c.id);
    if (typeof c.change !== 'string' || !c.change.trim()) problems.push(`${at}: change (the writer's words) is required.`);
    if (typeof c.applies_from !== 'string' || !c.applies_from.trim()) problems.push(`${at}: applies_from is required ('always' or a reference).`);
    if (!Array.isArray(c.must_flag)) problems.push(`${at}: must_flag must be a list.`);
    else c.must_flag.forEach((f, j) => {
      if (!f || typeof f.ref !== 'string' || !REF.test(f.ref)) problems.push(`${at}: must_flag ${j + 1} needs a ref like "scene:<id>".`);
      if (!f || typeof f.why !== 'string' || !f.why.trim()) problems.push(`${at}: must_flag ${j + 1} needs a why.`);
    });
    if (!Array.isArray(c.must_not_flag)) problems.push(`${at}: must_not_flag must be a list.`);
    else c.must_not_flag.forEach((r, j) => { if (typeof r !== 'string' || !REF.test(r)) problems.push(`${at}: must_not_flag ${j + 1} must be a ref like "scene:<id>".`); });
    if (c.note !== undefined && typeof c.note !== 'string') problems.push(`${at}: note must be text.`);
    const both = (c.must_flag ?? []).map((f) => f?.ref).filter((r) => (c.must_not_flag ?? []).includes(r));
    if (both.length) problems.push(`${at}: ${both.join(', ')} is both required and forbidden.`);
  });
  if (problems.length) throw new Error(problems.join('\n'));
  return doc.cases;
}

/** The stand-in until R6: it finds nothing, and says so. */
export const standIn = {
  name: 'stand-in (no change check exists until R6; it finds nothing)',
  async check(_case) { return { flags: [] }; },
};

/** Scores one case against a checker's flags (refs). Pure, so it can be tested on its own. */
export function score(c, flags) {
  const raised = new Set(flags.map((f) => (typeof f === 'string' ? f : f.ref)));
  const found = c.must_flag.filter((f) => raised.has(f.ref)).map((f) => f.ref);
  const missed = c.must_flag.filter((f) => !raised.has(f.ref)).map((f) => ({ ref: f.ref, why: f.why }));
  const forbidden = c.must_not_flag.filter((r) => raised.has(r));
  return { id: c.id, found, missed, forbidden, passed: missed.length === 0 && forbidden.length === 0 };
}

export async function runCases(cases, checker = standIn) {
  const results = [];
  for (const c of cases) results.push(score(c, (await checker.check(c)).flags ?? []));
  const required = cases.reduce((n, c) => n + c.must_flag.length, 0);
  const found = results.reduce((n, r) => n + r.found.length, 0);
  const falseFlags = results.reduce((n, r) => n + r.forbidden.length, 0);
  return {
    checker: checker.name,
    cases: cases.length,
    passed: results.filter((r) => r.passed).length,
    recall: required ? found / required : null,
    required, found, falseFlags,
    results,
  };
}

export function report(r) {
  const lines = [`checker: ${r.checker}`, `${r.cases} case${r.cases === 1 ? '' : 's'}`];
  if (!r.cases) { lines.push('Nothing to run: the writer has not supplied any cases yet (impact-tests/known_answers.json).'); return lines.join('\n'); }
  for (const x of r.results) {
    lines.push(`- ${x.id}: ${x.passed ? 'passed' : 'FAILED'} · required found ${x.found.length}/${x.found.length + x.missed.length} · forbidden raised ${x.forbidden.length}`);
    for (const m of x.missed) lines.push(`    missed ${m.ref} (${m.why})`);
    for (const f of x.forbidden) lines.push(`    raised forbidden ${f}`);
  }
  lines.push(`recall ${r.found}/${r.required}${r.recall === null ? '' : ` (${(r.recall * 100).toFixed(1)}%)`} · false flags ${r.falseFlags} · passed ${r.passed}/${r.cases}`);
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--')) ?? fileURLToPath(new URL('./known_answers.json', import.meta.url));
  let cases;
  try { cases = validateCases(JSON.parse(readFileSync(file, 'utf8'))); }
  catch (e) { console.error(`Cases file problem (${file}):\n${e.message}`); process.exit(2); }
  const r = await runCases(cases);
  console.log(args.includes('--json') ? JSON.stringify(r, null, 2) : report(r));
  process.exit(r.cases && r.passed < r.cases ? 1 : 0);
}
