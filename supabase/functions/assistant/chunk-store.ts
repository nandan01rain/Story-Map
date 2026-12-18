// The index's own reads and deletes of content_chunks, always inside one project (impact build R1;
// audits/R0_AUDIT.md section 5, proposal 6). Every lookup filters on project_id in code: a source id
// is a uuid, so a clash across projects is unlikely, but "unlikely" is not the rule.
// Kept out of index.ts, which starts the server on import, so the test can drive it.

// deno-lint-ignore no-explicit-any
type Db = any;

export type StoredChunk = { id: string; chunk_index: number; content_hash: string };

/** The chunks already stored for one source, in this project only. */
export async function storedChunks(supabase: Db, projectId: string, sourceType: string, sourceId: string): Promise<StoredChunk[]> {
  const { data, error } = await supabase
    .from('content_chunks')
    .select('id, chunk_index, content_hash')
    .eq('project_id', projectId)
    .eq('source_type', sourceType)
    .eq('source_id', sourceId);
  if (error) throw new Error(error.message);
  return (data ?? []) as StoredChunk[];
}

/** Removes the chunks past the end of a source that got shorter, in this project only. */
export async function dropChunksPast(supabase: Db, projectId: string, sourceType: string, sourceId: string, indexes: number[]): Promise<void> {
  if (indexes.length === 0) return;
  const { error } = await supabase
    .from('content_chunks')
    .delete()
    .eq('project_id', projectId)
    .eq('source_type', sourceType)
    .eq('source_id', sourceId)
    .in('chunk_index', indexes);
  if (error) throw new Error(error.message);
}
