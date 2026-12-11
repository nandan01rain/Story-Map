// Mirror of supabase/functions/assistant/models.ts (Stage A, handoff §65): providers, jobs,
// key slots and the suggestions shown in Assistant settings. No key and no model the code
// relies on: the writer chooses both.
//
// KEEP IN SYNC with the function and with assistant-kit.js (the web). supabase/tests/
// web_assistant.ts fails if the three disagree.
export type Dialect = 'anthropic' | 'openai';
export type PresetId = 'gemini' | 'groq' | 'openrouter' | 'mistral' | 'anthropic' | 'custom';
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
  ...(Object.fromEntries(Object.values(PRESETS).map((p) => [p.id, p.label])) as Record<PresetId, string>),
  voyage: 'Voyage (embeddings)',
};

export const JOBS: Job[] = ['reading', 'questions'];
export const JOB_LABEL: Record<Job, string> = { reading: 'Reading scenes (bulk)', questions: 'Questions and checks' };

export const EMBEDDING_MODEL = 'voyage-4';
export const EMBEDDING_DIMENSION = 1024;

export const HINT_NOTE = "May change: copy exact names from the provider's console.";
export const HINTS: { group: string; preset: PresetId; model: string; text: string }[] = [
  { group: 'Free to try first', preset: 'gemini', model: '', text: 'Gemini Flash or Flash-Lite, through AI Studio' },
  { group: 'Free to try first', preset: 'groq', model: 'openai/gpt-oss-120b', text: 'gpt-oss-120b on Groq (low tokens-per-minute cap)' },
  { group: 'Cheap, paid', preset: 'anthropic', model: 'claude-haiku-5-5', text: 'Claude Haiku 5.5' },
  { group: 'Cheap, paid', preset: 'gemini', model: '', text: 'Gemini Flash on a paid tier' },
  { group: 'Best for questions and checks', preset: 'anthropic', model: 'claude-sonnet-5-5', text: 'Claude Sonnet 5.5' },
  { group: 'Best for questions and checks', preset: 'anthropic', model: 'claude-opus-5-5', text: 'Claude Opus 5.5, for the hardest checks' },
];

export const capabilityKey = (provider: string, model: string) => `${provider}:${model}`;

/** Shown the first time a provider would receive the writer's text; confirmed once per provider. */
export function dataNotice(label: string): string {
  return `What goes to ${label}: the question you ask, the passages found for it, and any chapter, scene or document ` +
    `the assistant reads to answer. That is your unpublished text. Whether ${label} keeps it, for how long, who can see it, ` +
    `and whether it may be used to train models are set by ${label}'s own terms for your account and tier. StoryMap has ` +
    `not confirmed any of them, and free tiers often differ from paid ones. Read ${label}'s terms before you confirm.`;
}
