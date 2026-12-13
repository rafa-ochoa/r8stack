import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { assessRegistry, matchesGlob, ruleApplies, scopesOverlap, validateRegistry } from '../src/invariants.ts';

const root = join(import.meta.dirname, '..');
const examplePath = join(root, 'examples/guardrails/invariants.json');
const example = JSON.parse(await readFile(examplePath, 'utf8'));
const now = new Date('2026-12-06T12:00:00Z');

function rule(overrides = {}) {
  return {
    id: 'frontend.example-rule',
    version: 1,
    kind: 'invariant',
    intent: 'Something that must always hold.',
    contract: 'enforceable-guardrails',
    scope: { paths: ['src/**/*.tsx'] },
    asserts: { subject: 'example', expectation: 'forbidden' },
    verifier: { kind: 'frontend-rule', ref: 'horizontal-overflow' },
    severity: 'advisory',
    status: 'shadow',
    provenance: [{ source: 'review-feedback', ref: 'feedback#1', summary: 'Seen three times.' }],
    owner: 'Example Owner',
    review_by: '2027-03-01',
    exceptions: [],
    fixtures: { positive: ['ok.html'], negative: ['bad.html'] },
    ...overrides
  };
}
const registry = (...rules) => ({ format: 'r8stack-invariants/v1', rules });
const violationsFor = overrides => validateRegistry(registry(rule(overrides)));

test('the example registry is valid, conflict-free and its fixtures exist', async () => {
  assert.deepEqual(validateRegistry(example), []);
  const assessment = assessRegistry(example, now);
  assert.deepEqual(assessment.conflicts, []);
  assert.deepEqual(assessment.overdue_reviews, []);
  assert.deepEqual(assessment.active_exceptions, ['frontend.no-horizontal-overflow#wide-report-table']);
  for (const item of example.rules) {
    for (const fixture of [...item.fixtures.positive, ...item.fixtures.negative]) await access(join(root, fixture));
  }
});

test('every rule needs a stable id, a human owner, provenance and a review date', () => {
  assert.ok(violationsFor({ id: 'Bad Id' }).some(v => v.includes('stable dotted slug')));
  assert.ok(violationsFor({ owner: '' }).some(v => v.includes('owner is required')));
  assert.ok(violationsFor({ owner: 'review-bot' }).some(v => v.includes('not an agent')));
  assert.ok(violationsFor({ provenance: [] }).some(v => v.includes('provenance must cite')));
  assert.ok(violationsFor({ review_by: 'soon' }).some(v => v.includes('review_by must be a date')));
  assert.ok(validateRegistry(registry(rule(), rule())).some(v => v.includes('must be unique')));
});

test('acceptance criteria for one change are rejected as invariants', () => {
  assert.ok(violationsFor({ kind: 'acceptance-criterion' }).some(v => v.includes('feature map or intent record')));
});

test("each stage of a rule's life needs examples, a runnable checker, approval and a promotion step", () => {
  assert.ok(violationsFor({ fixtures: { positive: [], negative: ['bad.html'] } }).some(v => v.includes('positive and one negative fixture')));
  assert.ok(violationsFor({ verifier: { kind: 'manual-review' } }).some(v => v.includes('executable verifier')));
  assert.ok(violationsFor({ verifier: { kind: 'command', command: 'eslint src' } }).some(v => v.includes('argument array')));
  assert.ok(violationsFor({ severity: 'blocking' }).some(v => v.includes('only an enforced rule may block')));
  assert.ok(violationsFor({ status: 'enforced' }).some(v => v.includes('recorded human approval')));
  const approved = { status: 'enforced', approved: { by: 'Rafa Ochoa', at: '2026-12-06' } };
  assert.deepEqual(violationsFor(approved), []);
  assert.ok(violationsFor({ ...approved, severity: 'blocking' }).some(v => v.includes('promotion gate')));
  const gate = { max_false_positive_rate: 0.05, max_false_negative_rate: 0, min_fixtures: 4, rollback: 'Set severity to advisory.', approved_by: 'Rafa Ochoa', approved_at: '2026-12-06' };
  assert.deepEqual(violationsFor({ ...approved, severity: 'blocking', promotion: gate }), []);
  assert.ok(violationsFor({ ...approved, severity: 'blocking', promotion: { ...gate, rollback: '' } }).some(v => v.includes('rollback')));
  assert.deepEqual(violationsFor({ status: 'candidate', verifier: { kind: 'manual-review' }, fixtures: { positive: [], negative: [] } }), []);
});

test('exceptions must be approved and expire within the limit', () => {
  const exception = { id: 'legacy', scope: { paths: ['src/legacy/**'] }, reason: 'Being replaced.', approved_by: 'Rafa Ochoa', approved_at: '2026-12-01', expires_at: '2027-01-15' };
  assert.deepEqual(violationsFor({ exceptions: [exception] }), []);
  assert.ok(violationsFor({ exceptions: [{ ...exception, expires_at: undefined }] }).some(v => v.includes('exceptions must expire')));
  assert.ok(violationsFor({ exceptions: [{ ...exception, expires_at: '2028-01-01' }] }).some(v => v.includes('change the rule instead')));
  assert.ok(violationsFor({ exceptions: [{ ...exception, approved_by: '' }] }).some(v => v.includes('approved_by')));

  const item = rule({ exceptions: [exception] });
  assert.deepEqual(ruleApplies(item, 'src/legacy/table.tsx', now), { applies: false, waived_by: 'legacy' });
  assert.deepEqual(ruleApplies(item, 'src/legacy/table.tsx', new Date('2027-02-01')), { applies: true });
  assert.deepEqual(ruleApplies(item, 'src/app/page.tsx', now), { applies: true });
  assert.deepEqual(ruleApplies(item, 'docs/readme.md', now), { applies: false });
  const assessment = assessRegistry(registry(item), new Date('2027-02-01'));
  assert.deepEqual(assessment.expired_exceptions, ['frontend.example-rule#legacy']);
});

test('contradictions and duplicates on overlapping scope are surfaced, not resolved', () => {
  const forbid = rule({ id: 'frontend.forbid-x', asserts: { subject: 'x', expectation: 'forbidden' } });
  const require = rule({ id: 'frontend.require-x', scope: { paths: ['src/app/**'] }, asserts: { subject: 'x', expectation: 'required' } });
  const twin = rule({ id: 'frontend.forbid-x-again', asserts: { subject: 'x', expectation: 'forbidden' } });
  const elsewhere = rule({ id: 'docs.require-x', scope: { paths: ['docs/**'] }, asserts: { subject: 'x', expectation: 'required' } });
  const assessment = assessRegistry(registry(forbid, require, twin, elsewhere), now);
  assert.deepEqual(assessment.violations, []);
  assert.deepEqual(assessment.conflicts.map(c => [c.kind, ...c.rules]), [
    ['contradiction', 'frontend.forbid-x', 'frontend.require-x'],
    ['duplicate', 'frontend.forbid-x', 'frontend.forbid-x-again'],
    ['contradiction', 'frontend.require-x', 'frontend.forbid-x-again']
  ]);
  const retired = assessRegistry(registry(forbid, { ...require, status: 'retired' }), now);
  assert.deepEqual(retired.conflicts, []);
  const superseding = assessRegistry(registry(forbid, { ...require, supersedes: 'frontend.forbid-x' }), now);
  assert.deepEqual(superseding.conflicts, []);
});

test('overdue reviews are reported', () => {
  assert.deepEqual(assessRegistry(registry(rule()), new Date('2027-04-01')).overdue_reviews, ['frontend.example-rule: review was due 2027-03-01']);
});

test('file patterns match the way git patterns do', () => {
  assert.ok(matchesGlob('src/app/page.tsx', 'src/**/*.tsx'));
  assert.ok(matchesGlob('src/page.tsx', 'src/**/*.tsx'));
  assert.ok(!matchesGlob('src/app/page.ts', 'src/**/*.tsx'));
  assert.ok(!matchesGlob('src/app/page.tsx', 'src/*.tsx'));
  assert.ok(scopesOverlap({ paths: ['src/**'] }, { paths: ['src/app/*.tsx'] }));
  assert.ok(!scopesOverlap({ paths: ['src/**'] }, { paths: ['docs/**'] }));
});

test('the CLI reports the registry and exits 1 for an invalid one', () => {
  const output = JSON.parse(execFileSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'invariants', '--registry', examplePath, '--json'], { encoding: 'utf8' }));
  assert.deepEqual(output.violations, []);
  const invalid = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'invariants', '--registry', join(root, 'package.json')], { encoding: 'utf8' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /invalid: format must be r8stack-invariants\/v1/);
});
