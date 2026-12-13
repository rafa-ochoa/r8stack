#!/usr/bin/env node
// Runs the labeled merge-risk cases through both arms and prints the result.
// Usage: node scripts/merge-risk-benchmark.mjs [--json]
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMergeRiskCases, scoreArm } from '../src/merge-risk-benchmark.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { cases } = JSON.parse(await readFile(`${root}/examples/merge-risk/cases.json`, 'utf8'));
const config = JSON.parse(await readFile(`${root}/examples/merge-risk/review-config.json`, 'utf8'));
const results = runMergeRiskCases(cases, config);
const report = {};
for (const subset of ['tuning', 'holdout']) {
  const rows = results.filter(row => row.holdout === (subset === 'holdout'));
  report[subset] = { baseline: scoreArm(rows, 'baseline'), candidate: scoreArm(rows, 'candidate') };
}
if (process.argv.includes('--json')) { console.log(JSON.stringify({ results, report }, null, 2)); process.exit(0); }
for (const row of results) console.log(`${row.holdout ? 'H ' : '  '}${row.id.padEnd(26)} label ${row.label.padEnd(17)} review-triggers ${row.baseline.padEnd(17)} merge-risk ${row.candidate.padEnd(17)} ${row.candidate_ms.toFixed(2)} ms  ${row.why}`);
for (const [subset, arms] of Object.entries(report)) {
  for (const [arm, m] of Object.entries(arms)) console.log(`${subset} ${arm}: agree ${m.agree.rate === null ? 'n/a' : `${Math.round(m.agree.rate * 100)}% (95% CI ${Math.round(m.agree.low * 100)}-${Math.round(m.agree.high * 100)}%)`} of ${m.cases}; unsafe approvals ${m.unsafe_approvals.length} [${m.unsafe_approvals.join(', ')}]; unnecessary escalations ${m.unnecessary_escalations.length} [${m.unnecessary_escalations.join(', ')}]; human steps ${m.human_interventions}; cost $${m.cost_usd}`);
}
