#!/usr/bin/env node
// Measure the local verification CLI against running the same commands directly.
// For each fixture it records, separately:
//   - command to first truthful feedback: spawn until the first output byte
//   - time to verified result: spawn until the process exits with a verdict
//   - what a reader has to take in to learn the verdict (characters, and a
//     rough token estimate of characters / 4; not a model token count)
// It also checks that `next` is deterministic (same key every time).
// Usage: node scripts/measure-verification-feedback.mjs [--runs 5] [--repo]
//   --repo also measures this repository's own allowlisted checks once each way.
// Nothing here calls a model or the network.

import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { runs: { type: 'string', default: '5' }, repo: { type: 'boolean', default: false } } });
const runs = Number(values.runs);
const root = join(import.meta.dirname, '..');
const cli = join(root, 'bin', 'r8stack.ts');
const directCapMs = 10_000;

function timed(command, args, cwd, capMs = 0) {
  return new Promise(resolvePromise => {
    const started = performance.now();
    let first = null;
    let output = '';
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const onData = chunk => { if (first === null) first = performance.now() - started; output += chunk; };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    let capped = false;
    const timer = capMs > 0 ? setTimeout(() => { capped = true; try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, capMs) : null;
    child.on('close', code => {
      if (timer) clearTimeout(timer);
      resolvePromise({ first_feedback_ms: first, result_ms: performance.now() - started, exit: code, capped, output });
    });
  });
}

async function fixture(checks, files) {
  const directory = await mkdtemp(join(tmpdir(), 'r8-measure-'));
  for (const [name, body] of Object.entries(files)) await writeFile(join(directory, name), body);
  await writeFile(join(directory, '.gitignore'), '.r8stack/\n');
  await writeFile(join(directory, 'r8stack.verify.json'), JSON.stringify({ version: 1, checks }));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '-q');
  git('-c', 'user.email=m@example.invalid', '-c', 'user.name=m', 'add', '-A');
  git('-c', 'user.email=m@example.invalid', '-c', 'user.name=m', 'commit', '-qm', 'fixture');
  return directory;
}

const fixtures = {
  pass: { checks: [{ id: 'unit', command: ['node', 'pass.mjs'] }], files: { 'pass.mjs': 'console.log("ok")\n' } },
  fail: { checks: [{ id: 'unit', command: ['node', 'fail.mjs'] }], files: { 'fail.mjs': 'console.error("expected 2, got 3"); process.exit(1)\n' } },
  slow: { checks: [{ id: 'build', command: ['node', 'slow.mjs'] }], files: { 'slow.mjs': 'console.log("building"); setTimeout(() => console.log("built"), 3000)\n' } },
  'silent-slow': { checks: [{ id: 'build', command: ['node', 'quiet.mjs'] }], files: { 'quiet.mjs': 'setTimeout(() => console.log("done"), 3000)\n' } },
  timeout: { checks: [{ id: 'e2e', command: ['node', 'hang.mjs'], timeout_ms: 2000 }], files: { 'hang.mjs': 'setInterval(() => {}, 1000)\n' } }
};

function stats(values) {
  const present = values.filter(value => value !== null).sort((a, b) => a - b);
  if (present.length === 0) return null;
  const round = value => Math.round(value);
  return { median: round(present[Math.floor(present.length / 2)]), min: round(present[0]), max: round(present[present.length - 1]), n: present.length };
}

const estimateTokens = text => Math.ceil(text.length / 4);

async function measure(name, directory, checks) {
  const runner = [];
  const direct = [];
  const next = [];
  for (let index = 0; index < runs; index += 1) {
    // Alternate order so warm caches do not favor one side.
    const pair = index % 2 === 0 ? ['runner', 'direct'] : ['direct', 'runner'];
    for (const side of pair) {
      if (side === 'runner') {
        await rm(join(directory, '.r8stack'), { recursive: true, force: true });
        runner.push(await timed(process.execPath, [cli, 'verify'], directory));
        next.push(await timed(process.execPath, [cli, 'next'], directory));
      } else {
        // Direct: the same argv, one after another, as an agent would run them.
        const started = performance.now();
        let first = null;
        let output = '';
        let capped = false;
        for (const check of checks) {
          const result = await timed(check.command[0], check.command.slice(1), directory, directCapMs);
          if (first === null && result.first_feedback_ms !== null) first = performance.now() - started - result.result_ms + result.first_feedback_ms;
          output += result.output;
          capped ||= result.capped;
        }
        direct.push({ first_feedback_ms: first, result_ms: capped ? null : performance.now() - started, output, capped });
      }
    }
  }
  const keys = new Set();
  for (let index = 0; index < 5; index += 1) keys.add(JSON.parse((await timed(process.execPath, [cli, 'next', '--json'], directory)).output).key);
  const nextOutput = next.at(-1).output;
  return {
    fixture: name,
    runner: { first_feedback_ms: stats(runner.map(run => run.first_feedback_ms)), result_ms: stats(runner.map(run => run.result_ms)), exit: runner.at(-1).exit },
    direct: { first_feedback_ms: stats(direct.map(run => run.first_feedback_ms)), result_ms: stats(direct.map(run => run.result_ms)), capped_at_ms: direct.some(run => run.capped) ? directCapMs : undefined },
    next: { latency_ms: stats(next.map(run => run.result_ms)), first_line: nextOutput.split('\n')[0], distinct_keys_over_5_calls: keys.size },
    reading: {
      direct_output_chars: direct.at(-1).output.length,
      direct_output_tokens_estimate: estimateTokens(direct.at(-1).output),
      next_output_chars: nextOutput.length,
      next_output_tokens_estimate: estimateTokens(nextOutput)
    }
  };
}

const results = [];
for (const [name, spec] of Object.entries(fixtures)) {
  const directory = await fixture(spec.checks, spec.files);
  results.push(await measure(name, directory, spec.checks));
  await rm(directory, { recursive: true, force: true });
}

let repository;
if (values.repo) {
  const config = JSON.parse(await readFile(join(root, 'r8stack.verify.json'), 'utf8'));
  const outputDir = await mkdtemp(join(tmpdir(), 'r8-measure-repo-'));
  const runner = await timed(process.execPath, [cli, 'verify', '--out', outputDir], root);
  const started = performance.now();
  let first = null;
  let output = '';
  for (const check of config.checks) {
    const result = await timed(check.command[0], check.command.slice(1), root);
    if (first === null && result.first_feedback_ms !== null) first = performance.now() - started - result.result_ms + result.first_feedback_ms;
    output += result.output;
  }
  const directResult = performance.now() - started;
  const next = await timed(process.execPath, [cli, 'next', '--receipt', join(outputDir, 'receipt.json')], root);
  repository = {
    runner: { first_feedback_ms: Math.round(runner.first_feedback_ms), result_ms: Math.round(runner.result_ms), exit: runner.exit },
    direct: { first_feedback_ms: Math.round(first), result_ms: Math.round(directResult) },
    next_first_line: next.output.split('\n')[0],
    reading: { direct_output_chars: output.length, direct_output_tokens_estimate: estimateTokens(output), next_output_chars: next.output.length, next_output_tokens_estimate: estimateTokens(next.output) }
  };
  await rm(outputDir, { recursive: true, force: true });
}

const environment = { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model ?? 'unknown', cpus: cpus().length, node: process.version, runs, measured_at: new Date().toISOString() };
console.log(JSON.stringify({ environment, fixtures: results, ...(repository ? { repository } : {}) }, null, 2));
