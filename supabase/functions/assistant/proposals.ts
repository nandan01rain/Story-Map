// Proposals: the only way either assistant changes anything, and it does not change anything.
//
// Each tool here validates what the model asked for against the project as it is now, and if
// it holds, writes ONE row to assistant_proposals. The app shows the queue; the writer accepts
// or rejects; only an accepted proposal is applied, by the app, after re-checking it against the
// text as it is by then (lib/proposals.ts on the phone). So the thing that DECIDES is never the
// thing that INSCRIBES, and a proposal that has gone stale cannot land on the wrong words.
//
// A text edit is a find-and-replace of an EXACT, UNIQUE passage. Not a whole-document rewrite:
// a diff the writer can read at a glance is a proposal; a new version of a 40-page bible is a
// demand. And not a fuzzy match: the find must appear exactly once, or the edit is refused with
// the count, so the model quotes more context rather than the app guessing which one it meant.

import { type ToolContext, isRetiredDoc, loadChapters, loadScenes, resolve } from './library.ts';
import { checkPolish } from './polish.ts';
import { type Found, findWords } from './verbatim.ts';

// ---- The authorship line (Stage 7, handoff §63): it may fix, never add. ----------------------
// A proposed text edit is refused unless it stays a fix. Tune these here; the phone re-checks an
// accepted edit with the same numbers (POLISH_LIMITS in mobile/src/lib/polish.ts -- keep equal).
/** Words in the replacement that were not in the passage (by longest common subsequence). */
export const MAX_INSERTED_WORDS = 3;
/** How many words longer the passage may become. */
export const MAX_NET_ADDED_WORDS = 2;
/** What the model is told when an edit is refused: describe the problem, leave the wording. */
const DESCRIBE_INSTEAD = 'You may fix the writer\'s text, never add to it. Describe the problem in your reply instead: quote the passage, say what is wrong and where, and leave the wording to the writer.';

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

async function queue(ctx: ToolContext, p: { kind: string; target_type?: string; target_id?: string; summary: string; rationale: string; payload: Row }) {
  const summary = p.summary.trim().slice(0, 300) || p.kind;
  const { data, error } = await ctx.supabase.from('assistant_proposals').insert({
    user_id: ctx.userId, project_id: ctx.projectId, agent: ctx.agent, kind: p.kind,
    target_type: p.target_type ?? null, target_id: p.target_id ?? null,
    summary, rationale: p.rationale.trim(), payload: p.payload,
  }).select('id').single();
  if (error) {
    throw new Error(/assistant_proposals/.test(error.message)
      ? 'The proposal queue does not exist yet: the writer needs to run supabase/migrations/20261012_assistant_library.sql.'
      : error.message);
  }
  ctx.proposals.push({ id: data.id as string, kind: p.kind, summary });
  return `Proposed (${data.id}). Nothing has changed: the writer will accept or reject it.`;
}

function countOf(haystack: string, needle: string) {
  let n = 0, i = 0;
  while ((i = haystack.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
}

export async function proposeTextEdit(ctx: ToolContext, input: Row) {
  const type = str(input.target_type);
  const find = str(input.find), replace = str(input.replace);
  if (!['document', 'chapter', 'scene'].includes(type)) throw new Error('target_type must be document, chapter or scene.');
  if (!find) throw new Error('find is required: the exact passage to change, quoted from the text.');
  if (find === replace) throw new Error('find and replace are identical.');
  const verdict = checkPolish(find, replace, { maxInsertedWords: MAX_INSERTED_WORDS, maxNetAddedWords: MAX_NET_ADDED_WORDS });
  if (!verdict.ok) throw new Error(`Not proposed: ${verdict.problems.join('; ')}. ${DESCRIBE_INSTEAD}`);

  let id: string, title: string, content: string, versionId: string | undefined;
  if (type === 'document') {
    const { data, error } = await ctx.supabase.from('documents').select('*').eq('project_id', ctx.projectId);
    if (error) throw new Error(error.message);
    // History is not edited: a retired document stands as it was (handoff §58).
    const d = resolve(((data ?? []) as Row[]).filter((r) => !isRetiredDoc(r)), input.target, (r) => str(r.title), 'current document');
    id = d.id as string; title = str(d.title); content = str(d.content);
  } else if (type === 'chapter') {
    const c = resolve(await loadChapters(ctx), input.target, (r) => str(r.title), 'chapter');
    id = c.id as string; title = str(c.title); content = str(c.content);
  } else {
    const s = resolve(await loadScenes(ctx), input.target, (r) => str(r.title), 'scene');
    id = s.id as string; title = s.title; content = s.content; versionId = s.version_id;
  }
  const n = countOf(content, find);
  if (n === 0) throw new Error(`That passage is not in "${title}" exactly as quoted. Read it again and quote it character for character.`);
  if (n > 1) throw new Error(`That passage appears ${n} times in "${title}". Quote more of the surrounding text so it is unique.`);

  const at = content.indexOf(find);
  return queue(ctx, {
    kind: 'edit_text', target_type: type, target_id: id,
    summary: str(input.summary) || `Edit ${type} "${title}"`,
    rationale: str(input.rationale),
    payload: { title, find, replace, version_id: versionId ?? null,
      before_context: content.slice(Math.max(0, at - 120), at), after_context: content.slice(at + find.length, at + find.length + 120) },
  });
}

// A new scene is an EMPTY template (Stage 7): no heading, no fields, no draft from the model. From a
// page, the app fills it with the page's own words, verbatim (pageToScene on the phone). Any
// content the model sends is ignored.
export async function proposeNewScene(ctx: ToolContext, input: Row) {
  let pageId: string | null = null;
  if (str(input.from_page).trim()) {
    const { data, error } = await ctx.supabase.from('sticky_notes').select('*').eq('project_id', ctx.projectId);
    if (error) throw new Error(error.message);
    const p = resolve((data ?? []) as Row[], input.from_page, (r) => str(r.content).split('\n')[0] ?? '', 'page');
    if (p.became_type) throw new Error(`That page already became a ${p.became_type} (${p.became_id}).`);
    pageId = p.id as string;
  }
  return queue(ctx, {
    kind: 'new_scene', target_type: pageId ? 'page' : undefined, target_id: pageId ?? undefined,
    summary: str(input.summary) || 'A new scene', rationale: str(input.rationale),
    payload: { template: true, content: '', from_page: pageId },
  });
}

// Storyboard notes are the writer's own (2026-12-11, handoff §64): no tool proposes one. A note
// is a heading and a few lines summing a beat up -- the model's words standing in for the
// writer's on the wall -- so it was removed, at the writer's word. The apps refuse to apply one
// queued before this.

export async function proposeSceneChapterLink(ctx: ToolContext, input: Row) {
  const scene = resolve(await loadScenes(ctx), input.scene, (r) => str(r.title), 'scene');
  const chapters = await loadChapters(ctx);
  const chapter = resolve(chapters, input.chapter, (r) => str(r.title), 'chapter');
  if (scene.became_type === 'chapter' && scene.became_id === chapter.id) throw new Error('That scene is already linked to that chapter.');
  return queue(ctx, {
    kind: 'link_scene_chapter', target_type: 'scene', target_id: scene.id as string,
    summary: `Scene "${scene.title}" became "${chapter.title}"`, rationale: str(input.rationale),
    payload: { scene_id: scene.id, chapter_id: chapter.id, previous: scene.became_id ?? null },
  });
}

// A character's card line and infobox values, but only the source's own words (2026-12-11,
// handoff §64). Every value must appear word for word in the source -- the character's linked
// bible unless another current document is named -- or the whole proposal is refused, naming the
// values that are not there. The writer then confirms each value on its own in the app; the app
// checks the source again before writing, since the bible may have changed meanwhile.
export const CARD_LINE = '__card';

export async function proposeCharacterFields(ctx: ToolContext, input: Row) {
  const { data: cast, error } = await ctx.supabase.from('storyboard_cast').select('*').eq('project_id', ctx.projectId);
  if (error) throw new Error(error.message);
  // Only characters and segments in use: one set aside is not written to (20261211b).
  const c = resolve(((cast ?? []) as Row[]).filter((r) => !r.set_aside_at), input.character, (r) => str(r.name), 'character');
  const { data: allFields } = await ctx.supabase.from('character_fields').select('*').eq('project_id', ctx.projectId);
  const fields = ((allFields ?? []) as Row[]).filter((f) => !f.set_aside_at);
  const given = (input.fields && typeof input.fields === 'object' ? input.fields : {}) as Record<string, unknown>;
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(given)) if (str(v).trim() && k.trim()) values[k.trim()] = str(v).trim();
  const description = str(input.description).trim();
  if (!Object.keys(values).length && !description) throw new Error('Give a description, or fields with values.');

  // The source: named, or the bible the character is linked to. Current documents only.
  const { data: docs, error: dErr } = await ctx.supabase.from('documents').select('*').eq('project_id', ctx.projectId);
  if (dErr) throw new Error(dErr.message);
  const current = ((docs ?? []) as Row[]).filter((d) => !isRetiredDoc(d));
  let source: Row | undefined;
  if (str(input.source).trim()) source = resolve(current, input.source, (r) => str(r.title), 'document');
  else source = current.find((d) => d.id === c.document_id);
  if (!source) {
    throw new Error(`${c.name} has no character bible linked, so there is nothing to take values from. Name the source document, or leave the card to the writer.`);
  }
  const text = str(source.content);
  const evidence: Record<string, Found> = {};
  const missing: string[] = [];
  if (description) { const f = findWords(text, description); if (f) evidence[CARD_LINE] = f; else missing.push('the card line'); }
  for (const [k, v] of Object.entries(values)) { const f = findWords(text, v); if (f) evidence[k] = f; else missing.push(k); }
  if (missing.length) {
    throw new Error(`Not proposed: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not word for word in "${source.title}". A character's values must be the source's own words, quoted exactly; leave out anything that is not written there, and never summarise.`);
  }
  const known = new Set(fields.map((f) => str(f.name).toLowerCase()));
  const newFields = Object.keys(values).filter((k) => !known.has(k.toLowerCase()));
  return queue(ctx, {
    kind: 'character_fields', target_type: 'character', target_id: c.id as string,
    summary: `${c.name}: ${[description ? 'card line' : '', ...Object.keys(values)].filter(Boolean).join(', ')}`,
    rationale: str(input.rationale),
    payload: { name: c.name, description: description || null, fields: values, new_fields: newFields,
      source_id: source.id, source_title: source.title, evidence, verbatim: true },
  });
}
