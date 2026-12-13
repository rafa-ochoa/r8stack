import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { assessFeasibility, capabilityHash, renderFeasibilityCard, renderFeasibilityHtml, validateFeasibility } from '../src/feasibility.ts';

const root = join(import.meta.dirname, '..');
const requirements = JSON.parse(await readFile(join(root, 'examples/requirements/recording-lifecycle.json'), 'utf8'));
const record = JSON.parse(await readFile(join(root, 'examples/feasibility/recording-lifecycle.feasibility.json'), 'utf8'));
// The device proofs below come from the native prototype at commit aaaa…
record.alternatives.find(alternative => alternative.id === 'native').prototype_revision = 'a'.repeat(40);
const clone = value => structuredClone(value);
const now = new Date('2026-12-11T00:00:00Z');
const cell = (report, capability, alternative, target) => report.cells.find(item => item.capability === capability && item.alternative === alternative && item.target === target);

// The owner answers both questions and approves the refined record.
function decided(lock) {
  const value = clone(requirements);
  for (const [id, answer] of [['Q-LOCK', lock], ['Q-LIMIT', '30 minutes']]) Object.assign(value.questions.find(q => q.id === id), { status: 'answered', answer, answered_by: 'Rafa Ochoa', answered_at: '2026-12-10' });
  value.approved = { by: 'Rafa Ochoa', at: '2026-12-10' };
  return value;
}
const capability = (reqs, id) => reqs.capabilities.find(cap => cap.id === id);
function deviceProof(reqs, overrides = {}) {
  return {
    id: 'P-DEVICE', capability: 'CAP-RECORD-BACKGROUND', alternative: 'native', target: 'ios-26', intent: { 'Q-LOCK': 'continue' },
    environment: { kind: 'real-device', platform: 'ios', os_version: '26.1', device: 'iPhone 16' },
    revision: 'a'.repeat(40), requirements_sha256: capabilityHash(capability(reqs, 'CAP-RECORD-BACKGROUND')),
    dependencies: { 'ios-sdk': '26', 'android-target-sdk': '36' },
    steps: ['record', 'lock for 2 minutes', 'unlock', 'stop'], expected: 'saved audio covers the locked time', observed: 'saved 2:03 for 2:03 of wall time',
    outcome: 'pass', artifacts: [], limitations: [], recorded_at: '2026-12-10T12:00:00Z', ...overrides
  };
}

test('the example: with Q-LOCK open every critical cell is inconclusive and only research and prototypes are allowed', () => {
  const report = assessFeasibility(record, requirements, { now });
  assert.deepEqual(report.violations, []);
  assert.equal(report.intent.approved, false);
  assert.deepEqual(report.intent.open_questions, ['Q-LOCK', 'Q-LIMIT']);
  assert.equal(report.decision.production, 'blocked');
  assert.ok(report.decision.allowed_now.includes('research'));
  assert.ok(report.decision.blocked_scope.includes('paths: src/recorder/**'));
  assert.ok(report.cells.filter(item => item.capability !== 'CAP-WAVEFORM').every(item => item.gate === 'INCONCLUSIVE'));
  assert.ok(report.cells.filter(item => item.capability === 'CAP-WAVEFORM').every(item => item.gate === 'NOT APPLICABLE'));
});

test('a desktop-browser proof never proves phone lifecycle behaviour, even when it passed', () => {
  const report = assessFeasibility(record, decided('stop-and-save'), { now });
  const persist = cell(report, 'CAP-RECORD-PERSIST', 'pwa', 'android-16');
  assert.equal(persist.gate, 'INCONCLUSIVE');
  assert.ok(persist.reasons.some(reason => reason.includes('desktop-browser proof') && reason.includes('17 of 17 chunks')));
});

test('if recording must continue, the documented iOS limitation blocks the web app; if it stops and saves, the limitation does not apply', () => {
  const continuing = assessFeasibility(record, decided('continue'), { now });
  const pwaIos = cell(continuing, 'CAP-RECORD-BACKGROUND', 'pwa', 'ios-26');
  assert.equal(pwaIos.gate, 'BLOCKED');
  assert.ok(pwaIos.reasons.some(reason => reason.includes('documented limitation') && reason.includes('accessed 2026-12-10')));
  const nativeIos = cell(continuing, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26');
  assert.equal(nativeIos.gate, 'INCONCLUSIVE');
  assert.ok(nativeIos.reasons.some(reason => reason.includes('availability is not behavioural reliability')));
  const stopping = assessFeasibility(record, decided('stop-and-save'), { now });
  assert.equal(cell(stopping, 'CAP-RECORD-BACKGROUND', 'pwa', 'ios-26').gate, 'INCONCLUSIVE');
});

test('a real-device pass proves the cell; a simulator pass does not; a real-device failure blocks', () => {
  const reqs = decided('continue');
  const pass = assessFeasibility({ ...record, proofs: [deviceProof(reqs)] }, reqs, { now });
  assert.equal(cell(pass, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'PASS');
  const simulator = assessFeasibility({ ...record, proofs: [deviceProof(reqs, { environment: { kind: 'simulator', platform: 'ios', os_version: '26.1' } })] }, reqs, { now });
  assert.equal(cell(simulator, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'INCONCLUSIVE');
  const fail = assessFeasibility({ ...record, proofs: [deviceProof(reqs, { outcome: 'fail', observed: 'capture stopped after 40 s' })] }, reqs, { now });
  const failed = cell(fail, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26');
  assert.equal(failed.gate, 'BLOCKED');
  assert.ok(failed.reasons.some(reason => reason.includes('capture stopped after 40 s')));
});

test('a proof goes stale when its capability, dependencies, OS major version or intent answer change, and only that capability is affected', () => {
  const reqs = decided('continue');
  const persist = deviceProof(reqs, { id: 'P-PERSIST', capability: 'CAP-RECORD-PERSIST', intent: {}, requirements_sha256: capabilityHash(capability(reqs, 'CAP-RECORD-PERSIST')) });
  const proofs = [deviceProof(reqs), persist];
  const changed = clone(reqs);
  capability(changed, 'CAP-RECORD-BACKGROUND').acceptance[0].text = 'Saved audio covers the time within 1 second.';
  const report = assessFeasibility({ ...record, proofs }, changed, { now });
  assert.equal(cell(report, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'INCONCLUSIVE');
  assert.ok(cell(report, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes("capability's requirements changed")));
  assert.equal(cell(report, 'CAP-RECORD-PERSIST', 'native', 'ios-26').gate, 'PASS', 'the other capability keeps its proof');
  const deps = assessFeasibility({ ...record, proofs }, reqs, { now, currentDependencies: { native: { 'ios-sdk': '27', 'android-target-sdk': '36' } } });
  assert.ok(cell(deps, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes('dependencies changed (ios-sdk)')));
  const os = assessFeasibility({ ...record, proofs: [deviceProof(reqs, { environment: { kind: 'real-device', platform: 'ios', os_version: '18.6' } })] }, reqs, { now });
  assert.ok(cell(os, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes('proved on OS 18.6')));
  const intent = assessFeasibility({ ...record, proofs: [deviceProof(reqs, { intent: { 'Q-LOCK': 'stop-and-save' } })] }, reqs, { now });
  assert.ok(cell(intent, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes('not the approved answer')));
});

test('an exception by a person is reported as EXCEPTED, never PASS; agents, long or expired exceptions do not count', () => {
  const reqs = decided('continue');
  const exception = { id: 'X-1', capability: 'CAP-RECORD-BACKGROUND', alternative: 'native', target: 'ios-26', scope: 'internal beta only', rationale: 'device lab booked for next week', approved_by: 'Rafa Ochoa', approved_at: '2026-12-10', expires_at: '2026-12-24' };
  const report = assessFeasibility({ ...record, exceptions: [exception] }, reqs, { now });
  assert.equal(cell(report, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'EXCEPTED');
  assert.ok(cell(report, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes('not a proof')));
  assert.ok(validateFeasibility({ ...record, exceptions: [{ ...exception, approved_by: 'Claude' }] }, reqs).some(item => item.includes('approved by an agent')));
  assert.ok(validateFeasibility({ ...record, exceptions: [{ ...exception, expires_at: '2027-06-01' }] }, reqs).some(item => item.includes('within 60 days')));
  const expired = assessFeasibility({ ...record, exceptions: [exception] }, reqs, { now: new Date('2027-01-05') });
  assert.equal(cell(expired, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'INCONCLUSIVE');
});

test('the record must compare at least two alternatives with dated documentation', () => {
  const one = { ...record, alternatives: [record.alternatives[0]] };
  assert.ok(validateFeasibility(one, requirements).some(item => item.includes('at least two')));
  const undated = clone(record);
  delete undated.alternatives[1].docs[0].accessed_at;
  assert.ok(validateFeasibility(undated, requirements).some(item => item.includes('documentation is dated')));
  const accepted = clone(record);
  accepted.adr.status = 'accepted';
  assert.ok(validateFeasibility(accepted, requirements).some(item => item.includes('not approved')));
});

test('production is allowed only for the recommended alternative once every critical cell has a real-device pass', () => {
  const reqs = decided('continue');
  const proofs = [];
  for (const cap of ['CAP-RECORD-BACKGROUND', 'CAP-RECORD-PERSIST']) for (const [target, platform] of [['ios-26', 'ios'], ['android-16', 'android']]) {
    proofs.push(deviceProof(reqs, { id: `P-${cap}-${target}`, capability: cap, target, environment: { kind: 'real-device', platform, os_version: target.split('-')[1] }, requirements_sha256: capabilityHash(capability(reqs, cap)) }));
  }
  const report = assessFeasibility({ ...record, proofs, recommendation: { alternative: 'native', rationale: 'recording must continue with the screen locked' } }, reqs, { now });
  assert.equal(report.decision.production, 'allowed', JSON.stringify(report.alternatives));
  assert.deepEqual(report.capabilities.find(cap => cap.id === 'CAP-RECORD-BACKGROUND'), { id: 'CAP-RECORD-BACKGROUND', criticality: 'must', gate: 'PASS', alternative: 'native' });
  assert.equal(report.alternatives.find(item => item.alternative === 'pwa').production, 'blocked');
  // What the contract reads never passes without one recommended architecture and an approved intent.
  const unrecommended = assessFeasibility({ ...record, proofs }, reqs, { now });
  assert.ok(unrecommended.capabilities.every(cap => cap.gate !== 'PASS'), JSON.stringify(unrecommended.capabilities));
  const unapproved = clone(reqs);
  delete unapproved.approved;
  const noIntent = assessFeasibility({ ...record, proofs, recommendation: { alternative: 'native', rationale: 'r' } }, unapproved, { now });
  assert.ok(noIntent.capabilities.every(cap => cap.gate !== 'PASS'), JSON.stringify(noIntent.capabilities));
});

test('r8stack feasibility writes JSON, Markdown and a static HTML matrix, and exits 2 while production is blocked', async () => {
  const out = await mkdtemp(join(tmpdir(), 'r8stack-feasibility-'));
  try {
    const run = spawnSync(process.execPath, ['bin/r8stack.ts', 'feasibility', '--record', 'examples/feasibility/recording-lifecycle.feasibility.json', '--out', out], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stdout, /production blocked/);
    assert.match(run.stdout, /open Q-LOCK/);
    const report = JSON.parse(await readFile(join(out, 'report.json'), 'utf8'));
    assert.equal(report.format, 'r8stack-feasibility/v1');
    const html = await readFile(join(out, 'report.html'), 'utf8');
    assert.ok(!/<script/i.test(html));
    assert.match(html, /Capability matrix/);
    assert.match(await readFile(join(out, 'report.md'), 'utf8'), /accessed 2026-12-10/);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
  assert.ok(!/<script/i.test(renderFeasibilityHtml(assessFeasibility(record, requirements, { now }), record, requirements)));
});

// PER-263 receipt card, rendered from the PER-398 report.
test('the short receipt card shows the gate per capability, keeps docs apart from proofs and has no confidence score', () => {
  const report = assessFeasibility(record, decided('stop-and-save'), { now });
  const card = renderFeasibilityCard(report, record);
  for (const text of [card.markdown, card.text]) {
    assert.match(text, new RegExp(`production ${report.decision.production.toUpperCase()}`));
    for (const cap of report.capabilities) assert.ok(text.includes(cap.id), cap.id);
    assert.ok(!/confidence:|score:/i.test(text));
  }
  assert.match(card.markdown, /\| Capability \| Criticality \| Gate \| Why \|/);
  assert.match(card.markdown, /Documentation claims are not device evidence/);
  const undecided = renderFeasibilityCard(assessFeasibility(record, requirements, { now }), record);
  assert.match(undecided.text, /intent not approved: open Q-LOCK/);
});

test('a proof that carries a confidence score is rejected', () => {
  const scored = clone(record);
  scored.proofs[0].confidence = 0.9;
  assert.ok(validateFeasibility(scored, requirements).some(item => /confidence score/.test(item)));
});

test('r8stack feasibility --format text prints the short card', async () => {
  const out = await mkdtemp(join(tmpdir(), 'r8stack-feasibility-card-'));
  try {
    const run = spawnSync(process.execPath, ['bin/r8stack.ts', 'feasibility', '--record', 'examples/feasibility/recording-lifecycle.feasibility.json', '--out', out, '--format', 'text'], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stdout, /^feasibility: production BLOCKED/);
    assert.match(run.stdout, /next: /);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('a proof made on another prototype commit, or for an alternative bound to none, is stale (PER-263)', () => {
  const reqs = decided('continue');
  const other = assessFeasibility({ ...record, proofs: [deviceProof(reqs, { revision: 'b'.repeat(40) })] }, reqs, { now });
  assert.equal(cell(other, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'INCONCLUSIVE');
  assert.ok(cell(other, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes('observed on prototype bbbbbbbbbbbb, not aaaaaaaaaaaa')));
  const moved = assessFeasibility({ ...record, proofs: [deviceProof(reqs)] }, reqs, { now, prototypeRevisions: { native: 'c'.repeat(40) } });
  assert.notEqual(cell(moved, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'PASS', 'the prototype moved on since the proof');
  const unbound = clone(record);
  delete unbound.alternatives.find(alternative => alternative.id === 'native').prototype_revision;
  const loose = assessFeasibility({ ...unbound, proofs: [deviceProof(reqs)] }, reqs, { now });
  assert.ok(cell(loose, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes('names no prototype_revision')));
  assert.ok(validateFeasibility({ ...record, alternatives: record.alternatives.map(item => ({ ...item, prototype_revision: 'abc' })) }, reqs).some(v => v.includes('prototype_revision must be')));
});

test('a proof older than the age limit is stale; a target can set a shorter limit (PER-263)', () => {
  const reqs = decided('continue');
  const fresh = assessFeasibility({ ...record, proofs: [deviceProof(reqs)] }, reqs, { now });
  assert.equal(cell(fresh, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'PASS');
  const old = assessFeasibility({ ...record, proofs: [deviceProof(reqs, { recorded_at: '2026-08-01T00:00:00Z' })] }, reqs, { now });
  assert.equal(cell(old, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'INCONCLUSIVE');
  assert.ok(cell(old, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes('older than 90 days')));
  const strict = clone(record);
  strict.targets.find(target => target.id === 'ios-26').max_proof_age_days = 7;
  const week = assessFeasibility({ ...strict, proofs: [deviceProof(reqs, { recorded_at: '2026-11-30T00:00:00Z' })] }, reqs, { now });
  assert.ok(cell(week, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes('older than 7 days')));
  assert.ok(validateFeasibility({ ...record, max_proof_age_days: 0 }, reqs).some(v => v.includes('max_proof_age_days')));
  const future = assessFeasibility({ ...record, proofs: [deviceProof(reqs, { recorded_at: '2099-01-01T00:00:00Z' })] }, reqs, { now });
  assert.equal(cell(future, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'INCONCLUSIVE', 'a proof dated in the future is not fresh');
  assert.ok(cell(future, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes('in the future')));
});

test('an on-device proof from another platform does not prove the target', () => {
  const reqs = decided('continue');
  const android = assessFeasibility({ ...record, proofs: [deviceProof(reqs, { environment: { kind: 'real-device', platform: 'android', os_version: '26' } })] }, reqs, { now });
  assert.notEqual(cell(android, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').gate, 'PASS');
  assert.ok(cell(android, 'CAP-RECORD-BACKGROUND', 'native', 'ios-26').reasons.some(reason => reason.includes('proved on android, target is ios')));
});

test('an exception approved by an agent email is refused like any agent name', () => {
  const reqs = decided('continue');
  const exception = { id: 'X-2', capability: 'CAP-RECORD-BACKGROUND', alternative: 'native', scope: 'beta', rationale: 'r', approved_by: 'noreply@anthropic.com', approved_at: '2026-12-10', expires_at: '2026-12-20' };
  assert.ok(validateFeasibility({ ...record, exceptions: [exception] }, reqs).some(v => v.includes('approved by an agent')));
});

test('an emulator of another platform, a desktop browser or a mock never proves a phone target', () => {
  const reqs = decided('continue');
  // A capability that asks only for an automated test, not a real device.
  const relaxed = clone(reqs);
  capability(relaxed, 'CAP-RECORD-PERSIST').evidence = ['automated-test'];
  const persist = overrides => deviceProof(relaxed, { id: 'P-PERSIST', capability: 'CAP-RECORD-PERSIST', intent: {}, requirements_sha256: capabilityHash(capability(relaxed, 'CAP-RECORD-PERSIST')), ...overrides });
  const androidEmulator = assessFeasibility({ ...record, proofs: [persist({ environment: { kind: 'emulator', platform: 'android', os_version: '26' } })] }, relaxed, { now });
  assert.notEqual(cell(androidEmulator, 'CAP-RECORD-PERSIST', 'native', 'ios-26').gate, 'PASS');
  assert.ok(cell(androidEmulator, 'CAP-RECORD-PERSIST', 'native', 'ios-26').reasons.some(reason => reason.includes('proved on android, target is ios')));
  const iosSimulator = assessFeasibility({ ...record, proofs: [persist({ environment: { kind: 'simulator', platform: 'ios', os_version: '26.0' } })] }, relaxed, { now });
  assert.equal(cell(iosSimulator, 'CAP-RECORD-PERSIST', 'native', 'ios-26').gate, 'PASS', 'a simulator of the same platform is enough when no real device is required');
  const desktop = assessFeasibility({ ...record, proofs: [persist({ environment: { kind: 'desktop-browser', platform: 'linux', os_version: '24.04' } })] }, relaxed, { now });
  assert.notEqual(cell(desktop, 'CAP-RECORD-PERSIST', 'native', 'ios-26').gate, 'PASS');
});
