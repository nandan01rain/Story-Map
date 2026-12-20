// How long R5's lookups take as the saga grows (impact build R5). Synthetic text, an in-memory Postgres, through
// row-level security as a signed-in account. Prints medians and worsts in milliseconds; proves nothing by itself.
//   node --experimental-transform-types --no-warnings scripts/r5-timings.mjs [words ...]     (repo root)
import { makeSaga } from './make-synthetic-saga.mjs';
import { actAs, grantAll, P, U } from '../supabase/tests/r3_db.mjs';
import { arcsDb, propose } from '../supabase/tests/r5_db.mjs';
import { loadSaga } from '../supabase/tests/synthetic_record.mjs';

const sizes = process.argv.slice(2).map(Number).filter(Boolean);
for (const words of sizes.length ? sizes : [65_000, 130_000, 650_000]) {
  const db = await arcsDb(); await grantAll(db); await actAs(db, U);
  const { saga, answers } = makeSaga({ words, seed: 'r5-timings', books: 5 });
  await loadSaga(db, saga, { project: P, user: U, as: 'treatment' });
  const q = async (sql, params) => (await db.query(sql, params)).rows;
  const arcs = answers.arcs.map((a) => ({ arc_id: null, kind: a.kind, title: a.title, owner_id: null, beats: a.beats.map((b) => ({ role: b.role, source_type: 'treatment', source_id: b.scene_id, quote: b.quote.replace(/\.$/, ''), note: '' })) }));
  const stats = async () => { await db.exec('reset role'); await db.exec('analyze'); await actAs(db, U); };
  // A real server keeps statistics on its tables and plans by them; this one has to be told to, as Postgres's own housekeeping would.
  await stats();
  // In pieces of 40 scenes, as the pass saves them.
  const saved = [];
  for (let i = 0; i < saga.scenes.length; i += 40) {
    const piece = saga.scenes.slice(i, i + 40), here = new Set(piece.map((s) => s.id));
    const mine = arcs.map((a) => ({ ...a, beats: a.beats.filter((b) => here.has(b.source_id)) })).filter((a) => a.beats.length), t0 = performance.now();
    await propose(db, { project: P, scenes: piece.map((s) => ({ type: 'treatment', id: s.id })), arcs: mine });
    saved.push(performance.now() - t0);
  }
  saved.sort((a, b) => a - b);
  const list = await q('select id from arcs where project_id = $1', [P]), lines = (await q('select count(*)::int n from arc_beats where project_id = $1', [P]))[0].n;
  await q('select decide_arcs($1, null, $2::jsonb)', [P, JSON.stringify(list.map((a) => ({ table: 'arc', id: a.id, decision: 'confirm' })))]);
  await q("update arc_beats set confirmed = true, confirmed_at = now() where project_id = $1", [P]);
  await stats();
  const owner = (await q("select id from graph_nodes where project_id = $1 and node_type = 'character' order by label limit 1", [P]))[0].id;
  const ids = JSON.stringify(saga.scenes.slice(0, 25).map((s) => ({ type: 'treatment', id: s.id })));
  const asks = {
    'arcs_list': ['select * from arcs_list($1, null)', [P]],
    'arc_counts': ['select arc_counts($1, null)', [P]],
    'arc_timeline, one arc': ['select * from arc_timeline($1, null, $2)', [P, list[0].id]],
    'arcs_for_check, one character at a time': ['select * from arcs_for_check($1, null, $2, 50)', [P, owner]],
    'arcs_for_check, everything': ['select * from arcs_for_check($1, null)', [P]],
    'arc_sources': ["select * from arc_sources($1, null, 'm')", [P]],
    'arc_scene_cards, 25 scenes': ['select arc_scene_cards($1, null, $2::jsonb)', [P, ids]],
  };
  console.log(`\n${saga.scenes.reduce((n, s) => n + s.content.split(/\s+/).length, 0).toLocaleString('en-US')} words, ${saga.scenes.length} scenes, ${list.length} arcs, ${lines} lines. Claiming and saving 40 scenes: ${Math.round(saved[saved.length >> 1])} (${Math.round(saved.at(-1))}) ms`);
  for (const [name, [sql, params]] of Object.entries(asks)) {
    const took = [];
    for (let i = 0; i < 6; i++) { const t = performance.now(); await q(sql, params); took.push(performance.now() - t); }
    took.sort((a, b) => a - b);
    console.log(`  ${name.padEnd(42)} ${Math.round(took[3])} (${Math.round(took[5])})`);
  }
  await db.close();
}
