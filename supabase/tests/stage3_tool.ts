// Stage 3: the assistants' read-only list_decisions tool (library.ts), against a fake database --
// with the record, and without it (20261211_decisions.sql unrun). Also that both agents are offered
// it and neither can write to the record. Run:
//   cd supabase/tests; npx deno@2.9.6 run --allow-read --allow-env --allow-net stage3_tool.ts
import * as lib from '../functions/assistant/library.ts';
import { AGENT_TOOLS, runTool } from '../functions/assistant/tools.ts';

const decisions = [
  { id: 'a', project_id: 'p', kind: 'ruling', subject: 'R1 — the ferryman', reason: 'The ferryman is not Kael.', decided_on: '2026-12-01', source_kind: 'ruling', source_id: 'r1', ruling_id: 'r1', quote: '', detail: {}, status: 'recorded', refers_to: null, settled_by: null },
  { id: 'b', project_id: 'p', kind: 'marked_fine', subject: 'Kael', reason: 'A flashback; the old name is right here.', decided_on: '2026-12-02', source_kind: 'chapter', source_id: 'c1', ruling_id: 'r1', quote: 'Kael at the ford.', detail: {}, status: 'recorded', refers_to: null, settled_by: null },
  { id: 'c', project_id: 'p', kind: 'undecided', subject: 'Does Kal know the river before Book Two?', reason: '', decided_on: '2026-12-03', source_kind: 'chapter', source_id: 'c1', ruling_id: null, quote: '', detail: {}, status: 'settled', refers_to: null, settled_by: 'd' },
  { id: 'd', project_id: 'p', kind: 'settled', subject: 'Does Kal know the river before Book Two?', reason: 'No: he learns it from Zia.', decided_on: '2026-12-04', source_kind: 'chapter', source_id: 'c1', ruling_id: null, quote: '', detail: {}, status: 'recorded', refers_to: 'c', settled_by: null },
  { id: 'e', project_id: 'p', kind: 'correction', subject: '', reason: 'Book Three, not Two.', decided_on: '2026-12-05', source_kind: null, source_id: null, ruling_id: null, quote: '', detail: {}, status: 'recorded', refers_to: 'd', settled_by: null },
  { id: 'f', project_id: 'p', kind: 'undecided', subject: 'Who rows the ferry?', reason: '', decided_on: '2026-12-06', source_kind: null, source_id: null, ruling_id: null, quote: '', detail: {}, status: 'open', refers_to: null, settled_by: null },
];
let missing = false;
const writes: string[] = [];
const supabase = {
  from(table: string) {
    const q: any = {
      select() { return q; }, eq() { return q; }, order() { return q; },
      insert() { writes.push(table); return q; }, update() { writes.push(table); return q; }, delete() { writes.push(table); return q; },
      then(res: any) {
        if (missing) return res({ data: null, error: { code: 'PGRST205', message: 'not found' } });
        return res({ data: table === 'decisions' ? decisions : [], error: null });
      },
    };
    return q;
  },
};
const ctx = { supabase, projectId: 'p', userId: 'u', agent: 'daedalus', embedQuery: async () => [], proposals: [] } as unknown as lib.ToolContext;
let pass = 0, fail = 0;
const ok = (c: boolean, label: string, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };

const all = await lib.listDecisions(ctx, {});
ok(all.includes('2026-12-01  [Ruling made] R1 — the ferryman — "The ferryman is not Kael."'), 'a ruling, dated, in the writer\'s words', all);
ok(all.includes('quoting: "Kael at the ford."') && all.includes('"A flashback; the old name is right here."'), 'a place marked fine with its reason and the quoted text');
ok(all.includes('(settled)') && all.includes('settled 2026-12-04: "No: he learns it from Zia."') && all.includes('correction 2026-12-05: "Book Three, not Two."'),
  'a settled question with its answer and the correction beside it');
ok(!/\n- 2026-12-04/.test(all) && !/\n- 2026-12-05/.test(all), 'settlings and corrections are not listed twice on their own');
ok(all.includes('2026-12-06  [Undecided] OPEN Who rows the ferry?'), 'an open question is marked OPEN', all);
ok(all.includes('report both -- do not choose'), 'the result tells the model to report conflicts, not decide them');
const qs = await lib.listDecisions(ctx, { kind: 'questions' });
ok(qs.includes('Who rows the ferry') && !qs.includes('Ruling made'), 'kind: questions narrows it');
ok((await lib.listDecisions(ctx, { about: 'zia' })).includes('learns it from Zia'), 'about: finds words in the answer');
ok((await lib.listDecisions(ctx, { about: 'book three' })).includes('Does Kal know'), 'about: finds words in a correction');
const r1 = await lib.listDecisions(ctx, { source_id: 'r1' });
ok(r1.includes('Ruling made') && r1.includes('Marked fine') && !r1.includes('Who rows'), 'source_id: only what concerns that ruling');
ok(writes.length === 0, 'reading wrote nothing', writes.join(','));
ok(AGENT_TOOLS.icarus.includes('list_decisions') && AGENT_TOOLS.daedalus.includes('list_decisions'), 'both agents are offered it');
ok(!Object.values(AGENT_TOOLS).flat().some((t) => /decision/.test(t) && t !== 'list_decisions'), 'no agent has any tool that writes to the record');
ok((await runTool({ ...ctx, agent: 'icarus' } as lib.ToolContext, 'add_decision', {})).isError, 'an invented write tool is refused');
missing = true;
ok((await lib.listDecisions(ctx, {})).includes('not set up yet'), 'without the migration: says so, does not fail');

console.log(`\n${pass} passed, ${fail} failed`);
Deno.exit(fail ? 1 : 0);
