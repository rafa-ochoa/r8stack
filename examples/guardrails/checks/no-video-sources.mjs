#!/usr/bin/env node
// Repository rule from the owner: documentation does not cite video platforms
// as sources. Exit 0 clean, 1 violation, 3 usage error. Accepts several files.
import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
if (files.length === 0) { console.error('usage: no-video-sources.mjs <file>...'); process.exit(3); }
const pattern = /\b(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:watch|embed|shorts|live|@|c\/|channel\/|playlist)|youtu\.be\/)\S*/gi;
const hits = [];
for (const file of files) {
  readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
    for (const match of line.matchAll(pattern)) hits.push(`${file}:${index + 1}: video source ${match[0]}`);
  });
}
if (hits.length > 0) { console.log(hits.join('\n')); process.exit(1); }
console.log(`${files.length} file(s): no video sources`);
