// Proves the 2026-12-11 cleanup (handoff §61) cannot drop a chapter or page that truly belongs to the
// project, using the exact rules the stores run (mobile/src/lib/projectScope.ts). The store's fetch
// sequence -- cut memory to the project, paint from the cache, merge the server's answer with this
// project's unsent rows, write the cache -- is reproduced step for step from chapterStore.fetchChapters
// (pageStore.fetchPages is the same shape). Run: node scripts/test-project-scope.ts
import { ownRows, unsentRows, type Scoped } from '../mobile/src/lib/projectScope.ts';

type Row = Scoped & { title: string };
type Phone = { mem: Row[]; cache: Record<string, Row[]>; outbox: Row[] };
const SAGA = 'saga-01', TRIAL = 'trial';

function fetch(ph: Phone, projectId: string, server: Row[] | null /* null = offline */) {
  if (ph.mem.some((r) => r.project_id !== projectId)) ph.mem = ownRows(ph.mem, projectId);
  if (ph.mem.length === 0) { const cached = ph.cache[projectId]; if (cached) ph.mem = ownRows(cached, projectId); }
  if (!server) return; // offline: keeps what the cache painted
  const rows = server.filter((r) => r.project_id === projectId); // .eq('project_id', projectId)
  const local = new Map(ownRows(ph.mem, projectId).map((r) => [r.id, r]));
  const seen = new Set(rows.map((r) => r.id));
  const merged = rows.map((r) => local.get(r.id) ?? r);
  ph.mem = [...merged, ...unsentRows(ph.mem, seen, projectId)];
  ph.cache[projectId] = ph.mem;
}
function create(ph: Phone, projectId: string, id: string) {
  const row = { id, project_id: projectId, title: id };
  ph.mem = [...ph.mem, row];
  ph.cache[projectId] = ownRows(ph.mem, projectId);
  ph.outbox.push(row); // enqueue: never filtered by any of the above
}
const flush = (ph: Phone, db: Row[]) => { db.push(...ph.outbox); ph.outbox = []; };
const shown = (ph: Phone, projectId: string) => ownRows(ph.mem, projectId).map((r) => r.id).sort().join(',');

let pass = 0, fail = 0;
const ok = (c: boolean, label: string, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };

console.log('A chapter written offline in Saga-01 survives every move');
{
  const db: Row[] = [{ id: 's1', project_id: SAGA, title: 'Saga one' }, { id: 't1', project_id: TRIAL, title: 'Trial one' }];
  const ph: Phone = { mem: [], cache: {}, outbox: [] };
  fetch(ph, SAGA, db);
  create(ph, SAGA, 'new-offline');                       // written on a plane
  ok(shown(ph, SAGA) === 'new-offline,s1', 'shown in Saga-01 straight away');
  fetch(ph, SAGA, db);                                   // the server has not seen it
  ok(shown(ph, SAGA) === 'new-offline,s1', 'kept when the server does not list it');
  fetch(ph, TRIAL, null);                                // open the trial project, offline
  ok(ph.mem.every((r) => r.project_id === TRIAL), 'the trial project shows only its own');
  fetch(ph, SAGA, null);                                 // back to Saga-01, still offline
  ok(shown(ph, SAGA) === 'new-offline,s1', 'back in Saga-01 offline: still there (from the cache)', shown(ph, SAGA));
  fetch(ph, TRIAL, db); fetch(ph, SAGA, db);             // online, not yet sent
  ok(shown(ph, SAGA) === 'new-offline,s1', 'online but unsent: still there');
  ok(ph.outbox.length === 1 && ph.outbox[0].id === 'new-offline', 'the outbox still holds it -- no switch touched it');
  flush(ph, db); fetch(ph, SAGA, db);
  ok(shown(ph, SAGA) === 'new-offline,s1' && ph.mem.filter((r) => r.id === 'new-offline').length === 1, 'sent: listed once, by the server');
}

console.log('\nThe leak itself is gone, and its leftovers are cleaned');
{
  const db: Row[] = [{ id: 's1', project_id: SAGA, title: 'Saga one' }, { id: 't1', project_id: TRIAL, title: 'Trial one' }, { id: 't2', project_id: TRIAL, title: 'Trial two' }];
  const ph: Phone = { mem: [], cache: {}, outbox: [] };
  fetch(ph, TRIAL, db); fetch(ph, SAGA, db);
  ok(shown(ph, SAGA) === 's1' && ph.mem.length === 1, 'opening Saga-01 after the trial project: only Saga-01', JSON.stringify(ph.mem));
  // A phone still carrying the old bug's state: trial chapters in Saga-01's cache and in memory,
  // beside a Saga-01 chapter that really is unsent.
  const polluted: Phone = {
    mem: [{ id: 't1', project_id: TRIAL, title: '' }, { id: 's-unsent', project_id: SAGA, title: '' }],
    cache: { [SAGA]: [{ id: 's1', project_id: SAGA, title: '' }, { id: 't1', project_id: TRIAL, title: '' }, { id: 't2', project_id: TRIAL, title: '' }, { id: 's-unsent', project_id: SAGA, title: '' }] },
    outbox: [{ id: 's-unsent', project_id: SAGA, title: '' }],
  };
  fetch(polluted, SAGA, db);
  ok(shown(polluted, SAGA) === 's-unsent,s1' && !polluted.mem.some((r) => r.project_id === TRIAL), 'old leftovers in memory: trial chapters gone, the unsent Saga-01 one kept', JSON.stringify(polluted.mem));
  ok(!polluted.cache[SAGA].some((r) => r.project_id === TRIAL), "Saga-01's cache is rewritten clean");
  const cold: Phone = { mem: [], cache: { [SAGA]: [{ id: 's1', project_id: SAGA, title: '' }, { id: 't1', project_id: TRIAL, title: '' }, { id: 's-unsent', project_id: SAGA, title: '' }] }, outbox: [] };
  fetch(cold, SAGA, null);
  ok(shown(cold, SAGA) === 's-unsent,s1' && cold.mem.length === 2, 'old leftovers in the cache, opened offline: trial gone, unsent Saga-01 kept', JSON.stringify(cold.mem));
}

console.log('\nThe rules on their own');
const rows: Row[] = [{ id: 'a', project_id: SAGA, title: '' }, { id: 'b', project_id: TRIAL, title: '' }, { id: 'c', project_id: SAGA, title: '' }];
ok(ownRows(rows, SAGA).map((r) => r.id).join() === 'a,c', 'ownRows keeps the project, in order');
ok(unsentRows(rows, new Set(['a']), SAGA).map((r) => r.id).join() === 'c', 'unsentRows: this project, not listed by the server');
ok(unsentRows(rows, new Set(), TRIAL).map((r) => r.id).join() === 'b', 'and the same for any project');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
