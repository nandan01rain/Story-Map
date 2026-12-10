import { supabase } from './supabase';

// HISTORY: retired documents (typed Archive, or retired by a ruling) and set-aside ("stale")
// scene-sketch versions (2026-12-10, handoff §58). Left out of search unless the writer asks for
// history, and marked "retired" whenever shown. The database does this once
// 20261210_retired_versions.sql is pasted; until then, and as a second guard after, this does.

type DocLike = { type?: string | null; status?: string | null };

/** Retired: by its status, or -- on a database without the status column yet -- typed Archive. */
export const isRetiredDoc = (d: DocLike) => (typeof d.status === 'string' ? d.status === 'retired' : d.type === 'Archive');

export type SearchRow = {
  kind: string;
  id: string;
  parent_id: string | null;
  title: string | null;
  snippet: string | null;
  rank: number;
  at: string | null;
  status: string | null;
  retired: boolean;
};

// Only ids, types and statuses: the document text is megabytes and is not needed to know what is
// retired. Cached a minute per project, so typing a query does not refetch it per keystroke.
const retiredCache = new Map<string, { at: number; ids: Set<string> }>();
async function retiredDocIds(projectId: string): Promise<Set<string>> {
  const hit = retiredCache.get(projectId);
  if (hit && Date.now() - hit.at < 60_000) return hit.ids;
  const read = async (columns: string) => {
    const { data, error } = await supabase.from('documents').select(columns).eq('project_id', projectId);
    return { rows: (data ?? []) as unknown as (DocLike & { id: string })[], error };
  };
  let res = await read('id, type, status');
  if (res.error?.code === '42703') res = await read('id, type');
  const ids = new Set(res.rows.filter(isRetiredDoc).map((d) => d.id));
  retiredCache.set(projectId, { at: Date.now(), ids });
  return ids;
}

/**
 * search_everything with history left out (or included and marked). Throws the database's error
 * when the function itself is missing, so the caller can fall back to its own search.
 */
export async function searchEverything(projectId: string, query: string, includeHistory: boolean): Promise<SearchRow[]> {
  let res = await supabase.rpc('search_everything', { p_project_id: projectId, p_query: query, p_include_history: includeHistory });
  // PGRST202: no such argument -- the database has not had 20261210 yet. Ask the old way.
  if (res.error && (res.error.code === 'PGRST202' || /p_include_history/.test(res.error.message))) {
    res = await supabase.rpc('search_everything', { p_project_id: projectId, p_query: query });
  }
  if (res.error) throw res.error;
  const retired = await retiredDocIds(projectId);
  const rows = ((res.data ?? []) as Omit<SearchRow, 'retired'>[] & { retired?: boolean }[]).map((r) => ({
    ...(r as Omit<SearchRow, 'retired'>),
    retired: (r as { retired?: boolean }).retired === true || r.status === 'stale' || (r.kind === 'document' && retired.has(r.id)),
  }));
  return includeHistory ? rows : rows.filter((r) => !r.retired);
}
