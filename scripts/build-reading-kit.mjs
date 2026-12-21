// Builds the web's kits from the phone's files, by taking the types out: reading-kit.js from lib/readingRecord.ts (R3)
// arc-kit.js from lib/arcRecord.ts (R5), impact-kit.js from lib/impactRecord.ts (R6) and branch-kit.js from lib/branchRecord.ts (R7). One source, so the two apps cannot say or do different things.
//   node scripts/build-reading-kit.mjs          write them
//   node scripts/build-reading-kit.mjs --check  exit 1 if either is out of date
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const root = new URL('../', import.meta.url);
const KITS = [['readingRecord', 'reading-kit.js', 'ReadingKit'], ['arcRecord', 'arc-kit.js', 'ArcKit'], ['impactRecord', 'impact-kit.js', 'ImpactKit'], ['branchRecord', 'branch-kit.js', 'BranchKit']];
const GLOBAL = Object.fromEntries(KITS.map(([lib, , global]) => [lib, global]));
let stale = false;
for (const [lib, file, global] of KITS) {
  const src = fs.readFileSync(new URL(`mobile/src/lib/${lib}.ts`, root), 'utf8').replace(/\r\n/g, '\n');
  const names = [];
  const body = stripTypeScriptTypes(src)
    // What one kit takes from another is read off the window, where that one's <script> has already put it.
    .replace(/^import \{([^}]*)\} from '\.\/(\w+)';$/gm, (_, list, from) => `const { ${list.split(',').map((x) => x.trim()).filter(Boolean).join(', ')} } = root.${GLOBAL[from]};`)
    .replace(/^export (const|async function|function) (\w+)/gm, (_, kind, name) => { names.push(name); return `${kind} ${name}`; })
    .replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
  if (/^(export|import) |= root\.undefined/m.test(body)) throw new Error(`${lib}.ts has an import or export this script does not know how to carry over.`);
  const out = `// GENERATED from mobile/src/lib/${lib}.ts by scripts/build-reading-kit.mjs. Change that file, not this one.
(function (root) {
'use strict';
${body.trim()}
root.${global} = { ${names.join(', ')} };
})(typeof window !== 'undefined' ? window : globalThis);
`;
  const at = new URL(file, root);
  if (process.argv.includes('--check')) {
    const same = fs.existsSync(at) && fs.readFileSync(at, 'utf8').replace(/\r\n/g, '\n') === out;
    console.log(same ? `${file} is up to date` : `${file} is OUT OF DATE: run node scripts/build-reading-kit.mjs`);
    stale ||= !same;
  } else {
    fs.writeFileSync(at, out);
    console.log(`${file}: ${out.length} characters, ${names.length} names`);
  }
}
process.exit(stale ? 1 : 0);
