// Measures the model test set's request sizes, quoted by audits/R2_AUDIT.md (saved under scripts/ per R0 review fix 8).
// Reads nothing outside the repo; sends nothing.
//   npx -y deno@2.9.6 run --allow-read scripts/r2-test-set-size.ts
import { TEST_SYSTEM, items } from '../supabase/functions/assistant/test-set.ts';
import { TEST_SCENES } from '../supabase/functions/assistant/test-set-data.ts';
import { CITED_SCHEMA } from '../supabase/functions/assistant/agents.ts';
const schema = JSON.stringify(CITED_SCHEMA).length;
const sizes = items().map((it) => { const s = TEST_SCENES.find((x) => x.key === it.scene)!; return TEST_SYSTEM.length + s.content.length + s.title.length + it.text.length + schema; });
const max = Math.max(...sizes), total = sizes.reduce((a, b) => a + b, 0);
console.log(`system ${TEST_SYSTEM.length} chars; schema ${schema}; per request max ${max} chars ≈ ${Math.round(max / 4)} tokens; 18 questions ≈ ${Math.round(total / 4)} input tokens (4 chars/token), plus up to 1,200 output each; then 8 turns of pushback, each the system, one scene, the flag and the talk so far`);
