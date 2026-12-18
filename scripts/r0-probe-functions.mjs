// Saved under scripts/ by the R0 review (fix 8): audits/R0_AUDIT.md quotes its output. Read-only:
// it writes nothing to the database, prints no manuscript text, and never prints a key.
//   node scripts/r0-probe-functions.mjs supabase-config.js
// Function existence by argument binding: every call passes 'not-a-uuid' for a uuid argument, so a
// function that exists fails with 22P02 while its arguments are being cast, before its body runs;
// a missing one answers PGRST202. Nothing is read or written. Never prints the key.
import { readFileSync } from 'node:fs';
const cfg = readFileSync(process.argv[2], 'utf8');
const url = cfg.match(/SUPABASE_URL\s*=\s*'([^']+)'/)[1];
const key = cfg.match(/SUPABASE_ANON_KEY\s*=\s*'([^']+)'/)[1];
const H = { apikey: key, Authorization: `Bearer ${key}` };
const calls = {
  search_everything: 'p_project_id=not-a-uuid&p_query=x&p_include_history=false',
  search_everything_old: 'p_project_id=not-a-uuid&p_query=x',
  match_content_chunks: 'p_project_id=not-a-uuid&p_query_embedding=[0]&p_match_count=1&p_include_history=false',
  sweep_ruling: 'p_ruling_id=not-a-uuid',
  character_footprint: 'p_character_id=not-a-uuid',
  add_provenance: 'p_project=not-a-uuid&p_type=x&p_target=not-a-uuid',
};
for (const [name, q] of Object.entries(calls)) {
  const fn = name.replace(/_old$/, '');
  const res = await fetch(`${url}/rest/v1/rpc/${fn}?${q}`, { headers: H });
  const body = await res.json().catch(() => ({}));
  const verdict = body.code === '22P02' ? 'EXISTS (failed at argument cast, body not run)' : body.code === 'PGRST202' ? 'MISSING with these arguments' : `other: ${body.code} ${String(body.message).slice(0, 100)}`;
  console.log(`${name}: ${res.status} ${verdict}`);
}
