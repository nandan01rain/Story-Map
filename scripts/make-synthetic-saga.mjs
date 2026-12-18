#!/usr/bin/env node
// The synthetic saga (impact build R1 step 5). A fake project -- books, chapters, scenes -- written
// only in placeholder tokens (Character-017, Place-004, Object-012, ...) and a small fixed vocabulary,
// with planted structure whose answers are known because the generator wrote them:
//
//   * who and what appears in which scene (R4 entity_scenes / entity_timeline)
//   * what each character learns, and when in story time (R4 knowledge_as_of)
//   * arcs with setup / development / payoff beats and symbol echoes, each beat a verbatim quote (R5)
//   * flashbacks: scenes whose story time is earlier than the scene before them (never an error)
//   * one planted change, with every scene and arc it affects, in two layers, plus decoys that a
//     check must NOT flag (R6), and the same at every size (R8, R9)
//
// Every scene text starts with the synthetic marker and carries placeholder tokens, so the privacy
// gate (supabase/functions/assistant/privacy.ts) lets it go to a provider in a test. No story name,
// character name or fact from the real saga is used or needed. Same seed, same saga, byte for byte.
//
// Sizes: "current" is the measured scene-sketch set (64,973 words over 300 sketches, R0 audit §7);
// 2x and 10x scale it. --words sets any other size (R9 goes to about 900k).
//
//   node scripts/make-synthetic-saga.mjs                 -> synthetic-out/{current,2x,10x}/{saga,answers}.json
//   node scripts/make-synthetic-saga.mjs --size 2x --seed s1 --out <dir>
//   node scripts/make-synthetic-saga.mjs --words 900000 --out <dir>
//
// saga.json holds what an app would hold (scenes, chapters, books). answers.json holds the planted
// answers, and nothing in saga.json points at them.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SYNTHETIC_MARKER = '⟦synthetic-saga⟧'; // the same marker privacy.ts checks
export const CURRENT_WORDS = 64973; // the 300 scene sketches, measured in R0
export const SIZES = { current: CURRENT_WORDS, '2x': CURRENT_WORDS * 2, '10x': CURRENT_WORDS * 10 };
// The measured sketch lengths (R0 audit §7): median 176 words, 90th percentile 414, longest 1,195.
const MEDIAN = 176, P90 = 414, MAX_WORDS = 1195, MIN_WORDS = 40;
export const CHANGE_CHARACTER = 'Character-017';

// ---------------------------------------------------------------- deterministic randomness
function rng(seed) {
  let a = createHash('sha256').update(String(seed)).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const tok = (kind, n) => `${kind}-${String(n).padStart(3, '0')}`;
// Titles carry the marker and a token too, so a title sent with a passage still reads as synthetic to the
// privacy gate (R1 review fix 1). The Event number cycles 001-999.
const titled = (text, n) => `${SYNTHETIC_MARKER} ${text} · ${tok('Event', ((n - 1) % 999) + 1)}`;

// ---------------------------------------------------------------- the vocabulary
// Plain, generic sentences. {C} character, {D} a second character, {P} place, {F} faction, {O} object.
export const PRESENCE = [
  '{C} walks to {P}.', '{C} speaks with {D} at {P}.', '{C} waits near {P} while {F} watches.',
  '{C} carries a lamp across {P}.', '{C} and {D} argue on the road to {P}.', '{C} rests at {P} until morning.',
  '{C} sends word to {F} from {P}.', '{C} meets {D} by the gate of {P}.',
];
export const FILLER = [
  'The light changes slowly.', 'Nothing else is said for a while.', 'Rain falls on the road.',
  'The day passes without news.', 'A cart goes by and does not stop.', 'The wind turns cold after noon.',
  'Someone laughs in the next room.', 'The fire burns low.', 'The river is high this season.',
  'They eat in silence.', 'A door closes somewhere below.', 'The path is longer than it looked.',
  'Birds rise from the field and settle again.', 'The lamp needs oil.', 'Nobody asks the obvious question.',
  'The bread is stale but nobody minds.', 'A bell rings twice and stops.', 'The stairs creak under every step.',
];

// ---------------------------------------------------------------- the generator
export function makeSaga({ words = CURRENT_WORDS, seed = 'synthetic-saga-1', books = 5, label } = {}) {
  const r = rng(seed);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  const uuid = () => {
    const h = [...Array(32)].map(() => Math.floor(r() * 16).toString(16));
    h[12] = '4'; h[16] = '89ab'[Math.floor(r() * 4)];
    return `${h.slice(0, 8).join('')}-${h.slice(8, 12).join('')}-${h.slice(12, 16).join('')}-${h.slice(16, 20).join('')}-${h.slice(20).join('')}`;
  };

  // Scene lengths drawn from a log-normal fitted to the measured median and 90th percentile.
  const mu = Math.log(MEDIAN), sigma = Math.log(P90 / MEDIAN) / 1.2816;
  const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const lengths = [];
  for (let total = 0; total < words;) {
    let n = Math.round(Math.exp(mu + sigma * gauss()));
    n = Math.min(MAX_WORDS, Math.max(MIN_WORDS, n));
    if (words - total - n < MIN_WORDS) n = words - total; // the last scene takes the remainder
    lengths.push(n); total += n;
  }
  const S = lengths.length;

  const cast = {
    Character: Math.max(40, Math.round(S / 8)), Place: Math.max(20, Math.round(S / 15)),
    Faction: Math.max(8, Math.round(S / 60)), Object: Math.max(30, Math.round(S / 12)), Symbol: 6,
  };
  const any = (kind, not = []) => { let t; do t = tok(kind, int(1, cast[kind])); while (not.includes(t)); return t; };

  // Structure: chapters of 3-8 scenes, chapters split evenly over the books.
  const chapterSizes = [];
  for (let left = S; left > 0;) { const n = Math.min(left, int(3, 8)); chapterSizes.push(n); left -= n; }
  const perBook = Math.ceil(chapterSizes.length / books);
  const scenes = [], chapters = [];
  let s = 0, time = 0;
  chapterSizes.forEach((n, ci) => {
    const book = Math.floor(ci / perBook) + 1;
    const chapter = { id: uuid(), book, order: ci - (book - 1) * perBook + 1, title: titled(`B${book} · Chapter ${String(ci + 1).padStart(3, '0')}`, ci + 1) };
    chapters.push(chapter);
    for (let k = 0; k < n; k++, s++) {
      time += int(1, 3);
      scenes.push({ id: uuid(), chapter_id: chapter.id, book, position: s + 1, title: titled(`B${book} · Scene ${String(s + 1).padStart(4, '0')}`, s + 1), story_time: time, sentences: [], target: lengths[s], flashback: false });
    }
  });

  // Flashbacks: about 3% of scenes are set earlier than the scene before them.
  for (let i = 5; i < S; i++) if (r() < 0.03) { scenes[i].story_time = int(1, scenes[i - 1].story_time - 1); scenes[i].flashback = true; }
  let forward = scenes.filter((x) => !x.flashback);
  const at = (frac) => forward[Math.min(forward.length - 1, Math.max(0, Math.floor(frac * forward.length)))];

  // The planted change: CHANGE_CHARACTER is absent from story time T onward.
  const tScene = at(0.55);
  const T = tScene.story_time;
  const X = CHANGE_CHARACTER;
  // The decoy flashback: after T in reading order, set before T, with X present. Not affected.
  const decoy = scenes.find((x, i) => i > tScene.position + 3 && !x.flashback);
  decoy.flashback = true; decoy.story_time = Math.max(1, T - 10);
  forward = scenes.filter((x) => !x.flashback);

  const appear = new Map(); // token -> Set(scene index)
  const note = (i, text) => { for (const m of text.matchAll(/\b(?:Character|Place|Faction|Object|Symbol)-\d{3}\b/g)) { if (!appear.has(m[0])) appear.set(m[0], new Set()); appear.get(m[0]).add(i); } };
  const say = (scene, text) => { scene.sentences.push(text); note(scene.position - 1, text); return text; };
  const fill = (tpl, v) => tpl.replace(/\{(\w)\}/g, (_, k) => v[k]);

  // Arcs: setup -> development -> payoff, beats in forward scenes in reading order.
  const arcs = [];
  const plantArc = (owner, scenesFor, kind = 'character_arc') => {
    const id = tok('Arc', arcs.length + 1), O = any('Object'), P = any('Place');
    const roles = ['setup', 'development', 'payoff'];
    const lines = [`${owner} hides ${O} beneath ${P}.`, `${owner} returns to ${P} and checks ${O}.`, `${owner} recovers ${O} from beneath ${P}.`];
    const beats = scenesFor.map((sc, k) => ({ role: roles[k], scene_id: sc.id, story_time: sc.story_time, quote: say(sc, lines[k]) }));
    arcs.push({ id, kind, owner, title: `${owner} and ${O}`, beats });
  };
  const ordered3 = () => { const a = [int(0, forward.length - 1), int(0, forward.length - 1), int(0, forward.length - 1)].sort((p, q) => p - q); return new Set(a).size === 3 ? a.map((k) => forward[k]) : null; };
  // X's two planted arcs: one spanning T (affected), one wholly before it (not).
  plantArc(X, [at(0.40), at(0.50), at(0.70)]);
  plantArc(X, [at(0.10), at(0.20), at(0.30)]);
  for (let n = 0, want = Math.max(10, Math.round(S / 15)); n < want; n++) {
    const three = ordered3(); if (three) plantArc(any('Character', [X]), three);
  }
  // Symbols echo: one arc per symbol, each beat an echo.
  for (let k = 1; k <= cast.Symbol; k++) {
    const id = tok('Arc', arcs.length + 1), sym = tok('Symbol', k);
    const beats = [...new Set([...Array(4)].map(() => int(0, forward.length - 1)))].sort((p, q) => p - q).map((j) => {
      const sc = forward[j];
      return { role: 'echo', scene_id: sc.id, story_time: sc.story_time, quote: say(sc, `${sym} appears again above ${any('Place')}.`) };
    });
    arcs.push({ id, kind: 'symbol', owner: null, title: sym, beats });
  }

  // Knowledge: who learns what, when. Two planted lessons from X: one before T (stands), one after (breaks).
  const knowledge = [], uses = [];
  const learn = (sc, who, from, O, P) => {
    const quote = say(sc, from ? `${who} learns from ${from} that ${O} is kept at ${P}.` : `${who} learns that ${O} is kept at ${P}.`);
    knowledge.push({ character: who, fact: `${O} at ${P}`, from: from ?? null, scene_id: sc.id, story_time: sc.story_time, quote });
  };
  const use = (sc, who, O, P, fromLesson) => uses.push({ character: who, fact: `${O} at ${P}`, scene_id: sc.id, story_time: sc.story_time, quote: say(sc, `${who} goes to ${P} for ${O}.`), lesson: fromLesson });
  const C1 = any('Character', [X]), C2 = any('Character', [X, C1]);
  const k1 = [any('Object'), any('Place')], k2 = [any('Object'), any('Place')];
  learn(at(0.35), C1, X, ...k1); use(at(0.62), C1, ...k1, 'before');
  const after = at(0.60);
  learn(after, C2, X, ...k2); use(at(0.75), C2, ...k2, 'after'); use(at(0.85), C2, ...k2, 'after');
  for (let n = 0, want = Math.max(20, Math.round(S / 6)); n < want; n++) learn(pick(forward), any('Character', [X]), null, any('Object'), any('Place'));

  say(decoy, `${X} walks to ${any('Place')} long before the others arrive.`);

  // Presence and filler up to each scene's length.
  const wc = (t) => t.split(/\s+/).filter(Boolean).length;
  for (const sc of scenes) {
    const C = any('Character'), D = any('Character', [C]);
    say(sc, fill(pick(PRESENCE), { C, D, P: any('Place'), F: any('Faction') }));
    let n = 1 + sc.sentences.reduce((a, t) => a + wc(t), 0);
    while (n < sc.target) {
      let line = '';
      for (let tries = 0; tries < 12 && !line; tries++) {
        const c = r() < 0.15 ? fill(pick(PRESENCE), { C: any('Character'), D: any('Character'), P: any('Place'), F: any('Faction') }) : pick(FILLER);
        if (n + wc(c) <= sc.target) line = c;
      }
      if (!line) break; // within a few words of the target
      say(sc, line); n += wc(line);
    }
  }
  for (const sc of scenes) {
    sc.content = `${SYNTHETIC_MARKER} ${sc.sentences.join(' ')}`;
    sc.words = wc(sc.content);
  }

  // ---- the answers, computed from what was written
  const byIndex = (set) => [...set].sort((a, b) => a - b).map((i) => scenes[i].id);
  const entity_scenes = Object.fromEntries([...appear].sort(([a], [b]) => a.localeCompare(b)).map(([t, set]) => [t, byIndex(set)]));
  const xScenes = [...(appear.get(X) ?? [])];
  const layer1 = xScenes.filter((i) => scenes[i].story_time >= T).sort((a, b) => a - b).map((i) => scenes[i].id);
  const brokenFacts = new Set(knowledge.filter((k) => k.from === X && k.story_time >= T).map((k) => `${k.character}|${k.fact}`));
  const layer2 = [...new Set(uses.filter((u) => brokenFacts.has(`${u.character}|${u.fact}`)).map((u) => u.scene_id))].filter((id) => !layer1.includes(id));
  const affectedArcs = arcs.filter((a) => a.owner === X && a.beats.some((b) => b.story_time >= T)).map((a) => a.id);
  const decoys = xScenes.filter((i) => scenes[i].story_time < T).sort((a, b) => a - b).map((i) => scenes[i].id);

  const project = { id: uuid(), name: `Synthetic saga (${label ?? `${words} words`}, seed ${seed})` };
  const saga = {
    project,
    marker: SYNTHETIC_MARKER,
    books: [...new Set(chapters.map((c) => c.book))].map((b) => ({ book: b, title: `Book ${b}` })),
    chapters,
    scenes: scenes.map(({ id, chapter_id, book, position, title, story_time, content, words: w }) => ({ id, chapter_id, book, position, title, story_time, content, words: w })),
  };
  const answers = {
    seed, words: scenes.reduce((a, x) => a + x.words, 0), scenes: S, cast,
    flashbacks: scenes.filter((x) => x.flashback).map((x) => x.id),
    entity_scenes,
    knowledge, uses,
    arcs,
    change: {
      text: `${X} is gone from story time ${T} onward: absent from every scene set at or after it, and tells no one anything from then on.`,
      entity: X, from_story_time: T,
      affected: {
        layer1_scenes: layer1, // X appears at or after T
        layer2_scenes: layer2, // a character acts on what only X could have told them after T
        arcs: affectedArcs, // X's arcs with a beat at or after T
      },
      not_affected: {
        scenes: decoys, // X appears, but set before T (the decoy flashback among them)
        standing_lesson_uses: uses.filter((u) => u.lesson === 'before').map((u) => u.scene_id).filter((id) => !layer1.includes(id)), arcs: arcs.filter((a) => a.owner === X && !affectedArcs.includes(a.id)).map((a) => a.id), decoy_flashback: decoy.id },
    },
  };
  return { saga, answers };
}

// ---------------------------------------------------------------- the command line
function cli(argv) {
  const arg = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt; };
  const out = arg('out', 'synthetic-out'), seed = arg('seed', 'synthetic-saga-1'), size = arg('size', 'all');
  const books = Number(arg('books', 5));
  const runs = arg('words') ? [[`${arg('words')}w`, Number(arg('words'))]] : size === 'all' ? Object.entries(SIZES) : [[size, SIZES[size]]];
  for (const [name, words] of runs) {
    if (!words) throw new Error(`Unknown size ${name}: use current, 2x, 10x, all, or --words N.`);
    const t0 = Date.now();
    const { saga, answers } = makeSaga({ words, seed, books, label: name });
    const dir = join(out, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'saga.json'), JSON.stringify(saga));
    writeFileSync(join(dir, 'answers.json'), JSON.stringify(answers, null, 1));
    const c = answers.change.affected;
    console.log(`${name}: ${answers.words} words, ${answers.scenes} scenes, ${saga.chapters.length} chapters, ${saga.books.length} books, ` +
      `${answers.arcs.length} arcs, ${answers.knowledge.length} lessons, ${answers.flashbacks.length} flashbacks; change hits ` +
      `${c.layer1_scenes.length} + ${c.layer2_scenes.length} scenes, ${c.arcs.length} arc(s) -> ${dir} (${Date.now() - t0} ms)`);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) cli(process.argv.slice(2));
