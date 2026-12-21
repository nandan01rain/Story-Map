// GENERATED from mobile/src/lib/branchRecord.ts by scripts/build-reading-kit.mjs. Change that file, not this one.
(function (root) {
'use strict';
// Branches: trying a change without touching the main story (impact build R7). Everything the two apps share: what to
// ask the database, what a decision sends, and the words on screen. The phone's BranchesScreen, BranchScreen and
// CompareScreen and the web's Branches tab (studio.html) only draw it.
//
// A branch holds what is different: arcs, their lines and links, what things are for, what happens in a scene, and the
// changes being checked. It never holds prose. Everything it does not differ in, it takes from the main story as that is now.
//
// ONE SOURCE for both apps. branch-kit.js (the web) is generated from this file: after any change here run
//   node scripts/build-reading-kit.mjs
// supabase/tests/r7_screens.mjs fails if the two have drifted.
const { everyRow, kindWord, LINKS, loadArcs, roleWord, STATUSES } = root.ArcKit;
const { findNames, loadChanges, loadCheck } = root.ImpactKit;
const { plural } = root.ReadingKit;

/** How much a change may touch before a branch is offered. Null: the writer has not said, so it is never offered by itself. */

const NEEDS = 'Branches need their database tables. Paste supabase/migrations/20261221_branches.sql into the SQL Editor first.';

const say = (m        ) => (/could not find the (function|table)|does not exist|schema cache|arcs need their/i.test(m) ? NEEDS : m);
const rows = async    (sb    , fn        , args                         ) => { const r = await everyRow   (sb, fn, args); return { rows: r.rows, error: r.error ? say(r.error) : null }; };

// ---------------------------------------------------------------- the list, and where the writer is

async function loadBranches(sb    , projectId        )                                                                             {
  const [list, set] = await Promise.all([rows        (sb, 'branches_list', { p_project_id: projectId }), sb.from('project_settings').select('branch_offer').eq('project_id', projectId).maybeSingle()]);
  return { branches: list.rows, limit: set.data?.branch_offer ?? null, error: list.error ?? (set.error ? say(set.error.message) : null) };
}
const named = (branches          , id               ) => (id ? branches.find((b) => b.id === id)?.name ?? 'a branch that is gone' : '');
const whereWords = (branches          , id               ) => (id ? `In the branch “${named(branches, id)}”` : 'In the main story');
const MAIN_NAME = 'The main story';
const sideName = (branches          , id               ) => (id ? `“${named(branches, id)}”` : MAIN_NAME);
const GROUPS                           = [['active', 'Being tried'], ['adopted', 'Now the main story'], ['shelved', 'Shelved']];
const day = (t        ) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
function branchLine(b        )         {
  return [b.status === 'adopted' ? `adopted ${day(b.adopted_at )}` : b.differences ? `${plural(b.differences, 'difference')} from the main story` : 'the same as the main story',
    b.changes ? plural(b.changes, 'change') : '', b.open_flags ? `${plural(b.open_flags, 'flag')} open` : '', b.shelved_at ? `shelved ${day(b.shelved_at)}` : '', `begun ${day(b.created_at)}`].filter(Boolean).join(' · ');
}
/** Flags do not stop counting because the change is being tried in a branch. */
function branchFlagLine(branches          )                {
  const live = branches.filter((b) => b.status === 'active' && b.open_flags), n = live.reduce((s, b) => s + b.open_flags, 0);
  return n ? `${plural(n, 'flag')} open in ${live.length === 1 ? `the branch “${live[0].name}”` : `${live.length} branches`}.` : null;
}

const ABOUT = 'A branch holds only what is different: arcs and their lines, what things are for, what happens in a scene, and the changes you are checking. Your chapters and scenes are not copied, and nothing done in a branch changes the main story.';
async function startBranch(sb    , projectId        , name        , description        , change               )                                                       {
  const { data, error } = await sb.rpc('start_branch', { p_project_id: projectId, p_name: name.trim(), p_description: description.trim(), p_change: change });
  return { id: data ?? null, error: error ? say(error.message) : null };
}

// ---------------------------------------------------------------- when a change is too big

/** Why a branch is offered, or null. With no size set there is never an offer, whatever the change touches. */
function overLimit(limit              , t         )                {
  if (!limit) return null;
  const over = [limit.arcs !== null && t.arcs > limit.arcs ? `${plural(t.arcs, 'arc')}, and you said more than ${limit.arcs} is too big` : '', limit.scenes !== null && t.scenes > limit.scenes ? `${plural(t.scenes, 'scene')}, and you said more than ${limit.scenes} is too big` : ''].filter(Boolean);
  return over.length ? `This change touches ${over.join('; ')}.` : null;
}
const OFFER = 'You can try it in a branch and decide later. The change moves there with its flags and is checked again there. The main story stays as it is.';
const limitWords = (l              ) => (l ? `A branch is offered when a change touches more than ${[l.arcs !== null && plural(l.arcs, 'arc'), l.scenes !== null && plural(l.scenes, 'scene')].filter(Boolean).join(' or ')}.` : 'You have not said when a change is too big, so a branch is never offered by itself. You can always begin one.');
/** What was typed, as a limit. Both empty takes it off. */
function limitFrom(arcs        , scenes        )                                                  {
  const one = (t        ) => (t.trim() === '' ? null : /^\d+$/.test(t.trim()) ? Number(t.trim()) : NaN), a = one(arcs), s = one(scenes);
  if (Number.isNaN(a) || Number.isNaN(s)) return { limit: null, problem: 'Give a whole number, or leave it empty.' };
  return { limit: a === null && s === null ? null : { arcs: a, scenes: s }, problem: null };
}
async function saveLimit(sb    , projectId        , limit              )                         {
  const has = await sb.from('project_settings').select('project_id').eq('project_id', projectId).maybeSingle();
  if (has.error) return say(has.error.message);
  const { error } = has.data ? await sb.from('project_settings').update({ branch_offer: limit }).eq('project_id', projectId) : await sb.from('project_settings').insert({ project_id: projectId, branch_offer: limit });
  return error ? say(error.message) : null;
}

// ---------------------------------------------------------------- adopt, shelve, reopen

function movesFor(b        )         {
  if (b.status === 'active') return [
    { to: 'adopted', label: 'Make it the main story', ask: 'What this branch says takes the place of what the main story says. What the main story said is kept, and you can take this back.', needsWhy: true },
    { to: 'shelved', label: 'Shelve it', ask: 'It goes out of the way, under Shelved. Nothing in it is lost, and you can open it again.', needsWhy: false }];
  if (b.status === 'shelved') return [{ to: 'active', label: 'Open it again', ask: 'It comes back as you left it.', needsWhy: false }];
  return b.latest ? [{ to: 'active', label: 'Take it back', ask: 'The main story goes back to what it said before, and this becomes a branch again. What you have changed since, in things this branch does not touch, stays.', needsWhy: true }] : [];
}
const NOT_LATEST = 'Another branch was adopted after this one. Take that one back first.';
const WHY = 'Why? Your reason is kept in your decisions.';
async function moveBranch(sb    , projectId        , id        , to              , reason        , seen               )                         {
  const { error } = await sb.rpc('set_branch', { p_project_id: projectId, p_branch_id: id, p_to: to, p_reason: reason.trim(), p_seen: seen });
  return error ? say(error.message) : null;
}

// ---------------------------------------------------------------- what one side says of a thing

const s = (v      , k        ) => (v && v[k] !== null && v[k] !== undefined ? String(v[k]) : '');
const word = (list                    , k        ) => list.find(([x]) => x === k)?.[1] ?? k;
const KIND_NAMES                       = { arcs: 'An arc', arc_beats: 'A line of an arc', arc_links: 'Two arcs joined', intent_notes: 'What it is for', graph_nodes: 'A name', graph_edges: 'What happens in a scene' };

/** One side in words. `there` is what a side without it is said to be. */
function sideSays(kind      , v      , d                                                           = {})         {
  if (!v) return 'Not there.';
  const gone = v.gone === true, kept = v.kept === false && !gone ? ', not kept yet' : '';
  if (kind === 'arcs') return gone ? `“${s(v, 'title')}”, set aside.` : `“${s(v, 'title')}”: ${[kindWord(s(v, 'kind')).toLowerCase(), s(v, 'owner') && `belongs to ${s(v, 'owner')}`, word(STATUSES, s(v, 'status')).toLowerCase()].filter(Boolean).join(', ')}${kept}.`;
  if (kind === 'arc_beats') return `“${s(v, 'quote')}” ${gone ? 'Set aside.' : `${roleWord(s(v, 'role'))}${kept}.${s(v, 'note') ? ` ${s(v, 'note')}` : ''}`}`;
  if (kind === 'arc_links') return gone ? 'Taken off.' : `${word(LINKS, s(v, 'kind'))} “${d.to_label ?? 'another arc'}”.${s(v, 'note') ? ` ${s(v, 'note')}` : ''}`;
  if (kind === 'intent_notes') return s(v, 'status') === 'not_answered' ? 'Not said.' : `“${s(v, 'text')}”${s(v, 'status') === 'superseded' ? ' No longer current.' : ''}`;
  if (kind === 'graph_nodes') return gone ? `${s(v, 'label')}, taken out.` : [s(v, 'label'), Array.isArray(v.aliases) && v.aliases.length ? `also ${v.aliases.join(', ')}` : '', s(v, 'description')].filter(Boolean).join(': ') + kept;
  const about = s(v, 'description'), who = d.from_label ?? 'Somebody', other = d.to_label ?? 'somebody';
  if (gone) return 'Not so.';
  return `${s(v, 'type') === 'PRESENT_AT' ? `${who} is there` : s(v, 'type') === 'KNOWS_ABOUT' ? `${who} learns: ${other}` : `${who} and ${other}${about ? `: ${about}` : ''}`}${kept}.${s(v, 'quote') ? ` “${s(v, 'quote')}”` : ''}`;
}
const FIELD                         = { books: 'which books it runs through', event: 'which event it belongs to', how: 'how they meet', certainty: 'how sure they are', kept: 'whether you have kept it', type: 'what kind it is', owner_id: 'whose it is' };
/** Both sides in words; when the words come out the same, what differs is named, so that no difference looks like none. */
function twoSides(kind      , a      , b      , d                                                           = {})                                                {
  const x = sideSays(kind, a, d), y = sideSays(kind, b, d);
  if (x !== y) return { a: x, b: y, note: null };
  const keys = [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter((k) => k !== 'owner' && JSON.stringify(a?.[k] ?? null) !== JSON.stringify(b?.[k] ?? null));
  return { a: x, b: y, note: `The words are the same. What differs: ${keys.map((k) => FIELD[k] ?? k).join(', ')}.` };
}
/** One difference as its branch's own page tells it. */
function bothSays(d            )                     {
  const t = twoSides(d.kind, d.a, d.b, d);
  return [['The main story', t.a], ['This branch', t.b], ...(t.note ? [['Both', t.note]                    ] : [])];
}
const headOf = (d                                                                                     ) =>
  [KIND_NAMES[d.kind], d.kind !== 'graph_edges' && d.title ? d.title : '', d.scene_title ? `in “${d.scene_title}”` : ''].filter(Boolean).join(' · ');

// ---------------------------------------------------------------- side by side

async function loadCompare(sb    , projectId        , a               , b               , about                                                  = {})                                                        {
  return await rows            (sb, 'branch_compare', { p_project_id: projectId, p_a: a, p_b: b, p_arc: about.arc ?? null, p_entity: about.person ?? null });
}
const sidesOf = (branches          )                            => [[null, MAIN_NAME], ...branches.filter((x) => x.status !== 'adopted').map((x) => [x.id, x.name]                    )];
/** What can be asked about: whatever either side has. */
async function loadAbout(sb    , projectId        , a               , b               )                                                                {
  const [x, y, m, n] = await Promise.all([loadArcs(sb, projectId, a), loadArcs(sb, projectId, b), findNames(sb, projectId, a, null), findNames(sb, projectId, b, null)]);
  const once =                           (list     ) => [...new Map(list.map((r) => [r.id, r])).values()];
  return { arcs: once([...x.arcs, ...y.arcs]), names: once([...m.names, ...n.names]), error: x.error ?? y.error ?? m.error ?? n.error };
}

/** What each change on one side was flagged for, open and closed. */
async function loadSideFlags(sb    , projectId        , side               )                                                     {
  const r = await loadChanges(sb, projectId, side);
  if (r.error) return { list: [], error: r.error };
  const live = r.changes.filter((c) => !c.retired_at && c.open_flags + c.closed_flags > 0), pages = await Promise.all(live.map((c) => loadCheck(sb, projectId, side, c)));
  return { list: live.map((change, i) => ({ change, flags: pages[i].flags })), error: pages.find((p) => p.error)?.error ?? null };
}
/** Those about one arc, or that name one person in their words or lines or are on an arc of theirs. */
function flagsAbout(list           , about                                                                        , arcs       )            {
  const { arc, person } = about;
  if (!arc && !person) return list;
  const theirs = new Set(person ? arcs.filter((a) => a.owner_id === person.id || a.owner_label === person.label).map((a) => a.id) : []), label = person?.label.toLowerCase() ?? '';
  const says = (f      ) => [f.says, f.question, ...f.places.map((p) => p.quote), ...f.evidence.map((p) => p.quote)].join('\n').toLowerCase();
  return list.map((x) => ({ ...x, flags: x.flags.filter((f) => (arc ? f.arc_id === arc : (f.arc_id !== null && theirs.has(f.arc_id)) || says(f).includes(label))) })).filter((x) => x.flags.length);
}
const flagLine = (f      ) => `${f.places[0] ? `“${f.places[0].quote}” ` : ''}${f.says}${f.stands === 'open' ? '' : ` ${f.stands === 'resolved' ? 'Dealt with' : 'Fine'}: ${f.reason}`}`;
function compareLine(rows              , filtered         )         {
  if (!rows.length) return filtered ? 'Nothing about this differs.' : 'Nothing differs in the record.';
  const n = (k        ) => rows.filter((r) => k.includes(r.kind)).length;
  const parts = [plural(n(['arcs']), 'arc'), plural(n(['arc_beats']), 'line'), plural(n(['arc_links']), 'link'), plural(n(['intent_notes']), 'note on what it is for', 'notes on what it is for'), plural(n(['graph_nodes', 'graph_edges']), 'thing that happens', 'things that happen')];
  return `${plural(rows.length, 'difference')}: ${parts.filter((x) => !x.startsWith('0 ')).join(', ')}.`;
}

// ---------------------------------------------------------------- where it collides with the main story

async function loadClashes(sb    , projectId        , id        )                                                   {
  return await rows       (sb, 'branch_clashes', { p_project_id: projectId, p_branch_id: id });
}
const WHYS                                   = [
  ['same_name', 'Both have one called this', 'Rename one of them. Until then this branch cannot be made the main story.'],
  ['main_changed', 'Changed in both', 'The main story has been changed here since this branch took its copy.'],
  ['main_gone', 'Taken out of the main story', 'This branch changes something the main story has set aside since.'],
  ['both_added', 'Added to both', 'The same line or link was added on both sides. The main story keeps its own.'],
  ['touches', 'New in the main story, about the same people', 'Added or changed there since this branch began, and about somebody its change is about.'],
];
const clashesOf = (list         , why              ) => list.filter((c) => c.why === why);
function clashSides(c       )                     {
  const names = { from_label: c.kind === 'graph_edges' ? c.title : null };
  return ([['It was', c.was], ['The main story now', c.main], ['This branch', c.here]]                    ).filter(([, v]) => v).map(([l, v]) => [l, sideSays(c.kind, v, names)]);
}
const NO_CLASH = 'Nothing added to the main story since this branch began meets what this branch changes. That covers what is in the record, not what is only in the prose.';
const clashCount = (n        ) => (n ? `${plural(n, 'place')} where this branch and the main story collide.` : NO_CLASH);
/** Something else is in the way of adopting: a name both sides use. */
const stopsAdopting = (list         ) => list.some((c) => c.why === 'same_name');

// ---------------------------------------------------------------- what happens in a scene, in this branch

async function loadBranchScene(sb    , projectId        , branch        , scene                              )                                                     {
  const { data, error } = await sb.rpc('branch_scene', { p_project_id: projectId, p_branch_id: branch, p_type: scene.type, p_source: scene.id });
  return { rows: data ?? [], error: error ? say(error.message) : null };
}
async function setHappens(sb    , projectId        , branch        , items                           )                         {
  const { error } = await sb.rpc('set_in_branch', { p_project_id: projectId, p_branch_id: branch, p_items: items });
  return error ? say(error.message) : null;
}
const happensWords = (h         ) => (h.type === 'PRESENT_AT' ? `${h.from_label} is there` : h.type === 'KNOWS_ABOUT' ? `${h.from_label} learns: ${h.about || h.to_label}` : `${h.from_label} and ${h.to_label}${h.about ? `: ${h.about}` : ''}`);
/** Everybody in it, for "none of this for them". */
const inScene = (rows           ) => [...new Map(rows.filter((h) => h.type === 'PRESENT_AT').map((h) => [h.from_id, { id: h.from_id, label: h.from_label, here: rows.some((x) => x.here && (x.from_id === h.from_id || x.to_id === h.from_id)) }])).values()];
const oneThing = (id        , here         ) => [{ id, here }];
const allOfThem = (entity        , scene                              , here         ) => [{ entity, source_type: scene.type, source_id: scene.id, here }];
/** "As in the main story": the branch stops differing in this one thing. */
async function letGo(sb    , projectId        , branch        , d                                 )                         {
  const { error } = await sb.rpc('branch_let_go', { p_project_id: projectId, p_branch_id: branch, p_table: d.kind, p_id: d.id });
  return error ? say(error.message) : null;
}
const SCENES_NOTE = 'The scene itself is not rewritten here: this only says what does not hold in this branch.';
const MAIN_ONLY = 'A model can be asked to point out arcs in the main story only.';
root.BranchKit = { loadBranches, named, whereWords, MAIN_NAME, sideName, GROUPS, branchLine, branchFlagLine, ABOUT, startBranch, overLimit, OFFER, limitWords, limitFrom, saveLimit, movesFor, NOT_LATEST, WHY, moveBranch, KIND_NAMES, sideSays, twoSides, bothSays, headOf, loadCompare, sidesOf, loadAbout, loadSideFlags, flagsAbout, flagLine, compareLine, loadClashes, WHYS, clashesOf, clashSides, NO_CLASH, clashCount, stopsAdopting, loadBranchScene, setHappens, happensWords, inScene, oneThing, allOfThem, letGo, SCENES_NOTE, MAIN_ONLY };
})(typeof window !== 'undefined' ? window : globalThis);
