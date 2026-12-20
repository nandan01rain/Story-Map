// Shared by the R5 suites: a database with every migration R5 stands on, and proposals put in the way the server puts
// them. In memory only. Not a suite itself.
import fs from 'node:fs';
import { freshDb, R3, sqlFile } from './r3_db.mjs';

export const R4 = '20261220_query_layer.sql', R5 = '20261220b_arcs.sql';
const ROOT = new URL('../', import.meta.url);
export const read = (f) => fs.readFileSync(new URL(f, ROOT), 'utf8');

/** Everything R5 needs, and R5 itself unless told otherwise. */
export async function arcsDb({ r5 = true } = {}) {
  const db = await freshDb();
  await db.exec(sqlFile(R3));
  // The one function R4 needs from the rulings migration, cut out of it.
  await db.exec(sqlFile('20261210b_rulings.sql').match(/create or replace function public\.retired_term_pattern[\s\S]*?\$fn\$;/)[0]);
  await db.exec(sqlFile(R4));
  if (r5) await db.exec(sqlFile(R5));
  return db;
}

/** Put proposals in as one pass over `scenes` ([{type, id}]), through the same two functions the server uses. */
export async function propose(db, { project, branch = null, part = 'B1', model = 'stand-in:m', scenes, arcs }) {
  const { rows } = await db.query(`select r.source_type as type, r.source_id as id, r.source_hash as hash from reading_sources($1) r
    where r.source_id in (select (x ->> 'id')::uuid from jsonb_array_elements($2::jsonb) x)`, [project, JSON.stringify(scenes)]);
  const { rows: [c] } = await db.query('select claim_arc_pass($1, $2, $3, $4, $5::jsonb, 100) as id', [project, branch, part, model, JSON.stringify(rows)]);
  if (!c.id) return { busy: true };
  const n = arcs.reduce((sum, a) => sum + a.beats.length, 0);
  const { rows: [r] } = await db.query('select record_arcs($1::jsonb) as r', [JSON.stringify({ project_id: project, branch_id: branch, pass_id: c.id, model, scenes: rows, arcs, found: n, kept: n, discarded: 0, reasons: {}, input_tokens: 10, output_tokens: 5 })]);
  return { ...r.r, pass: c.id };
}
