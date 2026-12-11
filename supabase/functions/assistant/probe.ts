// The test call when a model is saved (Stage A, handoff §65): what it can actually do, found by
// asking it, not assumed from its name. Three or four tiny calls carrying none of the writer's
// text. The report is stored with the model's settings and decides how it is asked from then on.
import type { ResolvedModel, Structured } from './models.ts';
import { type Capability, type HttpOpts, post, ProviderError, RateLimited, responseFormat, type Stats } from './call-model.ts';
import { checkShape } from './shape.ts';

export type Report = Capability & {
  provider: string;
  model: string;
  tested_at: string;
  /** What degrades with this model, in plain words. Empty when nothing does. */
  notes: string[];
  error?: string;
};

const READY_TOOL = {
  name: 'report_ready',
  description: 'Call this to report that you are ready.',
  input_schema: { type: 'object', additionalProperties: false, required: ['ready'], properties: { ready: { type: 'boolean' } } },
};
export const PROBE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['colour', 'count'],
  properties: { colour: { type: 'string', enum: ['red', 'green'] }, count: { type: 'integer' } },
};
const SHAPE_ASK = 'Reply with a JSON object whose colour is green and whose count is 3.';
// Generous: reasoning models spend output tokens thinking before they answer.
const MAX = 1024;

// deno-lint-ignore no-explicit-any
type Json = any;

function plainError(e: unknown, label: string, model: string): string {
  if (e instanceof RateLimited) return e.message;
  if (e instanceof ProviderError) {
    if (e.status === 401 || e.status === 403) return `${label} refused the key (${e.status}). Check it was copied whole and is for ${label}.`;
    if (e.status === 404) return `${label} does not know a model called "${model}", or the base URL is wrong. Copy the exact name from its console. (${e.message})`;
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

export async function probeModel(model: ResolvedModel, apiKey: string, http: HttpOpts = {}): Promise<{ report: Report; stats: Stats }> {
  const stats: Stats = { requests: 0, rateLimited: 0 };
  const report: Report = {
    provider: model.provider, model: model.id, tested_at: new Date().toISOString(),
    ok: false, tools: null, structured: null, extras: null, notes: [],
  };
  const anth = model.dialect === 'anthropic';
  const send = (body: Json) => post(model, apiKey, { model: model.id, max_tokens: MAX, ...body }, stats, http);
  const user = (content: string) => [{ role: 'user', content }];

  // 1. Is it reachable, and does it call tools?
  try {
    const r = await send(anth
      ? { tools: [READY_TOOL], messages: user('Call the report_ready tool with ready set to true. Do not answer in text.') }
      : {
        tools: [{ type: 'function', function: { name: READY_TOOL.name, description: READY_TOOL.description, parameters: READY_TOOL.input_schema } }],
        messages: user('Call the report_ready tool with ready set to true. Do not answer in text.'),
      });
    report.tools = anth
      ? (r.content ?? []).some((b: Json) => b.type === 'tool_use' && b.name === READY_TOOL.name)
      : (r.choices?.[0]?.message?.tool_calls ?? []).some((c: Json) => c.function?.name === READY_TOOL.name);
  } catch (e) {
    // A 400 here may only mean "no tools on this model": try once without them.
    if (!(e instanceof ProviderError) || e.status !== 400) {
      report.error = plainError(e, model.label, model.id);
      return { report, stats };
    }
    try {
      await send({ messages: user('Reply with the word ready.') });
      report.tools = false;
    } catch (e2) {
      report.error = plainError(e2, model.label, model.id);
      return { report, stats };
    }
  }
  report.ok = true;

  // 2. Can it be held to an answer shape? Strongest first.
  const levels: Structured[] = anth ? ['json_schema'] : ['json_schema', 'json_object'];
  for (const level of levels) {
    try {
      const r = await send(anth
        ? { output_config: { format: { type: 'json_schema', schema: PROBE_SCHEMA } }, messages: user(SHAPE_ASK) }
        : {
          response_format: responseFormat(level, PROBE_SCHEMA),
          messages: [
            ...(level === 'json_object' ? [{ role: 'system', content: `Reply with JSON matching this schema: ${JSON.stringify(PROBE_SCHEMA)}` }] : []),
            ...user(SHAPE_ASK),
          ],
        });
      const text = anth
        ? (r.content ?? []).filter((b: Json) => b.type === 'text').map((b: Json) => b.text).join('')
        : r.choices?.[0]?.message?.content ?? '';
      if (checkShape(text, PROBE_SCHEMA).ok) { report.structured = level; break; }
    } catch (e) {
      if (e instanceof RateLimited) { report.error = e.message; break; }
      // Refused: try the next level down.
    }
  }
  if (!report.structured) report.structured = 'prompt';

  // 3. Anthropic only: does it take adaptive thinking and an effort level?
  if (anth) {
    try {
      await send({ thinking: { type: 'adaptive' }, output_config: { effort: 'low' }, messages: user('Reply with the word ready.') });
      report.extras = true;
    } catch (e) {
      if (e instanceof RateLimited) report.error = e.message;
      report.extras = false;
    }
  }

  report.notes = degradeNotes(report, anth);
  return { report, stats };
}

export function degradeNotes(r: Pick<Report, 'tools' | 'structured' | 'extras'>, anthropic: boolean): string[] {
  const notes: string[] = [];
  if (r.tools === false) {
    notes.push('It cannot call tools. It answers only from the passages found for each question: it cannot read a whole chapter or document, run a check, or make a proposal.');
  }
  if (r.structured === 'json_object') {
    notes.push('It returns JSON but cannot be held to a schema. The librarian\'s answer shape is checked in code and retried once; failures are logged.');
  } else if (r.structured === 'prompt') {
    notes.push('It cannot be held to an answer shape at all. The shape is asked for in the prompt, checked in code and retried once; failures are logged, and will be more frequent.');
  }
  if (!anthropic && r.tools && r.structured !== 'prompt') {
    notes.push('With tools in play the shape is not enforced even here (hosts differ on combining the two), so it is asked for and checked in code.');
  }
  if (anthropic && r.extras === false) {
    notes.push('It does not take adaptive thinking or an effort level, so it is asked without them.');
  }
  return notes;
}
