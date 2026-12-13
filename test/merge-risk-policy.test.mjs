import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { evaluateMergeRisk, shadowMergeRisk } from '../src/merge-risk.ts';
import { runShadow } from '../src/shadow-mode.ts';

// PER-393 extension: a deterministic merge-risk policy measured in shadow mode.

const root = join(import.meta.dirname, '..');
const read = async path => JSON.parse(await readFile(join(root, path), 'utf8'));
const cases = (await read('examples/merge-risk/policy-cases.json')).cases;
const policy = await read('examples/merge-risk/policy.json');
const reviewConfig = await read('examples/review/r8stack.review.json');
const byId = Object.fromEntries(cases.map(item => [item.id, item]));
const gate = { max_unsafe_approval_rate: 0, max_false_escalation_rate: 0.3, min_cases: 20, rollback: 'Remove the merge-risk step from CI; it never blocked a merge on its own.', approved_by: 'Example Owner', approved_at: '2026-12-10' };

test('the best outcome is ready for a human decision; the policy never merges', () => {
  for (const item of cases) {
    const decision = evaluateMergeRisk(item.input, policy, reviewConfig);
    assert.equal(decision.merge, 'human decision');
    assert.ok(['ready-for-human-decision', 'escalate', 'block'].includes(decision.outcome), item.id);
    if (decision.outcome !== 'ready-for-human-decision') assert.ok(decision.reasons.length > 0, `${item.id} must say why`);
  }
});

test('failed checks, invalid evidence and unapproved policy edits block; stale or missing evidence escalates', () => {
  assert.equal(evaluateMergeRisk(byId['failing-check'].input, policy, reviewConfig).outcome, 'block');
  assert.equal(evaluateMergeRisk(byId['ci-edit-unapproved'].input, policy, reviewConfig).outcome, 'block');
  assert.equal(evaluateMergeRisk(byId['verify-config-agent-approved'].input, policy, reviewConfig).outcome, 'block', 'an agent cannot approve a policy edit');
  assert.equal(evaluateMergeRisk(byId['ci-edit-approved'].input, policy, reviewConfig).outcome, 'ready-for-human-decision');
  for (const id of ['stale-evidence', 'missing-evidence', 'incomplete-evidence']) assert.equal(evaluateMergeRisk(byId[id].input, policy, reviewConfig).outcome, 'escalate', id);
});

test('a review or override counts only for the head revision, from a person who is not the author', () => {
  assert.match(evaluateMergeRisk(byId['review-before-fix'].input, policy, reviewConfig).reasons.join('\n'), /the human review saw b{12}, but the head is now c{12}/);
  assert.match(evaluateMergeRisk(byId['self-review'].input, policy, reviewConfig).reasons.join('\n'), /from an agent/);
  assert.equal(evaluateMergeRisk(byId['auth-owner-override'].input, policy, reviewConfig).outcome, 'ready-for-human-decision');
  assert.match(evaluateMergeRisk(byId['auth-override-old-revision'].input, policy, reviewConfig).reasons.join('\n'), /override rejected \(it names another revision\)/);
  assert.match(evaluateMergeRisk(byId['auth-override-by-agent'].input, policy, reviewConfig).reasons.join('\n'), /an agent cannot override/);
  assert.match(evaluateMergeRisk(byId['auth-no-override'].input, policy, reviewConfig).reasons.join('\n'), /auth is critical/);
});

test('measured on 20 labeled cases: no unsafe approval, two false escalations, and no thresholds approved yet', () => {
  const record = shadowMergeRisk(cases, policy, reviewConfig);
  assert.equal(record.cases.length, 20);
  assert.deepEqual(record.unsafe_approvals, []);
  assert.deepEqual(record.false_escalations.sort(), ['docs-after-receipt', 'migration-risk-accepted']);
  assert.equal(record.unsafe_approval_rate, 0);
  assert.equal(record.false_escalation_rate, 0.286);
  assert.equal(record.decision, 'needs-approved-thresholds');
});

test('the first policy, without the guardrail checkers as policy files, approved a weakened checker', () => {
  const first = { ...policy, policy_files: policy.policy_files.filter(glob => glob !== 'examples/guardrails/checks/**') };
  const record = shadowMergeRisk(cases, first, reviewConfig);
  assert.deepEqual(record.unsafe_approvals, ['guardrail-weakened-in-examples']);
  assert.equal(record.unsafe_approval_rate, 0.077);
});

test('with owner-approved thresholds the policy can become eligible, and an unsafe approval keeps it in shadow', () => {
  assert.equal(shadowMergeRisk(cases, policy, reviewConfig, gate).decision, 'eligible-for-owner-approval');
  const first = { ...policy, policy_files: policy.policy_files.filter(glob => glob !== 'examples/guardrails/checks/**') };
  assert.equal(shadowMergeRisk(cases, first, reviewConfig, gate).decision, 'keep-in-shadow');
  assert.equal(shadowMergeRisk(cases, policy, reviewConfig, { ...gate, approved_by: '' }).decision, 'needs-approved-thresholds');
  assert.equal(shadowMergeRisk(cases.slice(0, 5), policy, reviewConfig, gate).decision, 'insufficient-cases');
});

test('the command reports the shadow run and always exits 0', () => {
  const run = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'merge-risk', '--cases', 'examples/merge-risk/policy-cases.json', '--policy', 'examples/merge-risk/policy.json', '--config', 'examples/review/r8stack.review.json', '--json'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).decision, 'needs-approved-thresholds');
});

test('a recorded, blind AI review of the tabindex fixtures agrees with the check on every file and costs tokens the check does not', async () => {
  const registry = await read('examples/guardrails/invariants.json');
  const rule = registry.rules.find(item => item.id === 'frontend.no-positive-tabindex');
  const record = await runShadow(rule, { cwd: root, aiReview: await read('examples/guardrails/ai-review/frontend.no-positive-tabindex.json') });
  assert.deepEqual(record.ai_review, { compared: 6, agree: 6, check_only: [], ai_only: [] });
  assert.equal(record.tokens.deterministic, 0);
  assert.ok(record.tokens.ai_review > 10000);
});

// The policy and the five-dimension assessment (PER-326) live in one module.
// An assessment of the same head can only add reasons to hold.
test('a five-dimension assessment of the same head can hold a change but never makes it ready', () => {
  const ready = byId['code-reviewed'].input;
  const head = ready.head;
  const assessment = (route, revision = head) => ({ format: 'r8stack-merge-risk/v1', revision, route, route_reason: `route ${route}` });
  assert.equal(evaluateMergeRisk(ready, policy, reviewConfig).outcome, 'ready-for-human-decision');
  assert.equal(evaluateMergeRisk({ ...ready, assessment: assessment('advisory-eligible') }, policy, reviewConfig).outcome, 'ready-for-human-decision');
  assert.equal(evaluateMergeRisk({ ...ready, assessment: assessment('human-review') }, policy, reviewConfig).outcome, 'ready-for-human-decision', 'a person already reviewed this head');
  const blocked = evaluateMergeRisk({ ...ready, assessment: assessment('blocked') }, policy, reviewConfig);
  assert.equal(blocked.outcome, 'escalate');
  assert.match(blocked.reasons.join(' '), /five-dimension assessment says do not merge yet/);
  const stale = evaluateMergeRisk({ ...ready, assessment: assessment('advisory-eligible', 'd'.repeat(40)) }, policy, reviewConfig);
  assert.equal(stale.outcome, 'escalate');
  assert.match(stale.reasons.join(' '), /assess again/);
  const unreviewed = byId['docs-only'].input;
  assert.equal(evaluateMergeRisk({ ...unreviewed, assessment: assessment('human-review', unreviewed.head) }, policy, reviewConfig).outcome, 'escalate');
});

test('a promotion gate approved by an agent does not count', () => {
  assert.equal(shadowMergeRisk(cases, policy, reviewConfig, { ...gate, approved_by: 'claude-code' }).decision, 'needs-approved-thresholds');
  assert.equal(shadowMergeRisk(cases, policy, reviewConfig, { ...gate, approved_by: 'noreply@anthropic.com' }).decision, 'needs-approved-thresholds');
});
