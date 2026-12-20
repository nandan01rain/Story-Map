// Do R5's proofs notice when a rule is taken out? Each fault is planted in a COPY in a temp folder, never in the repo.
// Every line must say "caught". Run: node scripts/r5-planted-faults.mjs   (repo root)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const SQL = 'supabase/migrations/20261220b_arcs.sql', PASS = 'supabase/functions/assistant/arc-pass.ts', FN = 'supabase/functions/assistant/arcs.ts';
const KIT = 'arc-kit.js';
const faults = [
  ['quotes are not checked', PASS, 'quoteProblem(card.text, b.quote)', 'null', 'r5_pass.mjs'],
  ['a scene it was not given is let through', PASS, "!card ? 'a scene it was not given' : quoteProblem(card.text, b.quote)", "quoteProblem((card ?? cards[0]).text, b.quote)", 'r5_pass.mjs'],
  ['the quote is stored as the model typed it', PASS, 'const quote = findWords(card.text, b.quote)!.quote;', 'const quote = b.quote;', 'r5_pass.mjs'],
  ['an arc label nobody gave it', PASS, "!known && label ? 'an arc it was not told of' : ", '', 'r5_pass.mjs'],
  ['no go-ahead needed', FN, '  if (problem) return bad(problem, { needsGoAhead: true });', '', 'r5_pass.mjs'],
  ['a go-ahead for one book serves them all', FN, ' || go.part !== part', '', 'r5_pass.mjs'],
  ['a go-ahead covers more scenes than it said', FN, 'if (scenes > go.scenes)', 'if (false)', 'r5_pass.mjs'],
  ['only the scenes are gated, not the names and lines sent with them', FN, 'ctx.userId, carried, true)', 'ctx.userId, cards.map((c) => c.text), true)', 'r5_pass.mjs'],
  ['only the first thousand scenes', FN, 'if (rows.length >= total) return rows;', 'return rows;', 'r5_pass.mjs'],
  ['the model is not told what was set aside', PASS, "gone.length ? `Set aside by the author:", "false ? `Set aside by the author:", 'r5_pass.mjs'],
  ['failures are retried for ever', FN, '&& x.tries < MAX_TRIES', '', 'r5_pass.mjs'],
  ['a proposal confirms itself', SQL, "x ->> 'title', (x ->> 'owner_id')::uuid, 'proposed', v_model, false)", "x ->> 'title', (x ->> 'owner_id')::uuid, 'proposed', v_model, true)", 'r5_screens.mjs'],
  ['a check is given unconfirmed arcs', SQL, 'where x.retired_at is null and (p_include_unconfirmed or x.confirmed)),\n  b as', 'where x.retired_at is null),\n  b as', 'r5_arcs.mjs'],
  ['a check is given unconfirmed lines', SQL, 'where x.retired_at is null and (p_include_unconfirmed or x.confirmed)),\n  w as', 'where x.retired_at is null),\n  w as', 'r5_arcs.mjs'],
  ['a check is given what was set aside', SQL, 'where x.retired_at is null and (p_include_unconfirmed or x.confirmed)),\n  b as', 'where (p_include_unconfirmed or x.confirmed)),\n  b as', 'r5_arcs.mjs'],
  ['a refused arc comes back', SQL, 'if v_arc.retired_at is not null then v_refused := v_refused + 1; continue; end if;', '', 'r5_pass.mjs'],
  ['an arc with nothing to show for it', SQL, "strpos(t.body, y ->> 'quote') > 0) then continue; end if;", 'false) then null; end if;', 'r5_arcs.mjs'],
  ['a line the writer adds is not held to its scene', SQL, " or strpos(v_body, w ->> 'quote') = 0 then", ' then', 'r5_screens.mjs'],
  ['an unkept arc can be joined', SQL, "a.retired_at is null and a.confirmed and a.id in ((w", 'a.retired_at is null and a.id in ((w', 'r5_screens.mjs'],
  ['a new purpose replaces the old without asking', SQL, "if v_now is not null and p_keep is null then return jsonb_build_object('ask', v_now); end if;", '', 'r5_screens.mjs'],
  ['"not now" is not remembered', KIT, '!notes.some((n) =>', "!notes.filter((n) => n.status !== 'not_answered').some((n) =>", 'r5_screens.mjs'],
  ['a short list passes for the whole', KIT, 'if (rows.length >= total) return { rows, error: null };', 'return { rows, error: null };', 'r5_screens.mjs'],
  ['carried and unknown times are not told apart', KIT, "b.time_basis === 'carried' ? `story time ${t}, taken from the scene before`", "b.time_basis === 'carried' ? `story time ${t}`", 'r5_screens.mjs'],
];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r5-faults-'));
for (const d of ['supabase', 'scripts']) fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true, filter: (p) => !p.includes('node_modules') });
for (const d of ['lib', 'screens', 'components', 'store']) fs.cpSync(path.join(root, 'mobile/src', d), path.join(tmp, 'mobile/src', d), { recursive: true });
for (const f of ['reading-kit.js', KIT, 'studio.html']) fs.copyFileSync(path.join(root, f), path.join(tmp, f));
fs.symlinkSync(path.join(root, 'supabase/tests/node_modules'), path.join(tmp, 'supabase/tests/node_modules'), 'junction');
const run = (t) => spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', t], { cwd: path.join(tmp, 'supabase/tests'), encoding: 'utf8', timeout: 240_000, env: { ...process.env, R5_SIZES: 'small' } });
let missed = 0;
for (const t of ['r5_arcs.mjs', 'r5_pass.mjs', 'r5_screens.mjs']) {
  const r = run(t); console.log(`unchanged, ${t}: ${r.stdout.trim().split('\n').at(-1)}`);
  if (r.status !== 0) { console.log(`The unchanged copy does not pass, so nothing can be judged.\n${r.stdout.slice(-600)}\n${r.stderr.slice(-600)}`); process.exit(2); }
}
for (const [name, file, from, to, test] of faults) {
  const p = path.join(tmp, file), was = fs.readFileSync(p, 'utf8'), text = was.replaceAll('\r\n', '\n');
  if (text.split(from).length !== 2) { console.log(`NOT PLANTED: ${name}`); missed++; continue; }
  fs.writeFileSync(p, text.replace(from, () => to));
  // "The web's copy is the phone's file" always notices a change to the copy; that is not what is being asked here.
  const r = run(test), failed = [...r.stdout.matchAll(/^ {2}FAIL (.{0,90})/gm)].map((m) => m[1].trim()).filter((l) => !l.startsWith('arc-kit.js and reading-kit.js'));
  const crashed = r.status > 0 && !r.error && !/passed, \d+ failed/.test(r.stdout); // running out of time proves nothing
  if (!failed.length && !crashed) missed++;
  console.log(`${failed.length || crashed ? 'caught' : 'MISSED'}: ${name}${failed.length ? ` -- ${failed.length} failed, first: "${failed[0]}"` : crashed ? ` -- the suite stopped (${(r.stderr.trim().split('\n').find((l) => /rror/.test(l)) ?? `exit ${r.status}`).slice(0, 100)})` : ''}`);
  fs.writeFileSync(p, was);
}
fs.rmSync(path.join(tmp, 'supabase/tests/node_modules')); // the link, not what it points at
fs.rmSync(tmp, { recursive: true, force: true });
console.log(missed ? `\n${missed} NOT CAUGHT` : `\nall ${faults.length} caught`);
process.exit(missed ? 1 : 0);
