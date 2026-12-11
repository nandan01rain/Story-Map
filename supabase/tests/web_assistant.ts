// The web assistant step (handoff §64): the browser's copies of the assistant's rules agree with
// the server's and the phone's, and the two rules the writer set for organising proposals hold on
// the server -- no model-written storyboard notes; a character's card values only in the source's
// own words. Run (--sloppy-imports because it imports the phone's extensionless modules):
//   cd supabase/tests; npx -y deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net web_assistant.ts
import * as serverPolish from '../functions/assistant/polish.ts';
import * as serverVerbatim from '../functions/assistant/verbatim.ts';
import * as serverModels from '../functions/assistant/models.ts';
import * as prop from '../functions/assistant/proposals.ts';
import type { ToolContext } from '../functions/assistant/library.ts';
import { AGENT_TOOLS, runTool, toolSpecs } from '../functions/assistant/tools.ts';
import * as phonePolish from '../../mobile/src/lib/polish.ts';
import * as phoneVerbatim from '../../mobile/src/lib/verbatim.ts';
import { insertedText as phoneInserted } from '../../mobile/src/lib/provenanceRules.ts';
import * as phoneModels from '../../mobile/src/lib/assistantModels.ts';
await import('../../assistant-kit.js');
// deno-lint-ignore no-explicit-any
const web = (globalThis as any).AssistantKit;

let pass = 0, fail = 0;
const ok = (c: boolean, label: string, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

console.log('The browser copy agrees with the server and the phone');
const polishCases: [string, string][] = [
  ['He walk to the river.', 'He walked to the river.'],
  ['She said, "come here".', 'She said, "Come here."'],
  ['The the boat drifted.', 'The boat drifted.'],
  ['grey', 'grey as pewter'],
  ['He ran. She stayed.', 'He ran, and she stayed.'],
  ['He ran.', 'He ran. She followed him to the water.'],
  ['The ferryman waited', 'The ferryman Kal waited'],
  ['he looked up', 'He looked up'],
  ['It was cold, it was dark.', 'It was cold; it was dark.'],
  ['Its wings were wet.', "It's wings were wet."],
  ['a long, long, long road', 'a long road'],
  ['They had went home', 'They had gone home'],
  ['He spoke softly to her', 'He spoke softly and slowly to her in the dark'],
  ['Wait.', 'Wait!'],
  ['The light faded', 'The light faded and a bell rang somewhere far off'],
  ['recieve', 'receive'],
];
let polishAgree = true;
for (const [f, r] of polishCases) {
  const a = serverPolish.checkPolish(f, r, { maxInsertedWords: prop.MAX_INSERTED_WORDS, maxNetAddedWords: prop.MAX_NET_ADDED_WORDS });
  const b = phonePolish.checkPolish(f, r, phonePolish.POLISH_LIMITS);
  const c = web.checkPolish(f, r, web.POLISH_LIMITS);
  if (!same(a, b) || !same(a, c)) { polishAgree = false; console.log('    differs on', f, '->', r, a, b, c); }
}
ok(polishAgree, `checkPolish: one answer on all ${polishCases.length} cases, server = phone = web`);
ok(same(web.POLISH_LIMITS, phonePolish.POLISH_LIMITS) && web.POLISH_LIMITS.maxInsertedWords === prop.MAX_INSERTED_WORDS && web.POLISH_LIMITS.maxNetAddedWords === prop.MAX_NET_ADDED_WORDS,
  'the limits are the same numbers everywhere (3 inserted, 2 net)');

const bible = `# Character A\n\n**Age:** 34\n**Eyes:** grey, like river stone\n\nA quiet listener who keeps the ferry's ledger.\nShe never crosses at night.`;
const verbatimCases: [string, string, boolean][] = [
  [bible, '34', true],
  [bible, 'Age 34', true],
  [bible, 'grey, like river stone', true],
  [bible, 'Grey like river stone', true],
  [bible, "keeps the ferry's ledger", true],
  [bible, 'keeps the ferry’s ledger', true],
  [bible, 'She never crosses at night', true],
  [bible, 'never crosses after dark', false],
  [bible, 'grey eyes', false],
  [bible, 'river stone grey', false],
  [bible, 'a quiet, careful listener', false],
  [bible, '—', false],
  [bible, '', false],
];
let verbAgree = true, verbRight = true;
for (const [src, v, want] of verbatimCases) {
  const a = serverVerbatim.findWords(src, v), b = phoneVerbatim.findWords(src, v), c = web.findWords(src, v);
  if (!same(a, b) || !same(a, c)) { verbAgree = false; console.log('    differs on', v, a, b, c); }
  if (!!a !== want) { verbRight = false; console.log('    wrong on', JSON.stringify(v), 'got', !!a, 'want', want); }
}
ok(verbAgree, `findWords: one answer on all ${verbatimCases.length} cases, server = phone = web`);
ok(verbRight, 'word for word means the same words in order: case, punctuation and markdown ignored; paraphrase, reorder and summary refused');
const found = web.findWords(bible, 'grey, like river stone');
ok(found && found.quote === 'grey, like river stone' && found.before.endsWith('**Eyes:** '), 'it returns the bible\'s own line, in place, to show the writer');
ok(web.CARD_LINE === prop.CARD_LINE, 'the card line is keyed the same on server and web');

const insCases: [string, string][] = [['He walk to', 'He walked to'], ['abc', 'abc'], ['', 'new'], ['a long road', 'a road']];
ok(insCases.every(([a, b]) => web.insertedText(a, b) === phoneInserted(a, b)), 'insertedText (what an accepted fix counts as polished): web = phone');
// Stage A (handoff §65): the presets, key slots, jobs and hints are one list in three places.
for (const k of ['PRESETS', 'KEY_SLOTS', 'SLOT_LABEL', 'JOBS', 'JOB_LABEL', 'HINTS', 'HINT_NOTE', 'EMBEDDING_MODEL', 'EMBEDDING_DIMENSION'] as const) {
  ok(same(web[k], (phoneModels as any)[k]) && same(web[k], (serverModels as any)[k]), `${k}: web = phone = server`);
}
ok(web.capabilityKey('groq', 'm') === phoneModels.capabilityKey('groq', 'm') && web.capabilityKey('groq', 'm') === 'groq:m', 'a capability report is filed under the same key everywhere');
ok(web.dataNotice('Groq') === phoneModels.dataNotice('Groq'), 'the data notice reads the same on web and phone');
ok(/has\s+not confirmed/.test(web.dataNotice('Groq')) && /train/.test(web.dataNotice('Groq')), 'the data notice says the terms are unconfirmed, and names training');
ok(!('MODELS' in web) && !('MODELS' in phoneModels) && !('MODELS' in serverModels), 'no fixed model list remains anywhere: the writer types the name');

console.log('\nNo model-written storyboard notes');
ok(!AGENT_TOOLS.icarus.includes('propose_storyboard_note') && !AGENT_TOOLS.daedalus.includes('propose_storyboard_note'), 'neither agent is offered a storyboard-note tool');
ok(![...toolSpecs('icarus'), ...toolSpecs('daedalus')].some((t) => t.name === 'propose_storyboard_note') && !('proposeStoryboardNote' in prop), 'the tool and its handler are gone, not just hidden');

// A fake database: the tables proposeCharacterFields reads, and the queue it writes to.
const docs = [
  { id: 'd1', project_id: 'p', title: '04 · Character — Character A', type: 'Character Bible', content: bible, status: 'current' },
  { id: 'd2', project_id: 'p', title: 'Older draft — Character A', type: 'Archive', content: 'Age: 29. Eyes: brown.', status: 'retired' },
];
const cast = [
  { id: 'c1', project_id: 'p', name: 'Character A', document_id: 'd1', fields: {}, set_aside_at: null },
  { id: 'c2', project_id: 'p', name: 'Character B', document_id: null, fields: {}, set_aside_at: null },
  { id: 'c3', project_id: 'p', name: 'Character C', document_id: 'd1', fields: {}, set_aside_at: '2026-12-10T00:00:00Z' },
];
const fieldsTbl = [{ id: 'f1', project_id: 'p', name: 'Age', set_aside_at: null }, { id: 'f2', project_id: 'p', name: 'Eyes', set_aside_at: null }];
// deno-lint-ignore no-explicit-any
const queued: any[] = [];
const supabase = {
  from(table: string) {
    // deno-lint-ignore no-explicit-any
    let inserting: any = null;
    // deno-lint-ignore no-explicit-any
    const q: any = {
      select() { return q; }, eq() { return q; }, order() { return q; }, single() { return q; }, maybeSingle() { return q; },
      // deno-lint-ignore no-explicit-any
      insert(row: any) { inserting = row; return q; },
      // deno-lint-ignore no-explicit-any
      then(res: any) {
        if (inserting) { queued.push({ table, ...inserting }); return res({ data: { id: `prop${queued.length}` }, error: null }); }
        const data = table === 'documents' ? docs : table === 'storyboard_cast' ? cast : table === 'character_fields' ? fieldsTbl : [];
        return res({ data, error: null });
      },
    };
    return q;
  },
};
const ctx = { supabase, projectId: 'p', userId: 'u', agent: 'icarus', embedQuery: async () => [], proposals: [] } as unknown as ToolContext;
const refused = async (input: Record<string, unknown>) => { try { await prop.proposeCharacterFields(ctx, input); return ''; } catch (e) { return (e as Error).message; } };

console.log('\nA character\'s values, only in the source\'s own words');
const r1 = await prop.proposeCharacterFields(ctx, { character: 'Character A', description: 'A quiet listener who keeps the ferry\'s ledger', fields: { Age: '34', Eyes: 'grey, like river stone' }, rationale: 'From her bible.' });
const q1 = queued[queued.length - 1];
ok(/^Proposed/.test(r1) && q1 && q1.table === 'assistant_proposals' && q1.kind === 'character_fields', 'values word for word from the linked bible are queued (not applied)');
ok(q1.payload.verbatim === true && q1.payload.source_id === 'd1' && q1.payload.source_title === docs[0].title, 'the proposal names its source document');
ok(q1.payload.evidence.Age.quote === '34' && q1.payload.evidence[prop.CARD_LINE].quote === "A quiet listener who keeps the ferry's ledger", 'each value carries the line it was found on, for the writer to check');
const before = queued.length;
const m2 = await refused({ character: 'Character A', fields: { Age: '34', Eyes: 'grey eyes' }, rationale: 'x' });
ok(/Not proposed: Eyes is not word for word in "04 · Character — Character A"/.test(m2) && /never summarise/.test(m2), 'one paraphrased value refuses the whole proposal, naming it', m2);
ok(queued.length === before, 'and nothing is queued');
const m3 = await refused({ character: 'Character A', description: 'A careful, quiet keeper of the ledger', rationale: 'x' });
ok(/the card line is not word for word/.test(m3), 'a summarised card line is refused', m3);
const m4 = await refused({ character: 'Character B', fields: { Age: '34' }, rationale: 'x' });
ok(/has no character bible linked/.test(m4), 'a character with no bible, and no source named, is refused', m4);
const m5 = await refused({ character: 'Character A', source: 'Older draft — Character A', fields: { Age: '29' }, rationale: 'x' });
ok(m5 !== '' && !/^Proposed/.test(m5), 'a retired (Archive) document cannot be the source', m5);
const m6 = await refused({ character: 'Character C', fields: { Age: '34' }, rationale: 'x' });
ok(m6 !== '', 'a set-aside character cannot be written to', m6);
const r7 = await runTool({ ...ctx, agent: 'daedalus' } as ToolContext, 'propose_storyboard_note', { book: 1, title: 'x', summary: 'y', rationale: 'z' });
ok(!!r7.isError, 'calling the removed storyboard-note tool is refused');

console.log(`\n${pass} passed, ${fail} failed`);
Deno.exit(fail ? 1 : 0);
