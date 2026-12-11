import { POLISH_LIMITS, checkPolish } from './polish';
import { insertedText, useProvenanceStore } from './provenance';
import { pageToScene, sceneTemplate } from './sceneTemplate';
import { supabase } from './supabase';
import { findWords } from './verbatim';
import { wordCount } from './storyData';
import { useChapterStore } from '../store/chapterStore';
import { usePageStore } from '../store/pageStore';
import { useStoryboardStore } from '../store/storyboardStore';
import { useTreatmentStore } from '../store/treatmentStore';

// The proposal queue, from the writer's side (2026-10-12).
//
// The assistants write nothing. What they want changed waits in assistant_proposals
// (supabase/migrations/20261012_assistant_library.sql) until the writer looks at it. ACCEPT
// applies it through the same stores the writer's own edits use -- so the outbox, the caches,
// the version history and the backup mirror all see it exactly as they would see a keystroke --
// after re-checking it against the text as it is NOW: a passage edited since the proposal was
// made, or quoted twice by then, makes the proposal stale rather than landing on the wrong words.
// REJECT records the decision. Nothing is deleted: the row keeps what was proposed and, once
// accepted, what it replaced.

export type ProposalKind = 'edit_text' | 'new_scene' | 'storyboard_note' | 'link_scene_chapter' | 'character_fields';

export type Proposal = {
  id: string;
  project_id: string;
  agent: 'icarus' | 'daedalus';
  kind: ProposalKind;
  target_type: string | null;
  target_id: string | null;
  summary: string;
  rationale: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'accepted' | 'rejected' | 'stale';
  created_at: string;
  decided_at: string | null;
};

const MAX_VERSIONS = 10;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

export async function fetchProposals(projectId: string): Promise<{ proposals: Proposal[]; error: string | null }> {
  const { data, error } = await supabase
    .from('assistant_proposals')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) {
    return { proposals: [], error: /assistant_proposals/.test(error.message)
      ? 'Proposals need supabase/migrations/20261012_assistant_library.sql run once.'
      : error.message };
  }
  return { proposals: (data ?? []) as Proposal[], error: null };
}

async function decide(id: string, status: Proposal['status'], payload?: Record<string, unknown>) {
  const { error } = await supabase
    .from('assistant_proposals')
    .update({ status, decided_at: new Date().toISOString(), ...(payload ? { payload } : {}) })
    .eq('id', id);
  return error?.message ?? null;
}

export const rejectProposal = (p: Proposal) => decide(p.id, 'rejected');

function countOf(haystack: string, needle: string) {
  let n = 0, i = 0;
  while ((i = haystack.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
}

/** The key a character proposal's card line goes under, beside its infobox field names. */
export const CARD_LINE = '__card';

/**
 * Apply, or explain why not. A proposal that no longer fits is marked stale, never forced.
 * `chosen` is for a character proposal: the values the writer confirmed, one by one (field
 * names, and CARD_LINE for the card line). Only those are written.
 */
export async function acceptProposal(p: Proposal, userId: string, chosen?: string[]): Promise<{ error: string | null }> {
  const pl = p.payload;
  const stale = async (why: string) => {
    await decide(p.id, 'stale', { ...pl, stale_reason: why });
    return { error: why };
  };

  if (p.kind === 'edit_text') {
    const find = str(pl.find), replace = str(pl.replace);
    // The authorship line, checked again here: an edit queued before Stage 7, or by an older
    // server, still cannot add to the writer's text (handoff §63).
    const verdict = checkPolish(find, replace, POLISH_LIMITS);
    if (!verdict.ok) return stale(`Not applied: this edit adds to your text rather than fixing it (${verdict.problems.join('; ')}).`);
    // What the edit changed, counted as "polished" in the chapter's or scene's provenance.
    const polished = insertedText(find, replace).length || 1;
    if (p.target_type === 'document') {
      const { data, error } = await supabase.from('documents').select('content').eq('id', p.target_id).single();
      if (error || !data) return stale('That document no longer exists.');
      const content = str(data.content);
      if (countOf(content, find) !== 1) return stale('The passage has changed since this was proposed.');
      const next = content.replace(find, replace);
      const { error: e2 } = await supabase.from('documents').update({ content: next, updated_at: new Date().toISOString() }).eq('id', p.target_id);
      if (e2) return { error: e2.message };
      // Documents keep no version history of their own, so the proposal keeps what it replaced.
      return { error: await decide(p.id, 'accepted', { ...pl, replaced_content: content }) };
    }
    if (p.target_type === 'chapter') {
      const store = useChapterStore.getState();
      if (!store.chapters.some((c) => c.id === p.target_id)) await store.fetchChapters(p.project_id);
      const ch = useChapterStore.getState().chapters.find((c) => c.id === p.target_id);
      if (!ch) return stale('That chapter no longer exists.');
      if (countOf(ch.content, find) !== 1) return stale('The passage has changed since this was proposed.');
      // The text it replaces goes into the chapter's own history, as a writer's edit would.
      const versions = ch.content.trim()
        ? [{ content: ch.content, savedAt: Date.now(), words: wordCount(ch.content) }, ...ch.versions].slice(0, MAX_VERSIONS)
        : ch.versions;
      const { error } = await useChapterStore.getState().updateChapter(ch.id, { content: ch.content.replace(find, replace), versions });
      if (error) return { error };
      useProvenanceStore.getState().recordPolish(p.project_id, 'chapter', ch.id, polished);
      return { error: await decide(p.id, 'accepted') };
    }
    if (p.target_type === 'scene') {
      const versionId = str(pl.version_id);
      const { data, error } = await supabase.from('treatment_versions').select('content').eq('id', versionId).single();
      if (error || !data) return stale('That scene version no longer exists.');
      const content = str(data.content);
      if (countOf(content, find) !== 1) return stale('The passage has changed since this was proposed.');
      const ts = useTreatmentStore.getState();
      if (!ts.versions.some((v) => v.id === versionId)) await ts.fetchTreatments(p.project_id);
      const { error: e2 } = await useTreatmentStore.getState().saveVersion(versionId, content.replace(find, replace));
      if (e2) return { error: e2 };
      if (p.target_id) useProvenanceStore.getState().recordPolish(p.project_id, 'scene', p.target_id, polished);
      return { error: await decide(p.id, 'accepted', { ...pl, replaced_content: content }) };
    }
    return stale('Unknown target.');
  }

  if (p.kind === 'new_scene') {
    // An empty template, or the page's own words: never text from the model, whatever the
    // proposal carries (Stage 7 -- a proposal queued earlier may still hold a drafted scene).
    const fromPage = str(pl.from_page) || null;
    let content = sceneTemplate();
    if (fromPage) {
      const pages = usePageStore.getState();
      if (!pages.pages.some((x) => x.id === fromPage)) await pages.fetchPages(p.project_id);
      const page = usePageStore.getState().pages.find((x) => x.id === fromPage);
      if (!page) return stale('That page no longer exists.');
      content = pageToScene(page.content);
    }
    const { treatment, error } = await useTreatmentStore.getState().createTreatment(userId, p.project_id, content);
    if (error || !treatment) return { error: error ?? 'The scene could not be made.' };
    if (fromPage) {
      const pages = usePageStore.getState();
      if (!pages.pages.some((x) => x.id === fromPage)) await pages.fetchPages(p.project_id);
      await usePageStore.getState().markBecame(fromPage, 'treatment', treatment.id);
    }
    return { error: await decide(p.id, 'accepted', { ...pl, created_id: treatment.id }) };
  }

  if (p.kind === 'storyboard_note') {
    // Removed at the writer's word (2026-12-11, handoff §64): a storyboard note is his own words.
    // One queued before then is never applied; the note's text stays on the proposal, unused.
    return stale('Not applied: storyboard notes are yours to write. The assistants no longer propose them.');
  }

  if (p.kind === 'link_scene_chapter') {
    const sceneId = str(pl.scene_id), chapterId = str(pl.chapter_id);
    const ts = useTreatmentStore.getState();
    if (!ts.treatments.some((t) => t.id === sceneId)) await ts.fetchTreatments(p.project_id);
    if (!useTreatmentStore.getState().treatments.some((t) => t.id === sceneId)) return stale('That scene no longer exists.');
    const { error } = await useTreatmentStore.getState().markBecame(sceneId, 'chapter', chapterId);
    if (error) return { error };
    // The scene's storyboard notes follow it into the manuscript, as when the writer does it.
    await useStoryboardStore.getState().followSketchToChapter(sceneId, chapterId);
    return { error: await decide(p.id, 'accepted') };
  }

  if (p.kind === 'character_fields') {
    // Only the source's own words, each confirmed by the writer (2026-12-11, handoff §64).
    if (!pl.verbatim || !str(pl.source_id)) {
      return stale('Not applied: this was proposed before character values had to come word for word from the bible. Ask again if you want it.');
    }
    const keys = (chosen ?? []).filter(Boolean);
    if (!keys.length) return { error: 'Tick the values you want first. Nothing has been changed.' };
    const { data: src, error: srcErr } = await supabase.from('documents').select('content, title').eq('id', str(pl.source_id)).single();
    if (srcErr || !src) return stale('The source document no longer exists.');
    const wanted = (pl.fields ?? {}) as Record<string, string>;
    const valueOf = (k: string) => (k === CARD_LINE ? str(pl.description) : str(wanted[k]));
    const gone = keys.filter((k) => !valueOf(k) || !findWords(str(src.content), valueOf(k)));
    if (gone.length) {
      return { error: `Not applied: ${gone.map((k) => (k === CARD_LINE ? 'the card line' : k)).join(', ')} ${gone.length === 1 ? 'is' : 'are'} no longer word for word in "${str(src.title)}". Untick ${gone.length === 1 ? 'it' : 'them'}, or reject.` };
    }
    const board = useStoryboardStore.getState();
    if (board.projectId !== p.project_id) await board.fetch(p.project_id);
    const member = useStoryboardStore.getState().cast.find((c) => c.id === p.target_id);
    if (!member) return stale('That character no longer exists.');
    const before = { description: member.description ?? null, fields: { ...(member.fields ?? {}) } };
    const fieldKeys = keys.filter((k) => k !== CARD_LINE && k in wanted);
    // A field name not yet in the infobox becomes a row for every character, as the writer's
    // "+ Add a field" does.
    for (const name of fieldKeys) {
      const exists = useStoryboardStore.getState().characterFields.some((f) => f.name.toLowerCase() === name.toLowerCase());
      if (!exists) {
        const { error } = await useStoryboardStore.getState().addCharacterField({ projectId: p.project_id, userId, name });
        if (error) return { error };
      }
    }
    const byName = new Map(useStoryboardStore.getState().characterFields.map((f) => [f.name.toLowerCase(), f.id]));
    const fields = { ...(member.fields ?? {}) };
    for (const name of fieldKeys) {
      const id = byName.get(name.toLowerCase());
      if (id) fields[id] = wanted[name];
    }
    const patch: { fields: Record<string, string>; description?: string } = { fields };
    if (keys.includes(CARD_LINE) && str(pl.description)) patch.description = str(pl.description);
    const { error } = await useStoryboardStore.getState().updateCast(member.id, patch);
    if (error) return { error };
    return { error: await decide(p.id, 'accepted', { ...pl, replaced: before, accepted_values: keys }) };
  }

  return stale('This kind of proposal is not known to this version of the app.');
}
