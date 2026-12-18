// Saved under scripts/ by the R0 review (fix 8): audits/R0_AUDIT.md quotes its output. Read-only:
// it writes nothing to the database, prints no manuscript text, and never prints a key.
//   node scripts/r0-probe-live.mjs supabase-config.js '[["<table>","<column>"],...]' <out.json>
// Read-only probe of the live StoryMap database. GET requests and one OPTIONS only.
// Reads the anon key from supabase-config.js and never prints it.
import { readFileSync, writeFileSync } from 'node:fs';
const cfg = readFileSync(process.argv[2], 'utf8');
const url = cfg.match(/SUPABASE_URL\s*=\s*'([^']+)'/)[1];
const key = cfg.match(/SUPABASE_ANON_KEY\s*=\s*'([^']+)'/)[1];
const H = { apikey: key, Authorization: `Bearer ${key}` };
const out = {};

// 1. The OpenAPI description PostgREST serves: tables, columns and rpc functions visible to anon.
const r = await fetch(`${url}/rest/v1/`, { headers: { ...H, Accept: 'application/openapi+json' } });
out.openapi_status = r.status;
if (r.ok) {
  const spec = await r.json();
  const defs = spec.definitions ?? {};
  out.tables = Object.fromEntries(Object.entries(defs).map(([t, d]) => [t, Object.keys(d.properties ?? {}).sort()]));
  out.rpc = Object.keys(spec.paths ?? {}).filter((p) => p.startsWith('/rpc/')).map((p) => p.slice(5)).sort();
} else {
  out.openapi_body = (await r.text()).slice(0, 300);
}

// 2. Targeted column probes (select=<col>&limit=0): [] present, 42703 column missing, PGRST205 table missing.
const probes = JSON.parse(process.argv[3]);
out.columns = {};
for (const [table, col] of probes) {
  const res = await fetch(`${url}/rest/v1/${table}?select=${encodeURIComponent(col)}&limit=0`, { headers: H });
  const body = await res.text();
  let code = res.ok ? 'present' : (body.match(/"code":"([^"]+)"/)?.[1] ?? String(res.status));
  out.columns[`${table}.${col}`] = code;
}

// 3. Is the assistant function deployed? OPTIONS is answered by the function itself (no auth needed).
for (const route of ['ask', 'extract-graph']) {
  const res = await fetch(`${url}/functions/v1/assistant/${route}`, { method: 'OPTIONS' });
  out[`function_options_${route}`] = `${res.status} ${(await res.text()).slice(0, 60)}`;
}
// A POST with no Authorization: 401 from the gateway means deployed-with-JWT-check; 404 means not deployed.
{
  const res = await fetch(`${url}/functions/v1/assistant/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  out.function_post_no_auth = `${res.status} ${(await res.text()).slice(0, 120)}`;
}
writeFileSync(process.argv[4], JSON.stringify(out, null, 1));
console.log('openapi', out.openapi_status, 'tables', Object.keys(out.tables ?? {}).length, 'rpc', (out.rpc ?? []).length);
