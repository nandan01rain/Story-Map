// Puts the synthetic saga (scripts/make-synthetic-saga.mjs) into a test database as a confirmed record, through R3's own
// record_reading. A perfect reader: every name, meeting and lesson the generator wrote, with its sentence as the
// quote. It stands in for a model, so what it shows is the lookups, never how well anything reads. Not a suite itself.
import { createHash, randomUUID } from 'node:crypto';

const KINDS = { Character: 'character', Place: 'location', Faction: 'faction' };
const NAME = /\b(Character|Place|Faction)-\d{3}\b/g;
const md5 = (s) => createHash('md5').update(s).digest('hex');
export const sentences = (text) => text.replace(/^⟦synthetic-saga⟧\s*/, '').split(/(?<=\.)\s+/);

/** name -> the ids of the scenes that mention it, in reading order. */
export function mentions(saga) {
  const out = {};
  for (const s of saga.scenes) for (const t of new Set(s.content.match(NAME) ?? [])) (out[t] ??= []).push(s.id);
  return out;
}

export function readScene(content) {
  const entities = new Map(), interactions = new Map(), facts = [];
  for (const q of sentences(content)) {
    for (const [name, kind] of q.matchAll(NAME)) if (!entities.has(name)) entities.set(name, { kind: KINDS[kind], name, quote: q, confidence: 0.9 });
    const met = q.match(/^(Character-\d{3}) (?:(speaks) with|(meets)|and (?=Character-\d{3} (argue))) ?(Character-\d{3})/);
    if (met && met[1] !== met[5]) {
      const type = met[2] ?? met[3] ?? met[4];
      interactions.set(`${met[1]}>${met[5]}`, { from: met[1], to: met[5], type, valence: type === 'argue' ? 'negative' : 'neutral', description: `${met[1]} ${type} ${met[5]}`, quote: q, confidence: 0.9 });
    }
    const learnt = q.match(/^(Character-\d{3}) learns (?:from Character-\d{3} )?that (.+)\.$/);
    if (learnt) facts.push({ description: learnt[2], kind: 'reveal', certainty: 'knows', known_by: [learnt[1]], quote: q, confidence: 0.9, fact_key: md5(`reveal|${q}`) });
  }
  return { entities: [...entities.values()], interactions: [...interactions.values()], facts };
}

/** Returns name (lower case) -> node id. `fresh` gives the scenes new ids, so one story can go into two projects. */
export async function loadSaga(db, saga, { project, user, as = 'chapter', fresh = false, confirm = true }) {
  const scenes = saga.scenes.map((s) => ({ ...s, id: fresh ? randomUUID() : s.id }));
  if (as === 'chapter') {
    // One chapter per scene, so that each has its own story time.
    await db.query(`insert into chapters (id, user_id, project_id, book, act, "order", title, content, story_time)
      select (x ->> 'id')::uuid, $2, $3, (x ->> 'book')::int, 1, (x ->> 'position')::int, x ->> 'title', x ->> 'content', (x ->> 'story_time')::numeric from jsonb_array_elements($1::jsonb) x`, [JSON.stringify(scenes), user, project]);
  } else {
    await db.query(`insert into treatments (id, user_id, project_id, title, position, story_time)
      select (x ->> 'id')::uuid, $2, $3, x ->> 'title', (x ->> 'position')::numeric * 1000, (x ->> 'story_time')::numeric from jsonb_array_elements($1::jsonb) x`, [JSON.stringify(scenes), user, project]);
    await db.query(`insert into treatment_versions (treatment_id, user_id, project_id, content, status)
      select (x ->> 'id')::uuid, $2, $3, x ->> 'content', 'live' from jsonb_array_elements($1::jsonb) x`, [JSON.stringify(scenes), user, project]);
  }
  for (const s of scenes) {
    const p = { project_id: project, branch_id: null, source_type: as, source_id: s.id, source_hash: md5(s.content), model: 'stand-in', title: s.title, ...readScene(s.content) };
    const { rows: [r] } = await db.query('select record_reading($1::jsonb) as r', [JSON.stringify(p)]);
    if (r.r.stale) throw new Error(`The stand-in and the database disagree about the text of ${s.id}`);
  }
  if (confirm) for (const t of ['graph_nodes', 'graph_edges']) await db.query(`update ${t} set status = 'confirmed' where project_id = $1 and status = 'candidate'`, [project]);
  const { rows } = await db.query(`select id, lower(label) as label from graph_nodes where project_id = $1 and node_type in ('character', 'location', 'faction')`, [project]);
  return new Map(rows.map((r) => [r.label, r.id]));
}
