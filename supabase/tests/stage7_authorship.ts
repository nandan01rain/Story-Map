// Stage 7, the authorship line (handoff §63): it may fix, never add. Against a fake database, no key.
//   - the "done when" of the brief: an edit adding a sentence is refused with the plain message, a
//     comma fix goes through, and an assistant reply pasted into a scene is marked;
//   - the server's and the phone's polish rules agree on every case;
//   - the server, the phone and the web kit fingerprint text identically.
// Run: cd supabase/tests; npx deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net stage7_authorship.ts
// (--sloppy-imports: the phone's files import each other without the .ts extension.)
import * as lib from '../functions/assistant/library.ts';
import { AGENT_TOOLS, runTool, toolSpecs } from '../functions/assistant/tools.ts';
import { MAX_INSERTED_WORDS, MAX_NET_ADDED_WORDS } from '../functions/assistant/proposals.ts';
import { checkPolish as serverCheck } from '../functions/assistant/polish.ts';
import { POLISH_LIMITS, checkPolish as phoneCheck } from '../../mobile/src/lib/polish.ts';
import * as serverFp from '../functions/assistant/fingerprint.ts';
import * as phoneFp from '../../mobile/src/lib/fingerprint.ts';
import * as rules from '../../mobile/src/lib/provenanceRules.ts';

// The web kit is a plain script: run it against a stand-in window.
const kitSrc = await Deno.readTextFile(new URL('../../provenance-kit.js', import.meta.url));
const win: Record<string, any> = {};
new Function('window', 'globalThis', kitSrc)(win, win);
const kit = win.Provenance;

let pass = 0, fail = 0;
const ok = (c: boolean, label: string, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };

// ---- a fake project: one chapter, one scene --------------------------------------------------
const CHAPTER = 'The river ran cold under the bridge , and the boat turned slowly. She watched it go.';
const SCENE = '## The crossing\n\nThe ferry waited at the bank. Nobody spoke.';
const queued: any[] = [];
const data: Record<string, any[]> = {
  chapters: [{ id: 'c1', book: 0, act: 1, order: 1, title: 'At the bridge', status: 'draft', content: CHAPTER, notes: '', annotations: [] }],
  treatments: [{ id: 's1', title: 'The crossing', position: 1, became_type: null, became_id: null }],
  treatment_versions: [{ id: 'v1', treatment_id: 's1', content: SCENE, status: 'live', created_at: '2026-12-01' }],
  sticky_notes: [{ id: 'pg1', content: 'a page of my own words', became_type: null }],
};
const supabase = {
  from(table: string) {
    let inserted: any = null;
    const q: any = {
      select() { return q; }, eq() { return q; }, order() { return q; }, in() { return q; },
      insert(row: any) { inserted = row; if (table === 'assistant_proposals') queued.push(row); return q; },
      single() { return Promise.resolve(inserted ? { data: { id: 'prop' + queued.length }, error: null } : { data: (data[table] ?? [])[0] ?? null, error: null }); },
      then(res: any) { return res({ data: data[table] ?? [], error: null }); },
    };
    return q;
  },
};
const ctx = { supabase, projectId: 'p', userId: 'u', agent: 'daedalus', embedQuery: async () => [], proposals: [] } as unknown as lib.ToolContext;
const edit = (target_type: string, target: string, find: string, replace: string) =>
  runTool(ctx, 'propose_text_edit', { target_type, target, find, replace, summary: 's', rationale: 'r' });

console.log('Done when (the brief)');
{
  const r = await edit('chapter', 'c1', 'She watched it go.', 'She watched it go. The water took the light with it.');
  ok(r.isError && /^Not proposed:/.test(r.text) && /starts a new sentence/.test(r.text) && /Describe the problem in your reply instead/.test(r.text),
    'an edit adding a sentence is refused, with the plain message', r.text);
  ok(queued.length === 0, 'and nothing is queued');
  const c = await edit('chapter', 'c1', 'bridge , and the boat', 'bridge, and the boat');
  ok(!c.isError && /^Proposed/.test(c.text) && queued.length === 1, 'a comma fix goes through', c.text);
}
{
  const reply = 'The ferry waits because the ferryman is afraid of the far bank, and the silence is how the scene shows it without saying so.';
  const outputs = [{ hashes: serverFp.fingerprint(reply), created_at: '2026-12-10T09:00:00Z' }];
  const pasted = 'Here I paste: ' + reply;
  const before = SCENE, after = SCENE + '\n' + pasted;
  const ins = rules.insertedText(before, after);
  ok(ins.length >= rules.PASTE_THRESHOLD, `on the phone, one change inserting ${ins.length} characters is a paste (threshold ${rules.PASTE_THRESHOLD})`);
  const mark = rules.markFor(ins, outputs);
  ok(mark.kind === 'ai_text' && mark.matched_at === '2026-12-10T09:00:00Z' && mark.text === ins, 'pasting an assistant reply into a scene is marked as assistant text, with when', JSON.stringify(mark).slice(0, 160));
  const webMark = kit.markFor(pasted, outputs);
  ok(webMark.kind === 'ai_text' && webMark.share === mark.share, 'and the web marks it the same', JSON.stringify(webMark).slice(0, 120));
  const own = rules.markFor('I wrote this paragraph myself in another file and I am bringing it across now, word for word, at last.', outputs);
  ok(own.kind === 'pasted_unknown' && !('matched_at' in own), 'a large paste that matches no reply is "pasted, source unknown"');
  ok(rules.insertedText('abc', 'abXc') === 'X' && rules.insertedText('abc', 'abc') === '' && rules.insertedText('', 'hello') === 'hello', 'insertedText finds what one change inserted');
  ok(rules.insertedText(SCENE, SCENE + ' word').length < rules.PASTE_THRESHOLD, 'typing a word is not a paste');
  ok(rules.typedShare({ typed: 90, pasted: 5, ai_pasted: 5, polished: 0, marks: [] }) === 0.9 && rules.typedShare({ typed: 0, pasted: 0, ai_pasted: 0, polished: 0, marks: [] }) === null, 'the typed share, and none before anything is added');
}

console.log('\nThe limits, as the writer set them');
ok(MAX_INSERTED_WORDS === 3 && MAX_NET_ADDED_WORDS === 2, 'named constants in proposals.ts: 3 inserted, 2 net added');
ok(POLISH_LIMITS.maxInsertedWords === MAX_INSERTED_WORDS && POLISH_LIMITS.maxNetAddedWords === MAX_NET_ADDED_WORDS, "the phone's copy uses the same numbers");
ok(kit.PASTE_THRESHOLD === 80 && rules.PASTE_THRESHOLD === 80, 'paste threshold 80 characters on the phone and the web');

console.log('\nFix, not add: case by case (server and phone must agree)');
const L = { maxInsertedWords: MAX_INSERTED_WORDS, maxNetAddedWords: MAX_NET_ADDED_WORDS };
const cases: [string, string, string, boolean][] = [
  ['a comma', 'He ran , and she followed.', 'He ran, and she followed.', true],
  ['a spelling', 'The bridge was recieved well.', 'The bridge was received well.', true],
  ['a tense slip', 'She walks to the door and opened it.', 'She walked to the door and opened it.', true],
  ['a repeated word', 'He was was tired.', 'He was tired.', true],
  ['clearer order, same words', 'Slowly the boat turned.', 'The boat turned slowly.', true],
  ['a capital at a sentence start', 'they left. he stayed.', 'they left. He stayed.', true],
  ['a missing article (one word)', 'She opened door.', 'She opened the door.', true],
  ['a new sentence', 'He left.', 'He left. It was raining.', false],
  ['four new words', 'He left the room.', 'He left the warm and quiet room.', false],
  ['three words, three longer', 'He left the room.', 'He left the room very very quickly.', false],
  ['a new name', 'He met him at the gate.', 'He met Marcus at the gate.', false],
  ['a new image', 'The sky was grey.', 'The sky was grey as old pewter.', false],
  ['reaching across sentences', 'He left. She stayed.', 'He left, she stayed.', false],
  ['splitting a sentence', 'He left and she stayed.', 'He left. She stayed.', false],
  ['dialogue added', 'He turned.', 'He turned. "Go," he said.', false],
  // The limits bound SIZE, not meaning: two new words inside a sentence pass. Recorded here so it is
  // known, not hidden; the writer still accepts or rejects every edit, and sees the before and after.
  ['a two-word image (inside the limits: passes)', 'The sky was grey.', 'The sky was grey as pewter.', true],
];
for (const [label, find, replace, expect] of cases) {
  const s = serverCheck(find, replace, L), p = phoneCheck(find, replace, POLISH_LIMITS);
  ok(s.ok === expect && p.ok === expect, `${expect ? 'allowed' : 'refused'}: ${label}`, JSON.stringify(s));
}

console.log('\nNothing else writes prose');
ok(!AGENT_TOOLS.icarus.includes('propose_text_edit'), 'the librarian has no text edit at all');
const sceneSpec = toolSpecs('daedalus').find((t) => t.name === 'propose_new_scene') as any;
ok(sceneSpec && !('content' in sceneSpec.input_schema.properties), 'propose_new_scene takes no content');
{
  const n0 = queued.length;
  const r = await runTool(ctx, 'propose_new_scene', { content: '## A drafted scene\n\nShe crossed the river and wept.', summary: 's', rationale: 'r' });
  const p = queued[n0];
  ok(!r.isError && p && p.payload.content === '' && p.payload.template === true, 'a new scene is queued as an empty template, whatever the model sent', JSON.stringify(p?.payload));
}
const textSpec = toolSpecs('daedalus').find((t) => t.name === 'propose_text_edit') as any;
ok(/never add/.test(textSpec.description) && /at most 3 words/.test(textSpec.description), 'the edit tool tells the model the rule and the limits', textSpec.description.slice(0, 120));

console.log('\nOne fingerprint everywhere');
const samples = ['', 'One two three.', 'The river ran cold under the bridge, and the boat turned slowly; she watched it go — and didn’t follow.', 'Déjà vu: naïve café, résumé.'];
for (const t of samples) {
  const a = serverFp.fingerprint(t), b = phoneFp.fingerprint(t), c = kit.fingerprint(t);
  ok(JSON.stringify(a) === JSON.stringify(b) && JSON.stringify(a) === JSON.stringify(c), `server, phone and web agree on ${JSON.stringify(t.slice(0, 24))}`, `${a} / ${b} / ${c}`);
}
ok(serverFp.fingerprint('The Boat, turned!').join() === serverFp.fingerprint('the boat turned').join(), 'case and punctuation do not change it');
ok(serverFp.fingerprint('x '.repeat(40)).every((h) => Number.isSafeInteger(h)), 'every hash travels as a safe JSON number');

console.log(`\n${pass} passed, ${fail} failed`);
Deno.exit(fail ? 1 : 0);
