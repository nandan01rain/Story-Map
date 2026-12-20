// Reading scenes into the record, and confirming what was taken (impact build R3, step 7). Everything the two
// apps share: what to ask the database, how a scene's items are grouped, what a decision sends, the words on
// screen, and the loop that reads one scene after another.
//
// ONE SOURCE for both apps. reading-kit.js (the web) is generated from this file: after any change here run
//   node scripts/build-reading-kit.mjs
// supabase/tests/r3_screens.mjs fails if the two have drifted.

export type SourceRef = { type: 'treatment' | 'chapter'; id: string };
export type PlanScene = SourceRef & { title: string; chars: number; state: 'unread' | 'changed' | 'read' | 'failed' | 'reading'; error: string | null; found: number; kept: number; discarded: number };
export type Limits = { rpm?: number; tpm?: number; rpd?: number; tpd?: number };
export type Price = { in: number; out: number };
export type PlanEstimate = {
  key: string; provider: string; label: string; model: string; current: boolean; scenes: number; input: number; output: number;
  days: number | null; minutes: number; usd: number | null; basis: 'measured' | 'assumed'; limits: Limits; limitsAreYours: boolean; priceNote: string;
};
export type GoAhead = { model: string; at: string; scenes: number; tokens: number };
export type Plan = {
  model: string | null; modelProblem: string | null;
  counts: { total: number; due: number; unread: number; changed: number; read: number; failed: number; reading: number; notRead: number };
  leftOut: (SourceRef & { title: string; why: string | null })[];
  otherLive: (SourceRef & { title: string; versions: number })[];
  estimates: PlanEstimate[]; trial: { need: number; read: number }; go: GoAhead | null; blocked: string | null;
  quality: { model: string; scenes: number; found: number; kept: number; discarded: number; rate: number; reasons: Record<string, number> }[];
  scenes: PlanScene[];
};
/** Per scene: how many items wait for the writer, and how many kept ones have lost their line. */
export type Waiting = Record<string, { waiting: number; gone: number }>;

export const TRIAL_SCENES = 5;
const NEEDS = 'Reading needs its database tables. Paste supabase/migrations/20261219_reading_record.sql into the SQL Editor first.';

// ---------------------------------------------------------------- words and numbers

const num = (n: number) => Math.round(n).toLocaleString('en-US');
export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
/** Two figures, so an estimate does not look like a measurement. */
const about = (n: number) => { if (n < 100) return num(n); const p = 10 ** (Math.floor(Math.log10(n)) - 1); return num(Math.round(n / p) * p); };

export function spanWords(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 90) return plural(s, 'second');
  const m = Math.ceil(s / 60);
  if (m < 90) return plural(m, 'minute');
  const h = Math.floor(m / 60);
  return m % 60 ? `${plural(h, 'hour')} ${plural(m % 60, 'minute')}` : plural(h, 'hour');
}

/** What reading would cost on one model, as lines. */
export function estimateLines(e: PlanEstimate, guess = 'A rough guess until five scenes have been read.'): string[] {
  if (!e.scenes) return ['Nothing is due.'];
  const time = e.days !== null && e.days > 1
    ? `About ${Math.ceil(e.days * 10) / 10} days at its daily limits; it carries on each day where it stopped.`
    : `About ${spanWords(Math.max(1, e.minutes) * 60_000)} at its per-minute limits, plus the model's own thinking time.`;
  return [
    `${plural(e.scenes, 'scene')}: about ${about(e.input)} tokens sent and ${about(e.output)} back.`,
    time,
    e.usd === null ? `Cost: ${e.priceNote}.` : `Cost: about $${e.usd < 0.995 ? e.usd.toFixed(2) : e.usd.toFixed(1)} (${e.priceNote}).`,
    e.basis === 'measured' ? 'Worked out from the scenes it has read.' : guess,
    `Limits used: ${limitWords(e.limits)}${e.limitsAreYours ? ' (yours).' : ". These are cautious starting figures, not the provider's word: put in the ones your console shows."}`,
  ];
}
export function limitWords(l: Limits): string {
  const parts = [l.rpm && `${num(l.rpm)} requests a minute`, l.tpm && `${num(l.tpm)} tokens a minute`, l.rpd && `${num(l.rpd)} requests a day`, l.tpd && `${num(l.tpd)} tokens a day`].filter(Boolean);
  return parts.length ? parts.join(', ') : 'none';
}

export function qualityLine(q: Plan['quality'][number]): string {
  const why = Object.entries(q.reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${num(n)}`).join(', ');
  return `${q.model.slice(q.model.indexOf(':') + 1)}: ${plural(q.scenes, 'scene')} read, ${plural(q.kept, 'item')} kept, ${num(q.discarded)} thrown away (${(q.rate * 100).toFixed(1)}%)${why ? `: ${why}` : ''}.`;
}

export function sceneStateWords(s: PlanScene, w?: { waiting: number; gone: number }): string {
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

type Node = { id: string; label: string; node_type: string; status: string; source: string; quote: string | null; needs_review: boolean; properties: Record<string, unknown> | null; source_id: string | null; confidence: number | null };
type Edge = { id: string; from_node_id: string; to_node_id: string; edge_type: string; status: string; source: string; quote: string | null; needs_review: boolean; properties: Record<string, unknown> | null; confidence: number | null };

export type ItemKind = 'character' | 'location' | 'faction' | 'interaction' | 'happens' | 'learned';
export type RecordItem = {
  id: string; table: 'node' | 'edge'; kind: ItemKind;
  text: string; quote: string;
  /** Kept by the writer already. Anything else waits. */
  kept: boolean;
  /** Kept, but its line is no longer in the scene. */
  gone: boolean;
  /** The writer said no to it. Only ever listed in the trial's private file. */
  refused: boolean;
  /** A name not met before: its node, so it can be renamed, folded into another, or refused as a name. */
  newName: { id: string; name: string } | null;
  /** What an edit can change, as it stands. */
  type?: string; valence?: string; description?: string;
  /** Who learnt it. Each can be taken off on its own. */
  learners: { id: string; name: string }[];
};
export type RecordGroup = { kind: ItemKind; title: string; items: RecordItem[] };

const GROUPS: [ItemKind, string][] = [
  ['character', 'Who is in it'], ['location', 'Where'], ['faction', 'Groups and sides'],
  ['interaction', 'What passes between people'], ['happens', 'What happens'], ['learned', 'What somebody learns'],
];
export const INTERACTION_TYPES = ['confrontation', 'alliance', 'betrayal', 'mentorship', 'romantic', 'other'];
export const VALENCES = ['positive', 'negative', 'ambiguous'];

export function recordGroups(nodes: Node[], edges: Edge[], sourceId: string, refusedToo = false): RecordGroup[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const live = (x: { status: string }) => x.status === 'candidate' || x.status === 'confirmed' || (refusedToo && x.status === 'dismissed');
  const items: RecordItem[] = [];
  const base = (x: Node | Edge) => ({ id: x.id, quote: x.quote ?? '', kept: x.status === 'confirmed', gone: x.status === 'confirmed' && x.needs_review, refused: x.status === 'dismissed', learners: [] as RecordItem['learners'] });
  for (const e of edges.filter(live)) {
    const from = byId.get(e.from_node_id), to = byId.get(e.to_node_id);
    if (!from || !to) continue;
    if (e.edge_type === 'PRESENT_AT') {
      const kind = (['character', 'location', 'faction'].includes(from.node_type) ? from.node_type : 'character') as ItemKind;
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
  const at = (i: RecordItem) => (i.kept && !i.gone ? 1 : 0);
  return GROUPS.map(([kind, title]) => ({ kind, title, items: items.filter((i) => i.kind === kind).sort((a, b) => at(a) - at(b)) })).filter((g) => g.items.length);
}

export type Edit = { label?: string; description?: string; interaction_type?: string; valence?: string };
/** What the writer has marked on screen, by item id. Nothing is saved until they save. */
export type Marks = Record<string, { decision: 'confirm' | 'dismiss'; edit?: Edit; notAName?: boolean }>;

/** The batch to send. Marking a new name "not a name" refuses the name itself, so it is not offered again. */
export function decisionsFor(groups: RecordGroup[], marks: Marks): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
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
export function paragraphs(text: string, quote: string): { key: number; parts: { text: string; on: boolean }[]; has: boolean }[] {
  const start = quote ? text.indexOf(quote) : -1, end = start + quote.length;
  const out: { key: number; parts: { text: string; on: boolean }[]; has: boolean }[] = [];
  let pos = 0;
  for (const line of text.split('\n')) {
    const a = pos, b = pos + line.length;
    pos = b + 1;
    if (!line.trim()) continue;
    const s = start < 0 ? b : Math.min(Math.max(start, a), b), e = start < 0 ? b : Math.min(Math.max(end, a), b);
    const has = start >= 0 && e > s;
    out.push({ key: a, has, parts: (has ? [[a, s, false], [s, e, true], [e, b, false]] : [[a, b, false]] as [number, number, boolean][]).filter((x) => (x[1] as number) > (x[0] as number)).map(([x, y, on]) => ({ text: text.slice(x as number, y as number), on: on as boolean })) });
  }
  return out;
}

// ---------------------------------------------------------------- the database

// supabase-js, as either app has it.
type Sb = any;
const say = (m: string) => (/could not find the function|does not exist|schema cache/i.test(m) ? NEEDS : m);

/** One thing the model said that was not kept, and whether the writer says it should have been. */
export type Dropped = { part: string; item: Record<string, unknown>; why: string; shouldHave?: boolean };
/** A trial read: the model's answers as they came, and what was thrown away. Null for every other read. */
export type Trial = { readId: string; model: string; status: string; error: string | null; replies: string[]; dropped: Dropped[] };
export type SceneRecord = { title: string; text: string; groups: RecordGroup[]; names: { node_id: string | null; cast_id: string | null; kind: string; name: string }[]; trial: Trial | null; error: string | null };
export async function loadScene(sb: Sb, projectId: string, source: SourceRef, refusedToo = false): Promise<SceneRecord> {
  const none = { title: '', text: '', groups: [], names: [], trial: null };
  const wanted = refusedToo ? ['candidate', 'confirmed', 'dismissed'] : ['candidate', 'confirmed'];
  const [src, edges, facts, names, reads] = await Promise.all([
    sb.rpc('reading_sources', { p_project_id: projectId, p_source_id: source.id }),
    sb.from('graph_edges').select('id, from_node_id, to_node_id, edge_type, status, source, quote, needs_review, properties, confidence').eq('project_id', projectId).eq('source_id', source.id).is('branch_id', null).in('status', wanted).order('created_at').limit(1000),
    sb.from('graph_nodes').select('id').eq('project_id', projectId).eq('source_id', source.id).eq('node_type', 'fact').is('branch_id', null).in('status', wanted).limit(1000),
    sb.rpc('reading_roster', { p_project_id: projectId, p_branch_id: null }),
    sb.from('scene_reads').select('id, model, status, error, trial').eq('project_id', projectId).eq('source_id', source.id).is('branch_id', null).not('trial', 'is', null).order('started_at', { ascending: false }).limit(1),
  ]);
  const failed = src.error ?? edges.error ?? facts.error ?? names.error ?? reads.error;
  if (failed) return { ...none, error: say(failed.message) };
  const ids = [...new Set([...(edges.data as Edge[]).flatMap((e) => [e.from_node_id, e.to_node_id]), ...(facts.data as { id: string }[]).map((n) => n.id)])];
  const nodes: Node[] = [];
  // In small lots: every id goes in the address of the request.
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await sb.from('graph_nodes').select('id, label, node_type, status, source, quote, needs_review, properties, source_id, confidence').eq('project_id', projectId).in('id', ids.slice(i, i + 100));
    if (error) return { ...none, error: say(error.message) };
    nodes.push(...data);
  }
  const row = (src.data ?? [])[0], r = (reads.data ?? [])[0];
  const trial: Trial | null = r ? { readId: r.id, model: r.model, status: r.status, error: r.error, replies: r.trial.replies ?? [], dropped: r.trial.dropped ?? [] } : null;
  return { title: row?.title ?? '', text: row?.body ?? '', groups: recordGroups(nodes, edges.data as Edge[], source.id, refusedToo), names: names.data ?? [], trial, error: row ? null : 'This scene has no text to show: its versions are set aside, or it was removed.' };
}

export async function loadWaiting(sb: Sb, projectId: string): Promise<{ waiting: Waiting; error: string | null }> {
  const { data, error } = await sb.rpc('reading_waiting', { p_project_id: projectId, p_branch_id: null });
  return { waiting: (data ?? {}) as Waiting, error: error ? say(error.message) : null };
}

export async function saveDecisions(sb: Sb, projectId: string, items: Record<string, unknown>[]): Promise<string | null> {
  const { error } = await sb.rpc('decide_reading', { p_project_id: projectId, p_items: items });
  if (!error) return null;
  return error.code === '23505' ? 'That name is already on the list. Use "Same as" to fold the two together.' : say(error.message);
}

/** "The same person as": the new name becomes another name for one already known. */
export async function foldName(sb: Sb, projectId: string, from: string, into: { node_id: string | null; cast_id: string | null }): Promise<string | null> {
  const { error } = await sb.rpc('merge_graph_entity', { p_project_id: projectId, p_from: from, p_into: into.node_id, p_into_cast: into.node_id ? null : into.cast_id });
  return error ? say(error.message) : null;
}

// ---------------------------------------------------------------- the trial: what was thrown away, and whether it should have been

export function droppedWords(d: Dropped): { text: string; quote: string } {
  const s = (k: string) => String(d.item[k] ?? '').trim();
  const named = s('name') || s('known_as') || 'No name';
  const text = d.part === 'interactions' ? `${s('from') || '?'} and ${s('to') || '?'}: ${s('what')}` : d.part === 'facts' ? s('what') || 'Says nothing' : named;
  return { text, quote: s('quote') };
}

/** Say that a thrown-away item is true of the scene, or take that back. Saved at once. */
export async function saveShouldHave(sb: Sb, trial: Trial, index: number, shouldHave: boolean): Promise<{ trial: Trial; error: string | null }> {
  const next = { ...trial, dropped: trial.dropped.map((d, i) => (i === index ? { ...d, shouldHave } : d)) };
  const { error } = await sb.from('scene_reads').update({ trial: { replies: next.replies, dropped: next.dropped } }).eq('id', trial.readId);
  return error ? { trial, error: say(error.message) } : { trial: next, error: null };
}

/** Not the word check's doing: these are left out for what they are. */
const NOT_LOST_TO_WORDING = ['no name', 'says nothing', 'one person with themselves', 'a second one between the same two people'];
export type TrialCounts = { scenes: number; kept: number; refused: number; waiting: number; thrownAway: number; shouldHave: number; lostToWording: number; byReason: Record<string, number>; share: number };
/** Numbers only, safe to quote anywhere. Real items are those the writer kept and those they say should have been. */
export function trialCounts(scenes: { groups: RecordGroup[]; trial: Trial | null }[]): TrialCounts {
  const items = scenes.flatMap((s) => s.groups.flatMap((g) => g.items)), dropped = scenes.flatMap((s) => s.trial?.dropped ?? []);
  const missed = dropped.filter((d) => d.shouldHave), byReason: Record<string, number> = {};
  for (const d of missed) byReason[d.why] = (byReason[d.why] ?? 0) + 1;
  const kept = items.filter((i) => i.kept).length, lostToWording = missed.filter((d) => !NOT_LOST_TO_WORDING.includes(d.why)).length;
  return { scenes: scenes.length, kept, refused: items.filter((i) => i.refused).length, waiting: items.filter((i) => !i.kept && !i.refused).length, thrownAway: dropped.length, shouldHave: missed.length, lostToWording, byReason, share: kept + missed.length ? lostToWording / (kept + missed.length) : 0 };
}
export function trialLine(c: TrialCounts): string {
  const real = c.kept + c.shouldHave;
  return `${plural(c.scenes, 'trial scene')}: you kept ${num(c.kept)}, refused ${num(c.refused)}, and say ${num(c.shouldHave)} of the ${num(c.thrownAway)} thrown away should have been kept. Lost to the word check: ${num(c.lostToWording)} of ${plural(real, 'real item')} (${(c.share * 100).toFixed(0)}%).${c.waiting ? ` ${num(c.waiting)} still to decide, so these numbers are not final.` : ''}${c.share > 0.25 ? ' More than a quarter: this model loses too many good items.' : ''}`;
}

/** Everything about the trial, for the reviewer. Holds real scene text: it belongs in audits-private/ and nowhere else. */
export async function trialFile(sb: Sb, projectId: string, model: string): Promise<{ name: string; body: string; line: string; error: string | null }> {
  const none = { name: '', body: '', line: '' };
  const { data, error } = await sb.from('scene_reads').select('source_type, source_id').eq('project_id', projectId).eq('model', model).is('branch_id', null).not('trial', 'is', null).limit(1000);
  if (error) return { ...none, error: say(error.message) };
  const ids = new Map<string, SourceRef>((data as { source_type: SourceRef['type']; source_id: string }[]).map((r) => [r.source_id, { type: r.source_type, id: r.source_id }]));
  if (!ids.size) return { ...none, error: 'No trial scenes have been read on this model yet.' };
  const scenes: (SceneRecord & { id: string })[] = [];
  for (const src of ids.values()) {
    const got = await loadScene(sb, projectId, src, true);
    if (got.error) return { ...none, error: got.error };
    scenes.push({ ...got, id: src.id });
  }
  const counts = trialCounts(scenes);
  const body = JSON.stringify({
    note: 'PRIVATE: real scene text. Keep this file in audits-private/ (git-ignored). Only "counts" may be quoted in audits/.',
    model, counts,
    scenes: scenes.map((s) => ({
      id: s.id, title: s.title, text: s.text, read: s.trial?.status, error: s.trial?.error,
      taken: s.groups.flatMap((g) => g.items).map((i) => ({ kind: i.kind, text: i.text, type: i.type, valence: i.valence, description: i.description, learnt_by: i.learners.map((l) => l.name), quote: i.quote, writer: i.kept ? 'kept' : i.refused ? 'refused' : 'not decided' })),
      thrown_away: (s.trial?.dropped ?? []).map((d) => ({ ...d, shouldHave: !!d.shouldHave })), replies: s.trial?.replies ?? [],
    })),
  }, null, 1);
  return { name: `trial-${model.replace(/[^\w.-]+/g, '_')}.json`, body, line: trialLine(counts), error: null };
}

/** Asked before marking many at once: the count first, and that nobody has looked. */
export const bulkWords = (n: number) => ({ ask: `Mark ${plural(n, 'item')} as kept without looking at each?`, why: 'The word check proves the words are in the scene, not that they mean what the item says. Nothing is saved until you press Save.', yes: `Mark ${num(n)} as kept` });

// ---------------------------------------------------------------- reading one after another

type Step = {
  done?: boolean; busy?: number; left?: number; waitMs?: number; why?: 'minute' | 'day'; slowed?: boolean; trouble?: string;
  scene?: SourceRef & { title: string }; next?: SourceRef & { title: string }; failed?: string; found?: number; kept?: number; discarded?: number;
};
/** How a run speaks of what it does. Reading scenes unless told otherwise; the arc pass has its own (arcRecord.ts). */
export type RunWords = { item: string; paused: string; stuck: string; none: string; end: (s: RunState) => string };
const READING: RunWords = {
  item: 'item', paused: 'Paused. What has been read is kept.', stuck: 'could not be read', none: 'Nothing to read: every scene is read as it stands.',
  end: (s) => `Done: ${plural(s.read, 'scene')} read${s.failed ? `, ${num(s.failed)} not (the reason is beside each)` : ''}.`,
};
export type RunState = { running: boolean; read: number; failed: number; left: number | null; line: string; scene: (SourceRef & { title: string }) | null };

/**
 * Call reading-next until there is nothing left, the writer stops it, or it should not go on. Each call reads one
 * scene and is saved before the next, so stopping (or closing the app) at any moment loses at most one scene.
 */
export async function runReading(o: {
  next: (body: Record<string, unknown>) => Promise<{ data: unknown; error: string | null }>;
  body: Record<string, unknown>;
  stopped: () => boolean;
  tick: (s: RunState) => void;
  sleep?: (ms: number) => Promise<void>;
  words?: RunWords;
}): Promise<RunState> {
  const words = o.words ?? READING;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const s: RunState = { running: true, read: 0, failed: 0, left: null, line: 'Starting…', scene: null };
  const say_ = (line: string, running = true) => { s.line = line; s.running = running; o.tick({ ...s }); return s; };
  let body = o.body, slowed = 0;
  say_('Reading…');
  for (;;) {
    if (o.stopped()) return say_(words.paused, false);
    const { data, error } = await o.next(body);
    if (body.retry) body = { ...body, retry: false }; // "try again" is for one call
    if (error) return say_(error, false);
    const r = (data ?? {}) as Step;
    if (typeof r.left === 'number') s.left = r.left;
    if (r.done) {
      return say_(r.busy ? `${plural(r.busy, 'scene')} being read on another device, or cut off a moment ago. Try again in five minutes.`
        : s.read || s.failed ? words.end(s) : words.none, false);
    }
    if (r.failed) { s.failed++; s.scene = r.scene ?? null; say_(`${r.scene?.title ?? 'A scene'} ${words.stuck}: ${r.failed}`); }
    else if (typeof r.kept === 'number') { s.read++; s.scene = r.scene ?? null; slowed = 0; say_(`${r.scene?.title ?? 'A scene'}: ${plural(r.kept, words.item)} kept, ${num(r.discarded ?? 0)} thrown away.`); }
    if (r.why === 'day') return say_(`The daily limit is reached. It lifts in ${spanWords(r.waitMs ?? 0)}; press read then, and it carries on.`, false);
    if (r.slowed && ++slowed >= 5) return say_('The provider keeps saying it is too fast. Put in the limits your console shows, or try later.', false);
    // Count down a second at a time, so a pause is heard at once and the wait can be seen.
    for (let wait = r.waitMs ?? 0; wait > 0 && !o.stopped(); wait -= 1000) {
      if (wait >= 2000) say_(r.busy ? `Another device is at it, or was cut off a moment ago. Looking again in ${spanWords(wait)}.` : r.trouble ? `The provider had trouble (${r.trouble}). Trying again in ${spanWords(wait)}.` : `Waiting ${spanWords(wait)}, to stay inside the limits.`);
      await sleep(Math.min(wait, 1000));
    }
  }
}
