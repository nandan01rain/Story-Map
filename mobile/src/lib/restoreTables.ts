// Which tables a backup carries, in what order they are restored, and how each one's upsert matches
// an existing row. No imports on purpose: restore.ts uses it on the phone, and
// supabase/tests/r1_backup_tables.mjs loads it under plain Node to prove it against the real
// migrations (impact build R1).

/** The snapshot keys, as written by backup.ts (`collectSnapshot`). */
export type SnapshotKey =
  | 'chapters' | 'decisions' | 'rulings' | 'documents' | 'scenes' | 'pages' | 'treatments' | 'treatmentVersions'
  | 'characterFields' | 'storyboardCast' | 'storyboardEvents' | 'storyboardThreads' | 'storyboardLinks'
  | 'graphNodes' | 'graphEdges' | 'documentProgressions' | 'retiredTerms' | 'sweepDismissals' | 'trash'
  | 'projectSettings' | 'healthMarks' | 'textProvenance' | 'assistantOutputHashes' | 'assistantProposals' | 'sceneReads'
  | 'arcs' | 'arcBeats' | 'arcLinks' | 'intentNotes' | 'arcPasses' | 'changes' | 'impactRuns' | 'impactHits' | 'branches' | 'summaries' | 'handoffNotes';

/** Every table a snapshot carries, parents before children (the foreign keys are real). */
export const TABLES: readonly (readonly [table: string, key: SnapshotKey])[] = [
  ['chapters', 'chapters'],
  // The decision record before the rulings: saving a ruling logs it, and the database keeps an
  // entry already there (same origin) rather than adding a second, so the restored record -- with
  // the wording as first made and its real dates -- is the one that stays (20261211_decisions.sql).
  ['decisions', 'decisions'],
  // Rulings before documents: a document a ruling retired points at it (documents.retired_by),
  // and the database refuses the link to a ruling not yet there. A ruling needs only its
  // chapter (applies_chapter_id); what it replaces is jsonb, remapped like any other id.
  ['rulings', 'rulings'],
  ['documents', 'documents'],
  ['scenes', 'scenes'],
  ['sticky_notes', 'pages'],
  ['treatments', 'treatments'],
  ['treatment_versions', 'treatmentVersions'],
  ['character_fields', 'characterFields'],
  ['storyboard_cast', 'storyboardCast'],
  ['storyboard_events', 'storyboardEvents'],
  // Threads and events before the links that join them.
  ['storyboard_threads', 'storyboardThreads'],
  ['storyboard_links', 'storyboardLinks'],
  ['graph_nodes', 'graphNodes'],
  ['graph_edges', 'graphEdges'],
  ['document_progressions', 'documentProgressions'],
  ['retired_terms', 'retiredTerms'],
  ['sweep_dismissals', 'sweepDismissals'],
  ['trash', 'trash'],
  // Since snapshot version 7 (impact build R1, audits/R0_AUDIT.md 2.6). Settings and health marks
  // have no id of their own (see CONFLICT); the last three are records never rewritten from an older
  // copy (see KEEP_EXISTING). None has a foreign key to another backed-up table.
  ['project_settings', 'projectSettings'],
  ['health_marks', 'healthMarks'],
  ['text_provenance', 'textProvenance'],
  ['assistant_output_hashes', 'assistantOutputHashes'],
  ['assistant_proposals', 'assistantProposals'],
  // Since snapshot version 8 (impact build R3). No foreign key to another backed-up table. The items read
  // are in graph_nodes / graph_edges above; this says which scene texts they were read from.
  ['scene_reads', 'sceneReads'],
  // Since snapshot version 9 (impact build R5). Arcs before their lines and links, which point at them.
  ['arcs', 'arcs'],
  ['arc_beats', 'arcBeats'],
  ['arc_links', 'arcLinks'],
  ['intent_notes', 'intentNotes'],
  ['arc_passes', 'arcPasses'],
  // Since snapshot version 10 (impact build R6). A flag points at its check, and both at their change.
  ['changes', 'changes'],
  ['impact_runs', 'impactRuns'],
  ['impact_hits', 'impactHits'],
  // Since snapshot version 11 (impact build R7). Nothing points at a branch by a foreign key: the rows it holds carry its id.
  ['branches', 'branches'],
  // Since snapshot version 12 (impact build R8). No foreign key to another backed-up table.
  ['summaries', 'summaries'],
  ['handoff_notes', 'handoffNotes'],
];

/**
 * Tables a migration creates that a backup deliberately does NOT carry, with the reason. The test
 * fails if a migration creates a table that is in neither list, so a new table cannot be forgotten.
 */
export const NOT_BACKED_UP: Readonly<Record<string, string>> = {
  content_chunks: 'derived search index; rebuilt by indexing (which costs embedding tokens)',
  assistant_keys: 'sealed API keys; no client can read them, by design',
  assistant_runs: "the account's numbers-only run log, not project data",
  journal_pages: "the account's journal, not the project's (and the journal is not to be touched)",
};

/** The key a table's upsert matches on, where it is not `id`. */
export const CONFLICT: Readonly<Record<string, string>> = {
  project_settings: 'project_id',
  health_marks: 'project_id,subject,kind',
};

/**
 * Tables where a row already there is LEFT ALONE rather than overwritten with the backup's copy
 * (ON CONFLICT DO NOTHING). A decision is never rewritten (the database refuses it); a typed/pasted
 * count must never go down to an older backup's figure; an assistant fingerprint is add-only; and a
 * proposal the writer decided after the backup must not go back to "pending"; a scene read since the backup
 * must not go back to unread (it would be paid for twice); an arc kept, renamed or folded away since must not go
 * back to waiting; what the writer said a scene is for never changes; and a flag closed or opened since must not
 * go back to how it stood, nor a branch adopted since to being open; nor a handoff note edited or set aside since. Only matters when a
 * project is restored into itself -- anywhere else every row has a fresh id and nothing conflicts.
 */
export const KEEP_EXISTING: ReadonlySet<string> = new Set(['decisions', 'text_provenance', 'assistant_output_hashes', 'assistant_proposals', 'scene_reads',
  'arcs', 'arc_beats', 'arc_links', 'intent_notes', 'arc_passes', 'changes', 'impact_runs', 'impact_hits', 'branches', 'summaries', 'handoff_notes']);

/** The columns that identify a row, for reading a table in a steady order. */
export function keyOf(table: string): string[] {
  return (CONFLICT[table] ?? 'id').split(',');
}

type Page<T> = { data: T[] | null; count?: number | null; error: unknown };

/**
 * Every row, a page at a time. The server may return fewer than asked (its own cap), so this goes by the total
 * it reports, never by a short page. An error, or rows that stop coming before the total, is an error: a
 * backup must never be short without saying so.
 */
export async function allRows<T>(page: (from: number, to: number) => PromiseLike<Page<T>>, size = 1000): Promise<{ rows: T[]; error: unknown }> {
  const rows: T[] = [];
  for (;;) {
    const { data, count, error } = await page(rows.length, rows.length + size - 1);
    if (error) return { rows: [], error };
    rows.push(...(data ?? []));
    if (rows.length >= (count ?? rows.length)) return { rows, error: null };
    if (!data?.length) return { rows: [], error: new Error(`only ${rows.length} of ${count} rows came back`) };
  }
}

/** The upsert options for one table. */
export function upsertOptions(table: string): { onConflict: string; ignoreDuplicates: boolean } {
  return { onConflict: CONFLICT[table] ?? 'id', ignoreDuplicates: KEEP_EXISTING.has(table) };
}
