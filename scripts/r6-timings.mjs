// How long a check takes as the saga grows (impact build R6). Synthetic text, an in-memory Postgres, through row-level
// security as a signed-in account. Prints medians and worsts in milliseconds; proves nothing by itself.
//   node --experimental-transform-types --no-warnings scripts/r6-timings.mjs [words ...]     (repo root)
import { chunkText } from '../supabase/functions/assistant/chunk.ts';
import { impactStart } from '../supabase/functions/assistant/impact.ts';
import { actAs, fakeSupabase, P, U } from '../supabase/tests/r3_db.mjs';
import { readyDb, storyIn } from '../supabase/tests/r6_db.mjs';

const sizes = process.argv.slice(2).map(Number).filter(Boolean);
for (const words of sizes.length ? sizes : [65_000, 130_000, 650_000]) {
  const db = await readyDb(), { saga, answers, named } = await storyIn(db, { words, seed: 'r6-timings', books: 5 });
  // Every scene in the meaning index, so that the coverage has all of them to hold against their texts.
  for (const s of saga.scenes) for (const c of chunkText(s.content)) {
    const v = new Array(1024).fill(0); v[(s.index ?? c.content.length) % 1024] = 1; v[c.content.length % 1023] += 0.5;
    await db.query("insert into content_chunks (user_id, project_id, source_type, source_id, source_title, chunk_index, content, content_hash, embedding) values ($1, $2, 'scene', $3, '', $4, $5, 'h', $6::vector)", [U, P, s.id, c.index, c.content, `[${v.join(',')}]`]);
  }
  // A real server keeps statistics on its tables and plans by them; this one has to be told to, as Postgres's own housekeeping would.
  await db.exec('reset role'); await db.exec('analyze'); await actAs(db, U);
  const q = async (sql, params) => (await db.query(sql, params)).rows;
  const { text, from_story_time: T } = answers.change, label = 'Character-017', X = named(label);
  const change = (await q('select save_change($1::jsonb) as id', [JSON.stringify({ project_id: P, words: text, names: [{ id: X, label, how: 'gone' }], terms: [], applies_from: 'time', applies_from_story_time: T })]))[0].id;
  const ctx = { supabase: fakeSupabase(db), userId: U, meta: {}, store: { get: async () => null, put: async () => {} }, secret: 'x'.repeat(40) };
  const start = async () => { const r = await impactStart({ projectId: P, changeId: change, assistant: false }, ctx); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); return r.body; };
  const first = await start();
  const asks = {
    'the whole first step (exact lookups, saved)': start,
    'change_scenes': () => q('select * from change_scenes($1, null, $2::uuid[], $3)', [P, [X], T]),
    'change_lessons': () => q('select * from change_lessons($1, null, $2::uuid[], $3)', [P, [X], T]),
    'change_terms, one name': () => q('select * from change_terms($1, null, $2::text[], $3)', [P, [label], T]),
    'arcs_for_check, one character': () => q('select * from arcs_for_check($1, null, $2, $3, null, true)', [P, X, T]),
    'change_texts, 200 scenes': () => q('select * from change_texts($1, $2::uuid[], $3)', [P, saga.scenes.slice(0, 200).map((s) => s.id), T]),
    'change_coverage': () => q('select change_coverage($1, null, $2)', [P, T]),
    'changes_list': () => q('select * from changes_list($1, null)', [P]),
    'impact_flags': () => q('select * from impact_flags($1, null, $2)', [P, change]),
  };
  console.log(`\n${saga.scenes.reduce((n, s) => n + s.content.split(/\s+/).length, 0).toLocaleString('en-US')} words, ${saga.scenes.length} scenes, ${answers.arcs.length} arcs. The check raised ${first.flags} flags and left ${first.pieces} things to ask a model about.`);
  for (const [name, run] of Object.entries(asks)) {
    const took = [];
    for (let i = 0; i < 6; i++) { const t = performance.now(); await run(); took.push(performance.now() - t); }
    took.sort((a, b) => a - b);
    console.log(`  ${name.padEnd(46)} ${Math.round(took[3])} (${Math.round(took[5])})`);
  }
  await db.close();
}
