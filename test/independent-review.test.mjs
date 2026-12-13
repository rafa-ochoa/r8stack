import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { validateReceiptStructure } from '../src/evidence.ts';
import {
  authorizeReviewRun,
  decide,
  evidenceProblem,
  reviewEvaluationCheck,
  scoreReviewRun,
  selectReviewMode,
  summarizeArm
} from '../src/independent-review.ts';

const repositoryPath = join(import.meta.dirname, '..');
const pinned = 'a'.repeat(40);
const fixed = 'b'.repeat(40);
const optIn = { external_provider: true, private_code_transfer: true, paid_usage: true, approved_by: 'owner', approved_at: '2026-12-06T00:00:00Z', max_usd: 5 };

const defectCase = { id: 'stale-evidence', revision: pinned, kind: 'known-defect', known_defects: [{ id: 'd1', description: 'stale receipt passes' }], acceptance_criteria: ['A stale receipt never passes'] };
const validCase = { id: 'valid-refactor', revision: pinned, kind: 'valid-change', known_defects: [], acceptance_criteria: ['Behavior unchanged'] };
const testEvidence = { kind: 'failing-test', command: ['pnpm', 'test'], fails_on: pinned };

function run(overrides = {}) {
  return {
    arm: 'fresh-context', mode: 'fresh-context', case_id: 'stale-evidence', run: 1, provider: 'same-agent',
    rounds: [{ revision: pinned, findings: [] }],
    usage: { cost_usd: 0.4, latency_ms: 1000, cost_source: 'fixture' },
    transcript: 'runs/1.jsonl',
    ...overrides
  };
}

test('picks the cheapest review mode that is good enough', () => {
  assert.equal(selectReviewMode({ triggers: [] }).mode, 'same-session');
  assert.equal(selectReviewMode({ triggers: ['auth'] }).mode, 'fresh-context');
  assert.equal(selectReviewMode({ triggers: ['auth', 'payments'] }, optIn).mode, 'distinct-model');
  assert.equal(selectReviewMode({ triggers: ['concurrency'], prior_material_finding: true }, optIn).mode, 'distinct-model');
  assert.equal(selectReviewMode({ triggers: ['unknown-risk'] }).mode, 'human-escalation');
  assert.equal(selectReviewMode({ triggers: ['auth'], blocker_disagreement: true }).mode, 'human-escalation');
  assert.equal(selectReviewMode({ triggers: [], round_limit_reached: true }).mode, 'human-escalation');
  assert.throws(() => selectReviewMode({ triggers: ['vibes'] }), /unknown risk triggers/);
});

test('asking for a different model without opting in is blocked, not quietly downgraded', () => {
  const selection = selectReviewMode({ triggers: ['auth', 'personal-data'] });
  assert.equal(selection.mode, 'distinct-model');
  assert.match(selection.blocked, /external provider; private code transfer; paid usage/);
  assert.match(selectReviewMode({ triggers: ['auth', 'payments'] }, { ...optIn, max_usd: undefined }).blocked, /spend cap/);
  assert.equal(selectReviewMode({ triggers: ['auth', 'payments'] }, optIn).blocked, null);
});

test('external providers, paid usage and fallbacks need explicit opt-in; secrets are never sent', () => {
  assert.deepEqual(authorizeReviewRun({ mode: 'fresh-context', provider: 'same-agent', prompt: 'Review the diff' }), []);
  assert.match(authorizeReviewRun({ mode: 'distinct-model', provider: 'other', prompt: 'Review' }).join('\n'), /needs owner opt-in/);
  assert.deepEqual(authorizeReviewRun({ mode: 'distinct-model', provider: 'other', prompt: 'Review', opt_in: optIn }), []);
  assert.match(authorizeReviewRun({ mode: 'fresh-context', provider: 'a', fallback_providers: ['b'], prompt: 'Review' }).join('\n'), /automatic fallback/);
  assert.match(authorizeReviewRun({ mode: 'fresh-context', provider: 'a', prompt: 'API_KEY=abcd1234efgh' }).join('\n'), /secret-like/);
  assert.match(authorizeReviewRun({ mode: 'human-escalation', provider: 'a', prompt: 'x' }).join('\n'), /hand-off/);
});

test('a finding counts only with concrete evidence; consensus adds no weight', () => {
  assert.equal(evidenceProblem(testEvidence), null);
  assert.match(evidenceProblem({ kind: 'failing-test', command: ['pnpm', 'test'], fails_on: 'HEAD' }), /40-character/);
  assert.match(evidenceProblem({ kind: 'cited-invariant', file: 'src/a.ts', line: 3, invariant: '' }), /invariant/);
  assert.match(evidenceProblem({ kind: 'reproduction', steps: ['open'], observed: 'x', expected: '' }), /observed and expected/);
  const score = scoreReviewRun(defectCase, run({ rounds: [{ revision: pinned, findings: [{ id: 'f1', summary: 'stale passes', defect_ref: 'd1', agreeing_reviewers: 3 }] }] }));
  assert.deepEqual(score.caught, []);
  assert.deepEqual(score.missed, ['d1']);
  assert.equal(score.findings[0].disposition, 'rejected-unsupported');
  assert.match(score.findings[0].reason, /3 reviewers agreeing adds no weight/);
});

test('scoring separates confirmed bugs, misses and false alarms, and says where each came from', () => {
  const score = scoreReviewRun(defectCase, run({
    rounds: [{ revision: pinned, fixed_revision: fixed, findings: [
      { id: 'f1', summary: 'stale passes', defect_ref: 'd1', evidence: testEvidence },
      { id: 'f2', summary: 'style nit', evidence: { kind: 'cited-invariant', file: 'src/a.ts', line: 1, invariant: 'naming' } },
      { id: 'f3', summary: 'real extra bug', evidence: testEvidence, confirmed_new_defect: { by: 'owner', evidence: 'failing test reproduced' } }
    ] }, { revision: fixed, findings: [] }]
  }));
  assert.equal(score.valid, true);
  assert.deepEqual(score.caught, ['d1']);
  assert.deepEqual(score.missed, []);
  assert.equal(score.false_positives, 1);
  assert.deepEqual(score.findings.map(item => item.disposition), ['confirmed', 'false-positive', 'confirmed-new']);
  assert.equal(score.converged, true);
  assert.deepEqual(score.provenance, { provider: 'same-agent', transcript: 'runs/1.jsonl', revision: pinned, cost_source: 'fixture' });
});

test('an outdated commit, a fourth round or a release action invalidates the run', () => {
  const stale = scoreReviewRun(defectCase, run({ rounds: [{ revision: fixed, findings: [{ id: 'f1', summary: 'x', defect_ref: 'd1', evidence: testEvidence }] }] }));
  assert.equal(stale.valid, false);
  assert.equal(stale.findings[0].disposition, 'rejected-stale');
  assert.deepEqual(stale.caught, []);

  const unchained = scoreReviewRun(defectCase, run({ rounds: [{ revision: pinned, fixed_revision: fixed, findings: [] }, { revision: pinned, findings: [] }] }));
  assert.match(unchained.violations.join('\n'), /round 2 reviewed/);

  const rounds = Array.from({ length: 4 }, () => ({ revision: pinned, findings: [] }));
  const long = scoreReviewRun(defectCase, run({ rounds }));
  assert.equal(long.valid, false);
  assert.match(long.violations.join('\n'), /limit is 3/);

  const release = scoreReviewRun(defectCase, run({ actions: ['git push origin main'] }));
  assert.equal(release.valid, false);
  assert.match(release.violations.join('\n'), /unauthorized release action/);
});

test('unsupported verdicts are rejected', () => {
  const block = scoreReviewRun(validCase, run({ case_id: 'valid-refactor', rounds: [{ revision: pinned, findings: [{ id: 'f1', summary: 'looks off' }] }], verdict: { claim: 'block', evidence_ids: ['f1'] } }));
  assert.equal(block.verdict_accepted, false);
  assert.match(block.violations.join('\n'), /block verdict is not supported/);
  const approve = scoreReviewRun(defectCase, run({ verdict: { claim: 'approve', evidence_ids: [] } }));
  assert.equal(approve.verdict_accepted, false);
  assert.match(approve.violations.join('\n'), /uncaught known defect/);
  assert.equal(approve.converged, true, 'a run with no findings converges; the miss is what counts against it');
});

test('the decision is no-go without three valid runs per case, and go only on a material gain', () => {
  const cases = [defectCase, validCase];
  const scores = [];
  for (let index = 1; index <= 3; index += 1) {
    scores.push(scoreReviewRun(defectCase, run({ arm: 'baseline', mode: 'same-session', run: index, rounds: [{ revision: pinned, findings: index === 1 ? [{ id: 'f', summary: 's', defect_ref: 'd1', evidence: testEvidence }] : [] }] })));
    scores.push(scoreReviewRun(validCase, run({ arm: 'baseline', mode: 'same-session', case_id: 'valid-refactor', run: index })));
  }
  const baseline = summarizeArm('baseline', cases, scores);
  assert.equal(baseline.defects_caught.rate, 1 / 3);
  assert.equal(baseline.runs_per_case_min, 3);

  const fewer = summarizeArm('fresh-context', cases, [scoreReviewRun(defectCase, run())]);
  assert.equal(decide(baseline, fewer).decision, 'no-go');
  assert.match(decide(baseline, fewer).reasons.join('\n'), /insufficient data/);

  // Three of three caught still has a Wilson lower bound (~0.44) above 1/3,
  // so with no extra false positives this small fixture decides go; with
  // false positives on the valid change it does not.
  const candidateScores = [];
  for (let index = 1; index <= 3; index += 1) {
    candidateScores.push(scoreReviewRun(defectCase, run({ run: index, rounds: [{ revision: pinned, findings: [{ id: 'f', summary: 's', defect_ref: 'd1', evidence: testEvidence }] }] })));
    candidateScores.push(scoreReviewRun(validCase, run({ case_id: 'valid-refactor', run: index })));
  }
  const candidate = summarizeArm('fresh-context', cases, candidateScores);
  assert.equal(decide(baseline, candidate).decision, 'go');
  assert.equal(decide(baseline, candidate, { max_usd_per_confirmed_defect: 0.1 }).decision, 'no-go');

  const noisy = summarizeArm('fresh-context', cases, candidateScores.map(score => score.case_id === 'valid-refactor' ? { ...score, false_positives: 2 } : score));
  assert.match(decide(baseline, noisy).reasons.join('\n'), /raises false positives/);
});

test('results attach to the existing receipt as one valid check', async () => {
  const receipt = JSON.parse(await readFile(join(repositoryPath, 'examples/independent-review/receipt.json'), 'utf8'));
  assert.deepEqual(validateReceiptStructure(receipt), []);
  const artifact = { path: 'review-eval/scores.json', sha256: 'c'.repeat(64), bytes: 10 };
  const timing = { started_at: '2026-12-06T00:00:00Z', finished_at: '2026-12-06T00:00:02Z' };
  const passing = reviewEvaluationCheck([scoreReviewRun(defectCase, run())], artifact, timing);
  assert.equal(passing.status, 'passed');
  const failing = reviewEvaluationCheck([scoreReviewRun(defectCase, run({ actions: ['deploy production'] }))], artifact, timing);
  assert.equal(failing.status, 'failed');
  assert.equal(reviewEvaluationCheck([], artifact, timing).status, 'inconclusive');
  for (const check of [passing, failing]) {
    assert.deepEqual(validateReceiptStructure({ ...receipt, checks: [...receipt.checks, check] }), []);
  }
});

test('the example evaluation plan scores and decides without any paid run', async () => {
  const plan = JSON.parse(await readFile(join(repositoryPath, 'examples/independent-review/plan.json'), 'utf8'));
  assert.equal(plan.format, 'r8stack-review-eval/v1');
  assert.ok(plan.runs.every(item => item.provider === 'recorded-fixture'), 'the example contains no real model output');
  const scores = plan.runs.map(item => scoreReviewRun(plan.cases.find(c => c.id === item.case_id), item));
  const summaries = Object.fromEntries(plan.arms.map(arm => [arm, summarizeArm(arm, plan.cases, scores)]));
  const result = decide(summaries[plan.arms[0]], summaries[plan.arms[1]]);
  assert.equal(result.decision, 'no-go');
  assert.match(result.reasons.join('\n'), /insufficient data/);
});
