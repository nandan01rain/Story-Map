// The tool registry: what each tool is called, what it takes, what it says it does, and which
// agent may call it. call-model.ts hands these to whichever model is selected, in that model's
// own dialect, and runs the loop; this file runs the tool.
//
// Permissions live HERE, not in a prompt. An agent is offered only the tools on its list, and
// runTool refuses any other name -- so "Icarus never edits prose" holds even if a model is
// talked into trying.

import type { AgentName } from './agents.ts';
import * as lib from './library.ts';
import * as prop from './proposals.ts';

export type ToolSpec = { name: string; description: string; input_schema: Record<string, unknown> };
type Run = (ctx: lib.ToolContext, input: Record<string, unknown>) => Promise<string>;

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const s = (description: string) => ({ type: 'string', description });
const n = (description: string) => ({ type: 'integer', description });
const KINDS = ['chapter', 'document', 'scene', 'page', 'storyboard', 'character'];
// History (retired documents, set-aside scene versions) is left out of every read unless asked
// for -- in library.ts and in the database, not by asking nicely (handoff §58).
const HISTORY = { type: 'boolean', description: 'Also return history -- retired documents and set-aside scene versions -- marked as such. Only when the writer asks about history; never cite history as canon.' };

const TOOLS: Record<string, { spec: ToolSpec; run: Run }> = {
  // ---- the library -----------------------------------------------------------------------
  search_library: {
    spec: { name: 'search_library', description: 'Search everything the writer keeps by MEANING (semantic): chapters, documents, scenes, pages, storyboard notes, characters. Returns the closest passages with their source ids (when the writer has no embedding key it says so and searches by exact words instead). Use for "where do I talk about X" and for gathering evidence.',
      input_schema: obj({ query: s('What to look for, in plain words.'), kinds: { type: 'array', items: { type: 'string', enum: KINDS }, description: 'Optional: only these kinds.' }, include_history: HISTORY }, ['query']) },
    run: lib.searchLibrary,
  },
  keyword_search: {
    spec: { name: 'keyword_search', description: 'Search by EXACT WORDS (full-text): a name, a term, a phrase. Complements search_library, which finds by meaning and can miss rare names.',
      input_schema: obj({ query: s('Words to find.'), include_history: HISTORY }, ['query']) },
    run: lib.keywordSearch,
  },
  outline: {
    spec: { name: 'outline', description: 'The saga at a glance: every chapter by book and act with id, status and word count; how many scenes, storyboard notes and documents of each type.', input_schema: obj({}) },
    run: (ctx) => lib.outline(ctx),
  },
  list_documents: {
    spec: { name: 'list_documents', description: 'The document library: id, type and title of every CURRENT document. Types: Master Bible, Character Bible, Scene Reference, Progression / Timeline, Other. Retired documents (Archive, or retired by a ruling) are history and left out unless include_history.',
      input_schema: obj({ type: s('Optional: only this type.'), include_history: HISTORY }) },
    run: lib.listDocuments,
  },
  read_document: {
    spec: { name: 'read_document', description: 'Read a whole document, a page at a time (40,000 characters). Use this to read the passage around a search hit, or a canon document in full, before relying on it.',
      input_schema: obj({ document: s('Document id or title.'), offset: n('Character offset to continue from; the reply says what to pass next.'), include_history: HISTORY }, ['document']) },
    run: lib.readDocument,
  },
  read_chapter: {
    spec: { name: 'read_chapter', description: "Read a chapter's prose (a page at a time) with its position and notes.",
      input_schema: obj({ chapter: s('Chapter id or title.'), offset: n('Character offset to continue from.') }, ['chapter']) },
    run: lib.readChapter,
  },
  list_scenes: {
    spec: { name: 'list_scenes', description: 'List scenes (id and title; which became a chapter), optionally only those containing some words.',
      input_schema: obj({ contains: s('Optional words the scene must contain.'), include_history: HISTORY }) },
    run: lib.listScenes,
  },
  list_decisions: {
    spec: { name: 'list_decisions', description: "The writer's decision record, dated and in their words: rulings and their wording, places marked fine with the reason, open questions and how they were settled, corrections. Use it to say \"you decided this on [date] because [reason]\", quoting; never to rule on it.",
      input_schema: obj({ about: s('Optional words the decision must mention.'), kind: { type: 'string', enum: ['all', 'questions', 'rulings', 'fine'], description: 'Optional: only this group.' },
        source_id: s('Optional: only decisions about this chapter, scene, character, document or ruling id.') }) },
    run: lib.listDecisions,
  },
  list_flags: {
    spec: { name: 'list_flags', description: 'The flags still open from the change check: the change, the line, and what was asked. Only the writer can close one, in the app.', input_schema: obj({}) },
    run: lib.listFlags,
  },
  list_arcs: {
    spec: { name: 'list_arcs', description: 'The arcs, threads, themes, symbols and myths the writer keeps, closed ones too, with how many lines each has and its id.', input_schema: obj({ part: s('Optional: only those with a line in this part, e.g. B2.') }) },
    run: lib.listArcs,
  },
  read_arc: {
    spec: { name: 'read_arc', description: "One arc's lines in story order: setup, development, payoff, each quoted with its scene. Read it before saying anything about an arc.", input_schema: obj({ arc: s('Arc id, from the list that comes with each question or from list_arcs.') }, ['arc']) },
    run: lib.readArc,
  },
  story_summary: {
    spec: { name: 'story_summary', description: 'Short notes a model made on what each book is about, or with a part, on each scene in it. For finding where to look; never evidence. Read the scene for that.', input_schema: obj({ part: s('Optional: one part, e.g. B2, scene by scene.') }) },
    run: lib.storySummary,
  },
  read_scene: {
    spec: { name: 'read_scene', description: "Read a scene's text (its live version).", input_schema: obj({ scene: s('Scene id or title.'), offset: n('Character offset to continue from.'), include_history: HISTORY }, ['scene']) },
    run: lib.readScene,
  },
  list_pages: {
    spec: { name: 'list_pages', description: "The writer's pages (stray thoughts), newest first, with what each became.", input_schema: obj({ contains: s('Optional words the page must contain.') }) },
    run: lib.listPages,
  },
  read_page: {
    spec: { name: 'read_page', description: 'Read one page in full.', input_schema: obj({ page: s('Page id.'), offset: n('Character offset to continue from.') }, ['page']) },
    run: lib.readPage,
  },
  read_storyboard: {
    spec: { name: 'read_storyboard', description: "A book's storyboard in order: each note's id, heading, summary, who is in it, its threads, the chapter it became and the scene it came from.",
      input_schema: obj({ book: n('1 = Book One. Omit for every book.') }) },
    run: lib.readStoryboard,
  },
  read_character: {
    spec: { name: 'read_character', description: "A character's card line, infobox fields and linked bible. With no character, lists every character.",
      input_schema: obj({ character: s('Character name or id; omit to list all.') }) },
    run: lib.readCharacter,
  },

  // ---- checks ----------------------------------------------------------------------------
  check_open_plants: { spec: { name: 'check_open_plants', description: 'Every flagged plant no reveal pays yet.', input_schema: obj({}) }, run: (ctx) => lib.checkOpenPlants(ctx) },
  check_unmet_requirements: { spec: { name: 'check_unmet_requirements', description: 'Scene requirements nothing provides (deferred ones excluded). Keyword matching, so judge each one.', input_schema: obj({}) }, run: (ctx) => lib.checkUnmetRequirements(ctx) },
  check_idle_threads: { spec: { name: 'check_idle_threads', description: 'Mythic threads not touched for a stretch of chapters.', input_schema: obj({ min_gap: n('Chapters of silence that count (default 8).') }) }, run: lib.checkIdleThreads },
  check_pov_gaps: { spec: { name: 'check_pov_gaps', description: 'Point-of-view characters absent for a long stretch.', input_schema: obj({ min_gap: n('Chapters of absence that count (default 6).') }) }, run: lib.checkPovGaps },
  check_unused_pages: { spec: { name: 'check_unused_pages', description: 'Old pages never read through and never turned into anything.', input_schema: obj({ older_than_days: n('Default 14.') }) }, run: lib.checkUnusedPages },
  check_unplaced_scenes: { spec: { name: 'check_unplaced_scenes', description: 'Scenes neither pinned to a storyboard nor made into a chapter.', input_schema: obj({}) }, run: (ctx) => lib.checkUnplacedScenes(ctx) },

  // ---- proposals: nothing is changed until the writer accepts ------------------------------
  propose_text_edit: {
    spec: { name: 'propose_text_edit', description: `Propose a FIX to one exact passage in a document, chapter or scene: grammar, spelling, punctuation, a tense or POV slip, a repeated word, a clearer order of the same words. It may fix, never add: the edit stays inside one sentence, brings in at most ${prop.MAX_INSERTED_WORDS} words the passage did not have, makes it at most ${prop.MAX_NET_ADDED_WORDS} words longer, and introduces no capitalised word the passage lacks. Anything more is refused; describe it in your reply instead. find must be quoted character for character and appear exactly once. The writer sees the before and after and accepts or rejects; nothing changes until then.`,
      input_schema: obj({ target_type: { type: 'string', enum: ['document', 'chapter', 'scene'] }, target: s('Id or title.'), find: s('The exact passage to replace.'), replace: s('What it becomes.'), summary: s('One line: what this changes.'), rationale: s('Why, briefly.') }, ['target_type', 'target', 'find', 'replace', 'summary', 'rationale']) },
    run: prop.proposeTextEdit,
  },
  propose_new_scene: {
    spec: { name: 'propose_new_scene', description: "Propose a new, EMPTY scene in the scene template, for the writer to fill. You write none of it. from_page turns a page into a scene: the app copies the page's own words into it, verbatim.",
      input_schema: obj({ from_page: s('Optional page id it comes from.'), summary: s('One line: why a scene is wanted.'), rationale: s('Why.') }, ['summary', 'rationale']) },
    run: prop.proposeNewScene,
  },
  propose_scene_chapter_link: {
    spec: { name: 'propose_scene_chapter_link', description: 'Propose recording that a scene became a particular chapter (its storyboard note follows it).',
      input_schema: obj({ scene: s('Scene id or title.'), chapter: s('Chapter id or title.'), rationale: s('Why you think so.') }, ['scene', 'chapter', 'rationale']) },
    run: prop.proposeSceneChapterLink,
  },
  propose_character_fields: {
    spec: { name: 'propose_character_fields', description: "Propose a character's card line and/or infobox values, in the SOURCE'S OWN WORDS: every value must appear word for word in the source document (the character's linked bible unless you name another current document), or the proposal is refused. Quote exactly; never summarise or combine; leave out anything not written there. The writer confirms each value on its own. A field name not yet in the infobox would add that field for every character, so prefer existing names (see read_character).",
      input_schema: obj({ character: s('Name or id.'), source: s("Optional document id or title the values are quoted from; defaults to the character's linked bible."), description: s('Optional: the short line on their card, quoted word for word from the source.'), fields: { type: 'object', description: 'Field name to value; each value quoted word for word from the source.', additionalProperties: { type: 'string' } }, rationale: s('Where in the source it comes from.') }, ['character', 'rationale']) },
    run: prop.proposeCharacterFields,
  },
};

const READ = ['search_library', 'keyword_search', 'outline', 'list_documents', 'read_document', 'read_chapter', 'list_scenes', 'read_scene', 'list_pages', 'read_page', 'read_storyboard', 'read_character', 'list_decisions', 'list_flags', 'list_arcs', 'read_arc', 'story_summary'];
const CHECKS = ['check_open_plants', 'check_unmet_requirements', 'check_idle_threads', 'check_pov_gaps', 'check_unused_pages', 'check_unplaced_scenes'];
// No storyboard-note proposal (2026-12-11, handoff §64): a note on the wall is the writer's own words.
const ORGANISE = ['propose_new_scene', 'propose_scene_chapter_link', 'propose_character_fields'];

/** Librarian: reads, checks and organises. Never touches prose. Editor: all of that, plus text edits. */
export const AGENT_TOOLS: Record<AgentName, string[]> = {
  icarus: [...READ, ...CHECKS, ...ORGANISE],
  daedalus: [...READ, ...CHECKS, ...ORGANISE, 'propose_text_edit'],
};

export const toolSpecs = (agent: AgentName): ToolSpec[] => AGENT_TOOLS[agent].map((name) => TOOLS[name].spec);

/** Runs a tool and returns its text. Errors come back as text too, flagged, so the model can correct itself. */
export async function runTool(ctx: lib.ToolContext, name: string, input: unknown): Promise<{ text: string; isError: boolean }> {
  if (!AGENT_TOOLS[ctx.agent].includes(name) || !TOOLS[name]) return { text: `${name} is not one of your tools.`, isError: true };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { text: 'The tool input must be a JSON object.', isError: true };
  try {
    return { text: await TOOLS[name].run(ctx, input as Record<string, unknown>), isError: false };
  } catch (e) {
    return { text: e instanceof Error ? e.message : String(e), isError: true };
  }
}
