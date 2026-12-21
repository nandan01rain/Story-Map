// Impact build R6, step 4: what both apps' Check a change screens share (mobile/src/lib/impactRecord.ts, and impact-kit.js
// generated from it), run against the real migrations in an in-memory Postgres and the function's own code. Synthetic
// names only, and no model: the model's side of the check is r6_check.mjs.
// Run: cd supabase/tests && node --experimental-transform-types --no-warnings r6_screens.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
// The web's copies, which the first check below proves are the phone's files.
import '../../reading-kit.js';
import '../../arc-kit.js';
import '../../impact-kit.js';
import { impactStart } from '../functions/assistant/impact.ts';
import { actAs, fakeSupabase, grantAll, P, PY, tally, U } from './r3_db.mjs';
import { all, changesDb, one, R6, readyDb, storyIn } from './r6_db.mjs';

const K = globalThis.ImpactKit, { ok, done } = tally(), J = JSON.stringify;
const file = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
let same = true; try { execFileSync(process.execPath, ['../../scripts/build-reading-kit.mjs', '--check'], { stdio: 'pipe' }); } catch { same = false; }
ok(same, 'impact-kit.js (the web) is exactly what the phone\'s file builds to');

const bare = await changesDb({ without: R6 }); await grantAll(bare); await actAs(bare, U);
const un = fakeSupabase(bare), d0 = { ...K.emptyDraft(), words: 'x' };
ok([(await K.loadChanges(un, P, null)).error, (await K.findNames(un, P, null, 'x')).error, (await K.saveChange(un, P, null, d0)).error, await K.decideFlag(un, P, P, 'dismiss', 'x')].every((e) => /20261220c_change_check\.sql/.test(e)), 'without the migration every door says what to paste');

const db = await readyDb(), sb = fakeSupabase(db);
const { saga, answers } = await storyIn(db, { seed: 'r6-harness' });
const start = async (changeId) => (await impactStart({ projectId: P, changeId, assistant: false }, { supabase: sb, userId: U, meta: {}, store: { get: async () => null, put: async () => {} }, secret: 'x'.repeat(40) })).body;
const NAME = 'Character-017', when = answers.change.from_story_time;
/** Saved, checked by exact lookups alone, and read back as the screens read it. */
async function checked(draft) {
  const saved = await K.saveChange(sb, P, null, draft); if (saved.error) throw new Error(saved.error);
  await start(saved.id);
  const look = async () => { const change = (await K.loadChanges(sb, P, null)).changes.find((c) => c.id === saved.id); return { change, ...(await K.loadCheck(sb, P, null, change)) }; };
  return { id: saved.id, look, again: async () => { await start(saved.id); return await look(); } };
}

console.log('A. writing one down');
let d = { ...K.emptyDraft(), words: `${NAME} is gone by then.` };
const found = await K.findNames(sb, P, null, d.words), everyone = await K.findNames(sb, P, null, null);
ok(found.names.map((n) => n.label).join() === NAME && everyone.names.length > 10, 'the name in the words is found, and every name is there to choose from');
d = K.withNames(d, found.names);
ok(d.names[0].how === 'changed' && K.withNames(d, found.names).names.length === 1 && K.setHow(d, d.names[0].id, 'gone').names[0].how === 'gone' && K.setHow(d, d.names[0].id, null).names.length === 0, 'it goes in once, as different; only the writer says gone, or takes it out');
ok(K.draftProblem(K.emptyDraft()) && /story time/.test(K.draftProblem({ ...d, from: 'time', time: 'soon' })) && /scene/.test(K.draftProblem({ ...d, from: 'scene' })) && K.draftProblem(d) === null, 'nothing said, no time or no scene is asked for');
ok(/nothing to look for/.test(K.draftNote({ ...K.emptyDraft(), words: 'A feeling.' })) && K.draftNote({ ...K.emptyDraft(), terms: 'old gate' }) === null && J(K.termsOf({ terms: ' a b, c\na b,, ' })) === '["a b","c"]', 'a change that names nobody is let through, and it is said what that costs');
ok((await K.saveChange(sb, PY, null, d)).error && (await K.loadChanges(sb, PY, null)).changes.length === 0, 'a name of another project is refused, and the other project\'s list is empty');

console.log('B. what it touches');
d = { ...K.setHow(d, d.names[0].id, 'gone'), from: 'time', time: String(when) };
const c = await checked(d);
let p = await c.look();
const late = saga.scenes.filter((s) => s.content.includes(NAME) && s.story_time >= when).map((s) => s.id);
ok(!p.error && late.length > 2 && late.every((id) => K.layer(p.flags, 1).some((f) => f.places.some((x) => x.id === id))), `all ${late.length} scenes that name them from then on are under Directly`);
ok(K.layer(p.flags, 1).length + K.layer(p.flags, 2).length === p.flags.length && p.flags[0].open_total === p.flags.length && K.shownProblem(p.flags) === null, `every open flag is drawn (${p.flags.length})`);
ok(/are shown here/.test(K.shownProblem(p.flags.slice(1))) && /are shown here/.test(K.shownProblem(p.flags.map((f, i) => (i ? f : { ...f, layer: 3 })))), 'planted failure: one that is not drawn is said, not passed over');
ok(p.flags.every((f) => f.places.length && f.evidence.length && f.question && f.places.every((x) => x.there)), 'each has its line, the earlier line it rests on, and a question');
ok(/^Touches 1 arc and \d+ scenes\. There may be more: /.test(K.touchLine(p.flags, p.check)), 'the arcs and scenes are counted, and it says there may be more', K.touchLine(p.flags, p.check));
const line = K.changeLine(p.change);
ok(line.includes(`From story time ${when}`) && line.includes(`${p.flags.length} flags open`) && K.aboutWords(p.change) === `${NAME} no longer there`, 'the list says the same', line);

console.log('C. closing one, and not');
const [f1, f2, f3] = p.flags, say = (f, to, why = '') => K.decideFlag(sb, P, f.id, to, why), of = (f) => p.flags.find((x) => x.id === f.id);
ok(/reason|why/i.test(await say(f1, 'dismiss', '  ')) && /reason|why|what/i.test(await say(f1, 'resolve')) && K.VERBS.map(([v]) => v).join() === 'dismiss,resolve,go_ahead', 'no reason, no closing');
await say(f1, 'dismiss', 'Placeholder reason one.'); await say(f2, 'go_ahead', 'Placeholder reason two.'); await say(f3, 'resolve', 'Placeholder reason three.');
p = await c.look();
ok(K.closed(p.flags).length === 2 && of(f2).stands === 'open' && p.flags.find((f) => f.stands === 'open').open_total === p.flags.length - 2 && K.shownProblem(p.flags) === null, 'fine and dealt with are closed; doing it anyway is not');
ok(/^Fine, .*: Placeholder reason one\.$/.test(K.closedLine(of(f1))) && /^Dealt with, .*three\.$/.test(K.closedLine(of(f3))) && K.flagNotes(of(f2)).includes('You are going ahead with it, and it stays open. Your reason: Placeholder reason two.'), 'each says what was decided, when, and the reason');
ok(/, leaving out 2 flags you closed\./.test(K.touchLine(p.flags, p.check)), 'the count says that it leaves them out');
const log = await all(db, `select kind, reason, source_kind, detail from decisions where project_id = $1 and source_kind = 'flag' order by created_at`, [P]);
ok(log.map((x) => x.reason).sort().join('|') === 'Placeholder reason one.|Placeholder reason three.|Placeholder reason two.' && log.every((x) => x.detail.change_id === c.id && x.detail.change), 'all three are in the decision record, with the change each is about');
ok((await say(f1, 'reopen')) === null && (p = await c.look()) && of(f1).stands === 'open', 'and one can be opened again');

console.log('D. an empty answer never says that all is well');
for (const f of p.flags.filter((f) => f.stands === 'open')) await say(f, 'dismiss', 'Placeholder reason.');
p = await c.look();
const none = await checked({ ...K.emptyDraft(), words: 'A feeling nobody is named in.' }).then((x) => x.look());
const closedAll = K.emptyLine(p.flags, p.check), never = K.emptyLine(none.flags, none.check);
ok(/^No flag is open now\. /.test(closedAll) && /did not run/.test(closedAll) && /not the same as nothing being touched\.$/.test(closedAll), 'all closed: no flag is open, which nets did not run, and that it proves nothing', closedAll);
ok(/^Nothing found by the nets that ran\. The exact lookups had no name and no words to look for\. The search by meaning did not run/.test(never) && /not the same as nothing being touched\.$/.test(never), 'nothing found: the same', never);
const WELL = /nothing (?:breaks|is wrong|to worry)|no (?:problems?|issues?|conflicts?|contradictions?)\b|all (?:clear|good|is well)|\bsafe to\b|looks? (?:good|fine)|holds up|you are (?:fine|safe)/i;
const full = { ...none.check, nets: { exact: { ran: true, names: 1, terms: 0 }, meaning: { ran: true, places: 0, cutoff: 0.35, top_k: 20 }, reasoning: { pieces: 0 } }, work: [] };
const spoken = [closedAll, never, K.emptyLine([], full), ...K.coverageLines(full), ...K.coverageLines(p.check), K.changeLine(none.change), K.IMPACT_WORDS.none, K.IMPACT_WORDS.end({ failed: 0 })];
ok(spoken.every((s) => !WELL.test(s)) && /not the same as nothing being touched/.test(K.emptyLine([], full)), 'even with every net run, none of it says that nothing breaks');
ok(WELL.test('Nothing breaks.') && WELL.test('No problems found'), 'planted failure: that test does catch the sentence it looks for');
const web = file('studio.html'), part = web.slice(web.indexOf('/* ====================================================================== check a change'), web.indexOf('/* ====================================================================== routing'));
const phone = ['screens/ChangesScreen.tsx', 'screens/ChangeScreen.tsx', 'store/impactStore.ts', 'screens/AssistantScreen.tsx'].map((f) => file('mobile/src/' + f)).join('\n');
// What the writer can read on the two screens, without the comments that explain the rule.
const bareText = (s) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
ok(part.length > 5000 && !WELL.test(bareText(part)) && !WELL.test(bareText(phone.slice(0, phone.indexOf('export default function AssistantScreen')))) && !WELL.test(bareText(file('mobile/src/lib/impactRecord.ts'))), 'nor do the words written into either app');

console.log('E. what it could and could not see');
const cov = (over = {}, net = {}) => { const base = J(full), x = JSON.parse(base); Object.assign(x.nets.meaning, net.meaning ?? {}); Object.assign(x.coverage.scenes, { total: 20, kept: 20, indexed: 20, marked: 20, carried: 0, unknown: 0, cannot_tell: 0 }, over.scenes); Object.assign(x.coverage.arcs, { confirmed: 5, unconfirmed: 0 }, over.arcs); x.coverage.parts = over.parts ?? []; Object.assign(x.coverage.found, { later_not_asked: 0, arcs_unconfirmed: 0 }, over.found); x.work = over.work ?? []; return x; };
const has = (x, re) => K.coverageLines(x).some((l) => re.test(l));
ok(has(cov({ arcs: { unconfirmed: 3 }, found: { arcs_unconfirmed: 2 } }), /^5 arcs you have kept could be checked\. 3 arcs proposed and not kept were left out; 2 of them touch this change\.$/), 'arcs proposed and not kept are counted, and how many of them touch the change');
const pt = (part, scenes, asked) => ({ part, scenes, asked, kept: scenes, marked: scenes, carried: 0, unknown: 0 });
ok(has(cov({ parts: [pt('B1', 12, 12), pt('B2', 9, 0), pt('B3', 8, 5)] }), /^No model has been asked for arcs in Book 2 \(9 scenes\)/) && has(cov({ parts: [pt('B3', 8, 5)] }), /^Not yet asked for arcs: Book 3 \(3 of 8 scenes\)\.$/), 'arcs not asked for yet, book by book');
ok(has(cov({ scenes: { marked: 8, carried: 7, unknown: 5, cannot_tell: 4 } }), /^Story time: 8 you gave, 7 taken from the scene before, 5 unknown\. For 4 scenes it cannot be told whether they come before the change or after\.$/), 'story time given, carried and unknown are counted');
ok(has(cov({ scenes: { kept: 6 } }), /something from 6 of 20 scenes\. In the other 14, only words can be found/) && has(cov({ scenes: { indexed: 15 } }, { meaning: { places: 2 } }), /5 of 20 scenes are not indexed/), 'scenes with nothing kept, and scenes not indexed');
const flags = [{ stands: 'open', layer: 1, places: [], arc_id: null, open_total: 1 }];
ok(!/may be more/.test(K.touchLine(flags, cov())) && [{ arcs: { unconfirmed: 1 } }, { scenes: { kept: 19 } }, { scenes: { cannot_tell: 1 } }, { parts: [pt('B2', 9, 0)] }, { work: [{ state: 'waiting' }] }, { work: [{ state: 'failed' }] }].every((o) => /may be more/.test(K.touchLine(flags, cov(o)))), 'any one of those makes the count at the top say there may be more');
const bad = cov({ work: [{ about: 'arc', label: '“X”', state: 'failed', why: 'It could not be held to the text.', ask: [], cannot_tell: [{ type: 'treatment', id: 'a', title: 'S', why: 'it is not said when' }] }] });
ok(K.failures(bad).join() === 'About “X”: It could not be held to the text.' && K.lookYourself(bad)[0].why === 'It is not said when' && has(bad, /answer failed for 1 thing/), 'an answer that failed is said to have failed, and what it could not tell is listed');
// On the story itself: an arc taken back to unkept shows up in the next check.
await db.query('update arc_beats set confirmed = false where arc_id in (select id from arcs where project_id = $1 order by id limit 1)', [P]);
await db.query('update arcs set confirmed = false where id in (select id from arcs where project_id = $1 order by id limit 1)', [P]);
p = await c.again();
const unconfirmed = Number((await one(db, 'select count(*) as n from arcs where project_id = $1 and not confirmed and retired_at is null and merged_into is null', [P])).n);
ok(unconfirmed > 0 && p.check.coverage.arcs.unconfirmed === unconfirmed && K.coverageLines(p.check).some((l) => l.includes(`${unconfirmed} arc`) && /proposed and not kept/.test(l)), 'with a real arc not kept, the report counts it');
ok(p.check.coverage.parts.length === 2 && K.coverageLines(p.check).some((l) => /asked for arcs/i.test(l)) === p.check.coverage.parts.some((x) => x.asked < x.scenes), 'and it has a line for each book that still waits');

console.log('F. the list, and set aside');
ok(/not checked yet/.test(K.changeLine({ ...p.change, checked_at: null })) && /a model has not been asked about everything/.test(K.changeLine({ ...p.change, run_status: 'open' })), 'a change not checked, or not finished, says so');
const list = [{ open_flags: 2 }, { open_flags: 1 }, { open_flags: 4, retired_at: 'x' }, { open_flags: 0 }];
ok(K.openLine(list) === '3 flags open, on 2 changes. Nothing said here closes one.' && K.openLine([{ open_flags: 0 }]) === null, 'the chat\'s line counts what is open, and is not there when nothing is');
ok((await K.setAside(sb, P, c.id, true)) === null && (await c.look()).change.retired_at && (await K.setAside(sb, P, c.id, false)) === null && !(await c.look()).change.retired_at, 'set aside and brought back, never deleted');

console.log('G. both apps');
const USED = ['emptyDraft', 'findNames', 'withNames', 'setHow', 'HOWS', 'FROMS', 'draftProblem', 'draftNote', 'saveChange', 'loadChanges', 'loadCheck', 'decideFlag', 'setAside', 'fromWords', 'aboutWords', 'changeLine', 'openLine', 'kindOf', 'LAYERS', 'layer', 'closed', 'shownProblem', 'touchLine', 'flagNotes', 'placeLine', 'VERBS', 'closedLine', 'emptyLine', 'coverageLines', 'lookYourself', 'failures', 'GUESS', 'ASKS', 'IMPACT_WORDS'];
const missing = USED.filter((n) => !(part.includes(`IMP.${n}`) || web.includes(`ImpactKit.${n}`)) || !new RegExp(`\\b${n}\\b`).test(phone));
ok(missing.length === 0, `both apps use the same ${USED.length} rules and words`, missing.join());
ok(/id="as-flags"/.test(web) && /flagsOpen/.test(phone) && /data-tab="changes">/.test(web) && /'changes'/.test(file('index.html')) && /'impact-kit\.js'/.test(file('service-worker.js')), 'the open flags are beside the chat in both, and the page is in the menus and the offline shell');
ok(!/data-tab="changes"\]/.test(web.slice(web.indexOf('function syncAssistantTabs'), web.indexOf('async function setAssistantOn'))) && /assistant: chOn\(\)/.test(part) && /impactStart\(projectId, branch, \w+(\.id)?, enabled\)/.test(phone), 'with the assistant off the page is still there, and asks for exact lookups only');
done();
