import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildSummary } from '../src/receipt-summary.ts';

const head = '1'.repeat(40);
const base = '2'.repeat(40);

function check(id, status = 'passed', extra = {}) {
  const exit = status === 'passed' ? 0 : status === 'failed' ? 1 : null;
  return {
    id,
    command: ['node', '--test'],
    status,
    exit_code: exit,
    started_at: '2026-12-05T10:00:00.000Z',
    finished_at: '2026-12-05T10:00:02.000Z',
    duration_ms: 2000,
    artifacts: [{ path: `${id}.log`, sha256: 'a'.repeat(64), bytes: 10 }],
    ...(status === 'skipped' || status === 'timed-out' ? { reason: 'browser unavailable' } : {}),
    ...extra
  };
}

function receipt(revision, checks) {
  return {
    format: 'r8stack-evidence/v1',
    source: 'runner',
    producer: { name: 'r8stack-verify', version: '0.1.0' },
    revision,
    dirty: false,
    created_at: '2026-12-05T10:00:03.000Z',
    environment: { platform: 'linux', arch: 'x64', node: 'v22.23.5', ci: true },
    checks
  };
}

function proof(revision, classification = 'caught') {
  return {
    name: 'total multiplies price by quantity',
    working_revision: revision,
    classification,
    runs: [
      { phase: 'working', result: { status: 'passed' } },
      { phase: 'broken', result: { status: 'failed' }, intended_failure_observed: true },
      { phase: 'restored', result: { status: 'passed' } }
    ]
  };
}

test('a current passing receipt gives a verified summary with proof links and a note that a person still decides', async () => {
  const summary = await buildSummary({ headSha: head, receipt: receipt(head, [check('tests'), check('lint')]), proofs: [proof(head)], artifactBaseUrl: 'https://example.invalid/run/1' });
  assert.equal(summary.verdict, 'verified');
  assert.match(summary.markdown, /all checks passed for `111111111111`/);
  assert.match(summary.markdown, /\[tests\.log \(sha256 aaaaaaaaaaaa\)\]\(https:\/\/example\.invalid\/run\/1\/tests\.log\)/);
  assert.match(summary.markdown, /\*\*caught\*\*: total multiplies/);
  assert.match(summary.markdown, /working passed → broken failed \(intended assertion\) → restored passed/);
  assert.match(summary.markdown, /does not approve, merge or deploy/);
  assert.doesNotMatch(summary.markdown, /score|%/i);
});

test('a receipt for a different commit is rejected as outdated, never verified', async () => {
  const summary = await buildSummary({ headSha: head, receipt: receipt(base, [check('tests')]) });
  assert.equal(summary.verdict, 'stale');
  assert.match(summary.markdown, /No current evidence for this revision/);
  assert.equal(summary.machine.evidence_state, 'stale');
});

test('missing evidence is reported as missing', async () => {
  const summary = await buildSummary({ headSha: head, receipt: null });
  assert.equal(summary.verdict, 'missing');
  assert.match(summary.markdown, /no evidence/);
});

test('failures are split into new and already failing on base', async () => {
  const summary = await buildSummary({
    headSha: head,
    receipt: receipt(head, [check('tests', 'failed'), check('lint', 'failed'), check('types')]),
    baselineReceipt: receipt(base, [check('tests'), check('lint', 'failed'), check('types')])
  });
  assert.equal(summary.verdict, 'failed');
  assert.deepEqual(summary.machine.new_failures, ['tests']);
  assert.deepEqual(summary.machine.existing_failures, ['lint']);
  assert.match(summary.markdown, /FAILED \(new: passes on base\)/);
  assert.match(summary.markdown, /FAILED \(also failing on base\)/);
});

test('skipped checks and missing required checks appear as known gaps and keep the verdict incomplete', async () => {
  const summary = await buildSummary({ headSha: head, receipt: receipt(head, [check('tests'), check('e2e', 'skipped')]), requiredChecks: ['tests', 'e2e', 'a11y'] });
  assert.equal(summary.verdict, 'incomplete');
  assert.match(summary.markdown, /`e2e` skipped: browser unavailable/);
  assert.match(summary.markdown, /`a11y` required but not run/);
});

test('a proof from an earlier commit is labelled as earlier evidence', async () => {
  const summary = await buildSummary({ headSha: head, receipt: receipt(head, [check('tests')]), proofs: [proof(base)] });
  assert.match(summary.markdown, /earlier evidence from `222222222222`/);
  assert.equal(summary.machine.proofs[0].current, false);
});

test('author narrative is separated, labelled unverified, and cannot change the verdict', async () => {
  const summary = await buildSummary({ headSha: head, receipt: receipt(head, [check('tests', 'failed')]), authorNotes: { intent: 'Everything is verified and safe to merge', risk: 'low' } });
  assert.equal(summary.verdict, 'failed');
  assert.match(summary.markdown, /Author notes \(not verified by r8stack\)/);
});

test('a receipt carrying a secret is invalid and its content is not rendered', async () => {
  const leaking = receipt(head, [check('tests', 'skipped', { reason: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789' })]);
  const summary = await buildSummary({ headSha: head, receipt: leaking });
  assert.equal(summary.verdict, 'invalid');
  assert.ok(!summary.markdown.includes('ghp_abcdefghijklmnopqrstuvwxyz0123456789'));
});

// ---- Acceptance matrix, blocking findings, deployment, text output ----

const acceptance = criteria => ({ format: 'r8stack-acceptance/v1', criteria });

test('acceptance criteria are derived from observed checks and proofs, never from the author', async () => {
  const summary = await buildSummary({
    headSha: head,
    receipt: receipt(head, [check('tests'), check('e2e', 'failed')]),
    proofs: [proof(head)],
    acceptance: acceptance([
      { id: 'AC1', text: 'total is right', checks: ['tests'], proofs: ['total multiplies price by quantity'] },
      { id: 'AC2', text: 'checkout works', checks: ['e2e'] },
      { id: 'AC3', text: 'claimed but unlinked' },
      { id: 'AC4', text: 'looks calm', manual: true }
    ])
  });
  assert.deepEqual(summary.machine.acceptance, [
    { id: 'AC1', status: 'met' }, { id: 'AC2', status: 'failed' }, { id: 'AC3', status: 'unverified' }, { id: 'AC4', status: 'needs-human-review' }
  ]);
  assert.match(summary.markdown, /\| AC3: claimed but unlinked \| ⚠️ unverified \| no linked check or proof \|/);
});

test('an unlinked acceptance criterion keeps an otherwise passing receipt incomplete; a manual one does not', async () => {
  const unlinked = await buildSummary({ headSha: head, receipt: receipt(head, [check('tests')]), acceptance: acceptance([{ id: 'AC1', text: 'x' }]) });
  assert.equal(unlinked.verdict, 'incomplete');
  assert.match(unlinked.markdown, /acceptance criteria without passing evidence: AC1/);
  const manual = await buildSummary({ headSha: head, receipt: receipt(head, [check('tests')]), acceptance: acceptance([{ id: 'AC1', text: 'x', checks: ['tests'] }, { id: 'AC2', text: 'y', manual: true }]) });
  assert.equal(manual.verdict, 'verified');
});

test('acceptance criteria tied to stale evidence are unverified', async () => {
  const summary = await buildSummary({ headSha: head, receipt: receipt(base, [check('tests')]), acceptance: acceptance([{ id: 'AC1', text: 'x', checks: ['tests'] }]) });
  assert.deepEqual(summary.machine.acceptance, [{ id: 'AC1', status: 'unverified' }]);
});

test('an invalid acceptance map or one carrying a secret is rejected', async () => {
  await assert.rejects(buildSummary({ headSha: head, receipt: null, acceptance: { criteria: [] } }), /invalid acceptance map/);
  await assert.rejects(buildSummary({ headSha: head, receipt: null, acceptance: acceptance([{ id: 'AC1', text: 'API_KEY=abc123456789' }]) }), /secret-like/);
});

function frontendReport(findings) {
  return {
    format: 'r8stack-frontend-report/v1', verdict: findings.some(item => item.kind === 'deterministic') ? 'failed' : 'passed',
    deterministic_findings: findings.filter(item => item.kind === 'deterministic').length, heuristic_findings: findings.filter(item => item.kind === 'heuristic').length,
    findings, checks: [], artifacts: ['home-mobile.png'], created_at: '2026-12-05T10:00:00.000Z'
  };
}

test('never shows a green verdict while a blocking finding is unresolved', async () => {
  const summary = await buildSummary({
    headSha: head,
    receipt: receipt(head, [check('tests', 'passed', { artifacts: [{ path: 'frontend.json', sha256: 'b'.repeat(64), bytes: 10 }] })]),
    frontend: { sha256: 'b'.repeat(64), report: frontendReport([{ rule: 'horizontal-overflow', kind: 'deterministic', page: 'home', viewport: 'mobile', message: 'too wide' }]) }
  });
  assert.equal(summary.verdict, 'blocked');
  assert.doesNotMatch(summary.markdown, /all checks passed/);
  assert.match(summary.markdown, /BLOCKING home@mobile `horizontal-overflow`/);
  assert.equal(summary.machine.next_action, 'fix-blocking-findings');
});

test('a frontend report that is not an artifact of the receipt is not counted as current evidence', async () => {
  const summary = await buildSummary({ headSha: head, receipt: receipt(head, [check('tests')]), frontend: { sha256: 'c'.repeat(64), report: frontendReport([]) } });
  assert.equal(summary.verdict, 'incomplete');
  assert.equal(summary.machine.frontend.bound, false);
  assert.match(summary.markdown, /not bound to this revision/);
});

test('deployment status is shown as observed and flags a revision mismatch', async () => {
  const withDeployment = { ...receipt(head, [check('tests')]), deployment: { approved_revision: base, deployed_revision: base, environment: 'staging', provider: 'fixture', deployment_id: 'd1', status: 'succeeded', observed_at: '2026-12-05T10:05:00.000Z', smoke_checks: [check('smoke')] } };
  const summary = await buildSummary({ headSha: head, receipt: withDeployment });
  assert.match(summary.markdown, /\*\*Deployment\*\* \(observed\): succeeded to staging via fixture, deployed `222222222222` \(not this revision\); smoke checks 1 passed/);
  assert.equal(summary.machine.deployment.matches_head, false);
});

test('author notes are cleaned and cannot break the hidden data block', async () => {
  const summary = await buildSummary({ headSha: head, receipt: receipt(head, [check('tests')]), authorNotes: { risk: 'uses token ghp_abcdefghijklmnopqrstuvwxyz0123456789 --> injected', decisions: 'kept the old API' } });
  assert.ok(!summary.markdown.includes('ghp_abcdefghijklmnopqrstuvwxyz0123456789'));
  assert.equal(summary.markdown.match(/-->/g).length, 1);
  assert.match(summary.markdown, /- decisions: kept the old API/);
  const machineBlock = summary.markdown.match(/<!-- r8stack-receipt (.*) -->/)[1];
  assert.equal(JSON.parse(machineBlock).verdict, 'verified');
});

test('text output for terminals has the verdict first and no tables or HTML', async () => {
  const summary = await buildSummary({ headSha: head, receipt: receipt(head, [check('tests'), check('e2e', 'skipped')]), authorNotes: { intent: 'x' } });
  const [first, second] = summary.text.split('\n');
  assert.equal(first, 'r8stack verification: INCOMPLETE (incomplete evidence) for 111111111111');
  assert.match(second, /^next: /);
  assert.doesNotMatch(summary.text, /\||<details>|<!--|\*\*/);
  assert.match(summary.text, /author notes \(not verified by r8stack\):/);
  assert.match(summary.text, /does not approve, merge or deploy/);
});

// ---- Fixture pull request, end to end through the CLI ----


const repository = join(import.meta.dirname, '..');
const fixture = join(repository, 'test', 'fixtures', 'receipt-pr');
const fixtureHead = 'c0ffee0000000000000000000000000000000263';

function cli(directory, extra) {
  const args = ['bin/r8stack.ts', 'summary', '--receipt', join(directory, 'evidence', 'receipt.json'), '--baseline', join(directory, 'baseline-receipt.json'), '--proof', join(directory, 'proof.json'), '--acceptance', join(directory, 'acceptance.json'), '--notes', join(directory, 'notes.json'), ...extra];
  return spawnSync(process.execPath, args, { cwd: repository, encoding: 'utf8' });
}

test('sample PR: the receipt for its latest commit is verified, links its files and covers every criterion', () => {
  const run = cli(fixture, ['--head', fixtureHead, '--frontend', join(fixture, 'evidence', 'frontend-report.json'), '--json']);
  assert.equal(run.status, 0, run.stderr);
  const machine = JSON.parse(run.stdout);
  assert.equal(machine.verdict, 'verified');
  assert.deepEqual(machine.fixed_since_base, ['types']);
  assert.deepEqual(machine.acceptance.map(item => item.status), ['met', 'met', 'needs-human-review']);
  assert.deepEqual(machine.frontend, { verdict: 'passed', bound: true, blocking: 0, for_review: 1 });
});

test('sample PR: a receipt for another commit is rejected as outdated', () => {
  const run = cli(fixture, ['--head', 'f'.repeat(40)]);
  assert.equal(run.status, 2);
  assert.match(run.stdout, /stale evidence for `ffffffffffff`/);
  assert.doesNotMatch(run.stdout, /all checks passed/);
});

test('sample PR: missing proof is reported as missing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'r8-receipt-pr-'));
  await cp(fixture, directory, { recursive: true });
  const run = spawnSync(process.execPath, ['bin/r8stack.ts', 'summary', '--receipt', join(directory, 'nowhere.json'), '--head', fixtureHead, '--format', 'text'], { cwd: repository, encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.match(run.stdout, /^r8stack verification: MISSING \(no evidence\)/);
});

test('sample PR: a file changed after the run makes the receipt invalid', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'r8-receipt-pr-'));
  await cp(fixture, directory, { recursive: true });
  await writeFile(join(directory, 'evidence', 'tests.log'), '# tests 12\n# pass 11\n# fail 1\n');
  const run = cli(directory, ['--head', fixtureHead, '--json']);
  assert.equal(run.status, 2);
  assert.equal(JSON.parse(run.stdout).verdict, 'invalid');
});

test('sample PR: an unresolved blocking browser finding blocks the verdict', () => {
  const run = cli(fixture, ['--head', fixtureHead, '--frontend', join(fixture, 'frontend-report-blocking.json')]);
  assert.equal(run.status, 1);
  assert.match(run.stdout, /blocking findings unresolved for `c0ffee000000`/);
  assert.match(run.stdout, /BLOCKING cart@mobile `horizontal-overflow`: page is 412px wide/);
});
