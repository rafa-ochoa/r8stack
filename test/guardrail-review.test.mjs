import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { applyProposal, planReview } from '../src/guardrail-review.ts';
import { assessRegistry, validateRegistry } from '../src/invariants.ts';
import { candidateToRule, mineFeedback } from '../src/review-mining.ts';
import { runShadow } from '../src/shadow-mode.ts';

const root = join(import.meta.dirname, '..');
const registry = JSON.parse(await readFile(join(root, 'examples/guardrails/invariants.json'), 'utf8'));
const feedback = JSON.parse(await readFile(join(root, 'examples/review-mining/r8stack-feedback.json'), 'utf8'));
const fixtureDir = 'examples/guardrails/fixtures/no-video-sources';
const fixtures = ['violation-watch-link', 'violation-short-link', 'violation-channel', 'clean-idea-without-source', 'clean-mentions-platform', 'clean-other-link'].map(name => `${fixtureDir}/${name}.txt`);
const owner = 'Example Owner';
const approve = (proposal, extra = {}) => ({ proposal, approved_by: owner, approved_at: '2026-12-06', follow_up: 'PER-395', ...extra });

test("a rule's whole life: found in feedback, added, tried quietly, enforced, rolled back, with numbers and follow-up", async () => {
  // 1. Feedback becomes a ranked candidate.
  const candidate = mineFeedback(feedback).candidates.find(item => item.root_cause === 'video-sources-in-docs');
  assert.ok(candidate);

  // 2. The review proposes adding it; nothing changes until a person approves.
  const first = planReview({ registry, candidates: [candidate] }, { now: new Date('2026-12-06') });
  const add = first.proposals.find(item => item.action === 'add');
  assert.equal(add.rule, 'video-sources-in-docs');
  assert.equal(add.owner, null);
  assert.throws(() => applyProposal(registry, approve(add, { approved_by: 'review-bot' })), /agents cannot approve/);
  assert.throws(() => applyProposal(registry, approve(add, { follow_up: '' })), /tracked follow-up/);

  const base = candidateToRule(candidate, { id: 'docs.no-video-sources', intent: 'Documentation does not cite video platforms as sources.', owner, subject: 'video-source-citation', expectation: 'forbidden', review_by: '2027-06-01' });
  const shadowRule = { ...base, status: 'shadow', verifier: { kind: 'command', command: ['node', 'examples/guardrails/checks/no-video-sources.mjs', '{file}'] }, fixtures: { negative: fixtures.slice(0, 3), positive: fixtures.slice(3) } };
  let current = applyProposal(registry, approve(add, { rule: shadowRule }));
  assert.deepEqual(validateRegistry(current), []);
  assert.equal(registry.rules.length + 1, current.rules.length, 'the input registry is untouched');
  assert.equal(current.rules.at(-1).provenance.at(-1).ref, 'PER-395');

  // 3. Shadow mode measures it; without approved thresholds it cannot be enforced.
  let rule = current.rules.find(item => item.id === 'docs.no-video-sources');
  let record = await runShadow(rule, { cwd: root });
  assert.deepEqual(record.confusion, { true_positive: 3, false_positive: 0, false_negative: 0, true_negative: 3, errors: 0 });
  assert.equal(record.decision, 'needs-approved-thresholds');

  // 4. The owner approves thresholds and rollback; the next shadow run is eligible and the review proposes enforcement.
  const promotion = { max_false_positive_rate: 0.1, max_false_negative_rate: 0, min_fixtures: 6, rollback: 'Set severity to advisory.', approved_by: owner, approved_at: '2026-12-06' };
  current = applyProposal(current, approve({ id: 'revise:docs.no-video-sources:1', action: 'revise', rule: rule.id, reason: 'owner thresholds', provenance: [], owner, requires_review: true }, { rule: { ...rule, promotion } }));
  rule = current.rules.find(item => item.id === 'docs.no-video-sources');
  record = await runShadow(rule, { cwd: root });
  assert.equal(record.decision, 'eligible-for-owner-approval');
  const second = planReview({ registry: current, shadow: [record] }, { now: new Date('2026-12-06') });
  const enforce = second.proposals.find(item => item.rule === rule.id);
  assert.match(enforce.reason, /the owner may enforce it/);
  current = applyProposal(current, approve(enforce, { rule: { ...rule, status: 'enforced', severity: 'blocking', approved: { by: owner, at: '2026-12-06' } } }));
  rule = current.rules.find(item => item.id === 'docs.no-video-sources');
  assert.equal(rule.status, 'enforced');
  assert.equal(rule.version, 3);
  assert.deepEqual(assessRegistry(current, new Date('2026-12-06')).violations, []);

  // 5. Field reports show false positives above the threshold: the review proposes rollback and a revision.
  const observations = [
    { rule: rule.id, kind: 'hit', at: '2026-12-20', ref: 'pr-12' },
    { rule: rule.id, kind: 'false-positive', at: '2026-12-21', ref: 'pr-13', note: 'Quoted an example URL inside a code block.' },
    { rule: rule.id, kind: 'false-positive', at: '2026-12-22', ref: 'pr-14' }
  ];
  const third = planReview({ registry: current, observations }, { now: new Date('2027-01-05') });
  assert.deepEqual(third.metrics[rule.id], { hits: 1, false_positives: 2, missed_regressions: 0, deferred_risks: 0, false_positive_rate: 0.667 });
  const rollback = third.proposals.find(item => item.action === 'rollback');
  assert.deepEqual(rollback.provenance, ['pr-13', 'pr-14']);
  assert.ok(third.proposals.some(item => item.action === 'revise' && item.rule === rule.id));
  current = applyProposal(current, approve(rollback, { follow_up: 'PER-395-follow-up' }));
  rule = current.rules.find(item => item.id === 'docs.no-video-sources');
  assert.equal(rule.severity, 'advisory');
  assert.equal(rule.status, 'enforced');
  assert.equal(rule.provenance.at(-1).ref, 'PER-395-follow-up');
  assert.deepEqual(validateRegistry(current), []);
});

test('the review flags missed regressions, idle rules, overdue reviews, expired exceptions and old deferred risks', () => {
  const now = new Date('2027-09-01');
  const observations = [
    { rule: 'frontend.touch-target-min-size', kind: 'missed-regression', at: '2027-08-20', ref: 'bug-7' },
    { rule: 'frontend.no-horizontal-overflow', kind: 'hit', at: '2027-01-10', ref: 'pr-3' },
    { rule: 'frontend.visible-focus-indicator', kind: 'deferred-risk', at: '2027-03-01', ref: 'risk-2' }
  ];
  const agenda = planReview({ registry, observations }, { now });
  const actions = agenda.proposals.map(item => `${item.action} ${item.rule}`);
  assert.ok(actions.includes('revise frontend.touch-target-min-size'));
  assert.ok(actions.includes('retire frontend.no-horizontal-overflow'));
  assert.ok(actions.includes('review frontend.visible-focus-indicator'));
  assert.ok(actions.includes('resolve-exception frontend.no-horizontal-overflow'));
  assert.ok(actions.includes('review-deferred-risk frontend.visible-focus-indicator'));
  assert.ok(agenda.proposals.every(item => item.requires_review === true));
  assert.ok(!agenda.proposals.some(item => item.action === 'add'), 'no candidates, no additions');
});

test('a retirement goes through approval and keeps the rule for history', () => {
  const proposal = { id: 'retire:frontend.touch-target-min-size:1', action: 'retire', rule: 'frontend.touch-target-min-size', reason: 'idle', provenance: [], owner, requires_review: true };
  const next = applyProposal(registry, approve(proposal));
  const rule = next.rules.find(item => item.id === proposal.rule);
  assert.equal(rule.status, 'retired');
  assert.equal(rule.version, 2);
});

test('the repository documentation cites no video sources', () => {
  // Check the working tree, including both sides of an unstaged rename.
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(file => file && lstatSync(join(root, file), { throwIfNoEntry: false })?.isFile());
  const run = spawnSync(process.execPath, ['examples/guardrails/checks/no-video-sources.mjs', ...files], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr || run.stdout);
});

test('the CLI prints the agenda with proposals that need review', () => {
  const run = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'review-guardrails', '--registry', 'examples/guardrails/invariants.json', '--feedback', 'examples/review-mining/r8stack-feedback.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /proposal\(s\), each needs owner review/);
  assert.match(run.stdout, /- add video-sources-in-docs/);
});
