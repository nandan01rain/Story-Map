#!/usr/bin/env node
// Tests the synthetic saga generator (impact build R1 step 5). Every planted answer is recomputed here
// from the scene text alone, not read back from the generator, so the answers later stages are scored
// against are known to be true of the text. Three sizes; a planted fault for each kind of check.
//   node scripts/test-synthetic-saga.mjs
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHANGE_CHARACTER, CURRENT_WORDS, FILLER, PRESENCE, SIZES, SYNTHETIC_MARKER, makeSaga,
} from './make-synthetic-saga.mjs';
import { isSyntheticText, SYNTHETIC_MARKER as GATE_MARKER } from '../supabase/functions/assistant/privacy.ts';

let pass = 0, fail = 0;
const ok = (c, label, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const TOKEN = /\b(?:Character|Place|Faction|Object|Symbol)-\d{3}\b/g;
const wc = (t) => t.split(/\s+/).filter(Boolean).length;

// The only words a scene may hold besides placeholder tokens: the templates, and the planted lines'
// fixed words. Anything else would mean free text got in.
const PLANTED = 'hides beneath returns to and checks recovers from appears again above learns that is kept at goes for walks long before the others arrive';
const ALLOWED = new Set([...PRESENCE, ...FILLER, PLANTED].join(' ').replace(/\{\w\}/g, ' ').toLowerCase().match(/[a-z]+/g));

// ---- the checks, as functions so a planted fault can be run through them
const checks = {
  marked: (saga) => saga.scenes.every((s) => s.content.startsWith(SYNTHETIC_MARKER) && isSyntheticText(s.content)),
  vocabulary: (saga) => saga.scenes.every((s) => (s.content.replace(SYNTHETIC_MARKER, '').replace(TOKEN, ' ').toLowerCase().match(/[a-z]+/g) ?? []).every((w) => ALLOWED.has(w))),
  entities: (saga, ans) => {
    const map = {};
    saga.scenes.forEach((s) => { for (const t of new Set(s.content.match(TOKEN))) (map[t] ??= []).push(s.id); });
    const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
    return same(sorted, ans.entity_scenes);
  },
  quotes: (saga, ans) => {
    const text = new Map(saga.scenes.map((s) => [s.id, s.content]));
    const all = [...ans.arcs.flatMap((a) => a.beats), ...ans.knowledge, ...ans.uses];
    return all.length > 0 && all.every((b) => (text.get(b.scene_id) ?? '').includes(b.quote));
  },
  layer1: (saga, ans) => {
    const { entity, from_story_time: T } = ans.change;
    const mine = saga.scenes.filter((s) => s.story_time >= T && new RegExp(`\\b${entity}\\b`).test(s.content)).map((s) => s.id);
    return mine.length > 0 && same(mine, ans.change.affected.layer1_scenes);
  },
};

function sizeChecks(name, words, { saga, answers: ans }) {
  console.log(`\n${name} (${words} words asked)`);
  ok(Math.abs(ans.words - words) / words < 0.01, `size within 1% of the target`, `${ans.words}`);
  ok(ans.words === saga.scenes.reduce((a, s) => a + wc(s.content), 0), 'the word count is the count of the text');
  const lens = saga.scenes.map((s) => s.words).sort((a, b) => a - b);
  const median = lens[Math.floor(lens.length / 2)];
  ok(median > 140 && median < 215, `scene lengths shaped like the sketches (median ${median}; measured 176)`);
  ok(lens.at(-1) <= 1195 + 40, `no scene far past the longest sketch (${lens.at(-1)})`);
  ok(checks.marked(saga), 'every scene starts with the marker and passes the privacy gate as synthetic');
  ok([...saga.scenes, ...saga.chapters].every((x) => isSyntheticText(x.title)), 'every scene and chapter title passes as synthetic too');
  ok(checks.vocabulary(saga), 'every word is a placeholder token or from the fixed vocabulary: no free text, no names');
  ok(checks.entities(saga, ans), `who and what appears where: equal to a scan of the text (${Object.keys(ans.entity_scenes).length} tokens)`);
  ok(checks.quotes(saga, ans), `every beat, lesson and use quote is verbatim in its scene (${ans.arcs.reduce((a, x) => a + x.beats.length, 0)} beats)`);

  // story time and flashbacks
  let maxSoFar = 0, flashOk = true, forwardOk = true;
  const flash = new Set(ans.flashbacks);
  for (const s of saga.scenes) {
    if (flash.has(s.id)) flashOk &&= s.story_time < maxSoFar; else forwardOk &&= s.story_time > maxSoFar;
    maxSoFar = Math.max(maxSoFar, s.story_time);
  }
  ok(flash.size > 0 && flashOk, `${flash.size} flashbacks, each set before a scene already read`);
  ok(forwardOk, 'every other scene moves story time forward');
  const charArcs = ans.arcs.filter((a) => a.kind === 'character_arc');
  ok(charArcs.every((a) => a.beats.map((b) => b.role).join() === 'setup,development,payoff' && a.beats[0].story_time < a.beats[1].story_time && a.beats[1].story_time < a.beats[2].story_time),
    `${charArcs.length} character arcs run setup, development, payoff in story time`);
  ok(ans.arcs.some((a) => a.kind === 'symbol' && a.beats.every((b) => b.role === 'echo')), 'symbol arcs are echoes');

  // the planted change
  const ch = ans.change, T = ch.from_story_time, byId = new Map(saga.scenes.map((s) => [s.id, s]));
  ok(ch.entity === CHANGE_CHARACTER, `the change is about ${CHANGE_CHARACTER}`);
  ok(checks.layer1(saga, ans), `layer 1: the ${ch.affected.layer1_scenes.length} scenes set at or after ${T} where it appears, recomputed from the text`);
  const taught = ans.knowledge.filter((k) => k.from === ch.entity && k.story_time >= T);
  ok(ch.affected.layer2_scenes.length > 0 && ch.affected.layer2_scenes.every((id) => {
    const s = byId.get(id);
    return !new RegExp(`\\b${ch.entity}\\b`).test(s.content) || s.story_time < T
      ? taught.some((k) => s.content.includes(`${k.character} goes to ${k.fact.split(' at ')[1]} for ${k.fact.split(' at ')[0]}.`))
      : false;
  }), `layer 2: ${ch.affected.layer2_scenes.length} scenes act on what only ${ch.entity} could have told them after ${T}`);
  const owned = ans.arcs.filter((a) => a.owner === ch.entity);
  ok(same(ch.affected.arcs, owned.filter((a) => a.beats.some((b) => b.story_time >= T)).map((a) => a.id)) && ch.affected.arcs.length >= 1,
    `arcs: ${ch.affected.arcs.join(', ')} (its arc with a beat at or after ${T})`);
  ok(ch.not_affected.arcs.length >= 1 && owned.filter((a) => ch.not_affected.arcs.includes(a.id)).every((a) => a.beats.every((b) => b.story_time < T)),
    'its arc wholly before the change is listed as not affected');
  const decoy = byId.get(ch.not_affected.decoy_flashback);
  const tPos = Math.min(...saga.scenes.filter((x) => x.story_time >= T).map((x) => x.position)); // where the change point is read
  ok(decoy && decoy.story_time < T && decoy.position > tPos && decoy.content.includes(ch.entity) && ch.not_affected.scenes.includes(decoy.id),
    'the decoy flashback: read after the change, set before it, the character present, not affected');
  ok(ch.not_affected.standing_lesson_uses.length >= 1, 'a use of what it taught before the change is listed as not affected');
  ok(!ch.not_affected.scenes.some((id) => ch.affected.layer1_scenes.includes(id)), 'no scene is both affected and not');
}

// ---- three sizes
const built = {};
for (const [name, words] of Object.entries(SIZES)) {
  const t0 = Date.now();
  built[name] = makeSaga({ words, label: name });
  sizeChecks(name, words, built[name]);
  console.log(`  (generated in ${Date.now() - t0} ms)`);
}

console.log('\nAcross sizes and seeds');
ok(GATE_MARKER === SYNTHETIC_MARKER, "the generator's marker is the privacy gate's");
ok(built['10x'].answers.scenes > 9 * built.current.answers.scenes, '10x has about ten times the scenes');
const digest = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
ok(digest(makeSaga({ words: CURRENT_WORDS, label: 'current' })) === digest(built.current), 'same seed, same saga, byte for byte');
ok(digest(makeSaga({ words: CURRENT_WORDS, seed: 'another', label: 'current' }).saga) !== digest(built.current.saga), 'another seed, another saga');
const sagaText = JSON.stringify(built.current.saga);
ok(!/affected|beats|lesson|flashback|decoy/.test(sagaText), 'the saga file carries none of the answers');

console.log('\nPlanted faults are caught');
const clone = (x) => JSON.parse(JSON.stringify(x));
{
  const bad = clone(built.current); bad.saga.scenes[3].content = bad.saga.scenes[3].content.replace(SYNTHETIC_MARKER, '');
  ok(!checks.marked(bad.saga), 'a scene without the marker');
}
{
  const bad = clone(built.current); bad.saga.scenes[4].content += ' Somebody named Placeholder speaks.';
  ok(!checks.vocabulary(bad.saga), 'a word outside the vocabulary');
}
{
  const bad = clone(built.current); const beat = bad.answers.arcs[0].beats[0];
  const s = bad.saga.scenes.find((x) => x.id === beat.scene_id); s.content = s.content.replace(beat.quote, beat.quote.replace('hides', 'buries'));
  ok(!checks.quotes(bad.saga, bad.answers), 'a beat quote no longer in its scene');
}
{
  const bad = clone(built.current); const id = bad.answers.change.affected.layer1_scenes[0];
  const s = bad.saga.scenes.find((x) => x.id === id); s.content = s.content.replaceAll(CHANGE_CHARACTER, 'Character-999');
  ok(!checks.layer1(bad.saga, bad.answers) && !checks.entities(bad.saga, bad.answers), 'an affected scene that no longer names the character');
}

console.log('\nThe command line');
const dir = mkdtempSync(join(tmpdir(), 'synthetic-saga-'));
try {
  const out = execFileSync(process.execPath, ['scripts/make-synthetic-saga.mjs', '--size', 'current', '--out', dir], { encoding: 'utf8' });
  const saga = JSON.parse(readFileSync(join(dir, 'current', 'saga.json'), 'utf8'));
  const answers = JSON.parse(readFileSync(join(dir, 'current', 'answers.json'), 'utf8'));
  ok(existsSync(join(dir, 'current', 'saga.json')) && existsSync(join(dir, 'current', 'answers.json')), 'writes the saga and its answers to separate files');
  ok(digest(saga) === digest(built.current.saga) && digest(answers) === digest(built.current.answers), 'and they are the same saga the module makes');
  ok(/current: \d+ words, \d+ scenes/.test(out), 'and says what it made', out.trim());
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
