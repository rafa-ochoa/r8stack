import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadPlaywright } from '../src/frontend-check.ts';
import { promotionDecision, runCommandVerifier, runShadow } from '../src/shadow-mode.ts';

const root = join(import.meta.dirname, '..');
const registryPath = join(root, 'examples/guardrails/invariants.json');
const registryText = await readFile(registryPath, 'utf8');
const registry = JSON.parse(registryText);
const candidate = registry.rules.find(rule => rule.id === 'frontend.no-positive-tabindex');
const gate = { max_false_positive_rate: 0, max_false_negative_rate: 0, min_fixtures: 6, rollback: 'Set severity to advisory.', approved_by: 'Example Owner', approved_at: '2026-12-06' };

test('a sample rule (tabindex) runs end to end in trial mode and waits for approved pass marks', async () => {
  const out = await mkdtemp(join(tmpdir(), 'r8stack-shadow-test-'));
  const run = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'shadow', '--registry', registryPath, '--rule', candidate.id, '--out', out, '--json'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const record = JSON.parse(run.stdout);
  assert.equal(record.status, 'complete');
  assert.deepEqual(record.confusion, { true_positive: 3, false_positive: 0, false_negative: 0, true_negative: 3, errors: 0 });
  assert.equal(record.false_positive_rate, 0);
  assert.equal(record.tokens.deterministic, 0);
  assert.equal(record.decision, 'needs-approved-thresholds');
  assert.deepEqual(JSON.parse(await readFile(join(out, `${candidate.id}.json`), 'utf8')).confusion, record.confusion);
  assert.equal(await readFile(registryPath, 'utf8'), registryText, 'shadow mode never edits the registry');
});

test('with pass marks the owner approved, the same result becomes eligible, never enforced', async () => {
  const record = await runShadow({ ...candidate, promotion: gate }, { cwd: root });
  assert.equal(record.decision, 'eligible-for-owner-approval');
  assert.match(record.decision_reason, /rollback: Set severity to advisory/);
  assert.equal(record.rule.status, 'shadow');
});

test('false alarms, missing examples and checker errors keep a rule in trial mode', async () => {
  const fixtures = [
    { path: 'a', label: 'violation' }, { path: 'b', label: 'violation' },
    { path: 'c', label: 'clean' }, { path: 'd', label: 'clean' }
  ];
  const flagsEverything = async () => ({ predicted: 'violation', detail: 'flagged' });
  const noisy = await runShadow({ ...candidate, promotion: { ...gate, min_fixtures: 4 } }, { cwd: root, fixtures, runVerifier: flagsEverything });
  assert.equal(noisy.false_positive_rate, 1);
  assert.equal(noisy.decision, 'keep-in-shadow');

  const few = await runShadow({ ...candidate, promotion: gate }, { cwd: root, fixtures, runVerifier: async (_rule, fixture) => ({ predicted: fixture.label, detail: '' }) });
  assert.equal(few.decision, 'insufficient-fixtures');

  const broken = await runShadow({ ...candidate, promotion: { ...gate, min_fixtures: 4 } }, { cwd: root, fixtures, runVerifier: async () => ({ predicted: 'error', detail: 'crashed' }) });
  assert.equal(broken.confusion.errors, 4);
  assert.equal(broken.decision, 'keep-in-shadow');

  const manual = await runShadow(registry.rules.find(rule => rule.verifier.kind === 'manual-review'), { cwd: root });
  assert.equal(manual.status, 'skipped');
  assert.equal(manual.decision, 'verifier-unavailable');
});

test('recorded AI review findings are compared file by file, with their token cost', async () => {
  const aiReview = [
    { path: candidate.fixtures.negative[0], flagged: true, tokens: 1200 },
    { path: candidate.fixtures.negative[1], flagged: false, tokens: 1100 },
    { path: candidate.fixtures.positive[1], flagged: true, tokens: 900 }
  ];
  const record = await runShadow(candidate, { cwd: root, aiReview });
  assert.deepEqual(record.ai_review, { compared: 3, agree: 1, check_only: [candidate.fixtures.negative[1]], ai_only: [candidate.fixtures.positive[1]] });
  assert.equal(record.tokens.ai_review, 3200);
  const untracked = await runShadow(candidate, { cwd: root, aiReview: [{ path: candidate.fixtures.negative[0], flagged: true }] });
  assert.equal(untracked.tokens.ai_review, null);
});

test('command checkers read exit codes and never use a shell', () => {
  const fixture = candidate.fixtures.negative[2];
  assert.equal(runCommandVerifier(candidate.verifier.command, fixture, root, 10_000).predicted, 'violation');
  assert.equal(runCommandVerifier(['node', '-e', 'process.exit(0)', '{file}'], fixture, root, 10_000).predicted, 'clean');
  assert.equal(runCommandVerifier(['node', '-e', 'process.exit(7)'], fixture, root, 10_000).predicted, 'error');
  assert.equal(runCommandVerifier(['echo $HOME && exit 1'], fixture, root, 10_000).predicted, 'error');
});

test('a promotion decision needs a completed run', () => {
  assert.equal(promotionDecision({ ...candidate, promotion: gate }, { status: 'skipped', confusion: { errors: 0 }, fixtures: [] }).decision, 'verifier-unavailable');
});

test('a frontend rule runs through the browser checks in trial mode', { skip: loadPlaywright() === null ? 'Playwright is not installed' : false }, async () => {
  const rule = registry.rules.find(item => item.id === 'frontend.visible-focus-indicator');
  const record = await runShadow(rule, { cwd: root });
  assert.equal(record.status, 'complete');
  assert.deepEqual(record.confusion, { true_positive: 1, false_positive: 0, false_negative: 0, true_negative: 1, errors: 0 });
});
