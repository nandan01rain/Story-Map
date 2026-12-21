// Checking a change (impact build R6). Everything the two apps share: what to ask the database, what a decision sends,
// and the words on screen. The phone's ChangesScreen and ChangeScreen and the web's Check a change tab (studio.html)
// only draw it. No check ever says that nothing breaks: an empty one says which nets ran and what they could not see.
//
// ONE SOURCE for both apps. impact-kit.js (the web) is generated from this file: after any change here run
//   node scripts/build-reading-kit.mjs
// supabase/tests/r6_screens.mjs fails if the two have drifted.
import { everyRow, partWord } from './arcRecord';
import { type PlanEstimate, plural, type RunWords } from './readingRecord';

export type PlaceType = 'chapter' | 'treatment' | 'document';
export type Place = { type: PlaceType; id: string; quote: string; title: string; part: string | null; story_time: number | null; time_basis: string | null; there: boolean };
export type Flag = {
  id: string; stands: 'open' | 'dismissed' | 'resolved'; back: boolean; last: boolean; net: 1 | 2 | 3; layer: 1 | 2; kind: string; arc_id: string | null; arc_title: string | null;
  places: Place[]; evidence: Place[]; says: string; question: string; options: string[]; unsure: string; model: string | null; reason: string; decided_at: string | null;
  going_ahead_at: string | null; going_ahead_reason: string; open_total: number; total: number;
};
export type How = 'gone' | 'changed';
export type Change = {
  id: string; words: string; names: { id: string; label: string; how: How }[]; terms: string[]; applies_from: 'always' | 'time' | 'scene'; applies_from_story_time: number | null; applies_title: string | null;
  said_at: string; retired_at: string | null; run_id: string | null; run_status: string | null; checked_at: string | null; open_flags: number; closed_flags: number;
};
export type Piece = { about: string; label: string; ask: { title: string }[]; state: 'waiting' | 'asking' | 'done' | 'failed'; why?: string; cannot_tell?: Touched[] };
export type Touched = { type: PlaceType | 'arc'; id: string; title: string; why: string };
type Part = { part: string; scenes: number; kept: number; asked: number; marked: number; carried: number; unknown: number };
export type Check = {
  id: string; status: 'open' | 'done' | 'replaced'; started_at: string; models: string[]; touched: Touched[]; work: Piece[];
  nets: { exact: { ran: boolean; names: number; terms: number }; meaning: { ran: boolean; why?: string; places?: number; cutoff: number; top_k: number }; reasoning: { pieces: number } };
  coverage: {
    scenes: { total: number; kept: number; indexed: number; marked: number; carried: number; unknown: number; cannot_tell: number }; parts: Part[];
    arcs: { confirmed: number; unconfirmed: number; set_aside: number }; documents: number; found: { later_not_asked: number; arcs_unconfirmed: number; mentions: number };
  };
};

const NEEDS = 'Checking a change needs its database tables. Paste supabase/migrations/20261220c_change_check.sql into the SQL Editor first.';
type Sb = any;
const say = (m: string) => (/could not find the (function|table)|does not exist|schema cache|arcs need their/i.test(m) ? NEEDS : m);
const at = (projectId: string, branch: string | null) => ({ p_project_id: projectId, p_branch_id: branch });
const rows = async <T>(sb: Sb, fn: string, args: Record<string, unknown>) => { const r = await everyRow<T>(sb, fn, args); return { rows: r.rows, error: r.error ? say(r.error) : null }; };

// ---------------------------------------------------------------- writing one down

export type Name = { id: string; label: string; kind: string };
export type Draft = { words: string; names: { id: string; label: string; how: How }[]; terms: string; from: 'always' | 'time' | 'scene'; time: string; scene: { type: 'chapter' | 'treatment'; id: string; title: string } | null };
export const emptyDraft = (): Draft => ({ words: '', names: [], terms: '', from: 'always', time: '', scene: null });
export const HOWS: [How, string][] = [['gone', 'No longer there'], ['changed', 'There, but different']];
export const FROMS: [Draft['from'], string][] = [['always', 'The whole story'], ['time', 'From a story time'], ['scene', 'From a scene']];

/** The writer's own names that stand in these words, or every one of them when there are no words. */
export async function findNames(sb: Sb, projectId: string, branch: string | null, words: string | null): Promise<{ names: Name[]; error: string | null }> {
  const r = await rows<Name>(sb, 'change_names', { ...at(projectId, branch), p_words: words });
  return { names: r.rows, error: r.error };
}
/** What was found goes in as "different", the milder of the two: only the writer says that somebody is gone. */
export function withNames(d: Draft, found: Name[]): Draft {
  return { ...d, names: [...d.names, ...found.filter((f) => !d.names.some((n) => n.id === f.id)).map((f) => ({ id: f.id, label: f.label, how: 'changed' as How }))] };
}
export const setHow = (d: Draft, id: string, how: How | null): Draft => ({ ...d, names: how ? d.names.map((n) => (n.id === id ? { ...n, how } : n)) : d.names.filter((n) => n.id !== id) });
export const termsOf = (d: Draft) => [...new Set(d.terms.split(/[,\n]/).map((t) => t.trim()).filter(Boolean))];
export function draftProblem(d: Draft): string | null {
  if (!d.words.trim()) return 'Say what you are thinking of changing.';
  if (d.from === 'time' && (!d.time.trim() || !Number.isFinite(Number(d.time)))) return 'Give the story time it holds from, as a number.';
  if (d.from === 'scene' && !d.scene) return 'Choose the scene it holds from.';
  return null;
}
/** Said before it is checked, not held against the writer: a change that names nobody can be looked for by meaning only. */
export const draftNote = (d: Draft) => (d.names.length || termsOf(d).length ? null : 'Nobody and no words are named, so the exact lookups will have nothing to look for.');
export async function saveChange(sb: Sb, projectId: string, branch: string | null, d: Draft): Promise<{ id: string | null; error: string | null }> {
  const { data, error } = await sb.rpc('save_change', { p: {
    project_id: projectId, branch_id: branch, words: d.words.trim(), names: d.names, terms: termsOf(d), applies_from: d.from,
    ...(d.from === 'time' ? { applies_from_story_time: Number(d.time) } : {}), ...(d.from === 'scene' && d.scene ? { applies_source_type: d.scene.type, applies_source_id: d.scene.id } : {}),
  } });
  return { id: data ?? null, error: error ? say(error.message) : null };
}

// ---------------------------------------------------------------- reading

export async function loadChanges(sb: Sb, projectId: string, branch: string | null): Promise<{ changes: Change[]; error: string | null }> {
  const r = await rows<Change>(sb, 'changes_list', at(projectId, branch));
  return { changes: r.rows, error: r.error };
}
export type CheckPage = { flags: Flag[]; check: Check | null; error: string | null };
export async function loadCheck(sb: Sb, projectId: string, branch: string | null, c: { id: string; run_id: string | null }): Promise<CheckPage> {
  const [flags, run] = await Promise.all([
    rows<Flag>(sb, 'impact_flags', { ...at(projectId, branch), p_change: c.id }),
    c.run_id ? sb.from('impact_runs').select('id, status, started_at, models, touched, work, nets, coverage').eq('id', c.run_id).eq('project_id', projectId).maybeSingle() : { data: null, error: null },
  ]);
  return { flags: flags.rows, check: run.data ?? null, error: flags.error ?? (run.error ? say(run.error.message) : null) };
}
/** Which branch a change is in now, for a door that only knows the change. */
export async function whereIs(sb: Sb, projectId: string, id: string): Promise<{ there: boolean; branch: string | null }> {
  const { data } = await sb.from('changes').select('branch_id').eq('id', id).eq('project_id', projectId).maybeSingle();
  return { there: !!data, branch: data?.branch_id ?? null };
}
export async function decideFlag(sb: Sb, projectId: string, id: string, to: Verb | 'reopen', reason: string): Promise<string | null> {
  const { error } = await sb.rpc('decide_flag', { p_project_id: projectId, p_flag: id, p_to: to, p_reason: reason });
  return error ? say(error.message) : null;
}
export async function setAside(sb: Sb, projectId: string, id: string, aside: boolean): Promise<string | null> {
  const { error } = await sb.from('changes').update({ retired_at: aside ? new Date().toISOString() : null }).eq('id', id).eq('project_id', projectId);
  return error ? say(error.message) : null;
}

// ---------------------------------------------------------------- the list

const num = (n: number) => String(Math.round(n * 100) / 100);
export const fromWords = (c: Pick<Change, 'applies_from' | 'applies_from_story_time' | 'applies_title'>) =>
  (c.applies_from === 'always' ? 'For the whole story' : c.applies_from === 'time' ? `From story time ${num(Number(c.applies_from_story_time))}` : `From “${c.applies_title || 'a scene that is gone'}” on`);
export const aboutWords = (c: Pick<Change, 'names' | 'terms'>) => [...c.names.map((n) => `${n.label} ${n.how === 'gone' ? 'no longer there' : 'different'}`), ...c.terms.map((t) => `“${t}” no longer holds`)].join(' · ');
const day = (t: string) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export function changeLine(c: Change): string {
  return [fromWords(c), !c.checked_at ? 'not checked yet' : c.open_flags ? `${plural(c.open_flags, 'flag')} open` : 'no flag open', c.closed_flags ? `${c.closed_flags} closed` : '',
    c.run_status === 'open' ? 'a model has not been asked about everything' : '', c.checked_at ? `checked ${day(c.checked_at)}` : '', c.retired_at ? 'set aside' : ''].filter(Boolean).join(' · ');
}
/** For the chat: what is open, from the database, beside whatever a reply says. */
export function openLine(changes: Change[]): string | null {
  const live = changes.filter((c) => !c.retired_at && c.open_flags > 0), n = live.reduce((s, c) => s + c.open_flags, 0);
  return n ? `${plural(n, 'flag')} open, on ${plural(live.length, 'change')}. Nothing said here closes one.` : null;
}

// ---------------------------------------------------------------- the result

const KIND_WORDS: Record<string, string> = {
  direct_contradiction: 'Stands against it', knowledge_break: 'Somebody would not know this', timeline: 'The order of things', arc_setup_orphaned: 'Set up, with no answer', arc_payoff_displaced: 'An answer that loses its ground',
  theme_undercut: 'A theme it carries', symbol_break: 'A symbol it carries', other: 'Something else',
};
export const kindOf = (f: Flag) => KIND_WORDS[f.kind] ?? f.kind;
export const LAYERS: [1 | 2, string, string][] = [[1, 'Directly', 'Lines the change itself speaks to.'], [2, 'What follows from it', 'Lines that rest on something the change takes away.']];
export const layer = (flags: Flag[], n: 1 | 2) => flags.filter((f) => f.stands === 'open' && f.layer === n);
export const closed = (flags: Flag[]) => flags.filter((f) => f.stands !== 'open');
/** The database says how many are open; the screen must have drawn that many. Anything else is said, never passed over. */
export function shownProblem(flags: Flag[]): string | null {
  const drawn = LAYERS.reduce((n, [l]) => n + layer(flags, l).length, 0), open = flags[0]?.open_total ?? 0;
  return drawn === open ? null : `${open} flags are open and ${drawn} are shown here. Load this again before relying on it.`;
}
/** How much the open flags of a check are about: what "too big" is measured against. */
export function touched(flags: Flag[]): { arcs: number; scenes: number; docs: number } {
  const open = flags.filter((f) => f.stands === 'open'), places = new Map(open.flatMap((f) => f.places).map((p) => [`${p.type}:${p.id}`, p.type]));
  const docs = [...places.values()].filter((t) => t === 'document').length;
  return { arcs: new Set(open.map((f) => f.arc_id).filter(Boolean)).size, scenes: places.size - docs, docs };
}
export function touchLine(flags: Flag[], c: Check): string {
  const { arcs, scenes, docs } = touched(flags), shut = closed(flags).length;
  return `Touches ${plural(arcs, 'arc')} and ${plural(scenes, 'scene')}${docs ? `, and ${plural(docs, 'document')}` : ''}${shut ? `, leaving out ${plural(shut, 'flag')} you closed` : ''}.${gaps(c) ? ' There may be more: what this check could not see is at the end.' : ''}`;
}
/** Something the nets stand on was missing, so what they found may not be all of it. */
const gaps = (c: Check) => notRun(c).length > 0 || c.coverage.scenes.kept < c.coverage.scenes.total || c.coverage.scenes.cannot_tell > 0 || c.coverage.arcs.unconfirmed > 0 || c.coverage.parts.some((p) => p.asked < p.scenes);
export const modelName = (m: string) => m.slice(m.indexOf(':') + 1);
export function flagNotes(f: Flag): string[] {
  return [
    f.net === 1 ? 'Found by an exact lookup.' : `Asked by ${modelName(f.model ?? 'a model')}${f.net === 2 ? ', about a place found by meaning' : ''}. Its quotes are checked; what it makes of them is not.`,
    f.back ? 'You closed this one, and the words it rests on have changed since, so it is open again.' : '',
    f.stands === 'open' && !f.last ? 'An earlier check found this. The last one did not.' : '',
    f.going_ahead_at ? `You are going ahead with it, and it stays open. Your reason: ${f.going_ahead_reason}` : '',
    f.unsure ? `It could not tell: ${f.unsure}` : '',
  ].filter(Boolean);
}
export function placeLine(p: Place): string {
  const t = p.story_time === null ? '' : `story time ${num(Number(p.story_time))}${p.time_basis === 'carried' ? ', taken from the scene before' : ''}`;
  return [p.title || 'Untitled', p.type === 'document' ? 'a document' : p.part ? partWord(p.part) : '', t, p.there ? '' : 'these words are no longer there'].filter(Boolean).join(' · ');
}
export type Verb = 'dismiss' | 'resolve' | 'go_ahead';
export const VERBS: [Verb, string, string][] = [
  ['dismiss', 'It is fine', 'Why is it fine? Your reason is kept in your decisions.'],
  ['resolve', 'I have dealt with it', 'What did you do about it? Your words are kept in your decisions.'],
  ['go_ahead', 'I am doing it anyway', 'Why? Your reason is kept, and the flag stays open.'],
];
export const closedLine = (f: Flag) => `${f.stands === 'resolved' ? 'Dealt with' : 'Fine'}${f.decided_at ? `, ${day(f.decided_at)}` : ''}: ${f.reason}`;

/** An empty result is about the nets, never about the story. */
export function emptyLine(flags: Flag[], c: Check): string | null {
  if (flags.some((f) => f.stands === 'open')) return null;
  const missing = notRun(c);
  return `${flags.length ? 'No flag is open now.' : 'Nothing found by the nets that ran.'}${missing.length ? ` ${missing.join(' ')}` : ''} That is not the same as nothing being touched.`;
}
const waiting = (c: Check) => c.work.filter((w) => w.state === 'waiting' || w.state === 'asking');
export function notRun(c: Check): string[] {
  const left = waiting(c).length, failed = c.work.filter((w) => w.state === 'failed').length;
  return [
    c.nets.exact.names + c.nets.exact.terms ? '' : 'The exact lookups had no name and no words to look for.',
    c.nets.meaning.ran ? '' : `The search by meaning did not run: ${c.nets.meaning.why}.`,
    left ? `A model has not been asked about ${plural(left, 'thing')} yet.` : '', failed ? `A model's answer failed for ${plural(failed, 'thing')}.` : '',
  ].filter(Boolean);
}
/** What ran, what it stood on, and what it could not see. Always shown, flags or none. */
export function coverageLines(c: Check): string[] {
  const { exact, meaning } = c.nets, { scenes: s, arcs, parts, found } = c.coverage, done = c.work.filter((w) => w.state === 'done').length;
  const never = parts.filter((p) => !p.asked), partly = parts.filter((p) => p.asked && p.asked < p.scenes);
  const group = (p: Part) => `${partWord(p.part)} (${p.asked ? `${p.scenes - p.asked} of ` : ''}${plural(p.scenes, 'scene')})`;
  return [
    ...(exact.names + exact.terms ? [`Exact lookups ran for ${[exact.names && plural(exact.names, 'name'), exact.terms && plural(exact.terms, 'phrase')].filter(Boolean).join(' and ')}.`] : []),
    ...(meaning.ran ? [`The search by meaning ran: ${plural(meaning.places ?? 0, 'place')} alike enough (${meaning.cutoff} or more, from the ${meaning.top_k} closest).${s.indexed < s.total ? ` ${s.total - s.indexed} of ${plural(s.total, 'scene')} are not indexed as they stand, so it could not find ${s.total - s.indexed === 1 ? 'that one' : 'those'}.` : ''}`] : []),
    !c.work.length ? 'Nothing was left over to ask a model about.' : done ? `${c.models.length ? c.models.map(modelName).join(', ') : 'A model'} answered about ${done} of ${plural(c.work.length, 'thing')}.` : '',
    ...notRun(c),
    `You have kept something from ${s.kept} of ${plural(s.total, 'scene')}.${s.kept < s.total ? ` In the other ${s.total - s.kept}, only words can be found, not who is there or what they learn.` : ''}`,
    s.carried + s.unknown ? `Story time: ${s.marked} you gave, ${s.carried} taken from the scene before, ${s.unknown} unknown.${s.cannot_tell ? ` For ${plural(s.cannot_tell, 'scene')} it cannot be told whether they come before the change or after.` : ''}` : 'Every scene has a story time you gave.',
    `${plural(arcs.confirmed, 'arc')} you have kept could be checked.${arcs.unconfirmed ? ` ${plural(arcs.unconfirmed, 'arc')} proposed and not kept ${arcs.unconfirmed === 1 ? 'was' : 'were'} left out${found.arcs_unconfirmed ? `; ${found.arcs_unconfirmed} of them touch${found.arcs_unconfirmed === 1 ? 'es' : ''} this change` : ''}.` : ''}`,
    ...(never.length ? [`No model has been asked for arcs in ${never.map(group).join(', ')}, so an arc there is known only if you added it.`] : []),
    ...(partly.length ? [`Not yet asked for arcs: ${partly.map(group).join(', ')}.`] : []),
    ...(found.later_not_asked ? [`${plural(found.later_not_asked, 'later scene')} of people who learnt something from them share no telling words with what they learnt, so ${found.later_not_asked === 1 ? 'it was' : 'they were'} not asked about.`] : []),
  ].filter(Boolean);
}
/** What it reached and did not flag, by reason, and what failed. */
export function lookYourself(c: Check): { why: string; items: { type: Touched['type']; id: string; title: string }[] }[] {
  const out = new Map<string, Touched[]>();
  for (const t of [...c.touched, ...c.work.flatMap((w) => w.cannot_tell ?? [])]) out.set(t.why, [...(out.get(t.why) ?? []), t]);
  return [...out].map(([why, items]) => ({ why: `${why[0].toUpperCase()}${why.slice(1)}`, items }));
}
export const failures = (c: Check) => c.work.filter((w) => w.state === 'failed' || (w.state === 'done' && w.why)).map((w) => `About ${w.label}: ${w.why}`);

// ---------------------------------------------------------------- asking a model

export type ImpactPlan = { model: string | null; modelProblem: string | null; pieces: number; places: number; estimates: (PlanEstimate & { tooSmall: boolean })[] };
export const GUESS = 'A rough guess: how much it answers is not known beforehand.';
export const ASKS = 'It is sent your words, the scenes in question with a few earlier ones, and the lines of the arcs they belong to. Each quote in its answer is checked against its scene.';
export const IMPACT_WORDS: RunWords = {
  item: 'flag', paused: 'Paused. What has been found is kept.', stuck: 'could not be checked', none: 'Nothing is left to ask about.',
  end: (s) => `Done.${s.failed ? ` ${plural(s.failed, 'thing')} could not be checked; the reason is below.` : ''}`,
};
