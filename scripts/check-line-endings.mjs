#!/usr/bin/env node
// Line endings versus real edits (impact build R0/R1). Read only: changes nothing, not even the index.
//
// For every tracked file it compares the committed blob with
//   raw        `git hash-object --no-filters` -- the bytes on disk, as a tool without this
//              machine's core.autocrlf would see them;
//   normalised `git hash-object` -- after Git's own line-ending conversion.
// A file whose raw hash differs but whose normalised hash matches differs only by line endings.
// Run from the repo root: node scripts/check-line-endings.mjs [--list]
import { execFileSync } from 'node:child_process';

const git = (args, input) => execFileSync('git', args, { input, encoding: 'utf8', maxBuffer: 64 << 20 });
const entries = git(['ls-files', '-s', '-z']).split('\0').filter(Boolean).map((line) => {
  const [meta, path] = line.split('\t');
  return { blob: meta.split(' ')[1], path };
}).filter((e) => !/^160000 /.test(e.path));

const paths = entries.map((e) => e.path).join('\n') + '\n';
const raw = git(['hash-object', '--no-filters', '--stdin-paths'], paths).trim().split('\n');
const normalised = git(['hash-object', '--stdin-paths'], paths).trim().split('\n');

const eolOnly = [], content = [];
entries.forEach((e, i) => {
  if (raw[i] === e.blob) return;
  (normalised[i] === e.blob ? eolOnly : content).push(e.path);
});
console.log(`tracked files: ${entries.length}`);
console.log(`raw bytes differ from committed blob: ${eolOnly.length + content.length}`);
console.log(`  of which line endings only: ${eolOnly.length}`);
console.log(`  of which real content: ${content.length}`);
if (process.argv.includes('--list')) for (const p of content) console.log(`content: ${p}`);
process.exit(content.length ? 1 : 0);
