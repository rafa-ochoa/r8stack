import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { assessRegistry } from '../src/invariants.ts';
import { runShadow } from '../src/shadow-mode.ts';

// PER-397: Oxlint rules measured as advisory candidates. Oxlint is not a
// dependency of r8stack, so the live runs only happen where it is installed
// (R8STACK_OXLINT, node_modules/.bin/oxlint, or oxlint on PATH).

const root = join(import.meta.dirname, '..');
const checker = join(root, 'examples/guardrails/checks/oxlint-rule.mjs');
const registry = JSON.parse(await readFile(join(root, 'examples/guardrails/invariants.json'), 'utf8'));
const candidates = registry.rules.filter(rule => rule.id.startsWith('code.'));
const syntactic = candidates.filter(rule => rule.id !== 'code.no-unnecessary-type-assertion');

function oxlintAvailable() {
  const binary = process.env.R8STACK_OXLINT ?? (existsSync(join(root, 'node_modules/.bin/oxlint')) ? join(root, 'node_modules/.bin/oxlint') : 'oxlint');
  return spawnSync(binary, ['--version'], { encoding: 'utf8' }).status === 0;
}

test('the Oxlint candidates are advisory trial rules with three violating and three clean examples each', () => {
  assert.deepEqual(candidates.map(rule => rule.id).sort(), ['code.no-blanket-lint-disable', 'code.no-explicit-any', 'code.no-unnecessary-type-assertion', 'code.no-unused-declarations', 'code.ts-suppression-needs-reason']);
  for (const rule of candidates) {
    assert.equal(rule.status, 'shadow', rule.id);
    assert.equal(rule.severity, 'advisory', rule.id);
    assert.equal(rule.promotion, undefined, `${rule.id} has no approved thresholds, so it cannot block`);
    assert.deepEqual(rule.verifier.command.slice(0, 2), ['node', 'examples/guardrails/checks/oxlint-rule.mjs'], rule.id);
    assert.ok(rule.fixtures.negative.length >= 3 && rule.fixtures.positive.length >= 3, rule.id);
    for (const path of [...rule.fixtures.negative, ...rule.fixtures.positive]) assert.ok(existsSync(join(root, path)), path);
  }
  assert.deepEqual(assessRegistry(registry).violations, []);
});

test('without Oxlint installed the checker reports an error, and the rule stays in trial mode', async () => {
  const run = spawnSync(process.execPath, [checker, 'typescript/no-explicit-any', 'examples/guardrails/fixtures/oxlint/no-explicit-any/violation-cast.ts'], { cwd: root, encoding: 'utf8', env: { ...process.env, R8STACK_OXLINT: join(root, 'no-such-oxlint') } });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /oxlint is not available/);

  const saved = process.env.R8STACK_OXLINT;
  process.env.R8STACK_OXLINT = join(root, 'no-such-oxlint');
  try {
    const record = await runShadow(candidates[0], { cwd: root });
    assert.equal(record.confusion.errors, record.fixtures.length);
    assert.equal(record.decision, 'keep-in-shadow');
  } finally {
    if (saved === undefined) delete process.env.R8STACK_OXLINT; else process.env.R8STACK_OXLINT = saved;
  }
});

test('the checker needs a rule and a file', () => {
  const run = spawnSync(process.execPath, [checker], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 3);
});

test('with Oxlint installed, each syntactic candidate finds every seeded defect and flags no clean example', { skip: oxlintAvailable() ? false : 'Oxlint is not installed here (it is not an r8stack dependency)' }, async () => {
  for (const rule of syntactic) {
    const record = await runShadow(rule, { cwd: root });
    assert.equal(record.status, 'complete', rule.id);
    assert.equal(record.confusion.errors, 0, `${rule.id}: ${record.fixtures.map(item => item.detail).join(' | ')}`);
    assert.equal(record.false_negative_rate, 0, rule.id);
    assert.equal(record.false_positive_rate, 0, rule.id);
    assert.equal(record.tokens.deterministic, 0);
    assert.equal(record.decision, 'needs-approved-thresholds', rule.id);
  }
});

test('with Oxlint installed, the first version of the unused-code rule flags the omit-by-rest pattern, which version 2 allows', { skip: oxlintAvailable() ? false : 'Oxlint is not installed here (it is not an r8stack dependency)' }, async () => {
  const current = candidates.find(rule => rule.id === 'code.no-unused-declarations');
  const first = { ...current, version: 1, verifier: { ...current.verifier, command: current.verifier.command.slice(0, -1) } };
  const before = await runShadow(first, { cwd: root });
  assert.deepEqual(before.fixtures.filter(item => item.label === 'clean' && item.predicted === 'violation').map(item => item.path), ['examples/guardrails/fixtures/oxlint/no-unused-vars/clean-rest-sibling-omits-field.ts']);
  const after = await runShadow(current, { cwd: root });
  assert.equal(after.confusion.false_positive, 0);
});
