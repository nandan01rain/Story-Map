// Impact build R5, step 4: what both apps' Arcs screens share (mobile/src/lib/arcRecord.ts, and arc-kit.js generated
// from it), run against the real migrations in an in-memory Postgres. Synthetic names only.
// Run: cd supabase/tests && node --experimental-transform-types --no-warnings r5_screens.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { makeSaga } from '../../scripts/make-synthetic-saga.mjs';
// The web's copies, which the first check below proves are the phone's files.
import '../../reading-kit.js';
import '../../arc-kit.js';
import { actAs, fakeSupabase, grantAll, P, PY, tally, U } from './r3_db.mjs';
import { arcsDb, propose } from './r5_db.mjs';
import { loadSaga } from './synthetic_record.mjs';

const A = globalThis.ArcKit, { estimateLines, runReading } = globalThis.ReadingKit;
const { ok, done } = tally(), J = JSON.stringify;
const file = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
let same = true; try { execFileSync(process.execPath, ['../../scripts/build-reading-kit.mjs', '--check'], { stdio: 'pipe' }); } catch { same = false; }
ok(same, 'arc-kit.js and reading-kit.js (the web) are exactly what the phone\'s files build to');

// ---------------------------------------------------------------- before the migration is pasted
const bare = await arcsDb({ r5: false }); await grantAll(bare); await actAs(bare, U);
const without = await A.loadArcs(fakeSupabase(bare), P, null), noPurpose = await A.loadIntent(fakeSupabase(bare), P, null, 'treatment', P);
ok(/20261220b_arcs\.sql/.test(without.error) && without.arcs.length === 0 && /20261220b_arcs\.sql/.test(noPurpose.error), 'without the migration the screens say what to paste, and show nothing made up');

const db = await arcsDb(); await grantAll(db); await actAs(db, U);
const sb = fakeSupabase(db);
const { saga, answers } = makeSaga({ words: 9_000, seed: 'r5-screens', books: 2 });
await loadSaga(db, saga, { project: P, user: U, as: 'treatment' });
const names = new Map((await A.loadOwners(sb, P, null)).owners.map((o) => [o.name, o.id]));
const strip = (q) => q.replace(/\.$/, '');
await propose(db, { project: P, scenes: saga.scenes.map((s) => ({ type: 'treatment', id: s.id })), arcs: answers.arcs.map((a) => ({ arc_id: null, kind: a.kind, title: a.title, owner_id: names.get(a.owner) ?? null, beats: a.beats.map((b) => ({ role: b.role, source_type: 'treatment', source_id: b.scene_id, quote: strip(b.quote), note: '' })) })) });

console.log('A. the list');
let l = await A.loadArcs(sb, P, null);
const none = { show: 'all', kind: '', part: '', find: '' };
ok(!l.error && l.arcs.length === answers.arcs.length && l.arcs.every(A.toLookAt), `${l.arcs.length} planted arcs are listed, all still to look at`);
ok(A.countLines(l.counts)[0].startsWith('No arcs kept yet. ') && /nothing uses them until you keep them/.test(A.countLines(l.counts)[0]), 'and the screen says that nothing uses them yet');
const big = l.arcs.find((a) => a.kind === 'character_arc' && a.parts.length === 2 && a.waiting >= 3), sym = l.arcs.find((a) => a.kind === 'symbol');
ok(/^Character arc · Book 1, Book 2 · \d lines to look at · not kept yet$/.test(A.arcLine(big, l.arcs)), 'a line says its kind, its books, what waits, and that it is not kept', A.arcLine(big, l.arcs));
ok(A.shownArcs(l.arcs, { ...none, kind: 'symbol' }).every((a) => a.kind === 'symbol') && A.shownArcs(l.arcs, { ...none, part: 'B2' }).every((a) => a.parts.includes('B2')) && A.shownArcs(l.arcs, { ...none, find: big.title.toLowerCase() }).length === 1, 'narrowed by kind, by book, by name');
ok(A.shownArcs(l.arcs, { ...none, show: 'kept' }).length === 0 && A.shownArcs(l.arcs, { ...none, show: 'aside' }).length === 0, 'none kept, none set aside');

console.log('B. marks, sent together');
let page = await A.loadArc(sb, P, null, big.id);
const [b1, b2, b3] = page.beats;
ok(page.beats.every((b) => b.quote_there && !b.confirmed) && J(page.beats.map((b) => b.story_time)) === J([...page.beats.map((b) => b.story_time)].sort((x, y) => x - y)), 'the timeline is in story order, each line in its scene');
let m = A.marked({}, 'beat', b2.id, 'retire');
m = A.changed(m, 'beat', b1.id, { role: 'echo' }); m = A.changed(m, 'beat', b1.id, { note: 'placeholder note' });
m = A.marked(m, 'arc', big.id, 'confirm'); m = A.changed(m, 'beat', b3.id, { note: 'never sent' }); m = A.marked(m, 'beat', b3.id, 'retire');
const items = A.decisionsOf(m);
ok(items[0].table === 'arc' && items.length === 4 && !J(items).includes('never sent') && J(items.find((x) => x.id === b1.id).edit) === J({ role: 'echo', note: 'placeholder note' }), 'the arc goes first; a change is a yes; what is dropped takes its changes with it', J(items));
ok(J(A.marked(A.marked({}, 'arc', big.id, 'confirm'), 'arc', big.id, 'confirm')) === '{}', 'the same press twice takes the mark off');
ok((await A.saveArcs(sb, P, null, items)).error === null, 'saved in one go');
page = await A.loadArc(sb, P, null, big.id); l = await A.loadArcs(sb, P, null);
const now = (id) => page.beats.find((b) => b.id === id), arc = (id) => l.arcs.find((a) => a.id === id);
ok(now(b1.id).confirmed && now(b1.id).role === 'echo' && now(b2.id).retired_at && now(b3.id).retired_at && page.beats.length === big.waiting, 'what was set aside is still on the arc\'s page, under Set aside');
ok(arc(big.id).confirmed && arc(big.id).kept === 1 && / · 1 line kept/.test(A.arcLine(arc(big.id), l.arcs)), 'and the list says what is kept');

console.log('C. only what is kept reaches a check');
const check = async (extra = {}) => (await A.everyRow(sb, 'arcs_for_check', { p_project_id: P, p_branch_id: null, ...extra })).rows;
const strict = await check(), hints = await check({ p_include_unconfirmed: true });
ok(strict.length === 1 && strict[0].beat_id === b1.id && strict[0].arc_confirmed, 'one arc kept with one line kept: a check is given that line and nothing else');
ok(hints.length > 1 && hints.every((r) => r.beat_id !== b2.id) && hints.filter((r) => r.arc_id !== big.id).every((r) => !r.arc_confirmed), 'asked for hints, the rest come marked unconfirmed; what was set aside never does');

console.log('D. set aside, bring back, fold together, join');
await A.saveArcs(sb, P, null, A.decisionsOf(A.marked({}, 'arc', sym.id, 'retire')));
l = await A.loadArcs(sb, P, null);
ok(A.shownArcs(l.arcs, { ...none, show: 'aside' }).map((a) => a.id).join() === sym.id && /set aside$/.test(A.arcLine(arc(sym.id), l.arcs)), 'an arc set aside is listed under Set aside, not gone');
await A.saveArcs(sb, P, null, [A.restore('arc', sym.id)]); await A.saveArcs(sb, P, null, [A.restore('beat', b2.id)]);
l = await A.loadArcs(sb, P, null);
ok(!arc(sym.id).retired_at && !arc(sym.id).confirmed && (await A.loadArc(sb, P, null, big.id)).beats.find((b) => b.id === b2.id).retired_at === null, 'brought back as it was, still to be looked at');
const made = await A.saveArcs(sb, P, null, [A.newArc('theme', 'Placeholder theme', null)]);
const join = await A.saveArcs(sb, P, null, [A.newLink(big.id, 'threatens', made.made[0])]), tooSoon = await A.saveArcs(sb, P, null, [A.newLink(big.id, 'threatens', sym.id)]);
l = await A.loadArcs(sb, P, null); page = await A.loadArc(sb, P, null, big.id);
ok(!join.error && A.linkWords(page.links[0], big.id, l.arcs) === 'Threatens “Placeholder theme”' && A.linkWords(page.links[0], made.made[0], l.arcs) === `Threatened by “${big.title}”`, 'a join reads right from both ends');
ok(/two arcs you have kept/.test(tooSoon.error), 'an arc that is not kept cannot be joined to');
ok((await A.saveArcs(sb, P, null, [A.unlink(page.links[0].id)])).error === null && (await A.loadArc(sb, P, null, big.id)).links.length === 0, 'and it comes off');
const scene = (await A.loadScenes(sb, P, null)).scenes.find((s) => s.id === saga.scenes[2].id), text = (await A.loadText(sb, P, scene.id)).text, cut = A.sentences(text);
ok(cut.length > 2 && cut.every((s) => text.includes(s)), 'a scene is cut into sentences that are in it, word for word');
ok(J(A.sentences('“Is it shut?” said Character-001. Wait… yes!\n\nNo full stop')) === J(['“Is it shut?”', 'said Character-001.', 'Wait…', 'yes!', 'No full stop']), 'with speech, dots and a line that has no full stop');
const add = await A.saveArcs(sb, P, null, [A.newLine(made.made[0], scene, 'setup', cut[1], '')]), lie = await A.saveArcs(sb, P, null, [A.newLine(made.made[0], scene, 'setup', 'words nobody wrote', '')]);
ok(!add.error && /not in that scene/.test(lie.error), 'a line the writer adds is held to its scene too');
ok(await A.mergeArcs(sb, P, null, made.made[0], big.id) === null, 'one folded into the other');
l = await A.loadArcs(sb, P, null);
ok(A.arcLine(arc(made.made[0]), l.arcs).endsWith(`folded into “${big.title}”`) && !A.toLookAt(arc(made.made[0])) && (await A.loadArc(sb, P, null, big.id)).beats.some((b) => b.quote === cut[1] && b.confirmed), 'its line is on the other, still kept, and it says where it went');

console.log('E. how sure the order is');
const at = (time_basis, over = {}) => ({ time_basis, story_time: 12, part: 'B1', flashback: false, left_out: null, retired_at: null, ...over });
ok(A.orderLine([at('marked'), at('marked')]) === 'In story order, at times you gave.' && A.orderLine([]) === 'No lines yet.', 'all marked: it says so');
ok(A.orderLine([at('marked'), at('carried'), at('carried'), at('reading order', { story_time: null }), at('carried', { retired_at: 'x' })]) === 'In story order as far as it is known: 1 at a time you gave, 2 taken from the scene before, 1 with no story time, put where it is read.', 'otherwise it counts those carried and those unknown', A.orderLine([at('marked'), at('carried'), at('carried'), at('reading order', { story_time: null })]));
ok(A.whenWords(at('carried', { flashback: true })) === 'Book 1 · story time 12, taken from the scene before · flashback' && A.whenWords(at('reading order', { story_time: null, part: 'Backstory' })) === 'Backstory · no story time, shown where it is read' && A.whenWords(at('not placed', { story_time: null, part: null, left_out: 'gone from the project' })) === 'not placed in the story · gone from the project', 'and each line says how its own is known');
ok(/^Story time: you have given it to 3 of 10 scenes\. 5 take it from the scene before\. 2 have none, so whether/.test(A.countLines({ arcs: { confirmed: 1, unconfirmed: 0, set_aside: 0 }, beats: { confirmed: 2, unconfirmed: 0 }, scenes: { total: 10, marked: 3, carried: 5, unknown: 2, flashbacks: 0 } })[1]), 'the list says it for the whole story');

console.log('F. what it is for');
const tell = (text, keep) => A.saveIntent(sb, P, null, 'arc', big.id, text, keep), notes = async () => (await A.loadIntent(sb, P, null, 'arc', big.id)).notes;
ok(A.shouldAsk(await notes()), 'never asked: it asks');
await A.saveIntent(sb, P, null, 'arc', sym.id, '');
ok(!A.shouldAsk((await A.loadIntent(sb, P, null, 'arc', sym.id)).notes), '"not now" is an answer: it is not asked again');
ok((await tell('Purpose one')).ask === null && !A.shouldAsk(await notes()), 'answered: not asked again');
const clash = await tell('Purpose two');
ok(clash.ask?.length === 1 && clash.ask[0].text === 'Purpose one' && (await notes()).length === 1, 'something else said later: it asks which is current, and has saved nothing');
await tell('Purpose two', 'new');
const after = await notes();
ok(after.map((n) => `${n.text}:${n.status}`).join() === 'Purpose two:current,Purpose one:superseded' && / · no longer current$/.test(A.noteWhen(after[1])) && !/current/.test(A.noteWhen(after[0])), 'the new one stands, the old one is kept and marked');
await tell('Purpose three', 'both'); await tell('Purpose four', 'old');
ok((await notes()).filter((n) => n.status === 'current').map((n) => n.text).sort().join() === 'Purpose three,Purpose two', '"both" keeps both; "the earlier one" keeps what stood');
ok((await A.loadIntent(sb, P, null, 'treatment', saga.scenes[0].id)).notes.length === 0 && (await A.saveIntent(sb, PY, null, 'arc', big.id, 'x')).error, 'a scene has its own; an arc of another project is refused');

console.log('G. asking a model');
const part = { scenes: 29, input: 15_000, output: 5_000, days: null, minutes: 2, usd: 0.42, basis: 'assumed', part: 'B1', pieces: 2 };
const e = { key: 'custom:m', provider: 'custom', label: 'Custom', model: 'm', current: true, limits: { rpm: 20 }, limitsAreYours: true, priceNote: 'a note', tooSmall: false, parts: [part] };
ok(A.partEstimate(e, 'B2') === null && estimateLines(A.partEstimate(e, 'B1'), A.GUESS).join('|').includes('|Cost: about $0.42 (a note).|A rough guess until it has answered five times.|'), 'the estimate is for one book, and says what it rests on');
ok(A.partWords({ part: 'B1', scenes: 9, due: 4, changed: 1, read: 2, failed: 0, notReady: 3 }) === '4 scenes to ask about (1 edited since) · 2 already asked about · 3 with nothing kept in them yet, so left out', 'what is left out of it is said, with the number');
const replies = [{ left: 1, kept: 5, discarded: 4, scene: { title: '12 scenes from "X"' } }, { left: 1, busy: 1, waitMs: 2000 }, { left: 0, failed: 'why', scene: { title: '3 scenes from "Y"' } }, { done: true, left: 0 }], said = [];
const end = await runReading({ next: async () => ({ data: replies.shift(), error: null }), body: {}, stopped: () => false, tick: (s) => said.push(s.line), sleep: async () => {}, words: A.ARC_WORDS });
ok(said.includes('12 scenes from "X": 5 lines kept, 4 thrown away.') && said.some((x) => /^Another device is at it/.test(x)) && said.includes('3 scenes from "Y" could not be asked about: why') && /^Done\. 1 request failed/.test(end.line), 'the run says what it did in its own words', said.join(' | '));

console.log('H. past a thousand, and in both apps');
const rows = (n, total) => ({ rpc: async (f, a) => ({ data: Array.from({ length: Math.min(1000, n - a.p_offset) }, (_, i) => ({ id: a.p_offset + i, total })), error: null }) });
ok((await A.everyRow(rows(2300, 2300), 'x', {})).rows.length === 2300, '2,300 rows come back in three lots');
const short = await A.everyRow(rows(1000, 2300), 'x', {});
ok(short.rows.length === 0 && /Only 1000 of 2300/.test(short.error), 'planted failure: a list that stops short is an error, not a short list');
const web = file('studio.html'), phone = ['screens/ArcsScreen.tsx', 'screens/ArcScreen.tsx', 'components/Purpose.tsx', 'store/arcsStore.ts', 'screens/SceneRecordScreen.tsx'].map((f) => file('mobile/src/' + f)).join('\n');
const USED = ['loadArcs', 'loadArc', 'shownArcs', 'arcLine', 'countLines', 'orderLine', 'whenWords', 'marked', 'changed', 'decisionsOf', 'askBulk', 'askMerge', 'mergeArcs', 'newArc', 'newLine', 'newLink', 'unlink', 'restore', 'linkWords', 'sentences', 'shouldAsk', 'saveIntent', 'KEEPS', 'partEstimate', 'partWords', 'arcQualityLine', 'ARC_WORDS', 'GUESS'];
const missing = USED.filter((n) => !web.includes(`ARC.${n}`) || !new RegExp(`\\b${n}\\b`).test(phone));
ok(missing.length === 0, `both apps use the same ${USED.length} rules and words`, missing.join());
ok(/drawPurpose\(\$\('#rs-purpose'\), RD\.src\.type, RD\.src\.id/.test(web) && /<Purpose projectId=\{projectId\} branch=\{null\} about=\{source\.type\}/.test(phone), 'what a scene is for is asked on the scene\'s own page, in both');
ok(!/acct\.assistant_enabled[^\n]*note-msg/.test(web.slice(web.indexOf('async function renderArcs'), web.indexOf('async function loadArcPlan'))) && /if \(acct\.assistant_enabled !== true\) return '';/.test(web) && /const ask = !enabled \? null/.test(phone), 'with the assistant off the arcs are still there, and asking a model is not');
done();
