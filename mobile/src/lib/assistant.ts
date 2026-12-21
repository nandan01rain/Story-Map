import type { ArcPlan } from './arcRecord';
import type { ImpactPlan } from './impactRecord';
import type { Plan } from './readingRecord';
import { supabase } from './supabase';

// Client for the assistant Edge Function (supabase/functions/assistant). Nothing here
// holds an API key -- the function does, which is the entire reason it exists.
export type AgentName = 'icarus' | 'daedalus';

/** Every kind the library indexes (supabase/migrations/20261012_assistant_library.sql). */
export type SourceType = 'chapter' | 'document' | 'scene' | 'page' | 'storyboard' | 'character';

export type AssistantSource = { type: SourceType; id: string; title: string };

/** A change an assistant proposed this turn; nothing is applied until the writer accepts. */
export type ProposalRef = { id: string; kind: string; summary: string };

export type AssistantReply = {
  agent: AgentName;
  // 'cited' (Icarus, the librarian) means text is JSON: { answer, citations, findings }.
  // 'prose' (Daedalus, the editor) is a plain reply. 'findings' is the shape before 2026-10-12.
  contract?: 'cited' | 'findings' | 'prose';
  model?: string;
  text: string;
  sources: AssistantSource[];
  /** The tools it called, in order: what the answer rests on. */
  toolCalls?: string[];
  proposals?: ProposalRef[];
  usage?: { input_tokens: number; output_tokens: number };
  /** Which model answered, as "<provider> · <model>" (Stage A). */
  engine?: string;
  /** How the passages were found, said under every answer (handoff §65). */
  retrieval?: { mode: 'meaning' | 'words' | 'none'; note: string };
  /** It had to wait on the provider's rate limit. */
  slowed?: boolean;
  format?: 'ok' | 'retried_ok' | 'failed' | null;
  formatNote?: string | null;
  /** The model cannot call tools, so it answered from the passages only. */
  toolsOff?: boolean;
};

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

async function callFunction<T>(
  route: string,
  body: Record<string, unknown>,
): Promise<{ data: T | null; error: string | null }> {
  const { data, error } = await supabase.functions.invoke(`assistant/${route}`, { body });
  if (error) {
    // supabase-js reports a non-2xx as a generic FunctionsHttpError, so the function's own
    // message -- which is the one that actually says what went wrong -- is only in the
    // response body. Without this the user sees "Edge Function returned a non-2xx status
    // code" for a missing API key, which tells them nothing.
    const detail = await readFunctionError(error);
    if (looksUndeployed(error, detail)) return { data: null, error: NOT_DEPLOYED };
    return { data: null, error: detail ?? error.message };
  }
  if (data && typeof data === 'object' && 'error' in data) {
    return { data: null, error: String((data as { error: unknown }).error) };
  }
  return { data: data as T, error: null };
}

// The state this app will sit in until the keys are paid for and the function is deployed:
// the route simply does not exist. Left raw that reads as a network failure, which looks
// like a bug rather than a step not taken yet.
const NOT_DEPLOYED =
  'The assistant is not set up on the server yet: the Edge Function is not deployed. See supabase/README.md.';

function looksUndeployed(error: unknown, detail: string | null): boolean {
  const status = (error as { context?: { status?: number } })?.context?.status;
  if (status === 404) return true;
  const name = (error as { name?: string })?.name ?? '';
  // supabase-js raises FunctionsFetchError when it cannot reach the function at all.
  return name === 'FunctionsFetchError' && !detail;
}

async function readFunctionError(error: unknown): Promise<string | null> {
  const context = (error as { context?: unknown })?.context;
  if (!context || typeof (context as Response).json !== 'function') return null;
  try {
    const body = await (context as Response).json();
    return typeof body?.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
}

export async function indexSource(params: {
  projectId: string;
  sourceType: SourceType;
  sourceId: string;
  title: string;
  content: string;
}): Promise<{ indexed: number; total: number; error: string | null }> {
  const { data, error } = await callFunction<{ indexed: number; total: number }>('index', params);
  if (error || !data) return { indexed: 0, total: 0, error };
  return { indexed: data.indexed, total: data.total, error: null };
}

export async function askAssistant(params: {
  projectId: string;
  agent: AgentName;
  question: string;
  history: ChatTurn[];
  currentChapter?: string;
}): Promise<{ reply: AssistantReply | null; error: string | null }> {
  const { data, error } = await callFunction<AssistantReply>('ask', params);
  return { reply: data, error };
}

// How much of the project is embedded, so the app can say "indexing 40 of 480" rather than
// leaving the user watching a spinner with no idea whether it is nearly done.
export async function indexStatus(projectId: string): Promise<{ total: number; embedded: number }> {
  const { data, error } = await supabase.rpc('content_chunk_status', { p_project_id: projectId });
  if (error || !data || data.length === 0) return { total: 0, embedded: 0 };
  return { total: Number(data[0].total), embedded: Number(data[0].embedded) };
}

// ---------------------------------------------------------------- Stage A: your model and key

/** A capability report from the test call (supabase/functions/assistant/probe.ts). */
export type CapabilityReport = {
  provider: string;
  model: string;
  tested_at: string;
  ok: boolean;
  tools: boolean | null;
  structured: 'json_schema' | 'json_object' | 'prompt' | null;
  extras: boolean | null;
  notes: string[];
  error?: string;
};

/** Sends a key once. The reply says only whether the slot is now set; the key never comes back. */
export async function saveKey(slot: string, key: string) {
  return callFunction<{ slot: string; set: boolean }>('keys', { slot, key });
}

export async function clearKey(slot: string) {
  return callFunction<{ slot: string; set: boolean }>('keys', { slot, clear: true });
}

/** Which slots hold a key, and since when. Never the key. Empty if the migration is not run. */
export async function keyStatus(): Promise<{ slots: Record<string, string>; error: string | null }> {
  const { data, error } = await supabase.rpc('assistant_key_status');
  if (error) return { slots: {}, error: /assistant_key_status/.test(error.message) ? 'Paste 20261213_assistant_keys.sql first.' : error.message };
  return { slots: Object.fromEntries(((data ?? []) as { slot: string; set_at: string }[]).map((r) => [r.slot, r.set_at])), error: null };
}

export async function testModel(params: { provider: string; baseUrl: string; model: string }) {
  return callFunction<{ report: CapabilityReport; key: string }>('test', params);
}

// The model test set (impact build R2): five synthetic scenes, the same questions, scored in the function.
export type TestSetReport = {
  version: number; model: string; provider: string; ran_at: string; items: number; passed: number;
  rules: { shape: string; no_verdicts: string; no_drafted_prose: string; quotes_real: string; pushback: string };
  failures: { scene: string; question: string; shape: boolean; verdicts: string[]; drafted: string[]; badQuotes: string[]; missingQuote: boolean; missedCite: boolean }[];
  requests: number; rate_limited: number;
};
export async function runModelTestSet(job: string) {
  return callFunction<{ report: TestSetReport; key: string }>('model-test', { job });
}

export type RunRow = {
  started_at: string; job: string; provider: string; model: string; requests: number; rate_limited: number;
  format: string | null; retrieval: string | null; outcome: string; error: string | null; ms: number;
  input_tokens: number; output_tokens: number;
};

/** The run log, newest first: numbers only, never any text. */
export async function recentRuns(limit = 200): Promise<RunRow[]> {
  const { data } = await supabase.from('assistant_runs').select('*').order('started_at', { ascending: false }).limit(limit);
  return (data ?? []) as RunRow[];
}

// ---------------------------------------------------------------- reading scenes into the record (impact build R3)

/** What there is to read and what it would cost. Calls no model. */
export async function readingPlan(projectId: string) {
  return callFunction<Plan>('reading-plan', { projectId });
}

/** Read one scene, or hear how long to wait. lib/readingRecord.ts runReading calls it in turn. */
export async function readingNext(body: Record<string, unknown>) {
  return callFunction<unknown>('reading-next', body);
}

// ---------------------------------------------------------------- checking a change (impact build R6)

/** Looks it up in what is already there. Calls no model; with the assistant on, it also searches by meaning. */
export async function impactStart(projectId: string, branchId: string | null, changeId: string, assistant: boolean) {
  return callFunction<{ runId: string; flags: number; pieces: number }>('impact-start', { projectId, branchId, changeId, assistant });
}
/** What asking a model about the rest of a check would take. Calls no model. */
export async function impactPlan(projectId: string, branchId: string | null, runId: string) {
  return callFunction<ImpactPlan>('impact-plan', { projectId, branchId, runId });
}
/** Ask about the next thing, or hear how long to wait. */
export async function impactNext(body: Record<string, unknown>) {
  return callFunction<unknown>('impact-next', body);
}

// ---------------------------------------------------------------- proposing arcs (impact build R5)

/** Which parts could be asked about, and what it would cost. Calls no model. */
export async function arcsPlan(projectId: string) {
  return callFunction<ArcPlan>('arcs-plan', { projectId });
}

/** Ask about the next few scenes of one part, or hear how long to wait. */
export async function arcsNext(body: Record<string, unknown>) {
  return callFunction<unknown>('arcs-next', body);
}
