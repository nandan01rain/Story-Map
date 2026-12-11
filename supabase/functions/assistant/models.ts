// Providers, and how a job finds its model (Stage A, handoff §65).
//
// Bring your own model and key. StoryMap ships with no model and no key: the writer chooses a
// provider and types the model name exactly as the provider's console shows it, separately for
// each JOB, and enters the key in Assistant settings. Nothing here names a model the code relies
// on; the names in HINTS are suggestions shown in the settings screen, editable, and may go stale.
//
// A PRESET fills in a base URL and nothing else. Every preset speaks one of two dialects:
// Anthropic's own, or the OpenAI chat-completions shape (Gemini through its OpenAI-compatible
// endpoint, Groq, OpenRouter, Mistral, and anything custom).
//
// Agents are still not defined by their model (agents.ts): the model is the engine; tools, the
// answer format and permissions belong to the agent and do not change with it.
//
// KEEP IN SYNC with mobile/src/lib/assistantModels.ts and assistant-kit.js (the web).
// supabase/tests/web_assistant.ts fails if the three disagree.

export type Dialect = 'anthropic' | 'openai';
export type PresetId = 'gemini' | 'groq' | 'openrouter' | 'mistral' | 'anthropic' | 'custom';
/** Where a key can be stored: every chat preset, and Voyage for embeddings. */
export type SlotId = PresetId | 'voyage';
export type Job = 'reading' | 'questions';

export type Preset = { id: PresetId; label: string; dialect: Dialect; baseUrl: string };

export const PRESETS: Record<PresetId, Preset> = {
  gemini: { id: 'gemini', label: 'Google Gemini (AI Studio)', dialect: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  groq: { id: 'groq', label: 'Groq', dialect: 'openai', baseUrl: 'https://api.groq.com/openai/v1' },
  openrouter: { id: 'openrouter', label: 'OpenRouter', dialect: 'openai', baseUrl: 'https://openrouter.ai/api/v1' },
  mistral: { id: 'mistral', label: 'Mistral', dialect: 'openai', baseUrl: 'https://api.mistral.ai/v1' },
  anthropic: { id: 'anthropic', label: 'Anthropic', dialect: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  custom: { id: 'custom', label: 'Custom (OpenAI-compatible)', dialect: 'openai', baseUrl: '' },
};

export const KEY_SLOTS: SlotId[] = ['gemini', 'groq', 'openrouter', 'mistral', 'anthropic', 'custom', 'voyage'];
export const SLOT_LABEL: Record<SlotId, string> = {
  ...Object.fromEntries(Object.values(PRESETS).map((p) => [p.id, p.label])) as Record<PresetId, string>,
  voyage: 'Voyage (embeddings)',
};

export const JOBS: Job[] = ['reading', 'questions'];
export const JOB_LABEL: Record<Job, string> = { reading: 'Reading scenes (bulk)', questions: 'Questions and checks' };

/**
 * Embeddings: voyage-4 at 1024 dimensions (the writer's choice, 2026-12-11, made before anything was
 * indexed; handoff §65.6). Voyage's docs: voyage-4 takes `output_dimension` 256, 512, 1024 (its default)
 * or 2048; 1024 matches the vector(1024) column. Sent explicitly so a change of default can never
 * silently put vectors of another size in the index. Changing either value means re-indexing.
 */
export const EMBEDDING_MODEL = 'voyage-4';
export const EMBEDDING_DIMENSION = 1024;

export const HINT_NOTE = "May change: copy exact names from the provider's console.";
/** Suggestions only, shown as editable hints. `model` empty means "copy it from the console". */
export const HINTS: { group: string; preset: PresetId; model: string; text: string }[] = [
  { group: 'Free to try first', preset: 'gemini', model: '', text: 'Gemini Flash or Flash-Lite, through AI Studio' },
  { group: 'Free to try first', preset: 'groq', model: 'openai/gpt-oss-120b', text: 'gpt-oss-120b on Groq (low tokens-per-minute cap)' },
  { group: 'Cheap, paid', preset: 'anthropic', model: 'claude-haiku-5-5', text: 'Claude Haiku 5.5' },
  { group: 'Cheap, paid', preset: 'gemini', model: '', text: 'Gemini Flash on a paid tier' },
  { group: 'Best for questions and checks', preset: 'anthropic', model: 'claude-sonnet-5-5', text: 'Claude Sonnet 5.5' },
  { group: 'Best for questions and checks', preset: 'anthropic', model: 'claude-opus-5-5', text: 'Claude Opus 5.5, for the hardest checks' },
];

/** How a model can be held to an answer shape, as its test call found (null: not tested yet). */
export type Structured = 'json_schema' | 'json_object' | 'prompt';

export type ResolvedModel = {
  provider: PresetId;
  label: string;
  dialect: Dialect;
  baseUrl: string;
  id: string;
  structured: Structured | null;
};

export type JobConfig = { provider?: string; baseUrl?: string; model?: string };

/**
 * The model the writer chose for a job, checked, or a plain reason it cannot be used.
 * `meta` is the account's user_metadata, read fresh on every request.
 */
export function resolveJob(meta: Record<string, unknown> | null | undefined, job: Job): ResolvedModel | { error: string } {
  const jobs = ((meta?.assistant_config as Record<string, unknown> | undefined)?.jobs ?? {}) as Record<string, JobConfig>;
  return resolveConfig(jobs[job] ?? {}, JOB_LABEL[job].toLowerCase());
}

/** One provider + base URL + model name, checked. `forWhat` only words the errors. */
export function resolveConfig(c: JobConfig, forWhat = 'this model'): ResolvedModel | { error: string } {
  const preset = PRESETS[c.provider as PresetId];
  if (!preset) return { error: `No provider is chosen for ${forWhat}. Choose one in Assistant settings.` };
  const model = String(c.model ?? '').trim();
  if (!model) return { error: `No model name is set for ${forWhat}. Type it in Assistant settings, exactly as the provider's console shows it.` };
  if (model.length > 200 || /\s/.test(model)) return { error: "That model name has spaces or is too long. Copy it exactly from the provider's console." };
  const baseUrl = String(c.baseUrl ?? '').trim().replace(/\/+$/, '') || preset.baseUrl;
  if (!/^https:\/\/[^\s/]+/.test(baseUrl)) return { error: `The base URL for ${preset.label} must start with https://.` };
  return { provider: preset.id, label: preset.label, dialect: preset.dialect, baseUrl, id: model, structured: null };
}
