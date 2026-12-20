// Do R6's proofs notice when a rule is taken out? Each fault is planted in a COPY in a temp folder, never in the repo.
// Every line must say "caught". Run: node scripts/r6-planted-faults.mjs   (repo root)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const SQL = 'supabase/migrations/20261220c_change_check.sql', CHECK = 'supabase/functions/assistant/change-check.ts', FN = 'supabase/functions/assistant/impact.ts';
const FLAGS = 'supabase/functions/assistant/flags.ts', CHAT = 'supabase/functions/assistant/index.ts', ARCS = 'supabase/functions/assistant/arcs.ts', KIT = 'impact-kit.js', PAGES = 'arc-kit.js';
const faults = [
  // what a model may say
  ['quotes are not checked', CHECK, "quoteProblem(x.on.row.body, x.quote)", 'null', 'r6_check.mjs'],
  ['evidence is not asked for', CHECK, "(!why.length ? 'no evidence' : quotes(why))\n      ?? (!why.some(", "quotes(why)\n      ?? (why.length && !why.some(", 'r6_check.mjs'],
  ['the same scene proves itself', CHECK, "(!why.some((e) => !where.some((x) => x.on === e.on)) ? 'its evidence is only the same scene' : null)", 'null', 'r6_check.mjs'],
  ['evidence may come later in the story', CHECK, "? 'its evidence comes later in the story' : null", '? null : null', 'r6_check.mjs'],
  ['a verdict is let through', CHECK, "return v ? `it judges (\"${v}\")` : null;", 'return null;', 'r6_check.mjs'],
  ['a scene it was not asked about', CHECK, "where.some((x) => !x.on!.ask) ? 'a scene it was not asked about' : null", 'null', 'r6_check.mjs'],
  ['an answer that failed is not asked again', FN, 'const again = built.left_out.length > 0 && !last;', 'const again = false;', 'r6_check.mjs'],
  // what is looked at
  ['an unconfirmed arc raises flags', CHECK, "if (!b.arc_confirmed) { waiting.set(b.arc_id, b.title); continue; }", '', 'r6_check.mjs'],
  ['a scene with no known time is dropped in silence', CHECK, 'const touch = (t: Touched) => { const k', 'const touch = (t: Touched) => { if (t.why === CANNOT_TELL) return; const k', 'r6_check.mjs'],
  ['only the first thousand rows', ARCS, 'if (rows.length >= total) return rows;', 'return rows;', 'r6_check.mjs'],
  ['no go-ahead needed', FN, "if (go.model !== model || !(Number(go.pieces) >= waiting.length)) return bad(", 'if (false) return bad(', 'r6_check.mjs'],
  ['the words of the change go to be searched without terms', FN, 'if (!gate.ok) return { ran: false, why: `nothing is sent to', 'if (false) return { ran: false, why: `nothing is sent to', 'r6_check.mjs'],
  ['the meaning search fails and nobody is told', FN, 'return { ran: false, why: `it failed:', 'return { ran: true, why: `it failed:', 'r6_check.mjs'],
  // what the database holds
  ['a quote that is not there gets in', SQL, "where x ->> 'around' is null)\n", 'where false)\n', 'r6_changes.mjs'],
  ['a flag is closed with no reason', SQL, "if new.status <> 'open' and btrim(new.reason) = '' then raise exception 'Say why, in your own words.'; end if;\n", '', 'r6_changes.mjs'],
  ['"I am doing it anyway" closes it', SQL, "set going_ahead_at = clock_timestamp(), going_ahead_reason", "set status = 'dismissed', reason = btrim(p_reason), going_ahead_at = clock_timestamp(), going_ahead_reason", 'r6_screens.mjs'],
  ['a closed flag stays closed when its words change', SQL, "where words_around(t.body, h.p ->> 'quote') is distinct from (h.p ->> 'around')", "where false and words_around(t.body, h.p ->> 'quote') is distinct from (h.p ->> 'around')", 'r6_changes.mjs'],
  ['closing one is not written to the decisions', SQL, "v_kind := 'flag_dismissed'; v_reason := new.reason;", 'return new;', 'r6_screens.mjs'],
  ['what a flag says can be changed', SQL, "raise exception 'What a flag says is not changed. Close it with a reason, or check again.';", 'null;', 'r6_changes.mjs'],
  ['a second answer takes a flag away', SQL, "do update set run_id = excluded.run_id, updated_at = now();", "do update set run_id = excluded.run_id, status = 'open', updated_at = now();", 'r6_changes.mjs'],
  ['an edited scene counts as indexed', SQL, 'having bool_and(', 'having true or bool_and(', 'r6_changes.mjs'],
  ['another branch\'s changes are listed', SQL, 'where c.project_id = p_project_id and c.branch_id is not distinct from p_branch_id\n   order by c.said_at', 'where c.project_id = p_project_id\n   order by c.said_at', 'r6_changes.mjs'],
  // what is shown
  ['an empty answer says that all is well', KIT, 'That is not the same as nothing being touched.', 'Nothing breaks.', 'r6_screens.mjs'],
  ['a flag that is not drawn is passed over', KIT, 'return drawn === open ? null', 'return true ? null', 'r6_screens.mjs'],
  ['unconfirmed arcs are not counted', KIT, '${arcs.unconfirmed ? `', '${false ? `', 'r6_screens.mjs'],
  ['books not asked for arcs are not named', KIT, '...(never.length ?', '...(false ?', 'r6_screens.mjs'],
  ['carried and unknown times are not counted', KIT, 's.carried + s.unknown ?', 'false ?', 'r6_screens.mjs'],
  ['a short list passes for the whole', PAGES, 'if (rows.length >= total) return { rows, error: null };', 'return { rows, error: null };', 'r5_screens.mjs'],
  // the chat
  ['flags that cannot be read pass for none', FLAGS, 'return null; throw e;', 'return null; return [];', 'r6_chat.ts'],
  ['a flag the writer overrides leaves the chat', FLAGS, "rows.filter((r) => r.stands === 'open')", "rows.filter((r) => r.stands === 'open' && !r.going_ahead_at)", 'r6_chat.ts'],
  ['what does not fit is not said', FLAGS, 'const left = flags.length - lines.length;', 'const left = 0;', 'r6_chat.ts'],
  ['praise goes through', FLAGS, "return verdictWords(said.replace(", "return false ? [] : [].concat([]) ?? verdictWords(said.replace(", 'r6_chat.ts'],
];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-faults-'));
for (const d of ['supabase', 'scripts']) fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true, filter: (p) => !p.includes('node_modules') });
for (const d of ['lib', 'screens', 'components', 'store']) fs.cpSync(path.join(root, 'mobile/src', d), path.join(tmp, 'mobile/src', d), { recursive: true });
fs.cpSync(path.join(root, 'impact-tests'), path.join(tmp, 'impact-tests'), { recursive: true });
for (const f of ['reading-kit.js', PAGES, KIT, 'studio.html', 'index.html', 'service-worker.js']) fs.copyFileSync(path.join(root, f), path.join(tmp, f));
fs.symlinkSync(path.join(root, 'supabase/tests/node_modules'), path.join(tmp, 'supabase/tests/node_modules'), 'junction');
const deno = spawnSync('npx -y deno@2.9.6 eval "console.log(Deno.execPath())"', { shell: true, encoding: 'utf8' }).stdout.trim().split('\n').at(-1);
const run = (t) => spawnSync(...(t.endsWith('.ts') ? [deno, ['run', '--sloppy-imports', '--allow-read', '--allow-env', '--allow-net', '--no-lock', '--node-modules-dir=none', t]] : [process.execPath, ['--experimental-transform-types', '--no-warnings', t]]),
  { cwd: path.join(tmp, 'supabase/tests'), encoding: 'utf8', timeout: 400_000, env: { ...process.env, R6_SIZES: 'small' } });
let missed = 0;
for (const t of ['r6_changes.mjs', 'r6_check.mjs', 'r6_screens.mjs', 'r5_screens.mjs', 'r6_chat.ts']) {
  const r = run(t); console.log(`unchanged, ${t}: ${r.stdout.trim().split('\n').at(-1)}`);
  if (r.status !== 0) { console.log(`The unchanged copy does not pass, so nothing can be judged.\n${r.stdout.slice(-600)}\n${r.stderr.slice(-600)}`); process.exit(2); }
}
for (const [name, file, from, to, test] of faults) {
  const p = path.join(tmp, file), was = fs.readFileSync(p, 'utf8'), text = was.replaceAll('\r\n', '\n');
  if (text.split(from).length !== 2) { console.log(`NOT PLANTED: ${name}`); missed++; continue; }
  fs.writeFileSync(p, text.replace(from, () => to));
  // "The web's copy is the phone's file" always notices a change to the copy; that is not what is being asked here.
  const r = run(test), failed = [...r.stdout.matchAll(/^ {2}FAIL (.{0,90})/gm)].map((m) => m[1].trim()).filter((l) => !/kit\.js .*exactly what the phone's/.test(l));
  const crashed = r.status > 0 && !r.error && !/passed, \d+ failed/.test(r.stdout); // running out of time proves nothing
  if (!failed.length && !crashed) missed++;
  console.log(`${failed.length || crashed ? 'caught' : 'MISSED'}: ${name}${failed.length ? ` -- ${failed.length} failed, first: "${failed[0]}"` : crashed ? ` -- the suite stopped (${(r.stderr.trim().split('\n').find((l) => /rror/.test(l)) ?? `exit ${r.status}`).slice(0, 100)})` : ''}`);
  fs.writeFileSync(p, was);
}
fs.rmSync(path.join(tmp, 'supabase/tests/node_modules')); // the link, not what it points at
fs.rmSync(tmp, { recursive: true, force: true });
console.log(missed ? `\n${missed} NOT CAUGHT` : `\nall ${faults.length} caught`);
process.exit(missed ? 1 : 0);
