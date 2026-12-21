// Shared by the R7 suites: a story with a bit of everything in it, and every reading function asked about all of it at
// once, so that two states of a database can be compared letter for letter. In memory only. Not a suite itself.
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { actAs, grantAll, P, sqlFile, U } from './r3_db.mjs';
import { all, changesDb, one, storyIn } from './r6_db.mjs';

export const R7 = '20261221_branches.sql';
const J = JSON.stringify;
export const says = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };

/** The same database again, on its own from here on. (PGlite's clone() forgets the vector extension.) */
export async function copyOf(db) {
  const d = new PGlite({ loadDataDir: await db.dumpDataDir('none'), extensions: { vector } });
  await d.waitReady;
  return d;
}

/**
 * R6's database with a story in it: the planted arcs, and by hand a name folded into another, one of the writer's own
 * characters, arcs not looked at and set aside, links, notes, and a change checked, with flags open, closed and closed
 * on words since edited. `pristine` is a copy of it.
 */
export async function base({ r7 = false, words = 6_500 } = {}) {
  const db = await changesDb();
  if (r7) await db.exec(sqlFile(R7));
  await grantAll(db); await actAs(db, U);
  const story = await storyIn(db, { words, seed: 'r7' }), { saga, answers, named, arcIds } = story;
  const S = saga.scenes, X = named(answers.change.entity), T = answers.change.from_story_time;
  const [A1, A2, A3] = answers.arcs.map((a) => arcIds[a.id]);
  const names = [...new Set(S.flatMap((s) => s.content.match(/(?:Character|Place|Faction)-\d{3}/g) ?? []))];
  const [M1, M2] = names.filter((n) => n.startsWith('Character') && named(n) !== X).slice(-2).map(named);
  await db.query('select merge_graph_entity($1, $2, $3)', [P, M1, M2]);
  await db.query("insert into storyboard_cast (id, user_id, project_id, name) values ('cccccccc-0000-4000-8000-000000000001', $1, $2, 'Character-900')", [U, P]);
  await db.query("update graph_nodes set cast_id = 'cccccccc-0000-4000-8000-000000000001' where id = $1", [X]);
  await db.query("update graph_nodes set status = 'candidate' where id = (select id from graph_nodes where project_id = $1 and node_type = 'fact' order by label, id limit 1)", [P]);
  const decide = (items) => db.query('select decide_arcs($1, null, $2::jsonb)', [P, J(items)]);
  await decide([{ table: 'arc', new: { kind: 'theme', title: 'Set aside-001', owner_id: null } }, { table: 'link', new: { from_arc: A1, to_arc: A2, kind: 'depends_on', note: 'n' } }, { table: 'link', new: { from_arc: A2, to_arc: A3, kind: 'mirrors', note: '' } },
    { table: 'link', new: { from_arc: answers.arcs[3] ? arcIds[answers.arcs[3].id] : A2, to_arc: A1, kind: 'threatens', note: '' } }]);
  await db.query("update arcs set retired_at = now() where project_id = $1 and title = 'Set aside-001'", [P]);
  await db.query("insert into arcs (project_id, kind, title, source, model) values ($1, 'theme', 'Nobody has looked-001', 'proposed', 'stand-in:m')", [P]);
  const note = (type, id, text, keep = null) => db.query('select save_intent($1, null, $2, $3, $4, $5)', [P, type, id, text, keep]);
  await note('arc', A1, 'It is for this.'); await note('arc', A1, 'For this as well.', 'both'); await note('arc', answers.arcs[3] ? arcIds[answers.arcs[3].id] : A2, 'The fourth is for that.'); await note('treatment', S[1].id, 'The scene is for this.');
  // A change with a check that found a flag in each of some scenes.
  const change = (await one(db, 'select save_change($1::jsonb) as id', [J({ project_id: P, branch_id: null, words: answers.change.text, names: [{ id: X, label: answers.change.entity, how: 'gone' }], applies_from: 'time', applies_from_story_time: T })])).id;
  const places = answers.change.affected.layer1_scenes.slice(0, 5).map((id) => ({ type: 'treatment', id, quote: S.find((s) => s.id === id).content.split(/(?<=\.)\s+/).find((x) => x.includes(answers.change.entity)) }));
  await db.query('select start_impact_run($1::jsonb)', [J({ project_id: P, branch_id: null, change_id: change, nets: {}, coverage: {}, touched: [], work: [],
    hits: places.map((p, i) => ({ net: 1, layer: 1, kind: 'direct_contradiction', arc_id: i ? null : A1, places: [p], evidence: [], says: 's', question: `Question ${i}?`, options: [] })) })]);
  const flags = await all(db, 'select id from impact_flags($1, null, $2)', [P, change]);
  await db.query("select decide_flag($1, $2, 'dismiss', 'It is fine.')", [P, flags[1].id]);
  await db.query("select decide_flag($1, $2, 'go_ahead', 'Even so.')", [P, flags[2].id]);
  const made = { db, ...story, extra: { change, names, merged: M1, cast: 'cccccccc-0000-4000-8000-000000000001', T } };
  made.pristine = await copyOf(db);
  return made;
}

/**
 * Every reading function, with this branch, about every name, arc and change. text: all of it. quiet: the same without
 * the changes. `more`: arcs made since.
 */
export async function everythingRead(db, branch, { saga, answers, named, arcIds, extra, more = [], known = [], noChanges = false, whole = false }) {
  const out = [], loud = [];
  let calls = 0, rows = 0;
  const ask = async (into, fn, args) => {
    const r = await all(db, `select * from ${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args);
    calls++; rows += r.length; into.push([fn, r]);
  };
  const Y = saga.scenes[Math.floor(saga.scenes.length / 2)].id;
  // Everybody, for the proofs that turn on it; otherwise the ones something happens to and a few more.
  const people = [...(whole ? extra.names : [answers.change.entity, ...extra.names.slice(0, 6)]).map(named), extra.merged, extra.cast];
  const order = (fn) => fn === 'record_nodes' || fn === 'record_edges' || fn === 'branch_arcs' || fn === 'branch_beats' || fn === 'branch_links' || fn === 'record_names';
  const plain = async (fn, args) => { // no order of their own: sorted here, and without how the row is kept
    const r = await all(db, `select to_jsonb(x) - array['updated_at', 'created_at', 'branch_id', 'supersedes_id', 'base', 'item_key', 'source', 'needs_review', 'former_keys'] as r from ${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) x`, args);
    calls++; rows += r.length; out.push([fn, r.map((x) => tidy(J(x.r), known)).sort()]);
  };
  for (const fn of ['record_nodes', 'record_edges', 'branch_arcs', 'branch_beats', 'branch_links']) if (order(fn)) await plain(fn, [P, branch]);
  await plain('record_names', [P, branch, people]);
  for (const id of people) {
    await ask(out, 'record_entity', [P, branch, id]);
    await ask(out, 'entity_scenes', [P, branch, id]); await ask(out, 'entity_timeline', [P, branch, id, true]); await ask(out, 'knowledge_as_of', [P, branch, id, null, Y]);
    await ask(out, 'arcs_for_check', [P, branch, id, extra.T, null, true]);
  }
  await ask(out, 'arcs_list', [P, branch]); await ask(out, 'arc_counts', [P, branch]); await ask(out, 'arcs_for_check', [P, branch]); await ask(out, 'arc_sources', [P, branch, 'stand-in:m']);
  const arcs = [...Object.values(arcIds), ...more];
  for (const id of arcs) { await ask(out, 'arc_timeline', [P, branch, id]); await ask(out, 'intent_for', [P, branch, 'arc', id]); }
  await ask(out, 'intent_for', [P, branch, 'treatment', saga.scenes[1].id]);
  await ask(out, 'arc_scene_cards', [P, branch, J(saga.scenes.slice(0, 12).map((s) => ({ type: 'treatment', id: s.id })))]);
  await ask(out, 'change_names', [P, branch]); await ask(out, 'change_scenes', [P, branch, people, extra.T]); await ask(out, 'change_lessons', [P, branch, people, extra.T]); await ask(out, 'change_terms', [P, branch, [answers.change.entity], extra.T]);
  await ask(out, 'change_purposes', [P, branch, arcs]); await ask(out, 'change_coverage', [P, branch, extra.T]);
  if (!noChanges) { await ask(loud, 'changes_list', [P, branch]); await ask(loud, 'impact_flags', [P, branch, extra.change]); }
  return { text: J([out, loud]), quiet: J([out, []]), calls, rows };
}

/** Everything a branch can change, changed: the same in a branch, or (branch null) in the main story. */
export async function planted({ saga, answers, named, arcIds }, db) {
  const S = saga.scenes, X = named(answers.change.entity), T = answers.change.from_story_time;
  const say = async (fn, args, d) => (await one(d, `select ${fn}(${args.map((_, k) => `$${k + 1}`).join(', ')}) as r`, args)).r;
  const decide = (items, branch, d) => say('decide_arcs', [P, branch, J(items)], d);
  const q = (sql, params) => all(db, sql, params);
  const [A1, A2, A3, A4] = answers.arcs.map((a) => arcIds[a.id]);
  const lineOf = (i, n = 1) => S[i].content.split(/(?<=\.)\s+/)[n];
  const beat = (arc, i, role, over = {}) => ({ table: 'beat', new: { arc_id: arc, role, source_type: 'treatment', source_id: S[i].id, quote: lineOf(i), note: '', ...over } });
  const gone = (await q('select * from entity_scenes($1, null, $2, $3)', [P, X, T])).slice(0, 3);
  const b1 = await q('select * from arc_timeline($1, null, $2)', [P, A1]), link0 = (await q('select * from branch_links($1, null)', [P]))[0];
  // Every way there is of changing the record, arcs, lines, links and notes. `branch` null: made in the main story.
  async function edits(d, branch) {
    if (branch) await say('set_in_branch', [P, branch, J(gone.map((g) => ({ entity: X, source_type: g.source_type, source_id: g.source_id, here: false })))], d);
    else {
      const ids = (await all(d, 'select id from graph_edges where project_id = $1 and branch_id is null and status = $2 and source_id = any ($3) and $4 in (from_node_id, to_node_id)', [P, 'confirmed', gone.map((g) => g.source_id), X])).map((r) => r.id);
      await say('decide_reading', [P, J(ids.map((id) => ({ table: 'edge', id, decision: 'dismiss' })))], d);
    }
    const mine = await decide([{ table: 'arc', new: { kind: 'symbol', title: 'Only In The Branch-001', owner_id: X } }, { table: 'arc', id: A1, decision: 'edit', edit: { title: 'Renamed In The Branch-001', status: 'closed', books: ['B2'] } },
      { table: 'arc', id: A2, decision: 'retire' }, { table: 'beat', id: b1[0].id, decision: 'retire' }, { table: 'beat', id: b1[1].id, decision: 'edit', edit: { role: 'reversal', note: 'in the branch' } }], branch, d);
    const N = mine.made[0];
    await decide([beat(N, 4, 'setup'), beat(N, 6, 'payoff'), beat(A1, 5, 'echo'), { table: 'beat', new: { arc_id: A1, role: 'payoff', source_type: 'treatment', source_id: b1[1].source_id, quote: b1[1].quote, note: '' } },
      { table: 'link', new: { from_arc: N, to_arc: A1, kind: 'depends_on', note: 'so' } }, { table: 'link', id: link0.id, decision: 'retire' }], branch, d);
    await say('save_intent', [P, branch, 'arc', A1, 'In the branch it is for something else.', 'new'], d);
    await say('save_intent', [P, branch, 'treatment', S[1].id, 'The scene does this there.', 'both'], d);
    await say('merge_arcs', [P, branch, A4, A3], d);
    return N;
  }
  return { A1, A2, A3, A4, lineOf, beat, gone, edits };
}

/** Text with the ids made since (which differ between two databases) put as one, and times taken out. */
export function tidy(text, made) {
  let t = text.replace(/"(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d[^"]*)"/g, '"<when>"');
  for (const id of made) t = t.replaceAll(id, '<made>');
  return t;
}

/** The arcs, lines, links and notes of the main story as rows, each named by what it says rather than by its id. */
export async function dump(db) {
  const rows = await all(db, `with a as (select id, kind || ':' || title as n from arcs where project_id = $1)
    select 'arc' as t, jsonb_build_object('n', kind || ':' || title, 'owner', owner_id, 's', status, 'books', books, 'c', confirmed, 'r', retired_at is not null, 'into', (select a.n from a where a.id = merged_into), 'src', source, 'keys', (select jsonb_agg(k order by k) from unnest(former_keys) k)) as r from arcs where project_id = $1
    union all select 'beat', jsonb_build_object('arc', (select a.n from a where a.id = arc_id), 'role', role, 'src', source_id, 'q', quote, 'note', note, 'c', confirmed, 'at', confirmed_at is not null, 'r', retired_at is not null) from arc_beats where project_id = $1
    union all select 'link', jsonb_build_object('k', kind, 'r', retired_at is not null, 'note', note, 'ends', case when kind = 'mirrors' then (select jsonb_agg(a.n order by a.n) from a where a.id in (from_arc, to_arc)) else jsonb_build_array((select a.n from a where a.id = from_arc), (select a.n from a where a.id = to_arc)) end) from arc_links where project_id = $1
    union all select 'note', jsonb_build_object('about', coalesce((select a.n from a where a.id = about_id), about_id::text), 'q', question, 't', text, 's', status, 'by', (select i.text from intent_notes i where i.id = x.superseded_by)) from intent_notes x where project_id = $1
    order by 1, 2`, [P]);
  return { text: J(rows), rows: rows.length };
}

/** Where two long texts part, for a failing check. */
export function firstDifference(x, y) { let i = 0; while (i < x.length && x[i] === y[i]) i++; return `\n   ${x.slice(Math.max(0, i - 200), i + 200)}\n   ---\n   ${y.slice(Math.max(0, i - 200), i + 200)}`; }
