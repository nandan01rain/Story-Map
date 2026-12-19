// GENERATED from mobile/src/lib/readingRecord.ts by scripts/build-reading-kit.mjs. Change that file, not this one.
(function (root) {
'use strict';
// Reading scenes into the record, and confirming what was taken (impact build R3, step 7). Everything the two
// apps share: what to ask the database, how a scene's items are grouped, what a decision sends, the words on
// screen, and the loop that reads one scene after another.
//
// ONE SOURCE for both apps. reading-kit.js (the web) is generated from this file: after any change here run
//   node scripts/build-reading-kit.mjs
// supabase/tests/r3_screens.mjs fails if the two have drifted.

/** Per scene: how many items wait for the writer, and how many kept ones have lost their line. */

const TRIAL_SCENES = 5;
const NEEDS = 'Reading needs its database tables. Paste supabase/migrations/20261219_reading_record.sql into the SQL Editor first.';

// ---------------------------------------------------------------- words and numbers

const num = (n        ) => Math.round(n).toLocaleString('en-US');
const plural = (n        , one        , many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
/** Two figures, so an estimate does not look like a measurement. */
const about = (n        ) => { if (n < 100) return num(n); const p = 10 ** (Math.floor(Math.log10(n)) - 1); return num(Math.round(n / p) * p); };

function spanWords(ms        )         {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 90) return plural(s, 'second');
  const m = Math.ceil(s / 60);
  if (m < 90) return plural(m, 'minute');
  const h = Math.floor(m / 60);
  return m % 60 ? `${plural(h, 'hour')} ${plural(m % 60, 'minute')}` : plural(h, 'hour');
}

/** What reading would cost on one model, as lines. */
function estimateLines(e              )           {
  if (!e.scenes) return ['Nothing is due.'];
  const time = e.days !== null && e.days > 1
    ? `About ${Math.ceil(e.days * 10) / 10} days at its daily limits; it carries on each day where it stopped.`
    : `About ${spanWords(Math.max(1, e.minutes) * 60_000)} at its per-minute limits, plus the model's own thinking time.`;
  return [
    `${plural(e.scenes, 'scene')}: about ${about(e.input)} tokens sent and ${about(e.output)} back.`,
    time,
    e.usd === null ? `Cost: ${e.priceNote}.` : `Cost: about $${e.usd < 0.995 ? e.usd.toFixed(2) : e.usd.toFixed(1)} (${e.priceNote}).`,
    e.basis === 'measured' ? 'Worked out from the scenes it has read.' : 'A rough guess until five scenes have been read.',
    `Limits used: ${limitWords(e.limits)}${e.limitsAreYours ? ' (yours).' : ". These are cautious starting figures, not the provider's word: put in the ones your console shows."}`,
  ];
}
function limitWords(l        )         {
  const parts = [l.rpm && `${num(l.rpm)} requests a minute`, l.tpm && `${num(l.tpm)} tokens a minute`, l.rpd && `${num(l.rpd)} requests a day`, l.tpd && `${num(l.tpd)} tokens a day`].filter(Boolean);
  return parts.length ? parts.join(', ') : 'none';
}

function qualityLine(q                         )         {
  const why = Object.entries(q.reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${num(n)}`).join(', ');
  return `${q.model.slice(q.model.indexOf(':') + 1)}: ${plural(q.scenes, 'scene')} read, ${plural(q.kept, 'item')} kept, ${num(q.discarded)} thrown away (${(q.rate * 100).toFixed(1)}%)${why ? `: ${why}` : ''}.`;
}

function sceneStateWords(s           , w                                    )         {
  if (s.state === 'failed') return `Not read: ${s.error ?? 'it failed'}`;
  if (s.state === 'reading') return 'Being read, or cut off a moment ago; it is offered again after five minutes.';
  if (s.state === 'unread') return 'Not read yet';
  const bits = [s.state === 'changed' ? 'Edited since it was read' : 'Read'];
  if (w?.waiting) bits.push(`${num(w.waiting)} to look at`);
  if (w?.gone) bits.push(`${num(w.gone)} kept, but the line has gone`);
  if (!w?.waiting && !w?.gone && s.state === 'read') bits.push('all looked at');
  return bits.join(' · ');
}

// ---------------------------------------------------------------- one scene's record

const GROUPS                       = [
  ['character', 'Who is in it'], ['location', 'Where'], ['faction', 'Groups and sides'],
  ['interaction', 'What passes between people'], ['happens', 'What happens'], ['learned', 'What somebody learns'],
];
const INTERACTION_TYPES = ['confrontation', 'alliance', 'betrayal', 'mentorship', 'romantic', 'other'];
const VALENCES = ['positive', 'negative', 'ambiguous'];

function recordGroups(nodes        , edges        , sourceId        )                {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const live = (x                    ) => x.status === 'candidate' || x.status === 'confirmed';
  const items               = [];
  const base = (x             ) => ({ id: x.id, quote: x.quote ?? '', kept: x.status === 'confirmed', gone: x.status === 'confirmed' && x.needs_review, learners: []                           });
  for (const e of edges.filter(live)) {
    const from = byId.get(e.from_node_id), to = byId.get(e.to_node_id);
    if (!from || !to) continue;
    if (e.edge_type === 'PRESENT_AT') {
      const kind = (['character', 'location', 'faction'].includes(from.node_type) ? from.node_type : 'character')            ;
      items.push({ ...base(e), table: 'edge', kind, text: from.label, newName: from.status === 'candidate' ? { id: from.id, name: from.label } : null });
    } else if (e.edge_type === 'INTERACTS_WITH') {
      const p = e.properties ?? {};
      items.push({ ...base(e), table: 'edge', kind: 'interaction', text: `${from.label} and ${to.label}`, newName: null, type: String(p.interaction_type ?? 'other'), valence: String(p.valence ?? 'ambiguous'), description: String(p.description ?? '') });
    }
  }
  for (const n of nodes.filter((x) => x.node_type === 'fact' && x.source_id === sourceId && live(x))) {
    const p = n.properties ?? {};
    items.push({
      ...base(n), table: 'node', kind: p.kind === 'learned' ? 'learned' : 'happens', text: String(p.description ?? n.label), description: String(p.description ?? n.label), newName: null,
      learners: edges.filter((e) => live(e) && e.edge_type === 'KNOWS_ABOUT' && e.to_node_id === n.id).map((e) => ({ id: e.id, name: byId.get(e.from_node_id)?.label ?? '?' })),
    });
  }
  const at = (i            ) => (i.kept && !i.gone ? 1 : 0);
  return GROUPS.map(([kind, title]) => ({ kind, title, items: items.filter((i) => i.kind === kind).sort((a, b) => at(a) - at(b)) })).filter((g) => g.items.length);
}

/** What the writer has marked on screen, by item id. Nothing is saved until they save. */

/** The batch to send. Marking a new name "not a name" refuses the name itself, so it is not offered again. */
function decisionsFor(groups               , marks       )                            {
  const out                            = [];
  for (const i of groups.flatMap((g) => g.items)) {
    const m = marks[i.id];
    if (!m) continue;
    if (m.notAName && i.newName) { out.push({ table: 'node', id: i.newName.id, decision: 'dismiss' }); continue; }
    if (i.newName && m.edit?.label && m.decision === 'confirm') out.push({ table: 'node', id: i.newName.id, decision: 'confirm', edit: { label: m.edit.label } });
    // Dropping something drops its edits with it.
    const { label: _label, ...edit } = m.decision === 'confirm' ? m.edit ?? {} : {};
    out.push({ table: i.table, id: i.id, decision: m.decision, ...(Object.keys(edit).length ? { edit } : {}) });
  }
  return out;
}

/** The scene's text in paragraphs, with the chosen quote marked wherever it falls. */
function paragraphs(text        , quote        )                                                                          {
  const start = quote ? text.indexOf(quote) : -1, end = start + quote.length;
  const out                                                                          = [];
  let pos = 0;
  for (const line of text.split('\n')) {
    const a = pos, b = pos + line.length;
    pos = b + 1;
    if (!line.trim()) continue;
    const s = start < 0 ? b : Math.min(Math.max(start, a), b), e = start < 0 ? b : Math.min(Math.max(end, a), b);
    const has = start >= 0 && e > s;
    out.push({ key: a, has, parts: (has ? [[a, s, false], [s, e, true], [e, b, false]] : [[a, b, false]]                               ).filter((x) => (x[1]          ) > (x[0]          )).map(([x, y, on]) => ({ text: text.slice(x          , y          ), on: on            })) });
  }
  return out;
}

// ---------------------------------------------------------------- the database

// supabase-js, as either app has it.

const say = (m        ) => (/could not find the function|does not exist|schema cache/i.test(m) ? NEEDS : m);

async function loadScene(sb    , projectId        , source           )                       {
  const none = { title: '', text: '', groups: [], names: [] };
  const [src, edges, facts, names] = await Promise.all([
    sb.rpc('reading_sources', { p_project_id: projectId, p_source_id: source.id }),
    sb.from('graph_edges').select('id, from_node_id, to_node_id, edge_type, status, source, quote, needs_review, properties, confidence').eq('project_id', projectId).eq('source_id', source.id).is('branch_id', null).in('status', ['candidate', 'confirmed']).order('created_at').limit(1000),
    sb.from('graph_nodes').select('id').eq('project_id', projectId).eq('source_id', source.id).eq('node_type', 'fact').is('branch_id', null).in('status', ['candidate', 'confirmed']).limit(1000),
    sb.rpc('reading_roster', { p_project_id: projectId, p_branch_id: null }),
  ]);
  const failed = src.error ?? edges.error ?? facts.error ?? names.error;
  if (failed) return { ...none, error: say(failed.message) };
  const ids = [...new Set([...(edges.data          ).flatMap((e) => [e.from_node_id, e.to_node_id]), ...(facts.data                    ).map((n) => n.id)])];
  const nodes         = [];
  // In small lots: every id goes in the address of the request.
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await sb.from('graph_nodes').select('id, label, node_type, status, source, quote, needs_review, properties, source_id, confidence').eq('project_id', projectId).in('id', ids.slice(i, i + 100));
    if (error) return { ...none, error: say(error.message) };
    nodes.push(...data);
  }
  const row = (src.data ?? [])[0];
  return { title: row?.title ?? '', text: row?.body ?? '', groups: recordGroups(nodes, edges.data          , source.id), names: names.data ?? [], error: row ? null : 'This scene has no text to show: its versions are set aside, or it was removed.' };
}

async function loadWaiting(sb    , projectId        )                                                      {
  const { data, error } = await sb.rpc('reading_waiting', { p_project_id: projectId, p_branch_id: null });
  return { waiting: (data ?? {})           , error: error ? say(error.message) : null };
}

async function saveDecisions(sb    , projectId        , items                           )                         {
  const { error } = await sb.rpc('decide_reading', { p_project_id: projectId, p_items: items });
  if (!error) return null;
  return error.code === '23505' ? 'That name is already on the list. Use "Same as" to fold the two together.' : say(error.message);
}

/** "The same person as": the new name becomes another name for one already known. */
async function foldName(sb    , projectId        , from        , into                                                    )                         {
  const { error } = await sb.rpc('merge_graph_entity', { p_project_id: projectId, p_from: from, p_into: into.node_id, p_into_cast: into.node_id ? null : into.cast_id });
  return error ? say(error.message) : null;
}

// ---------------------------------------------------------------- reading one after another

/**
 * Call reading-next until there is nothing left, the writer stops it, or it should not go on. Each call reads one
 * scene and is saved before the next, so stopping (or closing the app) at any moment loses at most one scene.
 */
async function runReading(o

 )                    {
  const sleep = o.sleep ?? ((ms        ) => new Promise      ((r) => setTimeout(r, ms)));
  const s           = { running: true, read: 0, failed: 0, left: null, line: 'Starting…', scene: null };
  const say_ = (line        , running = true) => { s.line = line; s.running = running; o.tick({ ...s }); return s; };
  let body = o.body, slowed = 0;
  say_('Reading…');
  for (;;) {
    if (o.stopped()) return say_('Paused. What has been read is kept.', false);
    const { data, error } = await o.next(body);
    if (body.retry) body = { ...body, retry: false }; // "try again" is for one call
    if (error) return say_(error, false);
    const r = (data ?? {})        ;
    if (typeof r.left === 'number') s.left = r.left;
    if (r.done) {
      return say_(r.busy ? `${plural(r.busy, 'scene')} being read on another device, or cut off a moment ago. Try again in five minutes.`
        : s.read || s.failed ? `Done: ${plural(s.read, 'scene')} read${s.failed ? `, ${num(s.failed)} not (the reason is beside each)` : ''}.` : 'Nothing to read: every scene is read as it stands.', false);
    }
    if (r.failed) { s.failed++; s.scene = r.scene ?? null; say_(`${r.scene?.title ?? 'A scene'} could not be read: ${r.failed}`); }
    else if (typeof r.kept === 'number') { s.read++; s.scene = r.scene ?? null; slowed = 0; say_(`${r.scene?.title ?? 'A scene'}: ${plural(r.kept, 'item')} kept, ${num(r.discarded ?? 0)} thrown away.`); }
    if (r.why === 'day') return say_(`The daily limit is reached. It lifts in ${spanWords(r.waitMs ?? 0)}; press read then, and it carries on.`, false);
    if (r.slowed && ++slowed >= 5) return say_('The provider keeps saying it is too fast. Put in the limits your console shows, or try later.', false);
    // Count down a second at a time, so a pause is heard at once and the wait can be seen.
    for (let wait = r.waitMs ?? 0; wait > 0 && !o.stopped(); wait -= 1000) {
      if (wait >= 2000) say_(r.trouble ? `The provider had trouble (${r.trouble}). Trying again in ${spanWords(wait)}.` : `Waiting ${spanWords(wait)}, to stay inside the limits.`);
      await sleep(Math.min(wait, 1000));
    }
  }
}
root.ReadingKit = { TRIAL_SCENES, plural, spanWords, estimateLines, limitWords, qualityLine, sceneStateWords, INTERACTION_TYPES, VALENCES, recordGroups, decisionsFor, paragraphs, loadScene, loadWaiting, saveDecisions, foldName, runReading };
})(typeof window !== 'undefined' ? window : globalThis);
