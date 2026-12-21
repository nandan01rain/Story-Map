// Shared navigation param types -- keep in sync with RootNavigator's stack.
export type SignedInStackParamList = {
  ProjectPicker: undefined;
  ChapterList: { projectId: string; projectName: string };
  ChapterDrawer: { chapterId: string; projectId: string };
  Editor: { chapterId: string; jumpToText?: string };
  /**
   * The continuous writer: one book as one scrolling manuscript, opening where the writer
   * left off. Sits beside Editor rather than replacing it -- a chapter heading here opens
   * that chapter's Editor for flags, pairing and history.
   */
  Writer: { projectId: string };
  /** Today's words, the streak, the daily target and the reminder. */
  WritingGoals: { projectId: string };
  /** Line-level prose analysis: one chapter, or a whole book picked on the screen. */
  ProseReport: { projectId: string; chapterId?: string };
  /** Story time per chapter, birth times per character, ages and contradictions. */
  Chronology: { projectId: string };
  Reader: { projectId: string; projectName?: string; chapterId?: string; jumpToText?: string };
  Settings: undefined;
  /** The stack of raw-capture pages. Replaces the old sticky-note board. */
  Pages: { projectId: string };
  /**
   * Treatments: one scene described, dialogue unwritten. Ordered saga-wide and deliberately
   * carrying no chapter/book/act -- scenes get written before anyone knows where they go.
   */
  Treatments: { projectId: string };
  Treatment: { projectId: string; treatmentId: string };
  /**
   * One book's chain of events with threads strung through them. `book` opens on that book;
   * `eventId` opens on that event's book with its sheet up (a search hit).
   */
  Storyboard: { projectId: string; book?: number; eventId?: string };
  /**
   * One page, open for writing. No `pageId` means a blank one -- and no database row is
   * created until the first character is typed, so opening a blank page costs nothing.
   */
  Page: { projectId: string; pageId?: string };
  /**
   * The writing journal: the writer's diary of making the saga, pages made here or scanned in.
   * One per account, the same everywhere; `projectId` is only where it was opened from -- the
   * project its palette cuts things out of and its "Copy to a project" offers first. Absent from
   * the landing page.
   */
  /** The rulings ledger: decisions in the writer's words, and the wording each retires. */
  Rulings: { projectId: string };
  RulingNew: { projectId: string };
  /** One ruling's impact summary: every place its retired wording still appears. */
  RulingImpact: { projectId: string; rulingId: string };
  /** The decision record: every decision, dated, never changed. `rulingId` narrows it to one ruling. */
  Decisions: { projectId: string; rulingId?: string };
  Journal: { projectId?: string } | undefined;
  JournalPage: { pageId: string; projectId?: string };
  /** Photographs of notebook pages, straightened and kept exactly as written. */
  JournalScan: { projectId?: string } | undefined;
  /** No projectId searches every project -- the landing page's Explore tab. */
  Search: { projectId?: string } | undefined;
  Documents: { projectId: string };
  /** The project's characters: picture, colour, flashcard lines, bible. Same rows as the storyboard's cast. */
  Characters: { projectId: string };
  /** A patch from Claude, pasted or picked as a .md file, saved as a document. */
  PatchImport: { projectId: string };
  Character: { projectId: string; characterId: string };
  /** One document, rendered for reading. Editing is DocumentEditor, as Reader is to Editor. */
  DocumentReader: { projectId: string; documentId: string };
  /** `at` is a raw-text offset; a long document opens on the section containing it. */
  DocumentEditor: { projectId: string; documentId: string; at?: number };
  DriveImport: { projectId: string };
  Assistant: { projectId: string; chapterId?: string };
  Proposals: { projectId: string };
  /** Reading scenes into the record: the plan, the trial, the run, and what waits for the writer (R3). */
  Reading: { projectId: string };
  /** One scene's text with what was taken from it, to keep, change or drop. */
  SceneRecord: { projectId: string; source: { type: 'treatment' | 'chapter'; id: string }; title: string };
  /** Arcs, threads, themes, symbols and myths, and the lines that carry each (R5). */
  Arcs: { projectId: string };
  Arc: { projectId: string; arcId: string };
  /** Check a change: say it, and see what it touches (R6). `problem`: why the check just asked for did not run. */
  Changes: { projectId: string };
  Change: { projectId: string; changeId: string; problem?: string };
  /** Trying a change without touching the main story (R7). */
  Branches: { projectId: string };
  Branch: { projectId: string; branchId: string };
  /** a and b: a branch each, or the main story when left out. */
  Compare: { projectId: string; a?: string; b?: string };
  AssistantSettings: undefined;
  /**
   * `focusNodeId` opens the web on one thing rather than on the saga.
   *
   * It is a plain node id, and no translation is needed at either end: a chapter, a scene
   * and an annotation are all nodes in the graph under their own database ids, so the Reader
   * can hand over the flag the writer just selected and the web will land on it.
   */
  Braid: { projectId: string; focusNodeId?: string };
  Trash: { projectId: string };
};
