// Builds reading-kit.js (the web) from mobile/src/lib/readingRecord.ts (the phone), by taking the types out.
// One source, so the two apps cannot say or do different things with the record (impact build R3).
//   node scripts/build-reading-kit.mjs          write it
//   node scripts/build-reading-kit.mjs --check  exit 1 if it is out of date
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const root = new URL('../', import.meta.url);
const src = fs.readFileSync(new URL('mobile/src/lib/readingRecord.ts', root), 'utf8').replace(/\r\n/g, '\n');
const names = [];
const body = stripTypeScriptTypes(src)
  .replace(/^export (const|async function|function) (\w+)/gm, (_, kind, name) => { names.push(name); return `${kind} ${name}`; })
  .replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
if (/^export /m.test(body)) throw new Error('An export this script does not know how to carry over.');
const out = `// GENERATED from mobile/src/lib/readingRecord.ts by scripts/build-reading-kit.mjs. Change that file, not this one.
(function (root) {
'use strict';
${body.trim()}
root.ReadingKit = { ${names.join(', ')} };
})(typeof window !== 'undefined' ? window : globalThis);
`;
const file = new URL('reading-kit.js', root);
if (process.argv.includes('--check')) {
  const same = fs.existsSync(file) && fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') === out;
  console.log(same ? 'reading-kit.js is up to date' : 'reading-kit.js is OUT OF DATE: run node scripts/build-reading-kit.mjs');
  process.exit(same ? 0 : 1);
}
fs.writeFileSync(file, out);
console.log(`reading-kit.js: ${out.length} characters, ${names.length} names`);
