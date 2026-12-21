// The library: everything the assistants can READ, and the checks they can run. No model is
// involved in any of this -- these are queries and arithmetic, run as the calling user so
// row-level security decides what is visible. The model's job is to choose which to call and
// to judge what comes back.
//
// Every result is plain text or compact JSON, sized for a model to read: long documents come
// back a page at a time with the offset of the next page, lists are capped, and anything
// truncated says so.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { everyRow, Stop } from './arcs.ts';
import { flagsBlock, openFlags } from './flags.ts';

export type ToolContext = {
  // deno-lint-ignore no-explicit-any
  supabase: SupabaseClient<any, any, any>;
  projectId: string;
  userId: string;
  agent: 'icarus' | 'daedalus';
  /** Null when the writer has no embedding key: meaning search falls back to exact words (§65). */
  embedQuery: ((text: string) => Promise<number[]>) | null;
  /** Proposals made during this turn, returned to the app with the reply. */
  proposals: { id: string; kind: string; summary: string }[];
};

type Row = Record<string, unknown>;

const PAGE_CHARS = 40_000;
// Names for any book index -- the app sets no number of books, and neither does this.
const BOOK_WORDS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen', 'Twenty'];
export const bookName = (i: number) => (BOOK_WORDS[i] ? `Book ${BOOK_WORDS[i]}` : `Book ${i + 1}`);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

async function rows(ctx: ToolContext, table: string, columns: string, extra?: (q: any) => any): Promise<Row[]> {
  let q = ctx.supabase.from(table).select(columns).eq('project_id', ctx.projectId);
  if (extra) q = extra(q);
  const { data, error } = await q;
  if (error) throw new Error(`${table}: ${error.message}`);
  return (data ?? []) as unknown as Row[];
}

/**
 * Find one row by id, then exact title, then a title containing the words. Ambiguity is an
 * error that lists the candidates, so the model asks again precisely instead of guessing.
 */
export function resolve<T extends Row>(list: T[], ref: unknown, titleOf: (r: T) => string, what: string): T {
  const want = str(ref).trim();
  if (!want) throw new Error(`Say which ${what}: an id or a title.`);
  const byId = list.find((r) => r.id === want);
  if (byId) return byId;
  const low = want.toLowerCase();
  const exact = list.filter((r) => titleOf(r).trim().toLowerCase() === low);
  if (exact.length === 1) return exact[0];
  const words = low.split(/\s+/).filter(Boolean);
  const loose = list.filter((r) => { const t = titleOf(r).toLowerCase(); return words.every((w) => t.includes(w)); });
  if (loose.length === 1) return loose[0];
  const found = (exact.length ? exact : loose).slice(0, 12);
  if (found.length === 0) throw new Error(`No ${what} matches "${want}".`);
  throw new Error(`"${want}" matches ${exact.length || loose.length} ${what}s; use an id. Candidates:\n` +
    found.map((r) => `- ${r.id}  ${titleOf(r)}`).join('\n'));
}

const page = (text: string, offset = 0) => {
  const start = Math.max(0, Math.floor(offset) || 0);
  const body = text.slice(start, start + PAGE_CHARS);
  const end = start + body.length;
  return `${body}${end < text.length ? `\n\n[… ${text.length - end} more characters. Call again with offset ${end}.]` : ''}`;
};

// ---- current and retired (2026-12-10, handoff §58) ----------------------------------------
// Retired documents (Archive, or retired by a ruling) and set-aside scene-sketch versions are
// HISTORY. Every read here leaves them out unless the call passes include_history -- enforced
// in this code and, once 20261210_retired_versions.sql is pasted, in the database too. The
// prompt's canon note is a third guard, not the only one.

/** Retired: by its status, or -- on a database without the status column yet -- typed Archive. */
export const isRetiredDoc = (d: Row) => (typeof d.status === 'string' ? d.status === 'retired' : str(d.type) === 'Archive');
const wantsHistory = (input: Row) => input.include_history === true;
const retiredMark = (d: Row) =>
  isRetiredDoc(d) ? `  [RETIRED${d.retired_on ? ` ${str(d.retired_on).slice(0, 10)}` : ''} · history, not canon]` : '';

// deno-lint-ignore no-explicit-any
type Db = SupabaseClient<any, any, any>;

/** Every history item's key ("document:<id>", "scene:<sketch id>"), for the guard on search results. */
async function historyKeys(supabase: Db, projectId: string): Promise<Set<string>> {
  const [docs, versions] = await Promise.all([
    supabase.from('documents').select('*').eq('project_id', projectId),
    supabase.from('treatment_versions').select('treatment_id, status').eq('project_id', projectId),
  ]);
  const keys = new Set<string>();
  for (const d of (docs.data ?? []) as Row[]) if (isRetiredDoc(d)) keys.add(`document:${d.id}`);
  const live = new Set<string>(), seen = new Set<string>();
  for (const v of (versions.data ?? []) as Row[]) { seen.add(str(v.treatment_id)); if (v.status === 'live') live.add(str(v.treatment_id)); }
  for (const t of seen) if (!live.has(t)) keys.add(`scene:${t}`);
  return keys;
}

// PostgREST answers PGRST202 when a function has no such argument: the database has not had
// 20261210_retired_versions.sql yet, so call it the old way and let the code guard do the work.
const oldSignature = (e: { code?: string; message: string } | null) => !!e && (e.code === 'PGRST202' || /Could not find the function|p_include_history/.test(e.message));

/** Semantic search with history left out (or, with includeHistory, marked). Used by every caller. */
export async function matchChunks(supabase: Db, projectId: string, embedding: number[], count: number, includeHistory = false): Promise<Row[]> {
  const args = { p_project_id: projectId, p_query_embedding: embedding, p_match_count: count };
  let res = await supabase.rpc('match_content_chunks', { ...args, p_include_history: includeHistory });
  if (oldSignature(res.error)) res = await supabase.rpc('match_content_chunks', args);
  if (res.error) throw new Error(res.error.message);
  const history = await historyKeys(supabase, projectId);
  const marked = ((res.data ?? []) as Row[]).map((m) => ({ ...m, retired: m.retired === true || history.has(`${m.source_type}:${m.source_id}`) }));
  return includeHistory ? marked : marked.filter((m) => !m.retired);
}

// Words too common to find anything by.
const STOP = new Set(('a about after again all also am an and any are as at be been before being both but by can could did do does ' +
  'doing down during each few for from further had has have having he her here hers him his how i if in into is it its just ' +
  'me more most my no nor not now of off on once only or other our out over own same she should so some such than that the ' +
  'their them then there these they this those through to too under until up very was we were what when where which while who ' +
  'whom why will with would you your yours first last does says said tell show find where any every').split(' '));

/**
 * A question turned into a word search that finds passages sharing ANY of its words, best first.
 * websearch_to_tsquery reads plain words as "all of these", which a whole question almost never
 * meets; joined with "or" it ranks by how many it shares instead.
 */
export function wordsQuery(question: string): string {
  const words = (String(question).toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? [])
    .map((w) => w.replace(/['’]s$/, ''))
    .filter((w) => w.length > 2 && !STOP.has(w));
  const unique = [...new Set(words)].slice(0, 12);
  return unique.length ? unique.join(' or ') : String(question);
}

/** Exact-word search with history left out (or marked). */
export async function searchWords(supabase: Db, projectId: string, query: string, includeHistory = false): Promise<Row[]> {
  let res = await supabase.rpc('search_everything', { p_project_id: projectId, p_query: query, p_include_history: includeHistory });
  if (oldSignature(res.error)) res = await supabase.rpc('search_everything', { p_project_id: projectId, p_query: query });
  if (res.error) throw new Error(res.error.message);
  const history = await historyKeys(supabase, projectId);
  const marked = ((res.data ?? []) as Row[]).map((h) => ({
    ...h,
    retired: h.retired === true || h.status === 'stale' || (h.kind === 'document' && history.has(`document:${h.id}`)),
  }));
  return includeHistory ? marked : marked.filter((h) => !h.retired);
}

// ---- shared shapes ---------------------------------------------------------------------

export async function loadChapters(ctx: ToolContext) {
  const list = await rows(ctx, 'chapters', 'id, book, act, "order", title, status, content, notes, annotations');
  return list.sort((a, b) => (a.book as number) - (b.book as number) || (a.act as number) - (b.act as number) || (a.order as number) - (b.order as number));
}

export type Scene = Row & {
  id: string; title: string; content: string; version_id?: string;
  became_type?: string | null; became_id?: string | null; position?: number;
  /** Every version set aside: history. Only returned with includeHistory. */
  stale?: boolean;
};

export async function loadScenes(ctx: ToolContext, includeHistory = false): Promise<Scene[]> {
  const [treatments, versions] = await Promise.all([
    rows(ctx, 'treatments', 'id, title, position, became_type, became_id'),
    rows(ctx, 'treatment_versions', 'id, treatment_id, content, status, created_at'),
  ]);
  return treatments
    .sort((a, b) => Number(a.position) - Number(b.position))
    .map((t) => {
      const mine = versions.filter((v) => v.treatment_id === t.id);
      const newest = (list: Row[]) => [...list].sort((a, b) => str(b.created_at).localeCompare(str(a.created_at)))[0];
      const liveOne = newest(mine.filter((v) => v.status === 'live'));
      const live = liveOne ?? newest(mine);
      const content = str(live?.content);
      const first = content.split('\n').map((l) => l.trim().replace(/^#+\s*/, '').replace(/\*\*/g, '')).find((l) => l && !/^(Chapter|POV|Purpose|Events|Characters & reactions|Ends on|Draft):?/.test(l)) ?? '';
      return { ...t, title: str(t.title).trim() || first || 'Untitled scene', content, version_id: live?.id as string | undefined, stale: !liveOne } as Scene;
    })
    .filter((s) => includeHistory || !s.stale);
}

const sceneMark = (s: Scene) => (s.stale ? '  [SET ASIDE · every version is stale; history]' : '');

export const chapterLabel = (c: Row, all: Row[]) => {
  const inBook = all.filter((x) => x.book === c.book);
  return `${bookName(c.book as number)}, Act ${c.act}, Chapter ${inBook.indexOf(c) + 1}: ${str(c.title) || 'Untitled'}`;
};

// ---- read tools --------------------------------------------------------------------------

export async function searchLibrary(ctx: ToolContext, input: Row) {
  const query = str(input.query).trim();
  if (!query) throw new Error('query is required.');
  const kinds = Array.isArray(input.kinds) ? (input.kinds as string[]) : null;
  if (!ctx.embedQuery) {
    return '(Meaning search is off: the writer has no embedding key. This is an exact-word search on the same question.)\n' +
      await keywordSearch(ctx, { ...input, query: wordsQuery(query) });
  }
  const embedding = await ctx.embedQuery(query);
  const found = await matchChunks(ctx.supabase, ctx.projectId, embedding, kinds ? 40 : 15, wantsHistory(input));
  const hits = found.filter((m) => !kinds || kinds.includes(str(m.source_type))).slice(0, 15);
  if (!hits.length) return 'Nothing in the index matched. The index may not cover this yet; try keyword_search.';
  return hits.map((m, i) => `[${i + 1}] ${m.source_type} ${m.source_id} · ${m.source_title}${m.retired ? '  [RETIRED · history, not canon]' : ''}\n${m.content}`).join('\n\n---\n\n');
}

export async function keywordSearch(ctx: ToolContext, input: Row) {
  const query = str(input.query).trim();
  if (!query) throw new Error('query is required.');
  const hits = await searchWords(ctx.supabase, ctx.projectId, query, wantsHistory(input));
  if (!hits.length) return `No exact-word match for "${query}".`;
  return hits.slice(0, 25).map((h) => `- ${h.kind} ${h.id}${h.parent_id ? ` (in ${h.parent_id})` : ''} · ${h.title}${h.retired ? '  [RETIRED · history, not canon]' : ''}\n  ${str(h.snippet).replace(/<\/?(b|mark)>/g, '**')}`).join('\n') +
    (hits.length > 25 ? `\n[${hits.length - 25} more not shown; narrow the query.]` : '');
}

export async function listDocuments(ctx: ToolContext, input: Row) {
  const type = str(input.type).trim();
  const all = await rows(ctx, 'documents', '*');
  const docs = wantsHistory(input) ? all : all.filter((d) => !isRetiredDoc(d));
  const list = docs.filter((d) => !type || str(d.type) === type).sort((a, b) => str(a.title).localeCompare(str(b.title)));
  const held = all.length - docs.length;
  return (list.map((d) => `- ${d.id}  [${d.type}] ${d.title}  (${str(d.content).length.toLocaleString()} chars)${retiredMark(d)}`).join('\n') || 'No documents.') +
    (held ? `\n[${held} retired document${held === 1 ? '' : 's'} left out: history, not canon. Pass include_history only if the writer asks about history.]` : '');
}

export async function readDocument(ctx: ToolContext, input: Row) {
  const all = await rows(ctx, 'documents', '*');
  if (!wantsHistory(input)) {
    const current = all.filter((d) => !isRetiredDoc(d));
    try {
      const d = resolve(current, input.document, (r) => str(r.title), 'document');
      return `${d.title}  [${d.type}]  id ${d.id}  · ${str(d.content).length.toLocaleString()} chars\n\n${page(str(d.content), Number(input.offset))}`;
    } catch (e) {
      // Said plainly when what was asked for is history, so it is not mistaken for missing.
      const old = all.filter(isRetiredDoc);
      let hit: Row | null = null;
      try { hit = resolve(old, input.document, (r) => str(r.title), 'document'); } catch { /* not history either */ }
      if (hit) throw new Error(`"${hit.title}" is retired${hit.retired_on ? ` (since ${str(hit.retired_on).slice(0, 10)})` : ''}: history, not canon. Read it only if the writer asks about history, with include_history: true.`);
      throw e;
    }
  }
  const d = resolve(all, input.document, (r) => str(r.title), 'document');
  return `${d.title}  [${d.type}]  id ${d.id}${retiredMark(d)}  · ${str(d.content).length.toLocaleString()} chars\n\n${page(str(d.content), Number(input.offset))}`;
}

export async function outline(ctx: ToolContext) {
  const [chapters, scenes, events, docs] = await Promise.all([
    loadChapters(ctx), loadScenes(ctx),
    rows(ctx, 'storyboard_events', 'id, book').catch(() => [] as Row[]),
    rows(ctx, 'documents', '*'),
  ]);
  const lines: string[] = [];
  let book = -1, act = -1;
  for (const c of chapters) {
    if (c.book !== book) { book = c.book as number; act = -1; lines.push(`\n${bookName(book)}  (${events.filter((e) => e.book === book).length} storyboard notes)`); }
    if (c.act !== act) { act = c.act as number; lines.push(`  Act ${act}`); }
    lines.push(`    - ${c.id}  ${c.title || 'Untitled'} (${c.status}, ${str(c.content).trim().split(/\s+/).filter(Boolean).length} words)`);
  }
  if (!chapters.length) lines.push('No chapters yet.');
  lines.push(`\nScenes: ${scenes.length} (${scenes.filter((s) => s.became_type === 'chapter').length} became chapters).`);
  const types: Record<string, number> = {};
  for (const d of docs.filter((x) => !isRetiredDoc(x))) types[str(d.type)] = (types[str(d.type)] ?? 0) + 1;
  const retired = docs.filter(isRetiredDoc).length;
  lines.push(`Documents: ${Object.entries(types).map(([t, n]) => `${n} ${t}`).join(', ')}${retired ? `; ${retired} retired (history, left out)` : ''}.`);
  return lines.join('\n').trim();
}

export async function readChapter(ctx: ToolContext, input: Row) {
  const chapters = await loadChapters(ctx);
  const c = resolve(chapters, input.chapter, (r) => str(r.title), 'chapter');
  const notes = str(c.notes).trim();
  return `${chapterLabel(c, chapters)}  ·  id ${c.id}  ·  ${c.status}${notes ? `\nNotes: ${notes}` : ''}\n\n${page(str(c.content), Number(input.offset))}`;
}

export async function listScenes(ctx: ToolContext, input: Row) {
  const scenes = await loadScenes(ctx, wantsHistory(input));
  const q = str(input.contains).toLowerCase().trim();
  const list = scenes.filter((s) => !q || (s.title + '\n' + s.content).toLowerCase().includes(q));
  return list.slice(0, 60).map((s) => `- ${s.id}  ${s.title}${s.became_type === 'chapter' ? `  → chapter ${s.became_id}` : ''}${sceneMark(s)}`).join('\n') +
    (list.length > 60 ? `\n[${list.length - 60} more; narrow with contains.]` : '') || 'No scenes match.';
}

export async function readScene(ctx: ToolContext, input: Row) {
  const scenes = await loadScenes(ctx, wantsHistory(input));
  const s = resolve(scenes, input.scene, (r) => str(r.title), 'scene');
  return `${s.title}  ·  id ${s.id}${s.became_type ? `  ·  became ${s.became_type} ${s.became_id}` : ''}${sceneMark(s)}\n\n${page(s.content, Number(input.offset))}`;
}

export async function listPages(ctx: ToolContext, input: Row) {
  const pages = await rows(ctx, 'sticky_notes', '*');
  const q = str(input.contains).toLowerCase().trim();
  const list = pages
    .filter((p) => !q || str(p.content).toLowerCase().includes(q))
    .sort((a, b) => str(b.updated_at ?? b.created_at).localeCompare(str(a.updated_at ?? a.created_at)));
  return list.slice(0, 40).map((p) => {
    const first = str(p.content).split('\n').find((l) => l.trim()) ?? '';
    return `- ${p.id}  ${str(p.created_at).slice(0, 10)}  ${first.slice(0, 90)}${p.became_type ? `  → became ${p.became_type}` : ''}`;
  }).join('\n') || 'No pages.';
}

export async function readPage(ctx: ToolContext, input: Row) {
  const pages = await rows(ctx, 'sticky_notes', '*');
  const p = resolve(pages, input.page, (r) => str(r.content).split('\n')[0] ?? '', 'page');
  return `Page ${p.id} · written ${str(p.created_at).slice(0, 10)}${p.became_type ? ` · became ${p.became_type} ${p.became_id}` : ''}\n\n${page(str(p.content), Number(input.offset))}`;
}

export async function readStoryboard(ctx: ToolContext, input: Row) {
  const book = Number.isFinite(Number(input.book)) ? Number(input.book) - 1 : null;
  const [events, threads, links, cast, chapters] = await Promise.all([
    rows(ctx, 'storyboard_events', '*'), rows(ctx, 'storyboard_threads', '*'), rows(ctx, 'storyboard_links', '*'),
    rows(ctx, 'storyboard_cast', 'id, name').catch(() => [] as Row[]), loadChapters(ctx),
  ]);
  const books = [...new Set(events.map((e) => e.book as number))].filter((b) => book === null || b === book).sort((a, b) => a - b);
  if (!books.length) return book === null ? 'The storyboard is empty.' : `Nothing on ${bookName(book)}'s storyboard.`;
  const out: string[] = [];
  for (const b of books) {
    out.push(`${bookName(b)}`);
    const inBook = events.filter((e) => e.book === b).sort((x, y) => Number(x.position) - Number(y.position));
    inBook.forEach((e, i) => {
      const on = links.filter((k) => k.event_id === e.id).map((k) => str(threads.find((t) => t.id === k.thread_id)?.name)).filter(Boolean);
      const who = ((e.character_ids as string[] | null) ?? []).map((id) => str(cast.find((c) => c.id === id)?.name)).filter(Boolean);
      const ch = chapters.find((c) => c.id === e.chapter_id);
      out.push(`  ${i + 1}. ${e.id}  ${e.title || 'Untitled'}${e.summary ? ` — ${e.summary}` : ''}` +
        `${who.length ? `\n     in it: ${who.join(', ')}` : ''}${on.length ? `\n     threads: ${on.join(', ')}` : ''}` +
        `${ch ? `\n     became: ${chapterLabel(ch, chapters)}` : ''}${e.treatment_id ? `\n     scene: ${e.treatment_id}` : ''}`);
    });
  }
  return out.join('\n');
}

export async function readCharacter(ctx: ToolContext, input: Row) {
  const [allCast, allFields, docs] = await Promise.all([
    rows(ctx, 'storyboard_cast', '*'), rows(ctx, 'character_fields', '*').catch(() => [] as Row[]),
    rows(ctx, 'documents', 'id, title'),
  ]);
  // Characters and segments the writer set aside are out of use (20261211b, handoff §62).
  const cast = allCast.filter((c) => !c.set_aside_at);
  const fields = allFields.filter((f) => !f.set_aside_at);
  if (str(input.character).trim()) {
    const aside = allCast.filter((c) => c.set_aside_at);
    let hit: Row | null = null;
    try { hit = resolve(aside, input.character, (r) => str(r.name), 'character'); } catch { /* not set aside either */ }
    if (hit && !cast.some((c) => str(c.name).toLowerCase() === str(hit!.name).toLowerCase())) {
      return `${hit.name} is set aside (since ${str(hit.set_aside_at).slice(0, 10)}): out of use, kept, restorable by the writer. Do not treat them as current.`;
    }
  }
  if (!str(input.character).trim()) {
    return cast.map((c) => `- ${c.id}  ${c.name}${c.description ? ` — ${c.description}` : ''}`).join('\n') || 'No characters yet.';
  }
  const c = resolve(cast, input.character, (r) => str(r.name), 'character');
  const values = (c.fields as Record<string, string> | null) ?? {};
  const bible = docs.find((d) => d.id === c.document_id);
  const infobox = fields.sort((a, b) => Number(a.position) - Number(b.position))
    .map((f) => `  ${f.name}: ${values[f.id as string] || '—'}`).join('\n');
  return `${c.name}  ·  id ${c.id}\nLine on their card: ${c.description || '—'}\nBible: ${bible ? `${bible.title} (${bible.id}) — read it with read_document` : 'none linked'}\nInfobox:\n${infobox || '  (no fields defined)'}`;
}

// ---- checks: the deterministic half of validation -------------------------------------------

type Annotation = { type?: string; text?: string; label?: string; pairs?: { id: string; label?: string }[]; pairId?: string; pairLabel?: string; thread?: string };
const pairsOf = (a: Annotation) => a.pairs ?? (a.pairId ? [{ id: a.pairId, label: a.pairLabel }] : []);

export async function checkOpenPlants(ctx: ToolContext) {
  const chapters = await loadChapters(ctx);
  const paid = new Set<string>();
  for (const c of chapters) for (const a of (c.annotations as Annotation[] | null) ?? []) if (a.type === 'reveal') pairsOf(a).forEach((p) => paid.add(p.id));
  const out: string[] = [];
  for (const c of chapters) {
    for (const a of (c.annotations as Annotation[] | null) ?? []) {
      if (a.type !== 'plant') continue;
      const pairs = pairsOf(a);
      if (pairs.length && pairs.some((p) => paid.has(p.id))) continue;
      out.push(`- ${chapterLabel(c, chapters)}: "${str(a.text).slice(0, 160)}"${a.label ? ` (${a.label})` : ''} — ${pairs.length ? `grouping ${pairs.map((p) => p.label || p.id).join(', ')} has no reveal` : 'in no grouping'}`);
    }
  }
  return out.length ? `${out.length} plant(s) with no reveal paying them:\n${out.join('\n')}` : 'Every flagged plant has a reveal.';
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(' ').filter((w) => w.length > 3);

/** index.html's isMatched(): a requirement is met by any provide sharing two of its words. */
export async function checkUnmetRequirements(ctx: ToolContext) {
  const [scenes, chapters] = await Promise.all([rows(ctx, 'scenes', '*'), loadChapters(ctx)]);
  const provides = scenes.flatMap((s) => ((s.provides as string[] | null) ?? []).map(words));
  const out: string[] = [];
  for (const s of scenes) {
    const deferred = new Set((s.deferred_requires as string[] | null) ?? []);
    for (const r of (s.requires as string[] | null) ?? []) {
      if (!r.trim() || deferred.has(r)) continue;
      const need = new Set(words(r));
      if (!need.size) continue;
      const met = provides.some((p) => p.filter((w) => need.has(w)).length >= Math.min(2, need.size));
      if (!met) {
        const ch = chapters.find((c) => c.id === s.chapter_id);
        out.push(`- "${r}" — needed by ${s.title || 'a scene'}${ch ? ` in ${chapterLabel(ch, chapters)}` : ''}`);
      }
    }
  }
  return out.length ? `${out.length} requirement(s) nothing provides (deferred ones excluded):\n${out.join('\n')}` : 'Every scene requirement is provided somewhere, or deferred.';
}

export async function checkIdleThreads(ctx: ToolContext, input: Row) {
  const gap = Math.max(2, Number(input.min_gap) || 8);
  const chapters = await loadChapters(ctx);
  const last = new Map<string, number>();
  chapters.forEach((c, i) => ((c.annotations as Annotation[] | null) ?? []).forEach((a) => { if (a.type === 'note' && a.thread) last.set(a.thread, i); }));
  const out = [...last].filter(([, i]) => chapters.length - 1 - i >= gap)
    .map(([t, i]) => `- ${t}: last touched in ${chapterLabel(chapters[i], chapters)} — ${chapters.length - 1 - i} chapters ago`);
  return last.size === 0 ? 'No mythic threads are tagged yet.' : out.length ? out.join('\n') : `Every thread has been touched within the last ${gap} chapters.`;
}

export async function checkPovGaps(ctx: ToolContext, input: Row) {
  const gap = Math.max(2, Number(input.min_gap) || 6);
  const [scenes, chapters] = await Promise.all([rows(ctx, 'scenes', 'chapter_id, pov'), loadChapters(ctx)]);
  const at = new Map<string, number[]>();
  for (const s of scenes) {
    const pov = str(s.pov).trim();
    const i = chapters.findIndex((c) => c.id === s.chapter_id);
    if (pov && i >= 0) at.set(pov, [...(at.get(pov) ?? []), i]);
  }
  const out: string[] = [];
  for (const [pov, list] of at) {
    const idx = [...new Set(list)].sort((a, b) => a - b);
    for (let k = 1; k < idx.length; k++) if (idx[k] - idx[k - 1] > gap) out.push(`- ${pov}: absent for ${idx[k] - idx[k - 1] - 1} chapters, between ${chapterLabel(chapters[idx[k - 1]], chapters)} and ${chapterLabel(chapters[idx[k]], chapters)}`);
    const since = chapters.length - 1 - idx[idx.length - 1];
    if (since > gap) out.push(`- ${pov}: not seen for the last ${since} chapters`);
  }
  return at.size === 0 ? 'No scene names a point of view yet.' : out.length ? out.join('\n') : `No point of view is absent for more than ${gap} chapters.`;
}

export async function checkUnusedPages(ctx: ToolContext, input: Row) {
  const days = Math.max(1, Number(input.older_than_days) || 14);
  const pages = await rows(ctx, 'sticky_notes', '*');
  const cutoff = Date.now() - days * 86_400_000;
  const idle = pages.filter((p) => !p.became_type && p.status !== 'reviewed' && Date.parse(str(p.created_at)) < cutoff);
  return idle.length
    ? `${idle.length} page(s) older than ${days} days, never read through and never turned into anything:\n` +
      idle.slice(0, 40).map((p) => `- ${p.id}  ${str(p.created_at).slice(0, 10)}  ${(str(p.content).split('\n').find((l) => l.trim()) ?? '').slice(0, 90)}`).join('\n')
    : `No page older than ${days} days is waiting.`;
}

export async function checkUnplacedScenes(ctx: ToolContext) {
  const [scenes, events] = await Promise.all([loadScenes(ctx), rows(ctx, 'storyboard_events', 'treatment_id').catch(() => [] as Row[])]);
  const pinned = new Set(events.map((e) => e.treatment_id).filter(Boolean));
  const idle = scenes.filter((s) => s.became_type !== 'chapter' && !pinned.has(s.id));
  return idle.length
    ? `${idle.length} scene(s) neither on a storyboard nor made into a chapter:\n` + idle.slice(0, 60).map((s) => `- ${s.id}  ${s.title}`).join('\n') + (idle.length > 60 ? `\n[${idle.length - 60} more]` : '')
    : 'Every scene is on a storyboard or has become a chapter.';
}

// ---- the decision record (handoff §60) -----------------------------------------------------

const DECISION_LABEL: Record<string, string> = {
  ruling: 'Ruling made', ruling_wording: 'Ruling reworded', ruling_status: 'Ruling no longer in force',
  term_retired: 'Wording retired', term_withdrawn: 'Retired wording withdrawn', marked_fine: 'Marked fine',
  undecided: 'Undecided', settled: 'Settled', correction: 'Correction', flag_dismissed: 'Flag dismissed', flag_overridden: 'Flag overridden',
};
const DECISION_GROUPS: Record<string, string[]> = {
  questions: ['undecided', 'settled'],
  rulings: ['ruling', 'ruling_wording', 'ruling_status', 'term_retired', 'term_withdrawn'],
  fine: ['marked_fine', 'flag_dismissed', 'flag_overridden'],
};

/**
 * The writer's decisions, dated, in the writer's words: rulings, places marked fine with the reason,
 * open questions and how they were settled, and corrections. Read-only. So an answer can say "you
 * decided this on [date] because [reason]" -- quoting, never paraphrasing into a verdict.
 */
/** The flags still open, as the database has them. Reading is all there is: nothing here writes one. */
export async function listFlags(ctx: ToolContext) {
  const flags = await openFlags(ctx.supabase, ctx.projectId);
  if (!flags) return 'The change check is not set up yet (20261220c_change_check.sql has not been run), so there are no flags to list.';
  return flags.length ? flagsBlock(flags, 40_000) : 'No flag is open. That says only that the checks which ran found nothing still open.';
}

type ArcListRow = { id: string; kind: string; title: string; owner_label: string | null; status: string; parts: string[]; confirmed: boolean; retired_at: string | null; merged_into: string | null; kept: number; waiting: number; total: number };
type ArcLine = { role: string; quote: string; note: string; confirmed: boolean; retired_at: string | null; title: string; part: string; source_type: string; source_id: string; left_out: string | null; quote_there: boolean; total: number };
/** As many whole lines as fit, and how many did not. */
function fitting(lines: string[], room = 40_000): string {
  let size = 0;
  const n = lines.findIndex((l) => (size += l.length + 1) > room);
  return n < 0 ? lines.join('\n') : `${lines.slice(0, n).join('\n')}\n[${lines.length - n} more did not fit]`;
}

/** The arcs the writer keeps: every one, closed and set aside among them, or those of one part. */
export async function listArcs(ctx: ToolContext, input: Row) {
  const rows = await everyRow<ArcListRow>(ctx.supabase, 'arcs_list', { p_project_id: ctx.projectId, p_branch_id: null });
  const part = str(input.part).trim().toLowerCase(), kept = rows.filter((a) => !a.merged_into && (!part || a.parts.some((p) => p.toLowerCase() === part)));
  if (!kept.length) return rows.length ? 'No arc has a line in that part.' : 'No arcs are kept yet.';
  const line = (a: ArcListRow) => `- "${a.title}", ${a.kind.replaceAll('_', ' ')}${a.owner_label ? ` of ${a.owner_label}` : ''}; ${a.retired_at ? 'set aside' : a.status}${a.confirmed ? '' : '; PROPOSED by a model, not kept by the writer'}; ${a.parts.join(', ') || 'no part'}; ${a.kept} kept ${a.kept === 1 ? 'line' : 'lines'}${a.waiting ? `, ${a.waiting} waiting` : ''} [arc ${a.id}]`;
  return `${kept.length} arcs. read_arc gives the lines of one.\n${fitting(kept.map(line))}`;
}

/** One arc's lines in story order, each with the scene it is in. The lines are the evidence, never the arc's title. */
export async function readArc(ctx: ToolContext, input: Row) {
  const id = str(input.arc).trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return 'Give the arc id, as list_arcs shows it.';
  const rows = (await everyRow<ArcLine>(ctx.supabase, 'arc_timeline', { p_project_id: ctx.projectId, p_branch_id: null, p_arc: id })).filter((b) => !b.retired_at && !b.left_out);
  if (!rows.length) return 'No arc of this project has that id, or it has no lines yet.';
  return `${rows.length} lines, in story order. Cite the scene and the line.\n` + fitting(rows.map((b) => `- ${b.part} "${b.title}" [${b.source_type === 'chapter' ? 'chapter' : 'scene'} ${b.source_id}] ${b.role}${b.confirmed ? '' : ' (PROPOSED by a model, not kept by the writer)'}: ${b.quote_there ? `"${b.quote}"` : '(its line is no longer in the scene)'}${b.note ? ` -- ${b.note}` : ''}`));
}

/** What a model says the story is about, where that still fits the words. For finding the way: never evidence. */
export async function storySummary(ctx: ToolContext, input: Row) {
  type N = { level: string; part: string; title: string; source_id: string | null; state: string; text: string | null; total: number };
  let rows: N[];
  try { rows = await everyRow<N>(ctx.supabase, 'summary_tree', { p_project_id: ctx.projectId }, { what: 'Summaries need', file: '20261222_summaries.sql' }); } catch (e) { if (e instanceof Stop && e.out.body.needsMigration) return 'There are no summaries yet.'; throw e; }
  const part = str(input.part).trim().toLowerCase();
  const want = rows.filter((n) => (part ? n.part.toLowerCase() === part : n.level === 'saga' || n.level === 'book')), fits = want.filter((n) => n.state === 'current');
  if (!want.length) return part ? `There is no part called that. Parts: ${rows.filter((n) => n.level === 'book').map((n) => n.part).join(', ')}.` : 'There are no summaries yet.';
  const what = (n: N) => (n.level === 'book' ? n.part : n.level === 'saga' ? 'The whole story' : n.level === 'stretch' ? `Scenes from "${n.title}" on` : `"${n.title}" [${n.level} ${n.source_id}]`);
  return `Notes a model made, for finding your way. They are not the story and not the writer's word: never cite one, read the scene.${want.length - fits.length ? ` ${want.length - fits.length} are missing or out of date and are not shown.` : ''}\n${fitting(fits.map((n) => `- ${what(n)}: ${n.text}`))}`;
}

export async function listDecisions(ctx: ToolContext, input: Row) {
  const { data, error } = await ctx.supabase
    .from('decisions')
    .select('id, kind, subject, reason, decided_on, source_kind, source_id, ruling_id, quote, detail, status, refers_to, settled_by')
    .eq('project_id', ctx.projectId)
    .order('decided_on', { ascending: true })
    .order('created_at', { ascending: true });
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205') return 'The decision record is not set up yet (20261211_decisions.sql has not been run). There are no recorded decisions to cite.';
    throw new Error(`decisions: ${error.message}`);
  }
  const all = (data ?? []) as Row[];
  const group = DECISION_GROUPS[str(input.kind)] ?? null;
  const about = str(input.about).trim().toLowerCase();
  const source = str(input.source_id).trim();
  const fixes = new Map<string, Row[]>();
  for (const d of all) if (d.kind === 'correction' && d.refers_to) fixes.set(str(d.refers_to), [...(fixes.get(str(d.refers_to)) ?? []), d]);
  const byId = new Map(all.map((d) => [str(d.id), d]));
  // A question is found by its answer too, and an entry by its corrections (and its answer's).
  const text = (d: Row) => {
    const answer = d.settled_by ? byId.get(str(d.settled_by)) : null;
    const own = [d, ...(answer ? [answer] : [])];
    return own.flatMap((x) => [x.subject, x.reason, x.quote, ...(fixes.get(str(x.id)) ?? []).map((c) => c.reason)]).map(str).join(' ').toLowerCase();
  };
  const list = all.filter((d) =>
    d.kind !== 'correction' &&
    !(d.kind === 'settled' && d.refers_to && byId.has(str(d.refers_to))) &&
    (!group || group.includes(str(d.kind))) &&
    (!source || d.source_id === source || d.ruling_id === source) &&
    (!about || about.split(/\s+/).every((w) => text(d).includes(w))));
  const cap = 60;
  const lines = list.slice(-cap).map((d) => {
    const parts = [`- ${d.decided_on}  [${DECISION_LABEL[str(d.kind)] ?? d.kind}]${d.kind === 'undecided' ? (d.status === 'open' ? ' OPEN' : ' (settled)') : ''}`];
    if (str(d.subject)) parts.push(` ${d.subject}`);
    if (str(d.reason)) parts.push(` — "${d.reason}"`);
    if (str(d.quote)) parts.push(`  quoting: "${d.quote}"`);
    const det = (d.detail ?? {}) as Row;
    if (d.kind === 'ruling_status') parts.push(`  (${str(det.from)} → ${str(det.to)})`);
    if (d.kind === 'ruling_wording') parts.push(`  (was: "${str((det.from as Row | undefined)?.statement)}")`);
    // A branch adopted, shelved or reopened is kept as a ruling, but it is a move of a branch, not a ruling on the story.
    if (d.source_kind === 'branch') parts.push('  [a branch was moved: this decides which version is the main story, and is not a fact of it]');
    else if (d.source_kind) parts.push(`  [about ${d.source_kind} ${d.source_id}]`);
    const settled = d.settled_by ? byId.get(str(d.settled_by)) : null;
    if (settled) parts.push(`\n    settled ${settled.decided_on}: "${settled.reason}"`);
    for (const c of [...(fixes.get(str(d.id)) ?? []), ...(settled ? fixes.get(str(settled.id)) ?? [] : [])]) parts.push(`\n    correction ${c.decided_on}: "${c.reason}"`);
    return parts.join('');
  });
  if (!lines.length) return all.length ? 'No recorded decision matches.' : 'No decisions recorded yet.';
  return `Decisions in the writer's own words, oldest first${list.length > cap ? ` (the latest ${cap} of ${list.length})` : ''}. Quote them with their dates; a correction stands beside the entry it names. Where two disagree, report both -- do not choose.\n` + lines.join('\n');
}
