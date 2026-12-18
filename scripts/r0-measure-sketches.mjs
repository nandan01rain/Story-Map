// Saved under scripts/ by the R0 review (fix 8): audits/R0_AUDIT.md quotes its output. Read-only:
// it writes nothing to the database, prints no manuscript text, and never prints a key.
//   node scripts/r0-measure-sketches.mjs canon-import
// The 300 loaded scene sketches' lengths, cut exactly as canon-import/load_reference_docs.mjs cuts
// them (entryBody). Prints numbers only, never text. Also: per-book totals by the `book` field.
import fs from 'node:fs';
import path from 'node:path';
const DIR = process.argv[2];
function entryBody(file, id) {
  const text = fs.readFileSync(path.join(DIR, '05_drafted', file), 'utf8');
  const start = text.indexOf(`▸ [${id}]`);
  if (start === -1) throw new Error(`entry not found`);
  const from = text.indexOf('\n', start) + 1;
  const rest = text.slice(from);
  const stop = rest.search(/^▸ \[|^## ⟦/m);
  return (stop === -1 ? rest : rest.slice(0, stop)).replace(/\n+$/, '');
}
const list = JSON.parse(fs.readFileSync(path.join(DIR, 'scenes_approved.json'), 'utf8'));
const words = (s) => (s.match(/\S+/g) ?? []).length;
const rows = list.map((e) => { const b = entryBody(e.file.split(/[\\/]/).pop(), e.id); return { book: e.book, w: words(b), c: b.length, bytes: Buffer.byteLength(b) }; });
const w = rows.map((r) => r.w).sort((a, b) => a - b);
const c = rows.map((r) => r.c).sort((a, b) => a - b);
const q = (a, p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
const sum = (a) => a.reduce((x, y) => x + y, 0);
console.log(`scenes=${rows.length} words total=${sum(w)} min=${w[0]} median=${q(w, .5)} p90=${q(w, .9)} max=${w.at(-1)}`);
console.log(`chars total=${sum(c)} median=${q(c, .5)} p90=${q(c, .9)} max=${c.at(-1)} utf8 bytes total=${sum(rows.map((r) => r.bytes))}`);
const byBook = {};
for (const r of rows) { const k = String(r.book); byBook[k] ??= { n: 0, w: 0 }; byBook[k].n++; byBook[k].w += r.w; }
console.log('by book field:', JSON.stringify(byBook));
// Distinct source files the 300 come from, and the words in those files (overlap with "05 drafted" totals).
console.log(`source files=${new Set(list.map((e) => e.file)).size}`);
