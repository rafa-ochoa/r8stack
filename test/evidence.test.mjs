import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { assessDeployment, assessEvidence, sha256, validateCriteria, validateDeployment, validateReceiptStructure } from '../src/evidence.ts';
import { readFile } from 'node:fs/promises';

const revision = 'a'.repeat(40);
const otherRevision = 'b'.repeat(40);

function check(overrides = {}) {
  return {
    id: 'unit',
    command: ['node', '--test', 'test/a.test.mjs'],
    status: 'passed',
    exit_code: 0,
    started_at: '2026-12-05T10:00:00.000Z',
    finished_at: '2026-12-05T10:00:01.000Z',
    duration_ms: 1000,
    artifacts: [],
    ...overrides
  };
}

function receipt(overrides = {}) {
  return {
    format: 'r8stack-evidence/v1',
    source: 'runner',
    producer: { name: 'r8stack-verify', version: '0.1.0' },
    revision,
    dirty: false,
    created_at: '2026-12-05T10:00:02.000Z',
    environment: { platform: 'linux', arch: 'x64', node: 'v22.23.5', ci: false },
    checks: [check()],
    ...overrides
  };
}

test('a receipt recorded by r8stack on this exact commit, with no uncommitted changes, counts as a pass', async () => {
  const assessment = await assessEvidence(receipt(), { currentRevision: revision });
  assert.deepEqual([assessment.state, assessment.verdict, assessment.violations], ['current', 'passed', []]);
});

test('missing evidence is reported as missing, never as a pass', async () => {
  const assessment = await assessEvidence(undefined, { currentRevision: revision });
  assert.deepEqual([assessment.state, assessment.verdict], ['missing', 'incomplete']);
});

test('a receipt from a different commit is outdated and cannot pass', async () => {
  // The CLI always reports the tree state, so cover both call shapes.
  for (const currentDirty of [undefined, false]) {
    const assessment = await assessEvidence(receipt({ revision: otherRevision }), { currentRevision: revision, currentDirty });
    assert.deepEqual([assessment.state, assessment.verdict], ['stale', 'incomplete']);
  }
});

test('uncommitted changes make even a matching receipt outdated', async () => {
  const assessment = await assessEvidence(receipt(), { currentRevision: revision, currentDirty: true });
  assert.equal(assessment.state, 'stale');
  assert.equal(assessment.verdict, 'incomplete');
});

test('a receipt older than the maximum age is outdated', async () => {
  const assessment = await assessEvidence(receipt(), {
    currentRevision: revision,
    now: new Date('2026-12-06T10:00:02.000Z'),
    maxAgeMs: 60 * 60 * 1000
  });
  assert.equal(assessment.state, 'stale');
});

test('a receipt younger than the maximum age still counts', async () => {
  // Up to and including the limit, so a freshness check that rejects everything cannot pass.
  for (const now of ['2026-12-05T10:30:02.000Z', '2026-12-05T11:00:02.000Z']) {
    const assessment = await assessEvidence(receipt(), { currentRevision: revision, now: new Date(now), maxAgeMs: 60 * 60 * 1000 });
    assert.deepEqual([assessment.state, assessment.verdict, assessment.reasons], ['current', 'passed', []]);
  }
});

test('a receipt from the future is flagged as a clock problem', async () => {
  const assessment = await assessEvidence(receipt(), { currentRevision: revision, now: new Date('2026-12-05T09:58:00.000Z'), maxAgeMs: 60 * 60 * 1000 });
  assert.match(assessment.reasons.join('\n'), /in the future/);
  assert.equal(assessment.state, 'stale', 'a future date cannot count as fresh');
  // Without a maximum age too: the default assess call must not pass a receipt from 2099.
  const unbounded = await assessEvidence(receipt(), { currentRevision: revision, now: new Date('2026-12-05T09:58:00.000Z') });
  assert.equal(unbounded.state, 'stale');
  assert.notEqual(unbounded.verdict, 'passed');
  assert.match(unbounded.reasons.join('\n'), /in the future/);
  const withinTolerance = await assessEvidence(receipt(), { currentRevision: revision, now: new Date('2026-12-05T09:59:30.000Z'), maxAgeMs: 60 * 60 * 1000 });
  assert.deepEqual(withinTolerance.reasons, []);
});

test('a receipt recorded with uncommitted changes is not tied to any commit', async () => {
  const assessment = await assessEvidence(receipt({ dirty: true, dirty_paths: ['src/a.ts'] }), { currentRevision: revision });
  assert.equal(assessment.verdict, 'incomplete');
});

test('a result the agent reported itself never counts as an independent pass', async () => {
  const assessment = await assessEvidence(receipt({ source: 'agent-reported' }), { currentRevision: revision });
  assert.equal(assessment.verdict, 'incomplete');
});

test('a failed or timed-out check fails the verdict', async () => {
  const failed = await assessEvidence(receipt({ checks: [check({ status: 'failed', exit_code: 1 })] }), { currentRevision: revision });
  const timedOut = await assessEvidence(receipt({ checks: [check({ status: 'timed-out', exit_code: null, reason: 'exceeded 1000 ms' })] }), { currentRevision: revision });
  assert.equal(failed.verdict, 'failed');
  assert.equal(timedOut.verdict, 'failed');
});

test('skipped or inconclusive checks and missing required checks are incomplete', async () => {
  const skipped = await assessEvidence(receipt({ checks: [check({ status: 'skipped', exit_code: null, reason: 'browser unavailable' })] }), { currentRevision: revision });
  const missing = await assessEvidence(receipt(), { currentRevision: revision, requiredChecks: ['unit', 'lint'] });
  assert.equal(skipped.verdict, 'incomplete');
  assert.equal(missing.verdict, 'incomplete');
  assert.match(missing.reasons.join('\n'), /lint/);
});

test('self-contradicting receipts are invalid: a pass with a failing exit code, an unexplained skip, a shortened commit id', () => {
  assert.ok(validateReceiptStructure(receipt({ checks: [check({ exit_code: 2 })] })).some(v => v.includes('exit_code 0')));
  assert.ok(validateReceiptStructure(receipt({ checks: [check({ status: 'skipped', exit_code: null })] })).some(v => v.includes('reason')));
  assert.ok(validateReceiptStructure(receipt({ revision: 'abc123' })).some(v => v.startsWith('revision')));
});

test('a receipt containing a secret-like value is rejected', () => {
  const violations = validateReceiptStructure(receipt({ checks: [check({ reason: 'GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz123456' })] }));
  assert.ok(violations.some(v => v.includes('secret-like')));
});

test('saved files (logs, screenshots) must match the fingerprints in the receipt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'r8-evidence-'));
  await writeFile(join(root, 'unit.log'), 'ok\n');
  const artifact = { path: 'unit.log', sha256: sha256('ok\n'), bytes: 3 };
  const good = await assessEvidence(receipt({ checks: [check({ artifacts: [artifact] })] }), { currentRevision: revision, artifactRoot: root });
  assert.equal(good.verdict, 'passed');

  await writeFile(join(root, 'unit.log'), 'tampered\n');
  const tampered = await assessEvidence(receipt({ checks: [check({ artifacts: [artifact] })] }), { currentRevision: revision, artifactRoot: root });
  assert.equal(tampered.state, 'invalid');

  assert.ok(validateReceiptStructure(receipt({ checks: [check({ artifacts: [{ ...artifact, path: '../outside.log' }] })] })).some(v => v.includes('inside the artifact root')));
});

test('a deployment receipt rejects a deployed revision that differs from the approved one', () => {
  const deployment = {
    approved_revision: revision,
    deployed_revision: otherRevision,
    environment: 'preview',
    provider: 'example',
    deployment_id: 'dpl_123',
    status: 'succeeded',
    observed_at: '2026-12-05T11:00:00.000Z',
    smoke_checks: []
  };
  assert.ok(validateDeployment(deployment).some(v => v.includes('does not match')));
  assert.deepEqual(validateDeployment({ ...deployment, deployed_revision: revision }), []);
  assert.deepEqual(validateDeployment({ ...deployment, status: 'pending', deployed_revision: null, deployment_id: null }), []);
  assert.ok(validateDeployment({ ...deployment, status: 'succeeded', deployment_id: null, deployed_revision: revision }).some(v => v.includes('deployment_id')));
});

function criterion(overrides = {}) {
  return { id: 'PER-257.AC1', expected: 'Stale evidence is rejected', verifiers: ['unit'], artifacts: [], status: 'passed', ...overrides };
}

function deploymentReceipt(overrides = {}) {
  return {
    approved_revision: revision,
    deployed_revision: revision,
    environment: 'preview',
    provider: 'example',
    deployment_id: 'dpl_123',
    status: 'succeeded',
    observed_at: '2026-12-05T11:00:00.000Z',
    smoke_checks: [check({ id: 'health', command: ['curl', '-fsS', 'https://preview.example.test/health'] })],
    ...overrides
  };
}

test('when every acceptance criterion passes, the verdict stays a pass and lists each criterion', async () => {
  const assessment = await assessEvidence(receipt({ criteria: [criterion()] }), { currentRevision: revision, requiredCriteria: ['PER-257.AC1'] });
  assert.equal(assessment.verdict, 'passed');
  assert.deepEqual(assessment.criteria, [{ id: 'PER-257.AC1', status: 'passed' }]);
});

test('a required criterion without evidence blocks a passing verdict', async () => {
  const withoutMatrix = await assessEvidence(receipt(), { currentRevision: revision, requiredCriteria: ['PER-257.AC1'] });
  const otherCriterion = await assessEvidence(receipt({ criteria: [criterion({ id: 'PER-257.AC2' })] }), { currentRevision: revision, requiredCriteria: ['PER-257.AC1'] });
  for (const assessment of [withoutMatrix, otherCriterion]) {
    assert.equal(assessment.verdict, 'incomplete');
    assert.match(assessment.reasons.join('\n'), /PER-257\.AC1/);
  }
});

test('an outdated proof cannot verify a required criterion', async () => {
  const assessment = await assessEvidence(receipt({ revision: otherRevision, criteria: [criterion()] }), { currentRevision: revision, requiredCriteria: ['PER-257.AC1'] });
  assert.deepEqual([assessment.state, assessment.verdict], ['stale', 'incomplete']);
});

test('failed, skipped and inconclusive criteria are distinguished', async () => {
  const failingCheck = check({ id: 'e2e', status: 'failed', exit_code: 1 });
  const failed = await assessEvidence(receipt({ checks: [check(), failingCheck], criteria: [criterion({ verifiers: ['e2e'], status: 'failed', reason: 'assertion failed' })] }), { currentRevision: revision });
  const skipped = await assessEvidence(receipt({ criteria: [criterion({ status: 'skipped', reason: 'no browser in this environment' })] }), { currentRevision: revision });
  const inconclusive = await assessEvidence(receipt({ criteria: [criterion({ status: 'inconclusive', reason: 'the test passes but does not exercise the expired path' })] }), { currentRevision: revision });
  assert.equal(failed.verdict, 'failed');
  assert.equal(skipped.verdict, 'incomplete');
  assert.equal(inconclusive.verdict, 'incomplete');
  assert.match(inconclusive.reasons.join('\n'), /PER-257\.AC1 \(inconclusive\)/);
});

test('a criterion pointing at a check that does not exist invalidates the receipt', async () => {
  const unknownCheck = validateCriteria([criterion({ verifiers: ['lint'] })], [check()]);
  assert.ok(unknownCheck.some(v => v.includes('lint, which is not a check')));

  const unrecordedArtifact = validateCriteria([criterion({ artifacts: ['coverage.json'] })], [check()]);
  assert.ok(unrecordedArtifact.some(v => v.includes('coverage.json')));

  const overclaim = validateCriteria([criterion()], [check({ status: 'skipped', exit_code: null, reason: 'no browser' })]);
  assert.ok(overclaim.some(v => v.includes('claims passed but its verifiers observed skipped')));

  const duplicate = validateCriteria([criterion(), criterion()], [check()]);
  assert.ok(duplicate.some(v => v.includes('must be unique')));

  const unstableId = validateCriteria([criterion({ id: 'the stale one' })], [check()]);
  assert.ok(unstableId.some(v => v.includes('stable identifier')));

  const noVerifier = validateCriteria([criterion({ verifiers: [] })], [check()]);
  assert.ok(noVerifier.some(v => v.includes('at least one check')));

  const unexplained = validateCriteria([criterion({ status: 'inconclusive' })], [check()]);
  assert.ok(unexplained.some(v => v.includes('reason')));

  const assessment = await assessEvidence(receipt({ criteria: [criterion({ verifiers: ['lint'] })] }), { currentRevision: revision });
  assert.deepEqual([assessment.state, assessment.verdict], ['invalid', 'incomplete']);
});

test('criteria can be proven by post-deploy checks and by saved files', () => {
  const artifact = { path: 'unit.log', sha256: sha256('ok\n'), bytes: 3 };
  const value = receipt({
    checks: [check({ artifacts: [artifact] })],
    deployment: deploymentReceipt(),
    criteria: [criterion({ artifacts: ['unit.log'] }), criterion({ id: 'PER-257.AC2', expected: 'Preview answers its health check', verifiers: ['smoke:health'] })]
  });
  assert.deepEqual(validateReceiptStructure(value), []);
});

test('deployment receipts are assessed separately and distinguish every state', () => {
  assert.deepEqual(assessDeployment(deploymentReceipt(), revision), { status: 'succeeded', verdict: 'passed', reasons: [] });
  assert.equal(assessDeployment(deploymentReceipt({ status: 'failed' }), revision).verdict, 'failed');
  assert.equal(assessDeployment(deploymentReceipt({ smoke_checks: [check({ id: 'health', status: 'failed', exit_code: 22 })] }), revision).verdict, 'failed');
  for (const status of ['pending', 'skipped', 'inconclusive']) {
    const assessment = assessDeployment(deploymentReceipt({ status, deployed_revision: null, deployment_id: null }), revision);
    assert.equal(assessment.verdict, 'incomplete');
    assert.match(assessment.reasons.join('\n'), new RegExp(`deployment is ${status}`));
  }
  assert.match(assessDeployment(deploymentReceipt({ smoke_checks: [] }), revision).reasons.join('\n'), /no smoke or health checks/);
  assert.match(assessDeployment(deploymentReceipt({ approved_revision: otherRevision, deployed_revision: otherRevision }), revision).reasons.join('\n'), /current revision/);
});

test('a failed deployment never turns into a passing check verdict, and is reported alongside it', async () => {
  const assessment = await assessEvidence(receipt({ deployment: deploymentReceipt({ status: 'failed' }) }), { currentRevision: revision });
  assert.equal(assessment.verdict, 'passed');
  assert.equal(assessment.deployment.verdict, 'failed');
  const mismatched = await assessEvidence(receipt({ deployment: deploymentReceipt({ deployed_revision: otherRevision }) }), { currentRevision: revision });
  assert.equal(mismatched.state, 'invalid');
});

test('a receipt containing personal data is rejected, but git SSH addresses and no-reply emails are fine', () => {
  const withEmail = validateReceiptStructure(receipt({ deployment: deploymentReceipt({ environment: 'preview for jane.doe@example.com' }) }));
  assert.ok(withEmail.some(v => v.includes('personal data')));
  const sshRemote = validateReceiptStructure(receipt({ checks: [check({ command: ['git', 'ls-remote', 'git@github.com:example/app.git'] })] }));
  assert.deepEqual(sshRemote, []);
  const noReply = validateReceiptStructure(receipt({ producer: { name: 'bot noreply@example.com', version: '1' } }));
  assert.deepEqual(noReply, []);
});

test('the documented example receipt is valid and supports a pass for its revision', async () => {
  const example = JSON.parse(await readFile(new URL('../examples/evidence/receipt-with-criteria.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateReceiptStructure(example), []);
  const assessment = await assessEvidence(example, { currentRevision: example.revision, requiredChecks: ['unit'], requiredCriteria: ['PER-257.AC1', 'PER-257.AC2'], artifactRoot: new URL('../examples/evidence/', import.meta.url).pathname });
  assert.equal(assessment.verdict, 'passed');
  assert.equal(assessment.deployment.verdict, 'passed');
});
