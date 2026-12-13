import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { assessMergeRisk, assessWorkPackage, assessmentApplies, reassess, renderMergeRisk } from '../src/merge-risk.ts';
import { runMergeRiskCases, scoreArm } from '../src/merge-risk-benchmark.ts';
import { buildReviewReport } from '../src/review-triggers.ts';
import { buildSummary } from '../src/receipt-summary.ts';
import { initialState, shadowMergeRoute } from '../src/delivery-executor.ts';

const root = join(import.meta.dirname, '..');
const config = JSON.parse(await readFile(join(root, 'examples/merge-risk/review-config.json'), 'utf8'));
const head = 'c'.repeat(40);
const base = 'f'.repeat(40);
const passed = { state: 'current', verdict: 'passed' };

function input(files, overrides = {}) {
  const review = buildReviewReport({ files: files.map(([path, lines = []]) => ({ path, added_lines: lines })), config, base, head, authors: ['author'] });
  return { revision: head, base, scope: 'test change', review, diff: { files: files.map(([path]) => path), added_lines: 10, removed_lines: 2 }, evidence: passed, ...overrides };
}

const level = (assessment, dimension) => assessment.dimensions.find(rating => rating.dimension === dimension).level;

test('a docs-only change with passing evidence is eligible for advisory approval, never authorized', () => {
  const assessment = assessMergeRisk(input([['docs/guide.md'], ['README.md']]));
  assert.equal(assessment.route, 'advisory-eligible');
  assert.equal(assessment.overall, 'low');
  assert.match(assessment.authorization, /a person approves every merge/);
  assert.equal(assessment.dimensions.length, 5);
  for (const rating of assessment.dimensions) assert.match(rating.rationale, /\.$/);
});

test('an ordinary code change needs one human review', () => {
  const assessment = assessMergeRisk(input([['src/app/settings/page.tsx']]));
  assert.equal(assessment.route, 'human-review');
  assert.deepEqual(assessment.required_reviewers, ['@repo-owner']);
});

test('a small concurrency change is high risk whatever its size', () => {
  const assessment = assessMergeRisk(input([['src/workers/sync.ts', ['await retry(() => push())']]], { diff: { files: ['src/workers/sync.ts'], added_lines: 2, removed_lines: 1 } }));
  assert.equal(level(assessment, 'behavioral_complexity'), 'high');
  assert.equal(assessment.route, 'blocked');
  assert.ok(assessment.required_before_merge.some(item => /interleavings/.test(item)));
});

test('one high dimension blocks; nothing is averaged away', () => {
  const assessment = assessMergeRisk(input([['src/payments/checkout.ts']]));
  assert.equal(level(assessment, 'potential_damage'), 'high');
  assert.equal(level(assessment, 'blast_radius'), 'low');
  assert.equal(assessment.overall, 'high');
  assert.equal(assessment.route, 'blocked');
  assert.match(assessment.next_action, /^Do not merge/);
});

test('unknown material risk is treated as high', () => {
  const stale = assessMergeRisk(input([['src/app/a.tsx']], { evidence: { state: 'stale', verdict: 'incomplete' } }));
  assert.equal(level(stale, 'evidence_confidence'), 'unknown');
  assert.deepEqual(stale.unknown, ['evidence_confidence']);
  assert.equal(stale.route, 'blocked');
  const unclassified = assessMergeRisk(input([['scripts/release.sh']]));
  assert.equal(level(unclassified, 'potential_damage'), 'unknown');
  assert.equal(unclassified.route, 'blocked');
  const noDiff = assessMergeRisk(input([['src/app/a.tsx']], { diff: null }));
  assert.equal(noDiff.route, 'blocked');
});

test('a one-way migration is high unless its rollback was exercised', () => {
  const files = [['db/migrations/0042.sql', ['ALTER TABLE users DROP COLUMN phone;']]];
  assert.equal(level(assessMergeRisk(input(files)), 'reversibility'), 'high');
  assert.equal(level(assessMergeRisk(input(files, { rollback: { steps: 'restore', tested: false } })), 'reversibility'), 'high');
  assert.equal(level(assessMergeRisk(input(files, { rollback: { steps: 'restore', tested: true } })), 'reversibility'), 'medium');
});

test('blocking findings block even a low-risk change', () => {
  const assessment = assessMergeRisk(input([['docs/a.md']], { findings: [{ id: 'F1', severity: 'blocking', summary: 'wrong command' }] }));
  assert.equal(assessment.route, 'blocked');
  assert.match(assessment.route_reason, /blocking findings/);
});

test('the author cannot assess their own change, and a review of another revision is refused', () => {
  const self = assessMergeRisk(input([['docs/a.md']], { assessed_by: 'Author', author: 'author' }));
  assert.equal(self.route, 'blocked');
  assert.ok(self.violations.some(item => /cannot assess its own/.test(item)));
  const other = assessMergeRisk({ ...input([['docs/a.md']]), revision: 'd'.repeat(40) });
  assert.ok(other.violations.some(item => /review report is for/.test(item)));
});

test('reassessment needs the new revision and stops after three rounds', () => {
  const first = assessMergeRisk(input([['src/app/a.tsx']]));
  assert.throws(() => reassess(first, input([['src/app/a.tsx']])), /new revision/);
  const next = (previous, sha) => {
    const review = buildReviewReport({ files: [{ path: 'src/app/a.tsx', added_lines: [] }], config, base, head: sha, authors: [] });
    return reassess(previous, { ...input([['src/app/a.tsx']]), revision: sha, review });
  };
  const second = next(first, '1'.repeat(40));
  const third = next(second, '2'.repeat(40));
  const fourth = next(third, '3'.repeat(40));
  assert.deepEqual([second.round, third.round, fourth.round], [2, 3, 4]);
  assert.equal(third.route, 'human-review');
  assert.equal(fourth.route, 'blocked');
  assert.match(fourth.route_reason, /3-round limit/);
  assert.equal(assessmentApplies(first, '1'.repeat(40))?.includes('assess again'), true);
});

test('a work package blocks on partial failure, unverified compatibility, cycles and missing rollback', () => {
  const ok = { ...assessMergeRisk(input([['src/app/a.tsx']])), rollback: { steps: 'revert', tested: false } };
  const item = (repository, extra = {}) => ({ repository, revision: head, depends_on: [], status: 'pending', assessment: ok, ...extra });
  const fine = assessWorkPackage('pkg', [item('api'), item('web', { depends_on: ['api'] })]);
  assert.equal(fine.route, 'human-review');
  assert.deepEqual(fine.order, ['api', 'web']);
  const partial = assessWorkPackage('pkg', [item('api', { status: 'merged' }), item('web', { depends_on: ['api'], status: 'failed' })]);
  assert.equal(partial.route, 'blocked');
  assert.ok(partial.reasons.some(reason => /partial failure: web failed after api merged/.test(reason)));
  const incompatible = assessWorkPackage('pkg', [item('api'), item('web', { depends_on: ['api'], requires: [{ repository: 'api', revision: 'e'.repeat(40) }] })]);
  assert.ok(incompatible.reasons.some(reason => /compatibility is unverified/.test(reason)));
  const cycle = assessWorkPackage('pkg', [item('api', { depends_on: ['web'] }), item('web', { depends_on: ['api'] })]);
  assert.ok(cycle.reasons.some(reason => /dependency cycle/.test(reason)));
  const noRollback = assessWorkPackage('pkg', [item('api', { assessment: { ...ok, rollback: null } }), item('web')]);
  assert.ok(noRollback.reasons.some(reason => /no rollback plan/.test(reason)));
});

test('the merge-risk card is glanceable in Markdown and plain text', () => {
  const card = renderMergeRisk(assessMergeRisk(input([['src/auth/session.ts']])));
  assert.match(card.markdown, /^⛔ \*\*Merge risk \(advisory\)\*\* — BLOCKED/);
  assert.match(card.markdown, /\| Potential damage \| 🟥🟥🟥 high \|/);
  assert.match(card.markdown, /eligibility is not authorization/);
  assert.doesNotMatch(card.text, /\||<|\*\*/);
  assert.match(card.text, /before merge: a specialist review for auth/);
});

test('the receipt shows merge risk for its own revision and never reads verified with a blocking finding', async () => {
  const receipt = {
    format: 'r8stack-evidence/v1', source: 'runner', producer: { name: 'r8stack-verify', version: '0.1.0' }, revision: head, dirty: false,
    created_at: '2026-12-10T00:00:00Z', environment: { platform: 'linux', arch: 'x64', node: 'v22', ci: true },
    checks: [{ id: 'tests', command: ['pnpm', 'test'], status: 'passed', exit_code: 0, started_at: '2026-12-10T00:00:00Z', finished_at: '2026-12-10T00:00:01Z', duration_ms: 1000, artifacts: [] }]
  };
  const clean = await buildSummary({ headSha: head, receipt, mergeRisk: assessMergeRisk(input([['docs/a.md']])) });
  assert.equal(clean.verdict, 'verified');
  assert.equal(clean.machine.merge_risk.route, 'advisory-eligible');
  assert.equal(clean.machine.merge_risk.advisory, true);
  const blocking = await buildSummary({ headSha: head, receipt, mergeRisk: assessMergeRisk(input([['docs/a.md']], { findings: [{ id: 'F1', severity: 'blocking', summary: 'x' }] })) });
  assert.equal(blocking.verdict, 'blocked');
  assert.match(blocking.markdown, /blocking review finding/);
  const elsewhere = await buildSummary({ headSha: head, receipt, mergeRisk: { ...assessMergeRisk(input([['docs/a.md']])), revision: 'd'.repeat(40) } });
  assert.equal(elsewhere.machine.merge_risk.applies, false);
  assert.match(elsewhere.markdown, /Merge risk:\*\* not shown/);
});

test('the executor records merge routing in shadow mode only, after verification', () => {
  const state = initialState({ mode: 'execute', goal: 'g', route: 'feature', risk: 'low', budget: { max_iterations: 5, max_cost_usd: 0 }, state_file: 'x' });
  const assessment = assessMergeRisk(input([['docs/a.md']]));
  assert.equal(shadowMergeRoute(state, assessment, head).route, null);
  state.history.push({ stage: 'verify', round: 1, outcome: 'ok', cost_usd: 0, reason: '' });
  const record = shadowMergeRoute(state, assessment, head);
  assert.equal(record.route, 'advisory-eligible');
  assert.deepEqual(record.performed, []);
  assert.match(record.owner_action, /opens no pull request and merges nothing/);
  assert.match(shadowMergeRoute(state, assessment, 'd'.repeat(40)).reason, /assess again/);
});

test('labeled example changes: the assessment is compared with the review triggers, held-back cases scored apart', async () => {
  const { cases } = JSON.parse(await readFile(join(root, 'examples/merge-risk/cases.json'), 'utf8'));
  assert.ok(cases.length >= 15);
  for (const kind of ['isolated docs', 'shared components', 'small complex concurrency', 'auth', 'payment', 'data migration', 'unknown or stale evidence', 'cross-repository partial failure']) assert.ok(cases.some(item => item.class === kind), kind);
  const results = runMergeRiskCases(cases, config);
  const tuning = results.filter(row => !row.holdout);
  const holdout = results.filter(row => row.holdout);
  const candidate = scoreArm(tuning, 'candidate');
  const baseline = scoreArm(tuning, 'baseline');
  // Recorded result, including the known miss and the known over-escalation.
  assert.deepEqual(candidate.unsafe_approvals, ['hidden-race']);
  assert.deepEqual(candidate.unnecessary_escalations, ['additive-column-rollback']);
  assert.equal(baseline.unsafe_approvals.length, 11);
  assert.equal(scoreArm(holdout, 'candidate').agree.rate, 1);
});

test('changes that weaken tests or touch executable examples are not low risk', async () => {
  const lowRisk = JSON.parse(await readFile(join(root, 'examples/review/r8stack.review.json'), 'utf8'));
  const weak = (files, diff) => {
    const review = buildReviewReport({ files: files.map(path => ({ path, added_lines: [] })), config: lowRisk, base, head, authors: ['author'] });
    return assessMergeRisk({ revision: head, base, scope: 'weakening', review, diff: { files, added_lines: 0, removed_lines: 300, ...diff }, evidence: passed });
  };
  const deleted = weak(['test/merge-risk.test.mjs'], { test_added_lines: 0, test_removed_lines: 300 });
  assert.notEqual(deleted.route, 'advisory-eligible', 'deleting 300 test lines');
  assert.match(deleted.dimensions.find(rating => rating.dimension === 'evidence_confidence').rationale, /removes more test lines than it adds/);
  const fixture = weak(['test/fixtures/expected.json'], {});
  assert.notEqual(fixture.route, 'advisory-eligible', 'editing an expected fixture');
  const checker = weak(['examples/guardrails/checks/no-video-sources.mjs'], { removed_lines: 5, added_lines: 5 });
  assert.notEqual(checker.route, 'advisory-eligible', 'an executable checker under examples/');
  const docs = weak(['docs/guide.md'], { removed_lines: 2, added_lines: 2 });
  assert.equal(docs.route, 'advisory-eligible', 'plain docs stay eligible');
});
