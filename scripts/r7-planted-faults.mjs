// Do R7's proofs notice when a rule is taken out? Each fault is planted in a COPY in a temp folder, never in the repo.
// Every line must say "caught". Run: node scripts/r7-planted-faults.mjs   (repo root; four copies side by side)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const SQL = 'supabase/migrations/20261221_branches.sql', FLAGS = 'supabase/functions/assistant/flags.ts', FN = 'supabase/functions/assistant/impact.ts', KIT = 'branch-kit.js', WEB = 'studio.html';
const VIEW = 'r7_branches.mjs', ADOPT = 'r7_adopt.mjs', SCREENS = 'r7_screens.mjs', CHAT = 'r6_chat.ts';
const faults = [
  // a branch is the main story with its differences, and nothing else
  ['a replaced arc is shown beside its copy', SQL, "     and not exists (select 1 from arcs b where b.project_id = p_project_id and b.branch_id = branch_here(p_project_id, p_branch_id) and b.supersedes_id = a.id)\n", '', VIEW],
  ['a replaced name is shown beside its copy', SQL, "     and not exists (select 1 from graph_nodes b where b.project_id = p_project_id and b.branch_id = branch_here(p_project_id, p_branch_id) and b.supersedes_id = n.id)\n", '', VIEW],
  ['what is not so in a branch is still so', SQL, "((e.branch_id is null and not exists (select 1 from graph_edges b where b.project_id = p_project_id and b.branch_id = (select here.id from here) and b.supersedes_id = e.id))", '((e.branch_id is null)', VIEW],
  ['a copied arc goes by an id of its own', SQL, "select r.* from arcs b cross join lateral jsonb_populate_record(b, jsonb_build_object('id', coalesce(b.supersedes_id, b.id))) r", "select r.* from arcs b cross join lateral jsonb_populate_record(b, jsonb_build_object('id', b.id)) r", VIEW],
  ['a branch writes on the main story\'s own row', SQL, "  if v_main is null or p_branch_id is null then return (v_main ->> 'id')::uuid; end if;", "  if true then return (v_main ->> 'id')::uuid; end if;", VIEW],
  ['another branch\'s changes are listed', SQL, 'where c.project_id = p_project_id and c.branch_id is not distinct from branch_here(p_project_id, p_branch_id)', 'where c.project_id = p_project_id', VIEW],
  ['a shelved branch can be written in', SQL, "if v_status <> 'active' then raise exception 'That branch is %. Reopen it before changing anything in it.', v_status; end if;", '', ADOPT],
  ['another project\'s branch is taken', SQL, 'select * into b from branches x where x.id = p_branch_id and x.project_id = p_project_id;', 'select * into b from branches x where x.id = p_branch_id;', ADOPT],
  ['another project\'s change is branched', SQL, 'where c.id = p_change and c.project_id = p_project_id and c.branch_id is null and c.retired_at is null for update', 'where c.id = p_change and c.branch_id is null and c.retired_at is null for update', SCREENS],
  ['the flags stay behind when a change is branched', SQL, '    update impact_hits set branch_id = v_id where change_id = p_change;\n', '', SCREENS],
  // side by side, and where they collide
  ['one side\'s differences are left out', SQL, 'k as (select ra.kind, ra.id from ra union select rb.kind, rb.id from rb)', 'k as (select ra.kind, ra.id from ra)', SCREENS],
  ['what is alike is listed as different', SQL, 'where y.a is distinct from y.b and not (coalesce', 'where not (coalesce', VIEW],
  ['a later change to the main story is not seen', SQL, 'r.main <> r.base and r.main <> r.here', 'false', ADOPT],
  ['what was added to the main story is not seen', SQL, 'select * from own union all select * from since', 'select * from own', ADOPT],
  // adopt, take back, shelve
  ['the main story\'s old wording is lost', SQL, "        perform row_put(r.p ->> 't', (r.p ->> 'row')::uuid, r.p -> 'main');\n", '', ADOPT],
  ['adopted without being shown what collides', SQL, 'if p_seen is distinct from v_n then', 'if false then', ADOPT],
  ['adopted with the same name twice', SQL, 'if t is not null then raise exception \'Both have', 'if false then raise exception \'Both have', ADOPT],
  ['adopted with no reason', SQL, "if 'adopted' in (p_to, b.status) and v_reason = '' then", 'if false then', ADOPT],
  ['taken back out of order', SQL, 'if v_last.id <> b.id then', 'if false then', ADOPT],
  ['nothing is written to the decisions', SQL, 'if new.status = old.status then return new; end if;', 'if true then return new; end if;', ADOPT],
  ['the changes stay in the branch', SQL, "update changes set branch_id = case when p_to <> 'adopted' then b.id end", 'update changes set branch_id = b.id', ADOPT],
  // when a change is too big
  ['offered before the writer has said a size', KIT, 'if (!limit) return null;', "if (!limit) return 'Offer.';", SCREENS],
  ['offered at the size, not over it', KIT, 't.scenes > limit.scenes', 't.scenes >= limit.scenes', SCREENS],
  ['"nothing collides" is said to cover the prose', KIT, 'not what is only in the prose', 'and the prose', SCREENS],
  // the function and the page
  ['a branch\'s flags are not sent with a question', FLAGS, "if (b.status === 'active') main.push(", "if (false) main.push(", CHAT],
  ['a branch\'s flag does not say it is a branch\'s', FLAGS, 'change: where + c.words', 'change: c.words', CHAT],
  ['a branch list that cannot be read passes for none', FLAGS, 'if (!(e instanceof Stop && e.out.body.needsMigration)) throw e; } // before', '} // before', CHAT],
  ['the check in a branch reads the main story', FN, null, null, SCREENS],
  ['a page asks without saying which branch', WEB, 'ARC.loadArcs(sb, projectId, BR.here)', 'ARC.loadArcs(sb, projectId)', SCREENS],
];
const COPIES = Math.min(4, Math.max(1, os.cpus().length - 2)), only = process.argv[2]?.split('|');
const deno = spawnSync('npx -y deno@2.9.6 eval "console.log(Deno.execPath())"', { shell: true, encoding: 'utf8' }).stdout.trim().split('\n').at(-1);
function copy() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r7-faults-'));
  for (const d of ['supabase', 'scripts']) fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true, filter: (p) => !p.includes('node_modules') });
  for (const d of ['lib', 'screens', 'components', 'store', 'navigation']) fs.cpSync(path.join(root, 'mobile/src', d), path.join(tmp, 'mobile/src', d), { recursive: true });
  fs.cpSync(path.join(root, 'impact-tests'), path.join(tmp, 'impact-tests'), { recursive: true });
  for (const f of ['reading-kit.js', 'arc-kit.js', 'impact-kit.js', KIT, WEB, 'index.html', 'service-worker.js']) fs.copyFileSync(path.join(root, f), path.join(tmp, f));
  fs.symlinkSync(path.join(root, 'supabase/tests/node_modules'), path.join(tmp, 'supabase/tests/node_modules'), 'junction');
  return tmp;
}
const run = (tmp, t) => new Promise((done) => {
  const [cmd, args] = t.endsWith('.ts') ? [deno, ['run', '--sloppy-imports', '--allow-read', '--allow-env', '--allow-net', '--no-lock', '--node-modules-dir=none', t]] : [process.execPath, ['--experimental-transform-types', '--no-warnings', t]];
  const p = spawn(cmd, args, { cwd: path.join(tmp, 'supabase/tests') }); let out = '', err = '', late = false;
  const timer = setTimeout(() => { late = true; p.kill(); }, 400_000);
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  p.on('close', (status) => { clearTimeout(timer); done({ status, out, err, late }); });
});
const copies = Array.from({ length: COPIES }, copy);
const over = async (jobs, work) => { const left = [...jobs]; await Promise.all(copies.map(async (tmp) => { while (left.length) await work(tmp, left.shift()); })); };
let missed = 0, broken = false;
const asked = faults.filter((f) => !only || only.some((o) => f[0].includes(o)));
await over([VIEW, ADOPT, SCREENS, CHAT].filter((t) => asked.some((f) => f[4] === t)), async (tmp, t) => {
  const r = await run(tmp, t); console.log(`unchanged, ${t}: ${r.late ? 'ran out of time' : r.out.trim().split('\n').at(-1)}`);
  if (r.status !== 0) { broken = true; console.log(`${r.out.slice(-600)}\n${r.err.slice(-600)}`); }
});
if (broken) console.log('The unchanged copy does not pass, so nothing can be judged.');
else await over(asked, async (tmp, [name, file, from, to, test]) => {
  const p = path.join(tmp, file), was = fs.readFileSync(p, 'utf8');
  let text = was.replaceAll('\r\n', '\n');
  // The check asks for every row with the branch it was given; this one drops it everywhere it is passed on.
  if (from === null) text = text.replace(/p_branch_id: \w+(\.\w+)?/g, 'p_branch_id: null');
  else if (text.split(from).length !== 2) { console.log(`NOT PLANTED (${text.split(from).length - 1} places): ${name}`); missed++; return; } else text = text.replace(from, () => to);
  if (text === was.replaceAll('\r\n', '\n')) { console.log(`NOT PLANTED: ${name}`); missed++; return; }
  fs.writeFileSync(p, text);
  // "The web's copy is the phone's file" always notices a change to the copy; that is not what is being asked here.
  const r = await run(tmp, test), failed = [...r.out.matchAll(/^ {2}FAIL (.{0,90})/gm)].map((m) => m[1].trim()).filter((l) => !/kit\.js .*exactly what the phone's/.test(l));
  const crashed = r.status > 0 && !r.late && !/passed, \d+ failed/.test(r.out); // running out of time proves nothing
  if (!failed.length && !crashed) missed++;
  console.log(`${failed.length || crashed ? 'caught' : 'MISSED'}: ${name}${failed.length ? ` -- ${failed.length} failed, first: "${failed[0]}"` : crashed ? ` -- the suite stopped (${(r.err.trim().split('\n').find((l) => /^\s*\w*error: /i.test(l)) ?? `exit ${r.status}`).trim().slice(0, 90)})` : ''}`);
  fs.writeFileSync(p, was);
});
for (const tmp of copies) { fs.rmSync(path.join(tmp, 'supabase/tests/node_modules')); /* the link, not what it points at */ fs.rmSync(tmp, { recursive: true, force: true }); }
if (!broken) console.log(missed ? `\n${missed} NOT CAUGHT` : `\nall ${only ? 'asked for' : faults.length} caught`);
process.exit(missed || broken ? 1 : 0);
