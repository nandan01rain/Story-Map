// GENERATED from mobile/src/lib/impactRecord.ts by scripts/build-reading-kit.mjs. Change that file, not this one.
(function (root) {
'use strict';
// Checking a change (impact build R6). Everything the two apps share: what to ask the database, what a decision sends,
// and the words on screen. The phone's ChangesScreen and ChangeScreen and the web's Check a change tab (studio.html)
// only draw it. No check ever says that nothing breaks: an empty one says which nets ran and what they could not see.
//
// ONE SOURCE for both apps. impact-kit.js (the web) is generated from this file: after any change here run
//   node scripts/build-reading-kit.mjs
// supabase/tests/r6_screens.mjs fails if the two have drifted.
const { everyRow, partWord } = root.ArcKit;
const { plural } = root.ReadingKit;

const NEEDS = 'Checking a change needs its database tables. Paste supabase/migrations/20261220c_change_check.sql into the SQL Editor first.';

const say = (m        ) => (/could not find the (function|table)|does not exist|schema cache|arcs need their/i.test(m) ? NEEDS : m);
const at = (projectId        , branch               ) => ({ p_project_id: projectId, p_branch_id: branch });
const rows = async    (sb    , fn        , args                         ) => { const r = await everyRow   (sb, fn, args); return { rows: r.rows, error: r.error ? say(r.error) : null }; };

// ---------------------------------------------------------------- writing one down

const emptyDraft = ()        => ({ words: '', names: [], terms: '', from: 'always', time: '', scene: null });
const HOWS                  = [['gone', 'No longer there'], ['changed', 'There, but different']];
const FROMS                            = [['always', 'The whole story'], ['time', 'From a story time'], ['scene', 'From a scene']];

/** The writer's own names that stand in these words, or every one of them when there are no words. */
async function findNames(sb    , projectId        , branch               , words               )                                                   {
  const r = await rows      (sb, 'change_names', { ...at(projectId, branch), p_words: words });
  return { names: r.rows, error: r.error };
}
/** What was found goes in as "different", the milder of the two: only the writer says that somebody is gone. */
function withNames(d       , found        )        {
  return { ...d, names: [...d.names, ...found.filter((f) => !d.names.some((n) => n.id === f.id)).map((f) => ({ id: f.id, label: f.label, how: 'changed'        }))] };
}
const setHow = (d       , id        , how            )        => ({ ...d, names: how ? d.names.map((n) => (n.id === id ? { ...n, how } : n)) : d.names.filter((n) => n.id !== id) });
const termsOf = (d       ) => [...new Set(d.terms.split(/[,\n]/).map((t) => t.trim()).filter(Boolean))];
function draftProblem(d       )                {
  if (!d.words.trim()) return 'Say what you are thinking of changing.';
  if (d.from === 'time' && (!d.time.trim() || !Number.isFinite(Number(d.time)))) return 'Give the story time it holds from, as a number.';
  if (d.from === 'scene' && !d.scene) return 'Choose the scene it holds from.';
  return null;
}
/** Said before it is checked, not held against the writer: a change that names nobody can be looked for by meaning only. */
const draftNote = (d       ) => (d.names.length || termsOf(d).length ? null : 'Nobody and no words are named, so the exact lookups will have nothing to look for.');
async function saveChange(sb    , projectId        , branch               , d       )                                                       {
  const { data, error } = await sb.rpc('save_change', { p: {
    project_id: projectId, branch_id: branch, words: d.words.trim(), names: d.names, terms: termsOf(d), applies_from: d.from,
    ...(d.from === 'time' ? { applies_from_story_time: Number(d.time) } : {}), ...(d.from === 'scene' && d.scene ? { applies_source_type: d.scene.type, applies_source_id: d.scene.id } : {}),
  } });
  return { id: data ?? null, error: error ? say(error.message) : null };
}

// ---------------------------------------------------------------- reading

async function loadChanges(sb    , projectId        , branch               )                                                       {
  const r = await rows        (sb, 'changes_list', at(projectId, branch));
  return { changes: r.rows, error: r.error };
}

async function loadCheck(sb    , projectId        , branch               , c                                       )                     {
  const [flags, run] = await Promise.all([
    rows      (sb, 'impact_flags', { ...at(projectId, branch), p_change: c.id }),
    c.run_id ? sb.from('impact_runs').select('id, status, started_at, models, touched, work, nets, coverage').eq('id', c.run_id).eq('project_id', projectId).maybeSingle() : { data: null, error: null },
  ]);
  return { flags: flags.rows, check: run.data ?? null, error: flags.error ?? (run.error ? say(run.error.message) : null) };
}
/** Which branch a change is in now, for a door that only knows the change. */
async function whereIs(sb    , projectId        , id        )                                                     {
  const { data } = await sb.from('changes').select('branch_id').eq('id', id).eq('project_id', projectId).maybeSingle();
  return { there: !!data, branch: data?.branch_id ?? null };
}
async function decideFlag(sb    , projectId        , id        , to                 , reason        )                         {
  const { error } = await sb.rpc('decide_flag', { p_project_id: projectId, p_flag: id, p_to: to, p_reason: reason });
  return error ? say(error.message) : null;
}
async function setAside(sb    , projectId        , id        , aside         )                         {
  const { error } = await sb.from('changes').update({ retired_at: aside ? new Date().toISOString() : null }).eq('id', id).eq('project_id', projectId);
  return error ? say(error.message) : null;
}

// ---------------------------------------------------------------- the list

const num = (n        ) => String(Math.round(n * 100) / 100);
const fromWords = (c                                                                            ) =>
  (c.applies_from === 'always' ? 'For the whole story' : c.applies_from === 'time' ? `From story time ${num(Number(c.applies_from_story_time))}` : `From “${c.applies_title || 'a scene that is gone'}” on`);
const aboutWords = (c                                 ) => [...c.names.map((n) => `${n.label} ${n.how === 'gone' ? 'no longer there' : 'different'}`), ...c.terms.map((t) => `“${t}” no longer holds`)].join(' · ');
const day = (t        ) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
function changeLine(c        )         {
  return [fromWords(c), !c.checked_at ? 'not checked yet' : c.open_flags ? `${plural(c.open_flags, 'flag')} open` : 'no flag open', c.closed_flags ? `${c.closed_flags} closed` : '',
    c.run_status === 'open' ? 'a model has not been asked about everything' : '', c.checked_at ? `checked ${day(c.checked_at)}` : '', c.retired_at ? 'set aside' : ''].filter(Boolean).join(' · ');
}
/** For the chat: what is open, from the database, beside whatever a reply says. */
function openLine(changes          )                {
  const live = changes.filter((c) => !c.retired_at && c.open_flags > 0), n = live.reduce((s, c) => s + c.open_flags, 0);
  return n ? `${plural(n, 'flag')} open, on ${plural(live.length, 'change')}. Nothing said here closes one.` : null;
}

// ---------------------------------------------------------------- the result

const KIND_WORDS                         = {
  direct_contradiction: 'Stands against it', knowledge_break: 'Somebody would not know this', timeline: 'The order of things', arc_setup_orphaned: 'Set up, with no answer', arc_payoff_displaced: 'An answer that loses its ground',
  theme_undercut: 'A theme it carries', symbol_break: 'A symbol it carries', other: 'Something else',
};
const kindOf = (f      ) => KIND_WORDS[f.kind] ?? f.kind;
const LAYERS                            = [[1, 'Directly', 'Lines the change itself speaks to.'], [2, 'What follows from it', 'Lines that rest on something the change takes away.']];
const layer = (flags        , n       ) => flags.filter((f) => f.stands === 'open' && f.layer === n);
const closed = (flags        ) => flags.filter((f) => f.stands !== 'open');
/** The database says how many are open; the screen must have drawn that many. Anything else is said, never passed over. */
function shownProblem(flags        )                {
  const drawn = LAYERS.reduce((n, [l]) => n + layer(flags, l).length, 0), open = flags[0]?.open_total ?? 0;
  return drawn === open ? null : `${open} flags are open and ${drawn} are shown here. Load this again before relying on it.`;
}
/** How much the open flags of a check are about: what "too big" is measured against. */
function touched(flags        )                                                 {
  const open = flags.filter((f) => f.stands === 'open'), places = new Map(open.flatMap((f) => f.places).map((p) => [`${p.type}:${p.id}`, p.type]));
  const docs = [...places.values()].filter((t) => t === 'document').length;
  return { arcs: new Set(open.map((f) => f.arc_id).filter(Boolean)).size, scenes: places.size - docs, docs };
}
function touchLine(flags        , c       )         {
  const { arcs, scenes, docs } = touched(flags), shut = closed(flags).length;
  return `Touches ${plural(arcs, 'arc')} and ${plural(scenes, 'scene')}${docs ? `, and ${plural(docs, 'document')}` : ''}${shut ? `, leaving out ${plural(shut, 'flag')} you closed` : ''}.${gaps(c) ? ' There may be more: what this check could not see is at the end.' : ''}`;
}
/** Something the nets stand on was missing, so what they found may not be all of it. */
const gaps = (c       ) => notRun(c).length > 0 || c.coverage.scenes.kept < c.coverage.scenes.total || c.coverage.scenes.cannot_tell > 0 || c.coverage.arcs.unconfirmed > 0 || c.coverage.parts.some((p) => p.asked < p.scenes);
const modelName = (m        ) => m.slice(m.indexOf(':') + 1);
function flagNotes(f      )           {
  return [
    f.net === 1 ? 'Found by an exact lookup.' : `Asked by ${modelName(f.model ?? 'a model')}${f.net === 2 ? ', about a place found by meaning' : ''}. Its quotes are checked; what it makes of them is not.`,
    f.back ? 'You closed this one, and the words it rests on have changed since, so it is open again.' : '',
    f.stands === 'open' && !f.last ? 'An earlier check found this. The last one did not.' : '',
    f.going_ahead_at ? `You are going ahead with it, and it stays open. Your reason: ${f.going_ahead_reason}` : '',
    f.unsure ? `It could not tell: ${f.unsure}` : '',
  ].filter(Boolean);
}
function placeLine(p       )         {
  const t = p.story_time === null ? '' : `story time ${num(Number(p.story_time))}${p.time_basis === 'carried' ? ', taken from the scene before' : ''}`;
  return [p.title || 'Untitled', p.type === 'document' ? 'a document' : p.part ? partWord(p.part) : '', t, p.there ? '' : 'these words are no longer there'].filter(Boolean).join(' · ');
}

const VERBS                           = [
  ['dismiss', 'It is fine', 'Why is it fine? Your reason is kept in your decisions.'],
  ['resolve', 'I have dealt with it', 'What did you do about it? Your words are kept in your decisions.'],
  ['go_ahead', 'I am doing it anyway', 'Why? Your reason is kept, and the flag stays open.'],
];
const closedLine = (f      ) => `${f.stands === 'resolved' ? 'Dealt with' : 'Fine'}${f.decided_at ? `, ${day(f.decided_at)}` : ''}: ${f.reason}`;

/** An empty result is about the nets, never about the story. */
function emptyLine(flags        , c       )                {
  if (flags.some((f) => f.stands === 'open')) return null;
  const missing = notRun(c);
  return `${flags.length ? 'No flag is open now.' : 'Nothing found by the nets that ran.'}${missing.length ? ` ${missing.join(' ')}` : ''} That is not the same as nothing being touched.`;
}
const waiting = (c       ) => c.work.filter((w) => w.state === 'waiting' || w.state === 'asking');
function notRun(c       )           {
  const left = waiting(c).length, failed = c.work.filter((w) => w.state === 'failed').length;
  return [
    c.nets.exact.names + c.nets.exact.terms ? '' : 'The exact lookups had no name and no words to look for.',
    c.nets.meaning.ran ? '' : `The search by meaning did not run: ${c.nets.meaning.why}.`,
    left ? `A model has not been asked about ${plural(left, 'thing')} yet.` : '', failed ? `A model's answer failed for ${plural(failed, 'thing')}.` : '',
  ].filter(Boolean);
}
/** What ran, what it stood on, and what it could not see. Always shown, flags or none. */
function coverageLines(c       )           {
  const { exact, meaning } = c.nets, { scenes: s, arcs, parts, found } = c.coverage, done = c.work.filter((w) => w.state === 'done').length;
  const never = parts.filter((p) => !p.asked), partly = parts.filter((p) => p.asked && p.asked < p.scenes);
  const group = (p      ) => `${partWord(p.part)} (${p.asked ? `${p.scenes - p.asked} of ` : ''}${plural(p.scenes, 'scene')})`;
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
function lookYourself(c       )                                                                                   {
  const out = new Map                   ();
  for (const t of [...c.touched, ...c.work.flatMap((w) => w.cannot_tell ?? [])]) out.set(t.why, [...(out.get(t.why) ?? []), t]);
  return [...out].map(([why, items]) => ({ why: `${why[0].toUpperCase()}${why.slice(1)}`, items }));
}
const failures = (c       ) => c.work.filter((w) => w.state === 'failed' || (w.state === 'done' && w.why)).map((w) => `About ${w.label}: ${w.why}`);

// ---------------------------------------------------------------- asking a model

const GUESS = 'A rough guess: how much it answers is not known beforehand.';
const ASKS = 'It is sent your words, the scenes in question with a few earlier ones, and the lines of the arcs they belong to. Each quote in its answer is checked against its scene.';
const IMPACT_WORDS           = {
  item: 'flag', paused: 'Paused. What has been found is kept.', stuck: 'could not be checked', none: 'Nothing is left to ask about.',
  end: (s) => `Done.${s.failed ? ` ${plural(s.failed, 'thing')} could not be checked; the reason is below.` : ''}`,
};
root.ImpactKit = { emptyDraft, HOWS, FROMS, findNames, withNames, setHow, termsOf, draftProblem, draftNote, saveChange, loadChanges, loadCheck, whereIs, decideFlag, setAside, fromWords, aboutWords, changeLine, openLine, kindOf, LAYERS, layer, closed, shownProblem, touched, touchLine, modelName, flagNotes, placeLine, VERBS, closedLine, emptyLine, notRun, coverageLines, lookYourself, failures, GUESS, ASKS, IMPACT_WORDS };
})(typeof window !== 'undefined' ? window : globalThis);
