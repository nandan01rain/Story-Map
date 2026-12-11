import type { ResolvedModel, Structured } from './models.ts';
import { scrub } from './keys.ts';
import { checkShape } from './shape.ts';
import type { ToolSpec } from './tools.ts';

// One call site for every provider (Stage A, handoff §65), so the rest of the function never
// knows which one is selected. Two dialects cover the field: Anthropic's own, and the OpenAI
// chat-completions shape every other preset speaks. Both are plain fetch -- no SDK -- so the
// rate-limit handling is the same for both and a stand-in provider can test all of it.
//
// Both run the same TOOL LOOP (2026-10-12): ask, run whatever tools the model calls, hand the
// results back, repeat until it answers.
//
// What a model can do comes from its CAPABILITY REPORT (probe.ts), taken when the writer saved
// it, not from a list in the code: a model that cannot call tools is asked without them; a reply
// that must have a shape is checked here in code whatever the model promised, and retried once.

export type ToolRunner = (name: string, input: unknown) => Promise<{ text: string; isError: boolean }>;

export type Capability = {
  ok: boolean;
  tools: boolean | null;
  structured: Structured | null;
  /** Anthropic only: adaptive thinking and effort accepted. */
  extras: boolean | null;
};

export type HttpOpts = {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Retries after a 429 before giving up. */
  maxRetries?: number;
  /** The longest single wait, whatever Retry-After asks for. */
  maxWaitMs?: number;
};

export type Stats = { requests: number; rateLimited: number };

export type ModelRequest = {
  model: ResolvedModel;
  apiKey: string;
  capability: Capability;
  system: string;
  /** Stable context, cached where the provider supports it: digest, open chapter. */
  stableContext: string[];
  messages: { role: 'user' | 'assistant'; content: string }[];
  maxTokens: number;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  thinking: boolean;
  webSearch: boolean;
  /** When set, the final reply must fit this JSON Schema: checked in code, retried once. */
  schema?: unknown;
  tools: ToolSpec[];
  runTool: ToolRunner;
  /** Rounds of tool calls before the model must answer with what it has. */
  maxSteps: number;
  http?: HttpOpts;
};

export type ModelReply = {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** The tools called, in order, so the app can show what the answer rests on. */
  toolCalls: string[];
  requests: number;
  /** How many times a 429 made it wait. */
  rateLimited: number;
  /** For a reply with a shape: fitted first time, fitted after one retry, or never fitted. */
  format: 'ok' | 'retried_ok' | 'failed' | null;
  formatProblem?: string;
  /** The model's report says it cannot call tools, so it was asked without them. */
  toolsOff: boolean;
};

export class RateLimited extends Error {}
export class ProviderError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const realSleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One request to the provider, waiting and retrying on 429. Errors never carry the key. */
export async function post(model: ResolvedModel, apiKey: string, body: unknown, stats: Stats, http: HttpOpts = {}) {
  const f = http.fetch ?? fetch;
  const sleep = http.sleep ?? realSleep;
  const maxRetries = http.maxRetries ?? 3;
  const maxWait = http.maxWaitMs ?? 20_000;
  const url = model.dialect === 'anthropic' ? `${model.baseUrl}/v1/messages` : `${model.baseUrl}/chat/completions`;
  const headers: Record<string, string> = model.dialect === 'anthropic'
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }
    : { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  for (let attempt = 0; ; attempt++) {
    stats.requests++;
    let res: Response;
    try {
      res = await f(url, { method: 'POST', headers, body: JSON.stringify(body) });
    } catch (e) {
      throw new ProviderError(`${model.label} could not be reached: ${scrub(e instanceof Error ? e.message : String(e), [apiKey])}`, 0);
    }
    if (res.status === 429) {
      const text = await res.text().catch(() => '');
      if (attempt >= maxRetries) {
        throw new RateLimited(
          `Slowed by free-tier limits: ${model.label} still refused after ${attempt + 1} tries. Wait a minute and ask again. ` +
            `(${scrub(text, [apiKey], 200)})`,
        );
      }
      stats.rateLimited++;
      const after = Number(res.headers.get('retry-after'));
      const wait = Math.min(maxWait, Number.isFinite(after) && after > 0 ? after * 1000 : 2000 * 2 ** attempt);
      await sleep(wait);
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ProviderError(`${model.label} error ${res.status}: ${scrub(text, [apiKey], 400)}`, res.status);
    }
    return await res.json();
  }
}

export async function callModel(req: ModelRequest): Promise<ModelReply> {
  const stats: Stats = { requests: 0, rateLimited: 0 };
  const toolsOff = req.capability.tools === false && req.tools.length > 0;
  const tools = toolsOff ? [] : req.tools;
  const first = await runDialect(req, tools, req.messages, req.maxSteps, stats);
  const reply: ModelReply = { ...first, ...stats, format: null, toolsOff };
  if (!req.schema) return reply;

  const checked = checkShape(first.text, req.schema);
  if (checked.ok) return { ...reply, text: checked.text, format: 'ok', ...stats };

  // One retry, without tools: the reply as it came, and what is wrong with it. Asked to change
  // the shape only, never the content.
  try {
    const again = await runDialect(
      { ...req, webSearch: false, stableContext: [] },
      [],
      [{
        role: 'user',
        content: `This reply was meant to be a single JSON object matching the schema you were given, but ${checked.problem}. ` +
          `Return it again as that JSON object and nothing else. Change the shape only, not the content.\n\nThe reply:\n${first.text}`,
      }],
      1,
      stats,
    );
    const second = checkShape(again.text, req.schema);
    const totals = {
      inputTokens: first.inputTokens + again.inputTokens,
      outputTokens: first.outputTokens + again.outputTokens,
    };
    if (second.ok) return { ...reply, ...totals, ...stats, text: second.text, format: 'retried_ok' };
    return { ...reply, ...totals, ...stats, format: 'failed', formatProblem: second.problem };
  } catch (e) {
    if (e instanceof RateLimited) throw e;
    return { ...reply, ...stats, format: 'failed', formatProblem: checked.problem };
  }
}

type DialectOut = { text: string; inputTokens: number; outputTokens: number; toolCalls: string[] };

function runDialect(req: ModelRequest, tools: ToolSpec[], messages: ModelRequest['messages'], maxSteps: number, stats: Stats) {
  return req.model.dialect === 'anthropic'
    ? callAnthropic(req, tools, messages, maxSteps, stats)
    : callOpenAICompatible(req, tools, messages, maxSteps, stats);
}

const BUDGET_NOTE = 'That was your last round of tool calls. Answer now from what you have found, and say what you could not check.';
const schemaNote = (schema: unknown) =>
  `\n\nYour final reply must be a single JSON object matching this schema, with nothing before or after it:\n${JSON.stringify(schema)}`;

// ---------------------------------------------------------------- Anthropic

// deno-lint-ignore no-explicit-any
type Json = any;

async function callAnthropic(req: ModelRequest, tools: ToolSpec[], start: ModelRequest['messages'], maxSteps: number, stats: Stats): Promise<DialectOut> {
  const enforce = !!req.schema && req.capability.structured === 'json_schema';
  // Stable-first ordering with the cache breakpoint after the parts that do not change between
  // questions in a session.
  const system: Json[] = [
    { type: 'text', text: req.system + (req.schema && !enforce ? schemaNote(req.schema) : '') },
    ...req.stableContext.map((text) => ({ type: 'text', text })),
  ];
  system[system.length - 1].cache_control = { type: 'ephemeral' };

  const toolDefs: Json[] = [
    ...tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })),
    ...(req.webSearch ? [{ type: 'web_search_20260209', name: 'web_search', max_uses: 4 }] : []),
  ];
  // ONE output_config: effort and the schema were once two spreads of the same key.
  const outputConfig: Json = {};
  if (req.effort && req.capability.extras) outputConfig.effort = req.effort;
  if (enforce) outputConfig.format = { type: 'json_schema', schema: req.schema };

  const messages: Json[] = start.map((m) => ({ role: m.role, content: m.content }));
  const toolCalls: string[] = [];
  let inputTokens = 0, outputTokens = 0;
  let last: Json = null;

  for (let step = 0; step < maxSteps; step++) {
    const message = await post(req.model, req.apiKey, {
      model: req.model.id,
      max_tokens: req.maxTokens,
      system,
      ...(toolDefs.length ? { tools: toolDefs } : {}),
      ...(req.thinking && req.capability.extras ? { thinking: { type: 'adaptive', display: 'summarized' } } : {}),
      ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
      messages,
    }, stats, req.http);
    inputTokens += message.usage?.input_tokens ?? 0;
    outputTokens += message.usage?.output_tokens ?? 0;
    last = message;

    if (message.stop_reason === 'refusal') {
      return { text: 'The model declined to answer this.', inputTokens, outputTokens, toolCalls };
    }
    // A server tool (web search) paused a long turn: send it back as it is to continue.
    if (message.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: message.content });
      continue;
    }
    const uses = (message.content ?? []).filter((b: Json) => b.type === 'tool_use');
    if (message.stop_reason !== 'tool_use' || uses.length === 0) break;

    // The whole assistant turn goes back unchanged (thinking blocks included), then every result
    // in ONE user message; the last round says so in the same message.
    messages.push({ role: 'assistant', content: message.content });
    const results = await Promise.all(uses.map(async (u: Json) => {
      toolCalls.push(u.name);
      const r = await req.runTool(u.name, u.input);
      return { type: 'tool_result', tool_use_id: u.id, content: r.text, ...(r.isError ? { is_error: true } : {}) };
    }));
    const lastRound = step === maxSteps - 2;
    messages.push({ role: 'user', content: lastRound ? [...results, { type: 'text', text: BUDGET_NOTE }] : results });
  }

  const text = (last?.content ?? []).filter((b: Json) => b.type === 'text').map((b: Json) => b.text).join('\n');
  return { text, inputTokens, outputTokens, toolCalls };
}

// ---------------------------------------------------------------- OpenAI-compatible

type OpenAIMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
};

/** The response_format a capability level asks for, or none. The probe sends exactly this. */
export function responseFormat(structured: Structured | null, schema: unknown): Json | null {
  if (structured === 'json_schema') return { type: 'json_schema', json_schema: { name: 'answer', schema, strict: true } };
  if (structured === 'json_object') return { type: 'json_object' };
  return null;
}

async function callOpenAICompatible(req: ModelRequest, tools: ToolSpec[], start: ModelRequest['messages'], maxSteps: number, stats: Stats): Promise<DialectOut> {
  // The stable context is folded into one leading system message; providers that cache do it by
  // prefix, so keeping it first still earns the discount where one exists. Hosts vary on
  // combining tools with an enforced format, so with tools the shape is stated instead (and
  // checked in code either way).
  const format = req.schema && !tools.length ? responseFormat(req.capability.structured, req.schema) : null;
  const stated = req.schema && (!format || format.type === 'json_object') ? schemaNote(req.schema) : '';
  const messages: OpenAIMessage[] = [
    { role: 'system', content: [req.system, ...req.stableContext].join('\n\n') + stated },
    ...start,
  ];
  const toolDefs = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  const toolCalls: string[] = [];
  let inputTokens = 0, outputTokens = 0, text = '';

  for (let step = 0; step < maxSteps; step++) {
    const body: Record<string, unknown> = { model: req.model.id, max_tokens: req.maxTokens, messages };
    if (toolDefs.length) body.tools = toolDefs;
    if (format) body.response_format = format;

    const json = await post(req.model, req.apiKey, body, stats, req.http);
    inputTokens += json.usage?.prompt_tokens ?? 0;
    outputTokens += json.usage?.completion_tokens ?? 0;
    const message: OpenAIMessage = json.choices?.[0]?.message ?? { role: 'assistant', content: '' };
    // Some hosts leave ids off; the tool results must still point at their call.
    const calls = (message.tool_calls ?? []).map((c, i) => ({ ...c, id: c.id || `call_${step}_${i}` }));
    text = message.content ?? '';
    if (!calls.length) break;

    messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: calls });
    for (const call of calls) {
      toolCalls.push(call.function.name);
      let input: unknown;
      try { input = JSON.parse(call.function.arguments || '{}'); } catch { input = null; }
      const r = input === null
        ? { text: 'The arguments were not valid JSON. Call again with a JSON object.', isError: true }
        : await req.runTool(call.function.name, input);
      messages.push({ role: 'tool', tool_call_id: call.id, content: r.isError ? `ERROR: ${r.text}` : r.text });
    }
    if (step === maxSteps - 2) messages.push({ role: 'user', content: BUDGET_NOTE });
  }
  return { text, inputTokens, outputTokens, toolCalls };
}
