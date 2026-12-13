#!/usr/bin/env node
// Deterministic check for one accessibility review finding: a positive
// tabindex overrides the document's focus order. Exit 0 clean, 1 violation,
// 3 usage error. Comments are ignored so a note about the rule is not flagged.
// A value computed at runtime (tabIndex={order}) cannot be judged statically
// and is not reported.
import { readFileSync } from 'node:fs';

const [file] = process.argv.slice(2);
if (file === undefined) { console.error('usage: no-positive-tabindex.mjs <file>'); process.exit(3); }

const source = readFileSync(file, 'utf8');
const withoutComments = source
  .replace(/<!--[\s\S]*?-->/g, match => match.replace(/[^\n]/g, ' '))
  .replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:\w])\/\/[^\n]*/g, (match, before) => before + ' '.repeat(match.length - before.length));

const pattern = /\btabindex\s*=\s*(?:\{\s*["']?|["'])\+?([1-9]\d*)/gi;
const hits = [];
for (const match of withoutComments.matchAll(pattern)) {
  const line = withoutComments.slice(0, match.index).split('\n').length;
  hits.push(`${file}:${line}: positive tabindex ${match[1]} overrides the focus order`);
}
if (hits.length > 0) { console.log(hits.join('\n')); process.exit(1); }
console.log(`${file}: no positive tabindex`);
