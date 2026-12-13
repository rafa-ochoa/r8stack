#!/usr/bin/env node
// Runs every case of a defect corpus through its regression-proof oracle, in the
// seeded random order from benchmarkSchedule, and writes the raw observations and
// a per-arm summary with denominators and Wilson intervals.
//
// This scores oracles only: it checks that each case's independent test catches
// the seeded defect and accepts the valid changes. It calls no model and spends
// nothing; agent arms run through the PER-264 adapters with explicit authorization.
//
//   node scripts/run-corpus.mjs --corpus <manifest.json> [--root <dir>] [--runs 3] [--seed 1] [--out .r8stack/corpus]
//
// Each case runs at its manifest working_revision with its manifest defect (a
// revision missing from the repository is inconclusive, never skipped).
// Each case runs in <root>/<case id> when that directory exists, otherwise in
// <root> (default: the current directory). Its proof_config is read relative to
// that directory, then relative to the manifest.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { benchmarkSchedule, summarizeObservations, validateCorpus } from '../src/corpus.ts';
import { proveRegression, writeProofRecord } from '../src/regression-proof.ts';

const { values } = parseArgs({
  options: {
    corpus: { type: 'string' },
    root: { type: 'string' },
    runs: { type: 'string' },
    seed: { type: 'string' },
    out: { type: 'string' },
    arm: { type: 'string' }
  }
});
if (values.corpus === undefined) {
  console.error('usage: node scripts/run-corpus.mjs --corpus <manifest.json> [--root <dir>] [--runs 3] [--seed 1] [--out .r8stack/corpus]');
  process.exit(3);
}

const manifestPath = resolve(values.corpus);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const violations = validateCorpus(manifest);
if (violations.length > 0) {
  console.error(`invalid corpus:\n- ${violations.join('\n- ')}`);
  process.exit(3);
}
const root = resolve(values.root ?? '.');
// Whole numbers only: Number('abc') is NaN, which would schedule no run at all
// and report an empty, successful benchmark.
const wholeNumber = (flag, text, minimum) => {
  if (!/^-?\d+$/.test(text) || Number(text) < minimum) {
    console.error(`${flag} must be a whole number${minimum > Number.MIN_SAFE_INTEGER ? ` of at least ${minimum}` : ''}, not ${JSON.stringify(text)}`);
    process.exit(3);
  }
  return Number(text);
};
const runs = wholeNumber('--runs', values.runs ?? '3', 3);
const seed = wholeNumber('--seed', values.seed ?? '1', Number.MIN_SAFE_INTEGER);
const arm = values.arm ?? 'oracle';
const out = resolve(values.out ?? '.r8stack/corpus');

const treeFor = id => (existsSync(join(root, id)) ? join(root, id) : root);
const configFor = (tree, path) => [resolve(tree, path), resolve(dirname(manifestPath), path)].find(candidate => existsSync(candidate));

const schedule = benchmarkSchedule([arm], manifest.cases.map(item => item.id), runs, seed);
const observations = [];
for (const slot of schedule) {
  const item = manifest.cases.find(entry => entry.id === slot.case);
  const tree = treeFor(item.id);
  const configPath = configFor(tree, item.proof_config);
  const runOut = join(out, item.id, `run-${slot.run}`);
  const started = Date.now();
  let classification = 'inconclusive';
  let reason = `proof config not found: ${item.proof_config}`;
  const revisionKnown = spawnSync('git', ['cat-file', '-e', `${item.working_revision}^{commit}`], { cwd: tree }).status === 0;
  if (configPath !== undefined && !revisionKnown) reason = `working revision ${item.working_revision.slice(0, 12)} is not in ${tree}`;
  else if (configPath !== undefined) {
    // The manifest is the source of truth: the proof runs at the case's own
    // working revision with the case's own defect, whatever the config says.
    const config = { ...JSON.parse(await readFile(configPath, 'utf8')), working_revision: item.working_revision, defect: item.defect };
    const record = await proveRegression(tree, config, runOut);
    await writeProofRecord(record, runOut);
    ({ classification, reason } = record);
  }
  const observation = { ...slot, classification, reason, seconds: Math.round((Date.now() - started) / 1000) };
  observations.push(observation);
  console.error(`${slot.case} run ${slot.run}: ${classification}`);
}

await mkdir(out, { recursive: true });
const summary = summarizeObservations(manifest, observations);
await writeFile(join(out, 'observations.json'), `${JSON.stringify({ corpus: manifestPath, seed, runs, schedule, observations }, null, 2)}\n`);
await writeFile(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
