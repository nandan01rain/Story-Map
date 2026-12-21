// Impact build R7: what both apps' branch screens share (mobile/src/lib/branchRecord.ts, and branch-kit.js generated from
// it), run against the real migrations in an in-memory Postgres and the function's own code. Synthetic names only, no model.
// Run: cd supabase/tests && node --experimental-transform-types --no-warnings r7_screens.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
// The web's copies, which the first check below proves are the phone's files.
import '../../reading-kit.js';
import '../../arc-kit.js';
import '../../impact-kit.js';
import '../../branch-kit.js';
import { openFlags } from '../functions/assistant/flags.ts';
import { impactStart } from '../functions/assistant/impact.ts';
import { actAs, fakeSupabase, grantAll, P, PY, sqlFile, tally, U } from './r3_db.mjs';
import { all, one, readyDb, storyIn } from './r6_db.mjs';

const B = globalThis.BranchKit, A = globalThis.ArcKit, K = globalThis.ImpactKit, { ok, done } = tally(), J = JSON.stringify;
const file = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
let same = true; try { execFileSync(process.execPath, ['../../scripts/build-reading-kit.mjs', '--check'], { stdio: 'pipe' }); } catch { same = false; }
ok(same, 'branch-kit.js (the web) is exactly what the phone\'s file builds to');

const db = await readyDb(), sb = fakeSupabase(db);
const { answers, named, arcIds, saga } = await storyIn(db, { seed: 'r6-harness', words: 7_000 });
const bare = await Promise.all([B.loadBranches(sb, P), B.startBranch(sb, P, 'x', '', null), B.moveBranch(sb, P, P, 'shelved', '', null), B.loadCompare(sb, P, null, P), B.loadClashes(sb, P, P), B.saveLimit(sb, P, { arcs: 1, scenes: 1 })]);
ok(bare.map((r) => (typeof r === 'string' ? r : r?.error)).every((e) => /20261221_branches\.sql/.test(e)), 'without the migration every door says what to paste', J(bare));
const before = await openFlags(sb, P);
ok(Array.isArray(before) && !before.length, 'and the chat still reads the main story\'s flags');
await db.exec('reset role');
if (!process.env.R7) await db.exec(sqlFile('20261221_branches.sql'));
await grantAll(db); await actAs(db, U);

console.log('A. how big is too big');
let l = await B.loadBranches(sb, P);
ok(!l.error && !l.branches.length && l.limit === null, 'none to begin with, and no size set');
ok(B.overLimit(null, { arcs: 999, scenes: 999 }) === null && /never offered by itself/.test(B.limitWords(null)), 'until the writer sets a size there is never an offer, whatever a change touches');
ok(B.overLimit({ arcs: 3, scenes: null }, { arcs: 3, scenes: 500 }) === null && /4 arcs, and you said more than 3/.test(B.overLimit({ arcs: 3, scenes: null }, { arcs: 4, scenes: 0 })) && /12 scenes/.test(B.overLimit({ arcs: 3, scenes: 11 }, { arcs: 1, scenes: 12 })), 'at the size: no; over either one: yes, and it says which');
ok(B.limitFrom(' 3 ', '').limit.arcs === 3 && B.limitFrom('', '').limit === null && !B.limitFrom('', '').problem && B.limitFrom('three', '').problem && B.limitFrom('-1', '').problem && B.limitFrom('0', '').limit.arcs === 0, 'a whole number, or nothing');
ok((await B.saveLimit(sb, P, { arcs: 0, scenes: 2 })) === null && (await B.saveLimit(sb, P, { arcs: 1, scenes: 2 })) === null && J((await B.loadBranches(sb, P)).limit) === J({ arcs: 1, scenes: 2 }), 'it is kept with the project');
ok((await B.saveLimit(sb, P, null)) === null && (await B.loadBranches(sb, P)).limit === null, 'and can be taken off');

console.log('B. branching a change');
const start = async (branchId, changeId) => await impactStart({ projectId: P, branchId, changeId, assistant: false }, { supabase: sb, userId: U, meta: {}, store: { get: async () => null, put: async () => {} }, secret: 'x'.repeat(40) });
const NAME = answers.change.entity, X = named(NAME);
const d = { ...K.setHow(K.withNames({ ...K.emptyDraft(), words: `${NAME} is gone by then.` }, [{ id: X, label: NAME, kind: 'character' }]), X, 'gone'), from: 'time', time: String(answers.change.from_story_time) };
const c = (await K.saveChange(sb, P, null, d)).id; await start(null, c);
const look = async (branch) => { const change = (await K.loadChanges(sb, P, branch)).changes.find((x) => x.id === c); return change ? { change, ...(await K.loadCheck(sb, P, branch, change)) } : null; };
const inMain = await look(null), t = K.touched(inMain.flags);
ok(t.arcs >= 1 && t.scenes > 2 && K.touchLine(inMain.flags, inMain.check).startsWith(`Touches ${t.arcs} arc`) && B.overLimit({ arcs: null, scenes: t.scenes - 1 }, t) && !B.overLimit({ arcs: null, scenes: t.scenes }, t), `the size is what the page says it touches (${t.arcs} arc, ${t.scenes} scenes)`);
const f = inMain.flags[0]; await K.decideFlag(sb, P, f.id, 'dismiss', 'Placeholder reason.');
const made = await B.startBranch(sb, P, ' Without them ', '', c), b1 = made.id;
ok(b1 && (await look(null)) === null && (await K.whereIs(sb, P, c)).branch === b1, 'the change is in the branch now, and a link to it finds it there');
const again = await start(b1, c), there = await look(b1);
ok(again.status === 200 && there.flags.length === inMain.flags.length && there.flags.find((x) => x.id === f.id)?.stands === 'dismissed', 'checked again there: the same flags, and what was closed stays closed');
l = await B.loadBranches(sb, P);
const of = (id) => l.branches.find((x) => x.id === id);
ok(of(b1).name === 'Without them' && of(b1).change_words === d.words && /the same as the main story · 1 change · \d+ flags? open/.test(B.branchLine(of(b1))) && B.whereWords(l.branches, b1) === 'In the branch “Without them”' && B.whereWords(l.branches, null) === 'In the main story', 'the list says what it tries', B.branchLine(of(b1)));
ok(B.branchFlagLine(l.branches) === `${there.flags.length - 1} flags open in the branch “Without them”.` && B.branchFlagLine([]) === null, 'its open flags are still beside the chat');
const chat = await openFlags(sb, P);
ok(chat.length === there.flags.length - 1 && chat.every((x) => x.change.startsWith('In the branch "Without them", which is not the main story: ')), 'and still go with every question, saying which branch');

console.log('C. working in it');
const [A1, A2] = answers.arcs.map((a) => arcIds[a.id]), mainArcs = J((await A.loadArcs(sb, P, null)).arcs);
await A.saveArcs(sb, P, b1, [{ table: 'arc', id: A1, decision: 'confirm', edit: { title: 'Another title' } }, { table: 'arc', id: A2, decision: 'retire' }, A.newArc('theme', 'Only here', null)]);
const here = (await A.loadArcs(sb, P, b1)).arcs;
ok(here.find((a) => a.id === A1).title === 'Another title' && here.find((a) => a.id === A2).retired_at && here.some((a) => a.title === 'Only here') && J((await A.loadArcs(sb, P, null)).arcs) === mainArcs, 'arcs differ in the branch, and the main story\'s are as they were');
await A.saveIntent(sb, P, b1, 'arc', A1, 'Placeholder purpose.');
ok((await A.loadIntent(sb, P, b1, 'arc', A1)).notes.length === 1 && !(await A.loadIntent(sb, P, null, 'arc', A1)).notes.length, 'so do words on what it is for');
const scene = { type: 'treatment', id: answers.change.affected.layer1_scenes[0] };
let h = await B.loadBranchScene(sb, P, b1, scene);
const who = B.inScene(h.rows);
ok(!h.error && h.rows.length && h.rows.every((x) => x.here) && who.some((p) => p.label === NAME && p.here) && h.rows.every((x) => B.happensWords(x).includes(x.from_label)), 'what happens in a scene is listed, and who is there');
ok((await B.setHappens(sb, P, b1, B.allOfThem(X, scene, false))) === null, 'none of it for one of them');
h = await B.loadBranchScene(sb, P, b1, scene);
ok(h.rows.filter((x) => x.from_id === X || x.to_id === X).every((x) => !x.here) && B.inScene(h.rows).find((p) => p.id === X).here === false && h.rows.some((x) => x.here), 'and only that');
const one1 = h.rows.find((x) => !x.here);
await B.setHappens(sb, P, b1, B.oneThing(one1.id, true));
ok((await B.loadBranchScene(sb, P, b1, scene)).rows.find((x) => x.id === one1.id).here, 'one thing put back as in the main story');
await B.setHappens(sb, P, b1, B.oneThing(one1.id, false));

console.log('D. side by side');
const cmp = await B.loadCompare(sb, P, null, b1), row = (k, id) => cmp.rows.find((r) => r.kind === k && (!id || r.id === id));
const sides = (r) => B.twoSides(r.kind, r.a, r.b, r);
const title = B.twoSides('arcs', row('arcs', A1).a, row('arcs', A1).b, {});
ok(title.a.includes(answers.arcs[0].title) && title.b.includes('Another title') && !title.note, 'a renamed arc: both titles', J(title));
ok(/set aside/.test(sides(row('arcs', A2)).b) && cmp.rows.some((r) => sides(r).a === 'Not there.' && /Only here/.test(sides(r).b)), 'one set aside, and one only the branch has');
ok(cmp.rows.some((r) => r.kind === 'graph_edges' && sides(r).b === 'Not so.' && sides(r).a.includes(NAME)) && cmp.rows.some((r) => r.kind === 'intent_notes' && /Placeholder purpose/.test(sides(r).b)), 'what does not happen, and what it is for');
ok(cmp.rows.every((r) => { const x = sides(r); return x.a !== x.b || x.note; }) && cmp.rows.every((r) => B.headOf(r)), 'planted failure looked for: no difference is drawn as two sides that read the same');
ok(cmp.rows.every((r) => B.bothSays(r).length >= 2 && B.bothSays(r)[0][1] !== '') && B.bothSays(row('arcs', A1))[1][1] === title.b, 'the branch\'s own page says both sides too');
ok(/What differs: which books it runs through\./.test(B.twoSides('arcs', { title: 'x', kind: 'theme', status: 'active', books: [1] }, { title: 'x', kind: 'theme', status: 'active', books: [2] }).note), 'where the words come out the same, it says what differs');
ok(new RegExp(`^${cmp.rows.length} differences: 3 arcs, 1 note on what it is for, `).test(B.compareLine(cmp.rows, false)) && B.compareLine([], false) !== B.compareLine([], true), 'counted by kind', B.compareLine(cmp.rows, false));
const onlyArc = (await B.loadCompare(sb, P, null, b1, { arc: A1 })).rows, onlyWho = (await B.loadCompare(sb, P, null, b1, { person: X })).rows, about = await B.loadAbout(sb, P, null, b1);
ok(onlyArc.length === 2 && onlyArc.every((r) => r.arcs.includes(A1)) && onlyWho.length && onlyWho.length < cmp.rows.length && about.arcs.some((a) => a.title === 'Only here') && about.names.some((n) => n.id === X), 'about one arc, or one person; what can be asked about is what either side has');
const fl = await B.loadSideFlags(sb, P, b1), mainFl = await B.loadSideFlags(sb, P, null);
ok(fl.list.length === 1 && fl.list[0].flags.length === there.flags.length && !mainFl.list.length && fl.list[0].flags.some((x) => /Fine: Placeholder reason\./.test(B.flagLine(x))), 'what each side was flagged for, with what was closed and why');
const arcFlags = B.flagsAbout(fl.list, { arc: A1 }, about.arcs), theirs = B.flagsAbout(fl.list, { person: { id: X, label: NAME } }, about.arcs);
ok(B.flagsAbout(fl.list, { arc: P }, about.arcs).length === 0 && theirs[0]?.flags.length > 0 && (arcFlags[0]?.flags ?? []).every((x) => x.arc_id === A1), 'narrowed the same way');
const b2 = (await B.startBranch(sb, P, 'Second', 'Another go', null)).id;
const two = (await B.loadCompare(sb, P, b1, b2)).rows, back = (await B.loadCompare(sb, P, b2, b1)).rows;
ok(two.length === cmp.rows.length && J(two.map((r) => [r.id, r.a, r.b])) === J(back.map((r) => [r.id, r.b, r.a])), 'two branches beside each other, and the other way round');

console.log('E. where it collides, and making it the main story');
ok(B.clashCount(0) === B.NO_CLASH && /not what is only in the prose/.test(B.NO_CLASH), 'no collision is about what was looked at, never "nothing breaks"');
await A.saveArcs(sb, P, null, [{ table: 'arc', id: A1, decision: 'confirm', edit: { title: 'A main title' } }, A.newArc('theme', 'Only here', null)]);
let cl = (await B.loadClashes(sb, P, b1)).rows;
const renamed = B.clashesOf(cl, 'main_changed').find((x) => x.id === A1);
ok(renamed && B.clashSides(renamed).map(([k]) => k).join() === 'It was,The main story now,This branch' && B.clashSides(renamed)[1][1].includes('A main title') && B.clashesOf(cl, 'same_name').length === 1 && B.stopsAdopting(cl), 'changed in both: all three wordings; the same name twice is in the way');
ok(cl.every((x) => B.WHYS.some(([w]) => w === x.why)) && B.WHYS.reduce((n, [w]) => n + B.clashesOf(cl, w).length, 0) === cl.length, 'every collision is drawn under a heading');
const go = (why, seen) => B.moveBranch(sb, P, b1, 'adopted', why, seen);
ok(/Say why/.test(await go(' ', cl.length)) && /collide/.test(await go('w', cl.length + 1)) && /Both have something called/.test(await go('w', cl.length)), 'no reason, another number, or the same name twice: not done');
const twin = (await A.loadArcs(sb, P, null)).arcs.find((a) => a.title === 'Only here');
await A.saveArcs(sb, P, null, [{ table: 'arc', id: twin.id, decision: 'confirm', edit: { title: 'Main one' } }]);
cl = (await B.loadClashes(sb, P, b1)).rows;
ok((await go('Placeholder reason.', cl.length)) === null, 'the name put right, it is made the main story');
l = await B.loadBranches(sb, P);
const now = (await A.loadArcs(sb, P, null)).arcs;
ok(now.find((a) => a.id === A1).title === 'Another title' && now.some((a) => a.title === 'Only here') && now.some((a) => a.title === 'Main one') && /^adopted /.test(B.branchLine(of(b1))) && B.movesFor(of(b1)).map((m) => m.label).join() === 'Take it back' && B.sidesOf(l.branches).length === 2, 'and reads so; it is no longer a side to compare');
ok(!(await openFlags(sb, P)).some((x) => /In the branch/.test(x.change)) && (await look(null)).flags.length === there.flags.length, 'its change and flags are the main story\'s');
ok((await B.moveBranch(sb, P, b1, 'active', 'Second thoughts.', null)) === null && (await A.loadArcs(sb, P, null)).arcs.find((a) => a.id === A1).title === 'A main title' && (await A.loadArcs(sb, P, b1)).arcs.find((a) => a.id === A1).title === 'Another title', 'taken back: both as they were');
ok((await B.moveBranch(sb, P, b1, 'shelved', '', null)) === null && !(await openFlags(sb, P)).length && /shelved/i.test((await A.saveArcs(sb, P, b1, [A.newArc('theme', 'x', null)])).error ?? ''), 'shelved: out of the way, and closed to changes until it is opened again');
l = await B.loadBranches(sb, P);
ok(B.movesFor(of(b1)).map((m) => m.to).join() === 'active' && B.movesFor(of(b2)).map((m) => m.to).join() === 'adopted,shelved' && B.GROUPS.map(([k]) => k).sort().join() === 'active,adopted,shelved', 'what can be done with each');
await B.moveBranch(sb, P, b1, 'active', '', null);
ok((await A.loadArcs(sb, P, b1)).arcs.find((a) => a.id === A1).title === 'Another title' && (await B.letGo(sb, P, b1, { kind: 'arcs', id: A1 })) === null && (await A.loadArcs(sb, P, b1)).arcs.find((a) => a.id === A1).title === 'A main title', 'opened again as it was; "as in the main story" follows the main one again');
const log = await all(db, "select kind, source_kind, source_id, reason, subject from decisions where source_kind = 'branch'");
ok(log.length === 4 && log.every((x) => x.kind === 'ruling' && x.source_id === b1) && log.filter((x) => x.reason).length === 2, 'each of the four moves is in the decision record', J(log));

console.log('F. another project');
const c3 = (await K.saveChange(sb, P, null, d)).id; // one that could be branched, were it theirs
ok(!(await B.loadBranches(sb, PY)).branches.length && /not in the main story/.test((await B.startBranch(sb, PY, 'x', '', c3)).error ?? '') && (await K.whereIs(sb, P, c3)).branch === null && (await B.moveBranch(sb, PY, b1, 'shelved', '', null)) && !(await B.loadCompare(sb, PY, null, b1)).rows.length && !(await B.loadClashes(sb, PY, b1)).rows.length && !(await B.loadBranchScene(sb, PY, b1, scene)).rows.length && !(await K.whereIs(sb, PY, c)).there && (await B.setHappens(sb, PY, b1, B.oneThing(one1.id, false))), 'sees none of it and can do nothing to it');
ok((await one(db, 'select count(*)::int as n from branches where project_id = $1', [PY])).n === 0, 'and has none of its own by it');

// The same change, checked in the main story and in a branch where that character is not in one of the scenes.
const b3 = (await B.startBranch(sb, P, 'Third', '', null)).id;
await B.setHappens(sb, P, b3, B.allOfThem(X, scene, false));
const c4 = (await K.saveChange(sb, P, b3, d)).id, ran = [await start(null, c3), await start(b3, c4)];
const flagged = async (b, id) => new Set((await all(db, 'select places from impact_flags($1, $2, $3)', [P, b, id])).flatMap((r) => r.places.map((p) => p.id)));
const [fm, fb] = [await flagged(null, c3), await flagged(b3, c4)];
ok(ran.every((r) => r.status === 200) && fm.has(scene.id) && !fb.has(scene.id) && fb.size === fm.size - 1 && [...fb].every((x) => fm.has(x)), `a check inside a branch goes by the branch's record: ${fm.size} scenes flagged in the main story, ${fb.size} there`);

console.log('G. both apps');
const web = file('studio.html'), part = web.slice(web.indexOf('// Impact build R7. As for arcs'), web.indexOf('\nsyncAssistantTabs();\n'));
const phone = ['screens/BranchesScreen.tsx', 'screens/BranchScreen.tsx', 'screens/CompareScreen.tsx', 'screens/ChangeScreen.tsx', 'screens/ArcsScreen.tsx', 'screens/AssistantScreen.tsx', 'components/BranchBar.tsx', 'store/branchStore.ts'].map((x) => file(`mobile/src/${x}`)).join('\n');
const USED = ['loadBranches', 'startBranch', 'moveBranch', 'movesFor', 'branchLine', 'whereWords', 'branchFlagLine', 'GROUPS', 'ABOUT', 'overLimit', 'OFFER', 'limitWords', 'limitFrom', 'saveLimit', 'loadCompare', 'loadSideFlags', 'loadAbout', 'flagsAbout', 'flagLine', 'compareLine', 'twoSides', 'bothSays', 'headOf', 'sidesOf', 'sideName', 'loadClashes', 'clashCount', 'clashesOf', 'clashSides', 'stopsAdopting', 'WHYS', 'WHY', 'NOT_LATEST', 'loadBranchScene', 'setHappens', 'inScene', 'happensWords', 'oneThing', 'allOfThem', 'letGo', 'SCENES_NOTE', 'MAIN_ONLY'];
const missing = USED.filter((n) => !new RegExp(`\\bBK\\.${n}\\b`).test(web) || !new RegExp(`\\b${n}\\b`).test(phone));
ok(part.length > 5000 && missing.length === 0, `both apps use the same ${USED.length} rules and words`, missing.join());
ok(/data-tab="branches">/.test(web) && /id="studio-branches-btn"/.test(file('index.html')) && /'branch-kit\.js'/.test(file('service-worker.js')) && /name="Branches"/.test(file('mobile/src/navigation/RootNavigator.tsx')) && /onOpenBranches/.test(file('mobile/src/components/NavDrawer.tsx')), 'it is in the menus and the offline shell');
// Nothing may read or write the main story by forgetting to say where: each of these names a branch as its third word.
const DOORS = 'loadArcs|loadArc|loadOwners|loadScenes|saveArcs|mergeArcs|loadIntent|saveIntent|findNames|saveChange|loadChanges|loadCheck', said = [...web.matchAll(new RegExp(`(?:ARC|IMP|ImpactKit)\\.(${DOORS})\\(sb, projectId, ([^,)]+)`, 'g'))], calls = [...web.matchAll(new RegExp(`(?:ARC|IMP|ImpactKit)\\.(${DOORS})\\(`, 'g'))];
ok(calls.length >= 18 && said.length === calls.length && said.every(([, , w]) => ['BR.here', 'null', 'b.id', 'branch || null'].includes(w)), `every one of the web's ${calls.length} reads and writes says which branch`, J(said.filter(([, , w]) => !['BR.here', 'null', 'b.id', 'branch || null'].includes(w)).map((x) => x[0])));
const asks = [...web.matchAll(/callAssistant\('impact-\w+', \{ projectId, (\w+)/g)].map((x) => x[1]);
ok(asks.length === 5 && asks.every((x) => x === 'branchId') && [...file('mobile/src/lib/assistant.ts').matchAll(/'impact-(?:start|plan)', \{ projectId, (\w+)/g)].every((x) => x[1] === 'branchId') && /impactNext\(\{ projectId, branchId: branch/.test(file('mobile/src/store/impactStore.ts')), 'and so does every request of the change check', J(asks));
ok(saga.scenes.length > 0 && !/from\('(chapters|treatments|treatment_versions|scenes)'\)/.test(file('mobile/src/lib/branchRecord.ts') + part), 'nothing on these pages reads or writes the prose');
done();
