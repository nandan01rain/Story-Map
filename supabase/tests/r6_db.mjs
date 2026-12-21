// Shared by the R6 suites: a database with every migration the change check stands on, the real ones in their real
// order (the meaning index, retired versions, rulings and decisions among them). In memory only. Not a suite itself.
import fs from 'node:fs';
import { vector } from '@electric-sql/pglite/vector';
import { makeSaga } from '../../scripts/make-synthetic-saga.mjs';
import { actAs, freshDb, grantAll, P, R3, sqlFile, U } from './r3_db.mjs';
import { propose, R4, R5 } from './r5_db.mjs';
import { loadSaga } from './synthetic_record.mjs';

export const R6 = '20261220c_change_check.sql';
const ROOT = new URL('../', import.meta.url);
export const read = (f) => fs.readFileSync(new URL(f, ROOT), 'utf8');
export const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];
export const all = async (db, sql, params) => (await db.query(sql, params)).rows;

/** `without` leaves one migration out. With R7=1 (or R8=1) in the environment, R6's own proofs run on top of R7's (and R8's) migration too. */
export async function changesDb({ without = '' } = {}) {
  const db = await freshDb({ extensions: { vector } });
  await db.exec(`create extension if not exists vector;
    -- Supabase's storage schema, as far as the migrations use it.
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;`);
  for (const f of ['20260924_storyboard.sql', '20261011b_storyboard_wall.sql', '20261011c_characters.sql', '20260821_assistant_retrieval.sql', '20261012_assistant_library.sql', '20261210_retired_versions.sql', '20261210b_rulings.sql', '20261211_decisions.sql', R3, R4, R5, R6, ...((process.env.R7 || process.env.R8) && !without ? ['20261221_branches.sql'] : []), ...(process.env.R8 && !without ? ['20261222_summaries.sql'] : [])]) if (f !== without) await db.exec(sqlFile(f));
  return db;
}

/**
 * The synthetic saga as a confirmed record with its planted arcs confirmed, or not (`arcs: false` leaves them waiting).
 * Gives back { saga, answers, named(name) -> id, arcIds: planted arc id -> the row's }.
 */
export async function storyIn(db, { words = 13_000, seed = 'r6', books = 2, project = P, user = U, as = 'treatment', fresh = false, arcs = true, made = null } = {}) {
  const { saga, answers } = made ?? makeSaga({ words, seed, books });
  const names = await loadSaga(db, saga, { project, user, as, fresh });
  const named = (n) => names.get(n.toLowerCase());
  const arcIds = {};
  if (!fresh) {
    await propose(db, { project, scenes: saga.scenes.map((s) => ({ type: as, id: s.id })), arcs: answers.arcs.map((a) => ({
      arc_id: null, kind: a.kind, title: a.title, owner_id: a.owner ? named(a.owner) : null,
      beats: a.beats.map((b) => ({ role: b.role, source_type: as, source_id: b.scene_id, quote: b.quote, note: '' })),
    })) });
    for (const r of await all(db, 'select id, kind, title from arcs where project_id = $1', [project])) arcIds[answers.arcs.find((a) => a.title === r.title && a.kind === r.kind)?.id] = r.id;
    if (arcs) for (const t of ['arcs', 'arc_beats']) await db.query(`update ${t} set confirmed = true where project_id = $1`, [project]);
  }
  return { saga, answers, named, arcIds };
}

/** A branch by this id, where the database knows about branches (R7). */
export const asBranch = async (db, id, project = P) => { if (process.env.R7 || process.env.R8) await db.query('insert into branches (id, project_id, name) values ($1, $2, $3)', [id, project, String(id)]); return id; };

export async function readyDb() {
  const db = await changesDb();
  await grantAll(db); // deleting is granted here, so that what stops it is the missing policy
  await actAs(db, U);
  return db;
}
