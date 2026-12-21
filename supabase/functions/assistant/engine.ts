// Everything a job needs before any of the writer's text goes anywhere (Stage A, handoff §65):
// the model they chose for it, their confirmation of that provider's data notice, the model's
// capability report, and their key. Any one missing is a plain sentence, and nothing is sent.
import type { Capability } from './call-model.ts';
import { getKey, type KeyStore } from './keys.ts';
import { type Job, type ResolvedModel, resolveJob } from './models.ts';
import { manuscriptGate, type PrivacyConfig } from './privacy.ts';

export type Engine = { model: ResolvedModel; apiKey: string; capability: Capability };

type Meta = Record<string, unknown> | null | undefined;
const cfg = (meta: Meta) => ((meta?.assistant_config ?? {}) as Record<string, Record<string, unknown> | undefined>);

export const capabilityKey = (provider: string, model: string) => `${provider}:${model}`;

// `texts` is what this call would send. The privacy gate (impact build R1, privacy.ts) refuses it
// unless the writer recorded acceptable terms for the provider or overrode for it in the named words;
// synthetic test text is exempt only when `exemptable` (a call whose tools can read the whole project
// is not: what it sends is not known in advance).
export async function engineFor(
  meta: Meta, job: Job, store: KeyStore, secret: string, userId: string,
  texts: string[] = [], exemptable = true,
): Promise<Engine | { error: string }> {
  const m = resolveJob(meta, job);
  if ('error' in m) return m;
  if (!cfg(meta).providers_confirmed?.[m.provider]) {
    return { error: `Before any of your text is sent to ${m.label}, read and confirm its data notice in Assistant settings.` };
  }
  const cap = cfg(meta).capabilities?.[capabilityKey(m.provider, m.id)] as (Capability & { ok?: boolean }) | undefined;
  if (!cap?.ok) {
    return { error: `Test ${m.id} in Assistant settings first: the test finds what it can do and how its answers can be held to shape.` };
  }
  const gate = manuscriptGate(cfg(meta) as PrivacyConfig, m.provider, m.label, texts, exemptable);
  if (!gate.ok) return { error: gate.error };
  const apiKey = await getKey(store, secret, userId, m.provider);
  if (!apiKey) return { error: `No ${m.label} key is set. Enter it in Assistant settings.` };
  return {
    model: { ...m, structured: cap.structured ?? 'prompt' },
    apiKey,
    capability: { ok: true, tools: cap.tools ?? null, structured: cap.structured ?? 'prompt', extras: cap.extras ?? false },
  };
}

export type RunRow = {
  project_id?: string | null;
  job: Job | 'test' | 'search';
  route: string;
  provider: string;
  model: string;
  ms: number;
  requests: number;
  rate_limited: number;
  input_tokens: number;
  output_tokens: number;
  format?: 'ok' | 'retried_ok' | 'failed' | null;
  retrieval?: 'meaning' | 'words' | 'none' | null;
  outcome: 'ok' | 'error' | 'rate_limited';
  /** Already scrubbed. Never the question, the answer, or any of the writer's text. */
  error?: string | null;
};

/** The run log: numbers only. Best effort -- a missing table costs the answer nothing. */
// deno-lint-ignore no-explicit-any
export async function logRun(supabase: any, userId: string, row: RunRow): Promise<void> {
  try {
    await supabase.from('assistant_runs').insert({ user_id: userId, ...row, error: row.error ? String(row.error).slice(0, 300) : null });
  } catch { /* the log never costs the answer */ }
}
