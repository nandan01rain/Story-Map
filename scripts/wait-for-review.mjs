#!/usr/bin/env node
// Waits for a review file written by the reviewer.
// Usage: node scripts/wait-for-review.mjs R3 [maxMinutes=9] [REVIEW|REVIEW_2]
// Exit 0: file found (prints its first two lines). Exit 2: timed out. Exit 64: bad usage.
// Run it from the repo root. It makes no model calls and changes nothing.
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const [stage, maxArg, suffixArg] = process.argv.slice(2);
if (!stage) {
  console.error('usage: node scripts/wait-for-review.mjs R3 [maxMinutes] [REVIEW|REVIEW_2]');
  process.exit(64);
}
const file = `reviews/${stage}_${suffixArg || 'REVIEW'}.md`;
const maxMs = (Number(maxArg) || 9) * 60_000;
const started = Date.now();

while (Date.now() - started < maxMs) {
  if (existsSync(file)) {
    await sleep(5000); // let the write finish
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    console.log(lines[0] ?? '');
    console.log(lines[1] ?? '');
    console.log('FOUND ' + file);
    process.exit(0);
  }
  await sleep(120_000);
}
console.log('TIMEOUT waiting for ' + file);
process.exit(2);
