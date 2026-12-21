// GENERATED from mobile/src/lib/arcRecord.ts by scripts/build-reading-kit.mjs. Change that file, not this one.
(function (root) {
'use strict';
// Arcs, their lines and links, and what things are for (impact build R5). Everything the two apps share: what to ask
// the database, what a decision sends, and the words on screen. The phone's ArcsScreen and ArcScreen and the web's
// Arcs tab (studio.html) only draw it.
//
// ONE SOURCE for both apps. arc-kit.js (the web) is generated from this file: after any change here run
//   node scripts/build-reading-kit.mjs
// supabase/tests/r5_screens.mjs fails if the two have drifted.
const { plural } = root.ReadingKit;

const KINDS                      = [['character_arc', 'Character arc'], ['thread', 'Thread'], ['theme', 'Theme'], ['symbol', 'Symbol'], ['myth_reference', 'Myth']];
const ROLES                   = [['setup', 'Sets it up'], ['development', 'Carries it on'], ['payoff', 'Pays it off'], ['reversal', 'Turns it round'], ['echo', 'Echoes it']];
const STATUSES                        = [['active', 'Active'], ['dormant', 'Dormant'], ['closed', 'Closed']];
const LINKS                       = [['depends_on', 'Depends on'], ['threatens', 'Threatens'], ['mirrors', 'Mirrors']];
const word = (list                    , k        ) => list.find(([x]) => x === k)?.[1] ?? k;
const kindWord = (k        ) => word(KINDS, k);
const roleWord = (r        ) => word(ROLES, r);

/** B1 is Book 1; every other group goes by its own name. */
const partWord = (p        ) => { const m = /^B(\d+)$/.exec(p); return m ? `Book ${m[1]}` : p; };

// ---------------------------------------------------------------- the database

const NEEDS = 'Arcs need their database tables. Paste supabase/migrations/20261220b_arcs.sql into the SQL Editor first.';
// supabase-js, as either app has it.

const say = (m        ) => (/could not find the (function|table)|does not exist|schema cache/i.test(m) ? NEEDS : m);

/**
 * Every row of a list function. The API stops a list at 1,000 rows without a word; each row carries the true total,
 * so a list that stops short is an error here and never passes for the whole.
 */
async function everyRow   (sb    , fn        , args                         )                                               {
  const rows                            = [];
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

async function loadArcs(sb    , projectId        , branch               )                   {
  const at = { p_project_id: projectId, p_branch_id: branch };
  const [list, counts] = await Promise.all([everyRow     (sb, 'arcs_list', at), sb.rpc('arc_counts', at)]);
  const error = list.error ?? (counts.error ? say(counts.error.message) : null);
  return { arcs: list.rows, counts: counts.data ?? null, error };
}

async function loadArc(sb    , projectId        , branch               , arcId        )                   {
  const at = { p_project_id: projectId, p_branch_id: branch };
  const [beats, links, intent] = await Promise.all([everyRow      (sb, 'arc_timeline', { ...at, p_arc: arcId }), sb.rpc('branch_links', at), loadIntent(sb, projectId, branch, 'arc', arcId)]);
  return { beats: beats.rows, links: ((links.data ?? [])             ).filter((l) => l.from_arc === arcId || l.to_arc === arcId), notes: intent.notes, error: beats.error ?? (links.error ? say(links.error.message) : null) ?? intent.error };
}

/** The people an arc can belong to: the writer's own Characters and those they have kept from the scenes. */
async function loadOwners(sb    , projectId        , branch               )                                                     {
  const { data, error } = await sb.rpc('reading_roster', { p_project_id: projectId, p_branch_id: branch });
  return { owners: ((data ?? [])                                                                                    ).filter((n) => n.kind === 'character').map((n) => ({ id: (n.node_id ?? n.cast_id)          , name: n.name })), error: error ? say(error.message) : null };
}

/** Every scene a line can be taken from, with its group, in the order they are read. */

async function loadScenes(sb    , projectId        , branch               )                                                         {
  const r = await everyRow                                                                                    (sb, 'arc_sources', { p_project_id: projectId, p_branch_id: branch, p_model: '' });
  return { scenes: r.rows.map((s) => ({ type: s.source_type, id: s.source_id, title: s.title, part: s.part })), error: r.error };
}
async function loadText(sb    , projectId        , id        )                                                  {
  const { data, error } = await sb.rpc('reading_sources', { p_project_id: projectId, p_source_id: id });
  return { text: data?.[0]?.body ?? '', error: error ? say(error.message) : data?.length ? null : 'This scene has no text to show.' };
}
/** The scene cut into sentences, each exactly as it stands, so that choosing one gives words that are in it. */
function sentences(text        )           {
  return (text.match(/[^\n]+?(?:[.!?…]+["'”’)\]]*(?=\s|$)|(?=\n|$))/g) ?? []).map((s) => s.trim()).filter(Boolean);
}

async function saveArcs(sb    , projectId        , branch               , items            )                                                    {
  const { data, error } = await sb.rpc('decide_arcs', { p_project_id: projectId, p_branch_id: branch, p_items: items });
  return { made: data?.made ?? [], error: error ? say(error.message) : null };
}
/** "The same as": one arc's lines, links and notes move to the other, and it stays behind saying where it went. */
async function mergeArcs(sb    , projectId        , branch               , from        , into        )                         {
  const { error } = await sb.rpc('merge_arcs', { p_project_id: projectId, p_branch_id: branch, p_from: from, p_into: into });
  return error ? say(error.message) : null;
}

// ---------------------------------------------------------------- decisions, marked first and sent together

/** The same press twice takes the mark off. */
function marked(marks          , table                , id        , decision                      )           {
  const out = { ...marks }, was = marks[id];
  if (was?.decision === decision) delete out[id]; else out[id] = { table, decision, edit: was?.edit };
  return out;
}
/** A change is also a yes: what the writer has put right, they mean to keep. */
const changed = (marks          , table                , id        , edit         )           => ({ ...marks, [id]: { table, decision: 'confirm', edit: { ...marks[id]?.edit, ...edit } } });

/** Arcs first, so that their lines are never kept under an arc that is still waiting. A change to what is dropped is not sent. */
function decisionsOf(marks          )             {
  const all = Object.entries(marks).map(([id, m]) => ({ table: m.table, id, decision: m.decision, ...(m.decision === 'confirm' && m.edit ? { edit: m.edit } : {}) }));
  return [...all.filter((x) => x.table === 'arc'), ...all.filter((x) => x.table === 'beat')];
}
const newArc = (kind        , title        , ownerId               )           => ({ table: 'arc', new: { kind, title, owner_id: ownerId } });
const newLine = (arcId        , s           , role        , quote        , note        )           => ({ table: 'beat', new: { arc_id: arcId, source_type: s.type, source_id: s.id, role, quote, note } });
const newLink = (from        , kind        , to        )           => ({ table: 'link', new: { from_arc: from, to_arc: to, kind } });
const unlink = (id        )           => ({ table: 'link', id, decision: 'retire' });
const restore = (table                , id        )           => ({ table, id, decision: 'restore' });

// ---------------------------------------------------------------- the list

const SHOWS                   = [['look', 'To look at'], ['kept', 'Kept'], ['aside', 'Set aside'], ['all', 'All']];
/** Not kept yet, or with a line that is not, or with a kept line that is no longer in its scene. */
const toLookAt = (a     ) => !a.retired_at && (!a.confirmed || a.waiting > 0 || a.gone > 0);
function shownArcs(arcs       , f                                                          )        {
  const find = f.find.trim().toLowerCase();
  return arcs.filter((a) => (f.show === 'aside' ? !!a.retired_at : f.show === 'look' ? toLookAt(a) : f.show === 'kept' ? a.confirmed && !a.retired_at : true)
    && (!f.kind || a.kind === f.kind) && (!f.part || a.parts.includes(f.part)) && (!find || `${a.title} ${a.owner_label ?? ''}`.toLowerCase().includes(find)));
}
function arcLine(a     , arcs       )         {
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
function countLines(c        )           {
  const s = c.scenes, unsure = s.carried + s.unknown;
  return [
    `${c.arcs.confirmed ? `${plural(c.arcs.confirmed, 'arc')} kept, with ${plural(c.beats.confirmed, 'line')}.` : 'No arcs kept yet.'}${c.arcs.unconfirmed + c.beats.unconfirmed ? ` ${plural(c.arcs.unconfirmed, 'arc')} and ${plural(c.beats.unconfirmed, 'line')} still to look at; nothing uses them until you keep them.` : ''}`,
    !s.total ? 'No scenes yet.' : !unsure ? `You have given all ${plural(s.total, 'scene')} a story time.`
      : `Story time: you have given it to ${s.marked} of ${plural(s.total, 'scene')}. ${s.carried ? `${s.carried} take it from the scene before. ` : ''}${s.unknown ? `${s.unknown} have none, so whether they come before or after a moment cannot be told.` : ''}`.trim(),
  ];
}

// ---------------------------------------------------------------- one arc's timeline

const time = (n        ) => String(Math.round(n * 100) / 100);
function whenWords(b      )         {
  const t = b.story_time !== null ? time(Number(b.story_time)) : '';
  const at = b.time_basis === 'marked' ? `story time ${t}` : b.time_basis === 'carried' ? `story time ${t}, taken from the scene before` : b.time_basis === 'reading order' ? 'no story time, shown where it is read' : 'not placed in the story';
  return [b.part ? partWord(b.part) : '', at, b.flashback ? 'flashback' : '', b.left_out ?? ''].filter(Boolean).join(' · ');
}
/** Counted, not only shown: how sure the order of these lines is. */
function orderLine(beats        )         {
  const live = beats.filter((b) => !b.retired_at), n = (k                    ) => live.filter((b) => b.time_basis === k).length;
  const [m, c, u, x] = [n('marked'), n('carried'), n('reading order'), n('not placed')];
  if (!live.length) return 'No lines yet.';
  if (m === live.length) return 'In story order, at times you gave.';
  return `In story order as far as it is known: ${[m && `${m} at a time you gave`, c && `${c} taken from the scene before`, u && `${u} with no story time, put where ${u === 1 ? 'it is' : 'they are'} read`, x && `${x} not placed`].filter(Boolean).join(', ')}.`;
}
/** A link as it reads from this arc's side. */
function linkWords(l         , arcId        , arcs       )         {
  const from = l.from_arc === arcId, other = arcs.find((a) => a.id === (from ? l.to_arc : l.from_arc))?.title ?? 'an arc that is gone';
  return `${l.kind === 'mirrors' ? 'Mirrors' : l.kind === 'depends_on' ? (from ? 'Depends on' : 'Needed by') : from ? 'Threatens' : 'Threatened by'} “${other}”`;
}
const askBulk = (n        , what        ) => ({ ask: `Mark ${plural(n, what)} as kept without looking at each?`, why: 'The word check proves the words are in the scene, not that they belong to this arc. Nothing is saved until you press Save.', yes: `Mark ${n} as kept` });
const askMerge = (from        , into        ) => ({ ask: `Is “${from}” the same arc as “${into}”?`, why: `Its lines, links and notes move to “${into}”, and “${from}” stays under Set aside, saying where it went. This cannot be undone with one press: the lines would have to be moved back by hand.`, yes: 'Yes, the same' });

// ---------------------------------------------------------------- what it is for, in the writer's words

const PURPOSE = 'What is this for?';

async function loadIntent(sb    , projectId        , branch               , about       , id        )                                                         {
  const { data, error } = await sb.rpc('intent_for', { p_project_id: projectId, p_branch_id: branch, p_about_type: about, p_about_id: id });
  return { notes: (data ?? [])                , error: error ? say(error.message) : null };
}
/** Asked once. An answer, or "not now", is the end of it; the writer can always add more themselves. */
const shouldAsk = (notes              , question = PURPOSE) => !notes.some((n) => n.question.trim().toLowerCase() === question.trim().toLowerCase());

/** With something said before still standing, nothing is saved and `ask` says what it is: the writer chooses. */
async function saveIntent(sb    , projectId        , branch               , about       , id        , text        , keep                                = null)                                                       {
  const { data, error } = await sb.rpc('save_intent', { p_project_id: projectId, p_branch_id: branch, p_about_type: about, p_about_id: id, p_text: text, p_keep: keep, p_question: PURPOSE });
  return { ask: data?.ask ?? null, error: error ? say(error.message) : null };
}
const KEEPS                                     = [['new', 'The new one'], ['old', 'The earlier one'], ['both', 'Both are true']];
const noteWhen = (n            ) => `${new Date(n.said_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}${n.status === 'superseded' ? ' · no longer current' : ''}`;

// ---------------------------------------------------------------- asking a model

/** What one part would cost on one model, in the shape estimateLines reads. */
function partEstimate(e             , part        )                                             {
  const p = e.parts.find((x) => x.part === part);
  return p ? { key: e.key, provider: e.provider, label: e.label, model: e.model, current: e.current, limits: e.limits          , limitsAreYours: e.limitsAreYours, priceNote: e.priceNote, ...p } : null;
}
const GUESS = 'A rough guess until it has answered five times.';
function partWords(p          )         {
  return [
    p.due ? `${plural(p.due, 'scene')} to ask about${p.changed ? ` (${p.changed} edited since)` : ''}` : p.read ? 'asked about as it stands' : 'nothing to ask about yet',
    p.read && p.due ? `${p.read} already asked about` : '', p.failed ? `${p.failed} failed` : '',
    p.notReady ? `${p.notReady} with nothing kept in ${p.notReady === 1 ? 'it' : 'them'} yet, so left out` : '',
  ].filter(Boolean).join(' · ');
}
function arcQualityLine(q                            )         {
  const why = Object.entries(q.reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
  return `${q.model.slice(q.model.indexOf(':') + 1)}: ${plural(q.scenes, 'scene')} asked about, ${plural(q.kept, 'line')} proposed, ${q.discarded} thrown away (${(q.rate * 100).toFixed(1)}%)${why ? `: ${why}` : ''}.`;
}
const ARC_WORDS           = {
  item: 'line', paused: 'Paused. What has been proposed is kept.', stuck: 'could not be asked about', none: 'Nothing to ask about here.',
  end: (s) => `Done.${s.failed ? ` ${plural(s.failed, 'request')} failed; “Try again” asks about those scenes once more.` : ''} What was proposed is in the list, to look at.`,
};
root.ArcKit = { KINDS, ROLES, STATUSES, LINKS, kindWord, roleWord, partWord, everyRow, loadArcs, loadArc, loadOwners, loadScenes, loadText, sentences, saveArcs, mergeArcs, marked, changed, decisionsOf, newArc, newLine, newLink, unlink, restore, SHOWS, toLookAt, shownArcs, arcLine, countLines, whenWords, orderLine, linkWords, askBulk, askMerge, PURPOSE, loadIntent, shouldAsk, saveIntent, KEEPS, noteWhen, partEstimate, GUESS, partWords, arcQualityLine, ARC_WORDS };
})(typeof window !== 'undefined' ? window : globalThis);
