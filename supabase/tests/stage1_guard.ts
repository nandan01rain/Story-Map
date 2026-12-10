// Stage 1: the code guard in library.ts, against a fake database that has NOT had
// 20261210_retired_versions.sql (so the search functions refuse p_include_history, as the live one
// does today). Run: cd supabase/tests; npx deno@2.9.6 run --allow-read --allow-env --allow-net stage1_guard.ts
import * as lib from '../functions/assistant/library.ts';

const docs = [
  { id: 'd1', project_id: 'p', title: 'Master Bible', type: 'Master Bible', content: 'The bronze gate opens at dawn.' },
  { id: 'd2', project_id: 'p', title: 'Older drafts · the gate', type: 'Archive', content: 'The obsidian lantern key opens it.' },
];
const treatments = [{ id: 't1', project_id: 'p', title: 'River', position: 1 }, { id: 't2', project_id: 'p', title: 'Ferry', position: 2 }];
const versions = [
  { id: 'v1', project_id: 'p', treatment_id: 't1', content: 'The river crossing at night.', status: 'live', created_at: '2026-01-01' },
  { id: 'v2', project_id: 'p', treatment_id: 't2', content: 'The quicksilver ferryman waits.', status: 'stale', created_at: '2026-01-01' },
];
const tables: Record<string, unknown[]> = { documents: docs, treatments, treatment_versions: versions };

// The OLD functions: unfiltered, no `retired` column, and no p_include_history argument.
const words = [
  { kind: 'document', id: 'd2', title: 'Older drafts · the gate', snippet: 'The <mark>obsidian lantern</mark> key', status: null },
  { kind: 'treatment', id: 'v2', parent_id: 't2', title: 'Ferry', snippet: '<mark>quicksilver</mark>', status: 'stale' },
  { kind: 'document', id: 'd1', title: 'Master Bible', snippet: 'The <mark>bronze gate</mark>', status: null },
];
const chunks = [
  { source_type: 'document', source_id: 'd2', source_title: 'Older drafts · the gate', content: 'The obsidian lantern key opens it.' },
  { source_type: 'scene', source_id: 't2', source_title: 'Ferry', content: 'The quicksilver ferryman waits.' },
  { source_type: 'document', source_id: 'd1', source_title: 'Master Bible', content: 'The bronze gate opens at dawn.' },
  { source_type: 'scene', source_id: 't1', source_title: 'River', content: 'The river crossing at night.' },
];
const calls: string[] = [];
const supabase = {
  from: (t: string) => ({ select: () => ({ eq: () => Promise.resolve({ data: tables[t] ?? [], error: null }) }) }),
  rpc: (name: string, args: Record<string, unknown>) => {
    calls.push(`${name}(${Object.keys(args).includes('p_include_history') ? 'new' : 'old'})`);
    if ('p_include_history' in args) return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    return Promise.resolve({ data: name === 'search_everything' ? words : chunks, error: null });
  },
};
// deno-lint-ignore no-explicit-any
const ctx: any = { supabase, projectId: 'p', userId: 'u', agent: 'icarus', embedQuery: () => Promise.resolve([0]), proposals: [] };

let pass = 0, fail = 0;
const ok = (c: boolean, label: string, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };
const has = (text: string, s: string) => text.includes(s);

const k0 = await lib.keywordSearch(ctx, { query: 'x' });
ok(!has(k0, 'obsidian') && !has(k0, 'quicksilver') && has(k0, 'bronze'), 'keyword_search: history left out by default', k0);
const k1 = await lib.keywordSearch(ctx, { query: 'x', include_history: true });
ok(has(k1, 'obsidian') && has(k1, 'quicksilver') && (k1.match(/RETIRED/g) ?? []).length === 2 && !/Master Bible\s+\[RETIRED/.test(k1), 'keyword_search with include_history: both old items, both marked, the current one not', k1);
const s0 = await lib.searchLibrary(ctx, { query: 'x' });
ok(!has(s0, 'obsidian') && !has(s0, 'quicksilver') && has(s0, 'bronze') && has(s0, 'river'), 'search_library: history left out by default', s0);
const s1 = await lib.searchLibrary(ctx, { query: 'x', include_history: true });
ok(has(s1, 'obsidian') && has(s1, 'quicksilver') && (s1.match(/RETIRED/g) ?? []).length === 2, 'search_library with include_history: marked', s1);
const l0 = await lib.listDocuments(ctx, {});
ok(!has(l0, 'Older drafts') && has(l0, '1 retired document left out'), 'list_documents: retired left out, and says so', l0);
ok(has(await lib.listDocuments(ctx, { include_history: true }), 'Older drafts · the gate  (34 chars)  [RETIRED'), 'list_documents with include_history: listed and marked');
let refused = '';
try { await lib.readDocument(ctx, { document: 'Older drafts · the gate' }); } catch (e) { refused = (e as Error).message; }
ok(/is retired/.test(refused), 'read_document on a retired document: refused, saying it is history', refused);
ok(has(await lib.readDocument(ctx, { document: 'Older drafts · the gate', include_history: true }), 'obsidian'), 'read_document with include_history: readable');
const sc0 = await lib.listScenes(ctx, {});
ok(has(sc0, 'River') && !has(sc0, 'Ferry'), 'list_scenes: a sketch with only set-aside versions left out', sc0);
ok(has(await lib.listScenes(ctx, { include_history: true }), 'Ferry  [SET ASIDE'), 'list_scenes with include_history: listed and marked');
ok(calls.includes('search_everything(new)') && calls.includes('search_everything(old)'), 'tried the new signature, fell back to the old one');

console.log(`\n${pass} passed, ${fail} failed`);
Deno.exit(fail ? 1 : 0);
