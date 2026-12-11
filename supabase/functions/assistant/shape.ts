// Checking a reply against the answer shape IN CODE (Stage A, handoff §65).
//
// Some models enforce a JSON Schema, some only promise JSON, some can only be asked. Every reply
// that must have a shape is checked here regardless of which, so "the model said it would" is
// never the guarantee. Covers the subset of JSON Schema the function's own schemas use.

type Schema = {
  type?: string;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  items?: Schema;
};

/** Null when the value fits; otherwise where and how it does not. */
export function shapeProblem(value: unknown, schema: Schema, at = 'reply'): string | null {
  if (schema.enum && !schema.enum.includes(value)) return `${at} must be one of ${schema.enum.join(', ')}`;
  switch (schema.type) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return `${at} must be an object`;
      const v = value as Record<string, unknown>;
      for (const k of schema.required ?? []) if (!(k in v)) return `${at} is missing "${k}"`;
      for (const [k, sub] of Object.entries(v)) {
        const s = schema.properties?.[k];
        if (!s) {
          if (schema.additionalProperties === false) return `${at} has an unexpected field "${k}"`;
          continue;
        }
        const p = shapeProblem(sub, s, `${at}.${k}`);
        if (p) return p;
      }
      return null;
    }
    case 'array': {
      if (!Array.isArray(value)) return `${at} must be a list`;
      for (let i = 0; i < value.length; i++) {
        const p = schema.items ? shapeProblem(value[i], schema.items, `${at}[${i}]`) : null;
        if (p) return p;
      }
      return null;
    }
    case 'string': return typeof value === 'string' ? null : `${at} must be text`;
    case 'integer': return Number.isInteger(value) ? null : `${at} must be a whole number`;
    case 'number': return typeof value === 'number' ? null : `${at} must be a number`;
    case 'boolean': return typeof value === 'boolean' ? null : `${at} must be true or false`;
    default: return null;
  }
}

/**
 * Parse a reply that should be one JSON object. A single surrounding ``` fence is tolerated (a
 * common habit of models that can only be asked); anything else around the object is not.
 */
export function checkShape(text: string, schema: unknown): { ok: true; value: unknown; text: string } | { ok: false; problem: string } {
  let t = String(text ?? '').trim();
  const fenced = t.match(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/);
  if (fenced) t = fenced[1].trim();
  let value: unknown;
  try { value = JSON.parse(t); } catch { return { ok: false, problem: 'the reply is not valid JSON' }; }
  const p = shapeProblem(value, schema as Schema);
  return p ? { ok: false, problem: p } : { ok: true, value, text: JSON.stringify(value) };
}
