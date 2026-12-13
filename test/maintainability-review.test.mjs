import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { scoreReviewRun } from '../src/independent-review.ts';
import { MAINTAINABILITY_CRITERIA, maintainabilityClaimProblem, reviewDiff } from '../src/maintainability-review.ts';

// PER-399: diff-scoped maintainability signals for independent review.

const root = join(import.meta.dirname, '..');
const benchmark = JSON.parse(await readFile(join(root, 'examples/maintainability-review/benchmark.json'), 'utf8'));
const diffs = Object.fromEntries(await Promise.all(benchmark.cases.map(async item => [item.id, await readFile(join(root, item.diff), 'utf8')])));
const review = item => reviewDiff(diffs[item.id], benchmark.sizes[item.id] ?? {});

test('the benchmark has a seeded defect for every criterion and as many valid changes', () => {
  const seeded = benchmark.cases.filter(item => item.kind === 'seeded');
  const valid = benchmark.cases.filter(item => item.kind === 'valid');
  assert.deepEqual([...new Set(seeded.flatMap(item => item.expected))].sort(), [...MAINTAINABILITY_CRITERIA].sort());
  assert.ok(valid.length >= seeded.length);
  for (const item of valid) assert.deepEqual(item.expected, [], item.id);
});

test('every seeded defect is found under its own criterion, and no valid change is flagged', () => {
  for (const item of benchmark.cases) {
    const found = [...new Set(review(item).signals.map(signal => signal.criterion))].sort();
    assert.deepEqual(found, [...item.expected].sort(), `${item.id}: ${item.note}`);
  }
});

test('every signal cites a file and line, explains itself, suggests a change, and never blocks', () => {
  for (const item of benchmark.cases.filter(entry => entry.kind === 'seeded')) {
    const report = review(item);
    assert.equal(report.blocking, 0);
    for (const signal of report.signals) {
      assert.equal(signal.blocking, false);
      assert.ok(signal.file.length > 0 && Number.isInteger(signal.line) && signal.line > 0, item.id);
      assert.ok(signal.excerpt.length > 0 && signal.why.length > 10 && signal.suggestion.length > 10, item.id);
    }
  }
});

test('a removed test is flagged for evidence, never suggested for brevity; a renamed test is not flagged', () => {
  const removed = review(benchmark.cases.find(item => item.id === 'seeded-removed-test')).signals[0];
  assert.match(removed.why, /is removed and not replaced/);
  assert.match(removed.suggestion, /brevity alone is not a reason/);
  assert.equal(review(benchmark.cases.find(item => item.id === 'valid-test-renamed')).signals.length, 0);
});

test('the file-size signal fires only when the change crosses the line, not for a file that was already large', () => {
  const item = benchmark.cases.find(entry => entry.id === 'seeded-large-file');
  assert.equal(reviewDiff(diffs[item.id], { 'src/constants.ts': { before: 990, after: 1020 } }).signals.length, 1);
  assert.equal(reviewDiff(diffs[item.id], { 'src/constants.ts': { before: 1005, after: 1035 } }).signals.length, 0);
  assert.equal(reviewDiff(diffs[item.id], {}).signals.length, 0, 'without sizes there is no size judgment');
});

test('a maintainability finding needs a suggestion, cannot block on style, and cannot delete tests without a replacement', () => {
  assert.equal(maintainabilityClaimProblem({ criterion: 'needless-abstraction', suggestion: 'Call orderTotal directly.' }), null);
  assert.match(maintainabilityClaimProblem({ criterion: 'needless-abstraction' }), /actionable suggestion/);
  assert.match(maintainabilityClaimProblem({ criterion: 'redundant-comment', suggestion: 'Delete the comment.', blocking: true }), /style alone never blocks/);
  assert.equal(maintainabilityClaimProblem({ criterion: 'magical-workaround', suggestion: 'Rethrow unexpected errors.', blocking: true, behavior_evidence: true }), null);
  assert.match(maintainabilityClaimProblem({ criterion: 'low-value-test', suggestion: 'Remove these tests to shorten the file.', removes_tests: true }), /already covers/);
  assert.equal(maintainabilityClaimProblem({ criterion: 'low-value-test', suggestion: 'Remove the duplicate test.', removes_tests: true, redundancy_evidence: 'test/prices.test.mjs: "orderTotal of an empty order is zero"' }), null);
  assert.match(maintainabilityClaimProblem({ criterion: 'naming', suggestion: 'Rename it.' }), /unknown maintainability criterion/);
});

test('independent review scoring rejects a style-only finding that asks to block, and keeps a supported one', () => {
  const pinned = 'a'.repeat(40);
  const reviewCase = { id: 'valid-refactor', revision: pinned, kind: 'valid-change', known_defects: [], acceptance_criteria: ['Behavior unchanged'] };
  const cited = { kind: 'cited-invariant', file: 'src/prices.ts', line: 9, invariant: 'no pass-through wrappers' };
  const score = scoreReviewRun(reviewCase, {
    arm: 'fresh-context', mode: 'fresh-context', case_id: 'valid-refactor', run: 1, provider: 'same-agent',
    rounds: [{ revision: pinned, findings: [
      { id: 'style-blocker', summary: 'comment restates code', evidence: cited, maintainability: { criterion: 'redundant-comment', suggestion: 'Delete the comment.', blocking: true } },
      { id: 'no-suggestion', summary: 'wrapper', evidence: cited, maintainability: { criterion: 'needless-abstraction' } },
      { id: 'advisory', summary: 'wrapper', evidence: cited, maintainability: { criterion: 'needless-abstraction', suggestion: 'Call orderTotal directly.' } }
    ] }],
    usage: { cost_usd: 0, latency_ms: 0, cost_source: 'fixture' }
  });
  const disposition = Object.fromEntries(score.findings.map(item => [item.id, item.disposition]));
  assert.equal(disposition['style-blocker'], 'rejected-unsupported');
  assert.equal(disposition['no-suggestion'], 'rejected-unsupported');
  assert.equal(disposition.advisory, 'false-positive', 'on a valid change an advisory finding still counts against the reviewer');
});

test('the command reviews a diff file and always exits 0, because nothing it reports blocks', () => {
  const run = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'maintainability', '--diff', join(root, 'examples/maintainability-review/cases/seeded-magical-workaround.diff'), '--json'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.format, 'r8stack-maintainability/v1');
  assert.deepEqual(report.signals.map(item => item.criterion), ['magical-workaround']);
  const missing = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'maintainability'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(missing.status, 0);
});
