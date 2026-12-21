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
import { type Arc, everyRow, kindWord, LINKS, loadArcs, roleWord, STATUSES } from './arcRecord';
import { type Change, findNames, type Flag, loadChanges, loadCheck, type Name } from './impactRecord';
import { plural } from './readingRecord';

export type BranchStatus = 'active' | 'adopted' | 'shelved';
export type Branch = {
  id: string; name: string; description: string; status: BranchStatus; reason: string; change_words: string | null; differences: number; changes: number; open_flags: number;
  latest: boolean; created_at: string; adopted_at: string | null; shelved_at: string | null;
};
/** How much a change may touch before a branch is offered. Null: the writer has not said, so it is never offered by itself. */
export type Limit = { arcs: number | null; scenes: number | null };

const NEEDS = 'Branches need their database tables. Paste supabase/migrations/20261221_branches.sql into the SQL Editor first.';
type Sb = any;
const say = (m: string) => (/could not find the (function|table)|does not exist|schema cache|arcs need their/i.test(m) ? NEEDS : m);
const rows = async <T>(sb: Sb, fn: string, args: Record<string, unknown>) => { const r = await everyRow<T>(sb, fn, args); return { rows: r.rows, error: r.error ? say(r.error) : null }; };

// ---------------------------------------------------------------- the list, and where the writer is

export async function loadBranches(sb: Sb, projectId: string): Promise<{ branches: Branch[]; limit: Limit | null; error: string | null }> {
  const [list, set] = await Promise.all([rows<Branch>(sb, 'branches_list', { p_project_id: projectId }), sb.from('project_settings').select('branch_offer').eq('project_id', projectId).maybeSingle()]);
  return { branches: list.rows, limit: set.data?.branch_offer ?? null, error: list.error ?? (set.error ? say(set.error.message) : null) };
}
export const named = (branches: Branch[], id: string | null) => (id ? branches.find((b) => b.id === id)?.name ?? 'a branch that is gone' : '');
export const whereWords = (branches: Branch[], id: string | null) => (id ? `In the branch “${named(branches, id)}”` : 'In the main story');
export const MAIN_NAME = 'The main story';
export const sideName = (branches: Branch[], id: string | null) => (id ? `“${named(branches, id)}”` : MAIN_NAME);
export const GROUPS: [BranchStatus, string][] = [['active', 'Being tried'], ['adopted', 'Now the main story'], ['shelved', 'Shelved']];
const day = (t: string) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export function branchLine(b: Branch): string {
  return [b.status === 'adopted' ? `adopted ${day(b.adopted_at!)}` : b.differences ? `${plural(b.differences, 'difference')} from the main story` : 'the same as the main story',
    b.changes ? plural(b.changes, 'change') : '', b.open_flags ? `${plural(b.open_flags, 'flag')} open` : '', b.shelved_at ? `shelved ${day(b.shelved_at)}` : '', `begun ${day(b.created_at)}`].filter(Boolean).join(' · ');
}
/** Flags do not stop counting because the change is being tried in a branch. */
export function branchFlagLine(branches: Branch[]): string | null {
  const live = branches.filter((b) => b.status === 'active' && b.open_flags), n = live.reduce((s, b) => s + b.open_flags, 0);
  return n ? `${plural(n, 'flag')} open in ${live.length === 1 ? `the branch “${live[0].name}”` : `${live.length} branches`}.` : null;
}

export const ABOUT = 'A branch holds only what is different: arcs and their lines, what things are for, what happens in a scene, and the changes you are checking. Your chapters and scenes are not copied, and nothing done in a branch changes the main story.';
export async function startBranch(sb: Sb, projectId: string, name: string, description: string, change: string | null): Promise<{ id: string | null; error: string | null }> {
  const { data, error } = await sb.rpc('start_branch', { p_project_id: projectId, p_name: name.trim(), p_description: description.trim(), p_change: change });
  return { id: data ?? null, error: error ? say(error.message) : null };
}

// ---------------------------------------------------------------- when a change is too big

export type Touched = { arcs: number; scenes: number };
/** Why a branch is offered, or null. With no size set there is never an offer, whatever the change touches. */
export function overLimit(limit: Limit | null, t: Touched): string | null {
  if (!limit) return null;
  const over = [limit.arcs !== null && t.arcs > limit.arcs ? `${plural(t.arcs, 'arc')}, and you said more than ${limit.arcs} is too big` : '', limit.scenes !== null && t.scenes > limit.scenes ? `${plural(t.scenes, 'scene')}, and you said more than ${limit.scenes} is too big` : ''].filter(Boolean);
  return over.length ? `This change touches ${over.join('; ')}.` : null;
}
export const OFFER = 'You can try it in a branch and decide later. The change moves there with its flags and is checked again there. The main story stays as it is.';
export const limitWords = (l: Limit | null) => (l ? `A branch is offered when a change touches more than ${[l.arcs !== null && plural(l.arcs, 'arc'), l.scenes !== null && plural(l.scenes, 'scene')].filter(Boolean).join(' or ')}.` : 'You have not said when a change is too big, so a branch is never offered by itself. You can always begin one.');
/** What was typed, as a limit. Both empty takes it off. */
export function limitFrom(arcs: string, scenes: string): { limit: Limit | null; problem: string | null } {
  const one = (t: string) => (t.trim() === '' ? null : /^\d+$/.test(t.trim()) ? Number(t.trim()) : NaN), a = one(arcs), s = one(scenes);
  if (Number.isNaN(a) || Number.isNaN(s)) return { limit: null, problem: 'Give a whole number, or leave it empty.' };
  return { limit: a === null && s === null ? null : { arcs: a, scenes: s }, problem: null };
}
export async function saveLimit(sb: Sb, projectId: string, limit: Limit | null): Promise<string | null> {
  const has = await sb.from('project_settings').select('project_id').eq('project_id', projectId).maybeSingle();
  if (has.error) return say(has.error.message);
  const { error } = has.data ? await sb.from('project_settings').update({ branch_offer: limit }).eq('project_id', projectId) : await sb.from('project_settings').insert({ project_id: projectId, branch_offer: limit });
  return error ? say(error.message) : null;
}

// ---------------------------------------------------------------- adopt, shelve, reopen

export type Move = { to: BranchStatus; label: string; ask: string; needsWhy: boolean };
export function movesFor(b: Branch): Move[] {
  if (b.status === 'active') return [
    { to: 'adopted', label: 'Make it the main story', ask: 'What this branch says takes the place of what the main story says. What the main story said is kept, and you can take this back.', needsWhy: true },
    { to: 'shelved', label: 'Shelve it', ask: 'It goes out of the way, under Shelved. Nothing in it is lost, and you can open it again.', needsWhy: false }];
  if (b.status === 'shelved') return [{ to: 'active', label: 'Open it again', ask: 'It comes back as you left it.', needsWhy: false }];
  return b.latest ? [{ to: 'active', label: 'Take it back', ask: 'The main story goes back to what it said before, and this becomes a branch again. What you have changed since, in things this branch does not touch, stays.', needsWhy: true }] : [];
}
export const NOT_LATEST = 'Another branch was adopted after this one. Take that one back first.';
export const WHY = 'Why? Your reason is kept in your decisions.';
export async function moveBranch(sb: Sb, projectId: string, id: string, to: BranchStatus, reason: string, seen: number | null): Promise<string | null> {
  const { error } = await sb.rpc('set_branch', { p_project_id: projectId, p_branch_id: id, p_to: to, p_reason: reason.trim(), p_seen: seen });
  return error ? say(error.message) : null;
}

// ---------------------------------------------------------------- what one side says of a thing

type Kind = 'arcs' | 'arc_beats' | 'arc_links' | 'intent_notes' | 'graph_nodes' | 'graph_edges';
type Says = Record<string, unknown> | null;
export type Difference = {
  kind: Kind; id: string; title: string | null; from_label: string | null; to_label: string | null; scene_type: 'chapter' | 'treatment' | null; scene_id: string | null; scene_title: string;
  a: Says; b: Says; arcs: string[]; people: string[];
};
export type Clash = {
  why: 'same_name' | 'main_changed' | 'main_gone' | 'both_added' | 'touches'; kind: Kind; id: string; title: string | null; scene_type: 'chapter' | 'treatment' | null; scene_id: string | null; scene_title: string;
  was: Says; main: Says; here: Says;
};
const s = (v: Says, k: string) => (v && v[k] !== null && v[k] !== undefined ? String(v[k]) : '');
const word = (list: [string, string][], k: string) => list.find(([x]) => x === k)?.[1] ?? k;
export const KIND_NAMES: Record<Kind, string> = { arcs: 'An arc', arc_beats: 'A line of an arc', arc_links: 'Two arcs joined', intent_notes: 'What it is for', graph_nodes: 'A name', graph_edges: 'What happens in a scene' };

/** One side in words. `there` is what a side without it is said to be. */
export function sideSays(kind: Kind, v: Says, d: { from_label?: string | null; to_label?: string | null } = {}): string {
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
const FIELD: Record<string, string> = { books: 'which books it runs through', event: 'which event it belongs to', how: 'how they meet', certainty: 'how sure they are', kept: 'whether you have kept it', type: 'what kind it is', owner_id: 'whose it is' };
/** Both sides in words; when the words come out the same, what differs is named, so that no difference looks like none. */
export function twoSides(kind: Kind, a: Says, b: Says, d: { from_label?: string | null; to_label?: string | null } = {}): { a: string; b: string; note: string | null } {
  const x = sideSays(kind, a, d), y = sideSays(kind, b, d);
  if (x !== y) return { a: x, b: y, note: null };
  const keys = [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter((k) => k !== 'owner' && JSON.stringify(a?.[k] ?? null) !== JSON.stringify(b?.[k] ?? null));
  return { a: x, b: y, note: `The words are the same. What differs: ${keys.map((k) => FIELD[k] ?? k).join(', ')}.` };
}
/** One difference as its branch's own page tells it. */
export function bothSays(d: Difference): [string, string][] {
  const t = twoSides(d.kind, d.a, d.b, d);
  return [['The main story', t.a], ['This branch', t.b], ...(t.note ? [['Both', t.note] as [string, string]] : [])];
}
export const headOf = (d: Pick<Difference, 'kind' | 'title' | 'scene_title'> & { from_label?: string | null }) =>
  [KIND_NAMES[d.kind], d.kind !== 'graph_edges' && d.title ? d.title : '', d.scene_title ? `in “${d.scene_title}”` : ''].filter(Boolean).join(' · ');

// ---------------------------------------------------------------- side by side

export async function loadCompare(sb: Sb, projectId: string, a: string | null, b: string | null, about: { arc?: string | null; person?: string | null } = {}): Promise<{ rows: Difference[]; error: string | null }> {
  return await rows<Difference>(sb, 'branch_compare', { p_project_id: projectId, p_a: a, p_b: b, p_arc: about.arc ?? null, p_entity: about.person ?? null });
}
export const sidesOf = (branches: Branch[]): [string | null, string][] => [[null, MAIN_NAME], ...branches.filter((x) => x.status !== 'adopted').map((x) => [x.id, x.name] as [string, string])];
/** What can be asked about: whatever either side has. */
export async function loadAbout(sb: Sb, projectId: string, a: string | null, b: string | null): Promise<{ arcs: Arc[]; names: Name[]; error: string | null }> {
  const [x, y, m, n] = await Promise.all([loadArcs(sb, projectId, a), loadArcs(sb, projectId, b), findNames(sb, projectId, a, null), findNames(sb, projectId, b, null)]);
  const once = <T extends { id: string }>(list: T[]) => [...new Map(list.map((r) => [r.id, r])).values()];
  return { arcs: once([...x.arcs, ...y.arcs]), names: once([...m.names, ...n.names]), error: x.error ?? y.error ?? m.error ?? n.error };
}
export type SideFlags = { change: Change; flags: Flag[] }[];
/** What each change on one side was flagged for, open and closed. */
export async function loadSideFlags(sb: Sb, projectId: string, side: string | null): Promise<{ list: SideFlags; error: string | null }> {
  const r = await loadChanges(sb, projectId, side);
  if (r.error) return { list: [], error: r.error };
  const live = r.changes.filter((c) => !c.retired_at && c.open_flags + c.closed_flags > 0), pages = await Promise.all(live.map((c) => loadCheck(sb, projectId, side, c)));
  return { list: live.map((change, i) => ({ change, flags: pages[i].flags })), error: pages.find((p) => p.error)?.error ?? null };
}
/** Those about one arc, or that name one person in their words or lines or are on an arc of theirs. */
export function flagsAbout(list: SideFlags, about: { arc?: string | null; person?: { id: string; label: string } | null }, arcs: Arc[]): SideFlags {
  const { arc, person } = about;
  if (!arc && !person) return list;
  const theirs = new Set(person ? arcs.filter((a) => a.owner_id === person.id || a.owner_label === person.label).map((a) => a.id) : []), label = person?.label.toLowerCase() ?? '';
  const says = (f: Flag) => [f.says, f.question, ...f.places.map((p) => p.quote), ...f.evidence.map((p) => p.quote)].join('\n').toLowerCase();
  return list.map((x) => ({ ...x, flags: x.flags.filter((f) => (arc ? f.arc_id === arc : (f.arc_id !== null && theirs.has(f.arc_id)) || says(f).includes(label))) })).filter((x) => x.flags.length);
}
export const flagLine = (f: Flag) => `${f.places[0] ? `“${f.places[0].quote}” ` : ''}${f.says}${f.stands === 'open' ? '' : ` ${f.stands === 'resolved' ? 'Dealt with' : 'Fine'}: ${f.reason}`}`;
export function compareLine(rows: Difference[], filtered: boolean): string {
  if (!rows.length) return filtered ? 'Nothing about this differs.' : 'Nothing differs in the record.';
  const n = (k: Kind[]) => rows.filter((r) => k.includes(r.kind)).length;
  const parts = [plural(n(['arcs']), 'arc'), plural(n(['arc_beats']), 'line'), plural(n(['arc_links']), 'link'), plural(n(['intent_notes']), 'note on what it is for', 'notes on what it is for'), plural(n(['graph_nodes', 'graph_edges']), 'thing that happens', 'things that happen')];
  return `${plural(rows.length, 'difference')}: ${parts.filter((x) => !x.startsWith('0 ')).join(', ')}.`;
}

// ---------------------------------------------------------------- where it collides with the main story

export async function loadClashes(sb: Sb, projectId: string, id: string): Promise<{ rows: Clash[]; error: string | null }> {
  return await rows<Clash>(sb, 'branch_clashes', { p_project_id: projectId, p_branch_id: id });
}
export const WHYS: [Clash['why'], string, string][] = [
  ['same_name', 'Both have one called this', 'Rename one of them. Until then this branch cannot be made the main story.'],
  ['main_changed', 'Changed in both', 'The main story has been changed here since this branch took its copy.'],
  ['main_gone', 'Taken out of the main story', 'This branch changes something the main story has set aside since.'],
  ['both_added', 'Added to both', 'The same line or link was added on both sides. The main story keeps its own.'],
  ['touches', 'New in the main story, about the same people', 'Added or changed there since this branch began, and about somebody its change is about.'],
];
export const clashesOf = (list: Clash[], why: Clash['why']) => list.filter((c) => c.why === why);
export function clashSides(c: Clash): [string, string][] {
  const names = { from_label: c.kind === 'graph_edges' ? c.title : null };
  return ([['It was', c.was], ['The main story now', c.main], ['This branch', c.here]] as [string, Says][]).filter(([, v]) => v).map(([l, v]) => [l, sideSays(c.kind, v, names)]);
}
export const NO_CLASH = 'Nothing added to the main story since this branch began meets what this branch changes. That covers what is in the record, not what is only in the prose.';
export const clashCount = (n: number) => (n ? `${plural(n, 'place')} where this branch and the main story collide.` : NO_CLASH);
/** Something else is in the way of adopting: a name both sides use. */
export const stopsAdopting = (list: Clash[]) => list.some((c) => c.why === 'same_name');

// ---------------------------------------------------------------- what happens in a scene, in this branch

export type Happens = { id: string; type: string; from_id: string; from_label: string; to_id: string; to_label: string; about: string; quote: string; here: boolean };
export async function loadBranchScene(sb: Sb, projectId: string, branch: string, scene: { type: string; id: string }): Promise<{ rows: Happens[]; error: string | null }> {
  const { data, error } = await sb.rpc('branch_scene', { p_project_id: projectId, p_branch_id: branch, p_type: scene.type, p_source: scene.id });
  return { rows: data ?? [], error: error ? say(error.message) : null };
}
export async function setHappens(sb: Sb, projectId: string, branch: string, items: Record<string, unknown>[]): Promise<string | null> {
  const { error } = await sb.rpc('set_in_branch', { p_project_id: projectId, p_branch_id: branch, p_items: items });
  return error ? say(error.message) : null;
}
export const happensWords = (h: Happens) => (h.type === 'PRESENT_AT' ? `${h.from_label} is there` : h.type === 'KNOWS_ABOUT' ? `${h.from_label} learns: ${h.about || h.to_label}` : `${h.from_label} and ${h.to_label}${h.about ? `: ${h.about}` : ''}`);
/** Everybody in it, for "none of this for them". */
export const inScene = (rows: Happens[]) => [...new Map(rows.filter((h) => h.type === 'PRESENT_AT').map((h) => [h.from_id, { id: h.from_id, label: h.from_label, here: rows.some((x) => x.here && (x.from_id === h.from_id || x.to_id === h.from_id)) }])).values()];
export const oneThing = (id: string, here: boolean) => [{ id, here }];
export const allOfThem = (entity: string, scene: { type: string; id: string }, here: boolean) => [{ entity, source_type: scene.type, source_id: scene.id, here }];
/** "As in the main story": the branch stops differing in this one thing. */
export async function letGo(sb: Sb, projectId: string, branch: string, d: Pick<Difference, 'kind' | 'id'>): Promise<string | null> {
  const { error } = await sb.rpc('branch_let_go', { p_project_id: projectId, p_branch_id: branch, p_table: d.kind, p_id: d.id });
  return error ? say(error.message) : null;
}
export const SCENES_NOTE = 'The scene itself is not rewritten here: this only says what does not hold in this branch.';
export const MAIN_ONLY = 'A model can be asked to point out arcs in the main story only.';
