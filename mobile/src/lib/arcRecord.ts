// Arcs, their lines and links, and what things are for (impact build R5). Everything the two apps share: what to ask
// the database, what a decision sends, and the words on screen. The phone's ArcsScreen and ArcScreen and the web's
// Arcs tab (studio.html) only draw it.
//
// ONE SOURCE for both apps. arc-kit.js (the web) is generated from this file: after any change here run
//   node scripts/build-reading-kit.mjs
// supabase/tests/r5_screens.mjs fails if the two have drifted.
import { type Limits, type PlanEstimate, plural, type RunWords, type SourceRef } from './readingRecord';

export type ArcKind = 'character_arc' | 'thread' | 'theme' | 'symbol' | 'myth_reference';
export type Role = 'setup' | 'development' | 'payoff' | 'reversal' | 'echo';
export type ArcStatus = 'active' | 'dormant' | 'closed';
export type LinkKind = 'depends_on' | 'threatens' | 'mirrors';
export type Arc = {
  id: string; kind: ArcKind; title: string; owner_id: string | null; owner_label: string | null; status: ArcStatus; parts: string[]; own_parts: boolean;
  confirmed: boolean; retired_at: string | null; merged_into: string | null; source: 'manual' | 'proposed'; model: string | null; kept: number; waiting: number; gone: number;
};
export type Beat = {
  id: string; role: Role; quote: string; note: string; confirmed: boolean; retired_at: string | null; source: 'manual' | 'proposed'; model: string | null;
  source_type: SourceRef['type']; source_id: string; title: string; part: string | null; reading_rank: number | null; story_time: number | null;
  time_basis: 'marked' | 'carried' | 'reading order' | 'not placed'; flashback: boolean; left_out: string | null; quote_there: boolean;
};
export type ArcLink = { id: string; from_arc: string; to_arc: string; kind: LinkKind; note: string };
export type IntentNote = { id: string; question: string; text: string; status: 'current' | 'superseded' | 'not_answered'; said_at: string; superseded_at: string | null };
export type Owner = { id: string; name: string };
export type Counts = {
  arcs: { confirmed: number; unconfirmed: number; set_aside: number }; beats: { confirmed: number; unconfirmed: number };
  scenes: { total: number; marked: number; carried: number; unknown: number; flashbacks: number };
};

export const KINDS: [ArcKind, string][] = [['character_arc', 'Character arc'], ['thread', 'Thread'], ['theme', 'Theme'], ['symbol', 'Symbol'], ['myth_reference', 'Myth']];
export const ROLES: [Role, string][] = [['setup', 'Sets it up'], ['development', 'Carries it on'], ['payoff', 'Pays it off'], ['reversal', 'Turns it round'], ['echo', 'Echoes it']];
export const STATUSES: [ArcStatus, string][] = [['active', 'Active'], ['dormant', 'Dormant'], ['closed', 'Closed']];
export const LINKS: [LinkKind, string][] = [['depends_on', 'Depends on'], ['threatens', 'Threatens'], ['mirrors', 'Mirrors']];
const word = (list: [string, string][], k: string) => list.find(([x]) => x === k)?.[1] ?? k;
export const kindWord = (k: string) => word(KINDS, k);
export const roleWord = (r: string) => word(ROLES, r);

/** B1 is Book 1; every other group goes by its own name. */
export const partWord = (p: string) => { const m = /^B(\d+)$/.exec(p); return m ? `Book ${m[1]}` : p; };

// ---------------------------------------------------------------- the database

const NEEDS = 'Arcs need their database tables. Paste supabase/migrations/20261220b_arcs.sql into the SQL Editor first.';
// supabase-js, as either app has it.
type Sb = any;
const say = (m: string) => (/could not find the (function|table)|does not exist|schema cache/i.test(m) ? NEEDS : m);

/**
 * Every row of a list function. The API stops a list at 1,000 rows without a word; each row carries the true total,
 * so a list that stops short is an error here and never passes for the whole.
 */
export async function everyRow<T>(sb: Sb, fn: string, args: Record<string, unknown>): Promise<{ rows: T[]; error: string | null }> {
  const rows: (T & { total: number })[] = [];
  for (;;) {
    const { data, error } = await sb.rpc(fn, { ...args, p_offset: rows.length });
    if (error) return { rows: [], error: say(error.message) };
    rows.push(...(data ?? []));
    const total = rows[0]?.total ?? 0;
    if (rows.length >= total) return { rows, error: null };
    if (!data?.length) return { rows: [], error: `Only ${rows.length} of ${total} rows came back. Try again.` };
  }
}

// branch: null is the main story. It is asked for every time, so that nothing reads the main story by forgetting to say.
export type ArcList = { arcs: Arc[]; counts: Counts | null; error: string | null };
export async function loadArcs(sb: Sb, projectId: string, branch: string | null): Promise<ArcList> {
  const at = { p_project_id: projectId, p_branch_id: branch };
  const [list, counts] = await Promise.all([everyRow<Arc>(sb, 'arcs_list', at), sb.rpc('arc_counts', at)]);
  const error = list.error ?? (counts.error ? say(counts.error.message) : null);
  return { arcs: list.rows, counts: counts.data ?? null, error };
}

export type ArcPage = { beats: Beat[]; links: ArcLink[]; notes: IntentNote[]; error: string | null };
export async function loadArc(sb: Sb, projectId: string, branch: string | null, arcId: string): Promise<ArcPage> {
  const at = { p_project_id: projectId, p_branch_id: branch };
  const [beats, links, intent] = await Promise.all([everyRow<Beat>(sb, 'arc_timeline', { ...at, p_arc: arcId }), sb.rpc('branch_links', at), loadIntent(sb, projectId, branch, 'arc', arcId)]);
  return { beats: beats.rows, links: ((links.data ?? []) as ArcLink[]).filter((l) => l.from_arc === arcId || l.to_arc === arcId), notes: intent.notes, error: beats.error ?? (links.error ? say(links.error.message) : null) ?? intent.error };
}

/** The people an arc can belong to: the writer's own Characters and those they have kept from the scenes. */
export async function loadOwners(sb: Sb, projectId: string, branch: string | null): Promise<{ owners: Owner[]; error: string | null }> {
  const { data, error } = await sb.rpc('reading_roster', { p_project_id: projectId, p_branch_id: branch });
  return { owners: ((data ?? []) as { node_id: string | null; cast_id: string | null; kind: string; name: string }[]).filter((n) => n.kind === 'character').map((n) => ({ id: (n.node_id ?? n.cast_id) as string, name: n.name })), error: error ? say(error.message) : null };
}

/** Every scene a line can be taken from, with its group, in the order they are read. */
export type ScenePick = SourceRef & { title: string; part: string };
export async function loadScenes(sb: Sb, projectId: string, branch: string | null): Promise<{ scenes: ScenePick[]; error: string | null }> {
  const r = await everyRow<{ source_type: SourceRef['type']; source_id: string; title: string; part: string }>(sb, 'arc_sources', { p_project_id: projectId, p_branch_id: branch, p_model: '' });
  return { scenes: r.rows.map((s) => ({ type: s.source_type, id: s.source_id, title: s.title, part: s.part })), error: r.error };
}
export async function loadText(sb: Sb, projectId: string, id: string): Promise<{ text: string; error: string | null }> {
  const { data, error } = await sb.rpc('reading_sources', { p_project_id: projectId, p_source_id: id });
  return { text: data?.[0]?.body ?? '', error: error ? say(error.message) : data?.length ? null : 'This scene has no text to show.' };
}
/** The scene cut into sentences, each exactly as it stands, so that choosing one gives words that are in it. */
export function sentences(text: string): string[] {
  return (text.match(/[^\n]+?(?:[.!?…]+["'”’)\]]*(?=\s|$)|(?=\n|$))/g) ?? []).map((s) => s.trim()).filter(Boolean);
}

export type Decision = Record<string, unknown>;
export async function saveArcs(sb: Sb, projectId: string, branch: string | null, items: Decision[]): Promise<{ made: string[]; error: string | null }> {
  const { data, error } = await sb.rpc('decide_arcs', { p_project_id: projectId, p_branch_id: branch, p_items: items });
  return { made: data?.made ?? [], error: error ? say(error.message) : null };
}
/** "The same as": one arc's lines, links and notes move to the other, and it stays behind saying where it went. */
export async function mergeArcs(sb: Sb, projectId: string, branch: string | null, from: string, into: string): Promise<string | null> {
  const { error } = await sb.rpc('merge_arcs', { p_project_id: projectId, p_branch_id: branch, p_from: from, p_into: into });
  return error ? say(error.message) : null;
}

// ---------------------------------------------------------------- decisions, marked first and sent together

export type ArcEdit = { title?: string; kind?: string; status?: string; owner_id?: string | null; role?: string; note?: string };
export type ArcMarks = Record<string, { table: 'arc' | 'beat'; decision: 'confirm' | 'retire'; edit?: ArcEdit }>;

/** The same press twice takes the mark off. */
export function marked(marks: ArcMarks, table: 'arc' | 'beat', id: string, decision: 'confirm' | 'retire'): ArcMarks {
  const out = { ...marks }, was = marks[id];
  if (was?.decision === decision) delete out[id]; else out[id] = { table, decision, edit: was?.edit };
  return out;
}
/** A change is also a yes: what the writer has put right, they mean to keep. */
export const changed = (marks: ArcMarks, table: 'arc' | 'beat', id: string, edit: ArcEdit): ArcMarks => ({ ...marks, [id]: { table, decision: 'confirm', edit: { ...marks[id]?.edit, ...edit } } });

/** Arcs first, so that their lines are never kept under an arc that is still waiting. A change to what is dropped is not sent. */
export function decisionsOf(marks: ArcMarks): Decision[] {
  const all = Object.entries(marks).map(([id, m]) => ({ table: m.table, id, decision: m.decision, ...(m.decision === 'confirm' && m.edit ? { edit: m.edit } : {}) }));
  return [...all.filter((x) => x.table === 'arc'), ...all.filter((x) => x.table === 'beat')];
}
export const newArc = (kind: string, title: string, ownerId: string | null): Decision => ({ table: 'arc', new: { kind, title, owner_id: ownerId } });
export const newLine = (arcId: string, s: SourceRef, role: string, quote: string, note: string): Decision => ({ table: 'beat', new: { arc_id: arcId, source_type: s.type, source_id: s.id, role, quote, note } });
export const newLink = (from: string, kind: string, to: string): Decision => ({ table: 'link', new: { from_arc: from, to_arc: to, kind } });
export const unlink = (id: string): Decision => ({ table: 'link', id, decision: 'retire' });
export const restore = (table: 'arc' | 'beat', id: string): Decision => ({ table, id, decision: 'restore' });

// ---------------------------------------------------------------- the list

export type Show = 'look' | 'kept' | 'aside' | 'all';
export const SHOWS: [Show, string][] = [['look', 'To look at'], ['kept', 'Kept'], ['aside', 'Set aside'], ['all', 'All']];
/** Not kept yet, or with a line that is not, or with a kept line that is no longer in its scene. */
export const toLookAt = (a: Arc) => !a.retired_at && (!a.confirmed || a.waiting > 0 || a.gone > 0);
export function shownArcs(arcs: Arc[], f: { show: Show; kind: string; part: string; find: string }): Arc[] {
  const find = f.find.trim().toLowerCase();
  return arcs.filter((a) => (f.show === 'aside' ? !!a.retired_at : f.show === 'look' ? toLookAt(a) : f.show === 'kept' ? a.confirmed && !a.retired_at : true)
    && (!f.kind || a.kind === f.kind) && (!f.part || a.parts.includes(f.part)) && (!find || `${a.title} ${a.owner_label ?? ''}`.toLowerCase().includes(find)));
}
export function arcLine(a: Arc, arcs: Arc[]): string {
  const into = a.merged_into ? arcs.find((x) => x.id === a.merged_into) : null;
  const owner = a.owner_label && !a.title.includes(a.owner_label) ? a.owner_label : '';
  return [
    kindWord(a.kind), owner, a.status !== 'active' ? word(STATUSES, a.status).toLowerCase() : '', a.parts.map(partWord).join(', '),
    a.kept ? `${plural(a.kept, 'line')} kept` : '', a.waiting ? `${plural(a.waiting, 'line')} to look at` : '', !a.kept && !a.waiting ? 'no lines' : '',
    a.gone ? `${plural(a.gone, 'kept line')} no longer in ${a.gone === 1 ? 'its scene' : 'their scenes'}` : '',
    into ? `folded into “${into.title}”` : a.merged_into ? 'folded into another' : a.retired_at ? 'set aside' : a.confirmed ? '' : 'not kept yet',
  ].filter(Boolean).join(' · ');
}
/** What a check of a change can stand on, and what it cannot. */
export function countLines(c: Counts): string[] {
  const s = c.scenes, unsure = s.carried + s.unknown;
  return [
    `${c.arcs.confirmed ? `${plural(c.arcs.confirmed, 'arc')} kept, with ${plural(c.beats.confirmed, 'line')}.` : 'No arcs kept yet.'}${c.arcs.unconfirmed + c.beats.unconfirmed ? ` ${plural(c.arcs.unconfirmed, 'arc')} and ${plural(c.beats.unconfirmed, 'line')} still to look at; nothing uses them until you keep them.` : ''}`,
    !s.total ? 'No scenes yet.' : !unsure ? `You have given all ${plural(s.total, 'scene')} a story time.`
      : `Story time: you have given it to ${s.marked} of ${plural(s.total, 'scene')}. ${s.carried ? `${s.carried} take it from the scene before. ` : ''}${s.unknown ? `${s.unknown} have none, so whether they come before or after a moment cannot be told.` : ''}`.trim(),
  ];
}

// ---------------------------------------------------------------- one arc's timeline

const time = (n: number) => String(Math.round(n * 100) / 100);
export function whenWords(b: Beat): string {
  const t = b.story_time !== null ? time(Number(b.story_time)) : '';
  const at = b.time_basis === 'marked' ? `story time ${t}` : b.time_basis === 'carried' ? `story time ${t}, taken from the scene before` : b.time_basis === 'reading order' ? 'no story time, shown where it is read' : 'not placed in the story';
  return [b.part ? partWord(b.part) : '', at, b.flashback ? 'flashback' : '', b.left_out ?? ''].filter(Boolean).join(' · ');
}
/** Counted, not only shown: how sure the order of these lines is. */
export function orderLine(beats: Beat[]): string {
  const live = beats.filter((b) => !b.retired_at), n = (k: Beat['time_basis']) => live.filter((b) => b.time_basis === k).length;
  const [m, c, u, x] = [n('marked'), n('carried'), n('reading order'), n('not placed')];
  if (!live.length) return 'No lines yet.';
  if (m === live.length) return 'In story order, at times you gave.';
  return `In story order as far as it is known: ${[m && `${m} at a time you gave`, c && `${c} taken from the scene before`, u && `${u} with no story time, put where ${u === 1 ? 'it is' : 'they are'} read`, x && `${x} not placed`].filter(Boolean).join(', ')}.`;
}
/** A link as it reads from this arc's side. */
export function linkWords(l: ArcLink, arcId: string, arcs: Arc[]): string {
  const from = l.from_arc === arcId, other = arcs.find((a) => a.id === (from ? l.to_arc : l.from_arc))?.title ?? 'an arc that is gone';
  return `${l.kind === 'mirrors' ? 'Mirrors' : l.kind === 'depends_on' ? (from ? 'Depends on' : 'Needed by') : from ? 'Threatens' : 'Threatened by'} “${other}”`;
}
export const askBulk = (n: number, what: string) => ({ ask: `Mark ${plural(n, what)} as kept without looking at each?`, why: 'The word check proves the words are in the scene, not that they belong to this arc. Nothing is saved until you press Save.', yes: `Mark ${n} as kept` });
export const askMerge = (from: string, into: string) => ({ ask: `Is “${from}” the same arc as “${into}”?`, why: `Its lines, links and notes move to “${into}”, and “${from}” stays under Set aside, saying where it went. This cannot be undone with one press: the lines would have to be moved back by hand.`, yes: 'Yes, the same' });

// ---------------------------------------------------------------- what it is for, in the writer's words

export const PURPOSE = 'What is this for?';
export type About = 'arc' | 'chapter' | 'treatment';
export async function loadIntent(sb: Sb, projectId: string, branch: string | null, about: About, id: string): Promise<{ notes: IntentNote[]; error: string | null }> {
  const { data, error } = await sb.rpc('intent_for', { p_project_id: projectId, p_branch_id: branch, p_about_type: about, p_about_id: id });
  return { notes: (data ?? []) as IntentNote[], error: error ? say(error.message) : null };
}
/** Asked once. An answer, or "not now", is the end of it; the writer can always add more themselves. */
export const shouldAsk = (notes: IntentNote[], question = PURPOSE) => !notes.some((n) => n.question.trim().toLowerCase() === question.trim().toLowerCase());
export type Asked = { id: string; text: string; said_at: string }[];
/** With something said before still standing, nothing is saved and `ask` says what it is: the writer chooses. */
export async function saveIntent(sb: Sb, projectId: string, branch: string | null, about: About, id: string, text: string, keep: 'new' | 'old' | 'both' | null = null): Promise<{ ask: Asked | null; error: string | null }> {
  const { data, error } = await sb.rpc('save_intent', { p_project_id: projectId, p_branch_id: branch, p_about_type: about, p_about_id: id, p_text: text, p_keep: keep, p_question: PURPOSE });
  return { ask: data?.ask ?? null, error: error ? say(error.message) : null };
}
export const KEEPS: ['new' | 'old' | 'both', string][] = [['new', 'The new one'], ['old', 'The earlier one'], ['both', 'Both are true']];
export const noteWhen = (n: IntentNote) => `${new Date(n.said_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}${n.status === 'superseded' ? ' · no longer current' : ''}`;

// ---------------------------------------------------------------- asking a model

export type ArcGo = { model: string; part: string; scenes: number; at: string };
export type PlanPart = { part: string; scenes: number; due: number; changed: number; read: number; failed: number; notReady: number };
export type ArcEstimate = Omit<PlanEstimate, 'scenes' | 'input' | 'output' | 'days' | 'minutes' | 'usd' | 'basis'> & { tooSmall: boolean; parts: (Pick<PlanEstimate, 'scenes' | 'input' | 'output' | 'days' | 'minutes' | 'usd' | 'basis'> & { part: string; pieces: number })[] };
export type ArcPlan = {
  model: string | null; modelProblem: string | null; parts: PlanPart[]; estimates: ArcEstimate[]; go: ArcGo | null;
  quality: { model: string; scenes: number; found: number; kept: number; discarded: number; rate: number; reasons: Record<string, number> }[];
};
/** What one part would cost on one model, in the shape estimateLines reads. */
export function partEstimate(e: ArcEstimate, part: string): (PlanEstimate & { pieces: number }) | null {
  const p = e.parts.find((x) => x.part === part);
  return p ? { key: e.key, provider: e.provider, label: e.label, model: e.model, current: e.current, limits: e.limits as Limits, limitsAreYours: e.limitsAreYours, priceNote: e.priceNote, ...p } : null;
}
export const GUESS = 'A rough guess until it has answered five times.';
export function partWords(p: PlanPart): string {
  return [
    p.due ? `${plural(p.due, 'scene')} to ask about${p.changed ? ` (${p.changed} edited since)` : ''}` : p.read ? 'asked about as it stands' : 'nothing to ask about yet',
    p.read && p.due ? `${p.read} already asked about` : '', p.failed ? `${p.failed} failed` : '',
    p.notReady ? `${p.notReady} with nothing kept in ${p.notReady === 1 ? 'it' : 'them'} yet, so left out` : '',
  ].filter(Boolean).join(' · ');
}
export function arcQualityLine(q: ArcPlan['quality'][number]): string {
  const why = Object.entries(q.reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
  return `${q.model.slice(q.model.indexOf(':') + 1)}: ${plural(q.scenes, 'scene')} asked about, ${plural(q.kept, 'line')} proposed, ${q.discarded} thrown away (${(q.rate * 100).toFixed(1)}%)${why ? `: ${why}` : ''}.`;
}
export const ARC_WORDS: RunWords = {
  item: 'line', paused: 'Paused. What has been proposed is kept.', stuck: 'could not be asked about', none: 'Nothing to ask about here.',
  end: (s) => `Done.${s.failed ? ` ${plural(s.failed, 'request')} failed; “Try again” asks about those scenes once more.` : ''} What was proposed is in the list, to look at.`,
};
