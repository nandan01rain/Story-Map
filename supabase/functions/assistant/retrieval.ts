// How a question finds its passages, and the sentence that says how (Stage A, handoff §65).
//
// Meaning search when the writer has a Voyage key and the index holds something that matches;
// otherwise exact words -- never nothing, silently. Every answer carries which was used. Current
// material only either way: retired documents and set-aside scene versions never reach the
// passages (handoff §58).
import { EMBEDDING_DIMENSION, EMBEDDING_MODEL } from './models.ts';
import { scrub } from './keys.ts';
import { matchChunks, searchWords, wordsQuery } from './library.ts';

const EMBEDDING_URL = 'https://api.voyageai.com/v1/embeddings';

/** One Voyage embeddings request. Errors never carry the key. */
export const voyage = async (key: string, input: string[], inputType: 'document' | 'query', f: typeof fetch = fetch): Promise<number[][]> => (await voyageCounted(key, input, inputType, f)).vectors;
/** The same, with the tokens Voyage says it took. */
export async function voyageCounted(key: string, input: string[], inputType: 'document' | 'query', f: typeof fetch = fetch): Promise<{ vectors: number[][]; tokens: number | null }> {
  const response = await f(EMBEDDING_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    // input_type matters: Voyage embeds documents and queries into the same space but
    // asymmetrically, and using the wrong one measurably degrades retrieval.
    body: JSON.stringify({ model: EMBEDDING_MODEL, input, input_type: inputType, output_dimension: EMBEDDING_DIMENSION }),
  });
  if (!response.ok) throw new Error(`Embedding failed (${response.status}): ${scrub(await response.text(), [key], 300)}`);
  const body = await response.json();
  return { vectors: body.data.map((d: { embedding: number[] }) => d.embedding), tokens: Number.isFinite(body.usage?.total_tokens) ? body.usage.total_tokens : null };
}

export type Retrieval = { mode: 'meaning' | 'words' | 'none'; note: string };
type Row = Record<string, unknown>;

export async function retrieve(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  projectId: string,
  question: string,
  count: number,
  embedQuery: ((text: string) => Promise<number[]>) | null,
  key: string | null = null,
  offNote = 'Found by exact words: no embedding key is set, so meaning search is off.',
): Promise<{ matches: Row[]; retrieval: Retrieval }> {
  let note: string;
  if (embedQuery) {
    try {
      const matches = await matchChunks(supabase, projectId, await embedQuery(question), count);
      if (matches.length) return { matches, retrieval: { mode: 'meaning', note: `Found by meaning (${EMBEDDING_MODEL}).` } };
      note = 'Nothing in the meaning index matched (it may not be indexed yet), so exact words were used.';
    } catch (e) {
      note = `Meaning search failed (${scrub(e instanceof Error ? e.message : String(e), [key], 160)}), so exact words were used.`;
    }
  } else {
    note = offNote;
  }
  const hits = await searchWords(supabase, projectId, wordsQuery(question));
  const matches = hits.slice(0, count).map((h) => ({
    source_type: h.kind,
    source_id: h.id,
    source_title: h.title,
    content: String(h.snippet ?? '').replace(/<\/?(b|mark)>/g, ''),
  }));
  return matches.length
    ? { matches, retrieval: { mode: 'words', note } }
    : { matches, retrieval: { mode: 'none', note: `${note} No passage shared a word with the question.` } };
}
