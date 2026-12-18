// Saved under scripts/ by the R0 review (fix 8): audits/R0_AUDIT.md quotes its output. Read-only:
// it writes nothing to the database, prints no manuscript text, and never prints a key.
//   node scripts/r0-measure-files.mjs canon-import
// Numbers only from the private folder: structure keys and word/char counts. Prints no text.
import { readFileSync } from 'node:fs';
const dir = process.argv[2];
const words = (s) => (String(s ?? '').match(/\S+/g) ?? []).length;
for (const name of ['scenes_approved.json', 'scene_candidates.json', 'MANIFEST.json']) {
  const j = JSON.parse(readFileSync(`${dir}/${name}`, 'utf8'));
  const list = Array.isArray(j) ? j : Object.values(j).find(Array.isArray) ?? [];
  const keys = list[0] && typeof list[0] === 'object' ? Object.keys(list[0]) : [];
  console.log(`${name}: top=${Array.isArray(j) ? 'array' : 'object{' + Object.keys(j).join(',') + '}'} items=${list.length} itemKeys=[${keys.join(',')}]`);
  if (!keys.length) continue;
  // Word counts per string field, summed, plus per-item distribution of the largest field.
  const totals = {};
  for (const it of list) for (const k of keys) if (typeof it[k] === 'string') totals[k] = (totals[k] ?? 0) + words(it[k]);
  console.log('  words per field:', JSON.stringify(totals));
  const big = Object.entries(totals).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (big) {
    const per = list.map((it) => words(it[big])).sort((a, b) => a - b);
    const chars = list.map((it) => String(it[big] ?? '').length).sort((a, b) => a - b);
    const q = (a, p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
    console.log(`  field "${big}": words min=${per[0]} median=${q(per, 0.5)} p90=${q(per, 0.9)} max=${per.at(-1)} total=${per.reduce((a, b) => a + b, 0)}; chars total=${chars.reduce((a, b) => a + b, 0)} max=${chars.at(-1)}`);
  }
}
