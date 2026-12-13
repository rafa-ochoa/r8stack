import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { assessRequirements, capabilitiesNeedingProof, findSilentDowngrades, preliminaryReview, toIntentRecord, validateRequirements } from '../src/requirements.ts';
import { validateIntent } from '../src/intent-drift.ts';

const root = join(import.meta.dirname, '..');
const load = async name => JSON.parse(await readFile(join(root, 'examples/requirements', name), 'utf8'));
const ambiguous = await load('recording-lifecycle.json');
const specified = await load('export-csv.json');
const trivial = await load('copy-fix.json');
const clone = value => structuredClone(value);
const answer = (record, id, value, by = 'Rafa Ochoa') => {
  const question = record.questions.find(item => item.id === id);
  Object.assign(question, { status: 'answered', answer: value, answered_by: by, answered_at: '2026-12-10' });
  return record;
};
const cli = (...args) => spawnSync(process.execPath, ['bin/r8stack.ts', ...args], { cwd: root, encoding: 'utf8' });

test('an ambiguous task asks one question at a time, the irreversible one first, with its recommended default', () => {
  const result = assessRequirements(ambiguous);
  assert.equal(result.outcome, 'needs-answer', JSON.stringify(result.violations));
  assert.equal(result.open_questions, 2);
  assert.equal(result.next_question.id, 'Q-LOCK');
  assert.equal(result.next_question.recommended, 'stop-and-save');
  assert.ok(result.escalations.some(item => item.includes('CAP-RECORD-BACKGROUND/S-LOCK')));
});

test('after the owner answers, the next question comes up; an agent cannot answer for the owner', () => {
  assert.equal(assessRequirements(answer(clone(ambiguous), 'Q-LOCK', 'continue')).next_question.id, 'Q-LIMIT');
  const byAgent = assessRequirements(answer(clone(ambiguous), 'Q-LOCK', 'stop-and-save', 'Claude'));
  assert.equal(byAgent.outcome, 'invalid');
  assert.ok(byAgent.violations.some(item => item.includes('only a person can answer')));
});

test('a recommended default is not an answer: an open question cannot carry one', () => {
  const record = clone(ambiguous);
  record.questions[0].answer = 'stop-and-save';
  assert.ok(validateRequirements(record).some(item => item.includes('a recommended default is not an answer')));
});

test('answered but not approved waits for approval; approved with unknown feasibility goes to the feasibility gate, not to code', () => {
  const answered = answer(answer(clone(ambiguous), 'Q-LOCK', 'continue'), 'Q-LIMIT', '30 minutes');
  assert.equal(assessRequirements(answered).outcome, 'needs-approval');
  answered.approved = { by: 'Rafa Ochoa', at: '2026-12-10' };
  const result = assessRequirements(answered);
  assert.equal(result.outcome, 'escalate');
  assert.deepEqual(capabilitiesNeedingProof(answered).map(cap => cap.id), ['CAP-RECORD-BACKGROUND', 'CAP-RECORD-PERSIST']);
  const review = preliminaryReview(answered);
  assert.equal(review.mode, 'human-escalation');
  assert.ok(review.triggers.includes('unknown-risk'));
  answered.approved = { by: 'codex', at: '2026-12-10' };
  assert.equal(assessRequirements(answered).outcome, 'invalid');
});

test('a well-specified, approved task is ready and becomes a valid intent record for drift checks', () => {
  const result = assessRequirements(specified);
  assert.equal(result.outcome, 'ready', JSON.stringify(result));
  assert.equal(result.next_question, null);
  const intent = toIntentRecord(specified, 'a'.repeat(40));
  assert.deepEqual(validateIntent(intent), []);
  assert.deepEqual(intent.criteria.map(item => item.id), ['CAP-EXPORT-CSV.AC-1', 'CAP-EXPORT-CSV.AC-2']);
  assert.equal(preliminaryReview(specified).mode, 'fresh-context');
  assert.throws(() => toIntentRecord(ambiguous, 'a'.repeat(40)), /not approved/);
});

test('a trivial change skips refinement with its reason, but cannot hide a must-have requirement', () => {
  const result = assessRequirements(trivial);
  assert.equal(result.outcome, 'skipped');
  assert.match(result.notes[0], /One string in one component/);
  const sneaky = clone(trivial);
  sneaky.capabilities = clone(specified.capabilities);
  assert.ok(validateRequirements(sneaky).some(item => item.includes('cannot add must-have capabilities')));
  const unexplained = clone(trivial);
  unexplained.change.rationale = '';
  assert.equal(assessRequirements(unexplained).outcome, 'invalid');
});

test('no silent downgrade: lowering, removing or dropping criteria needs an approved amendment', () => {
  const lowered = clone(specified);
  lowered.capabilities[0].criticality = 'should';
  assert.deepEqual(findSilentDowngrades(specified, lowered), ['CAP-EXPORT-CSV went from must to should without an approved amendment']);
  assert.equal(assessRequirements(lowered, { previous: specified }).outcome, 'invalid');
  const removed = clone(specified);
  removed.capabilities[0].acceptance.pop();
  assert.match(findSilentDowngrades(specified, removed)[0], /lost acceptance criteria AC-2/);
  lowered.amendments = [{ capability: 'CAP-EXPORT-CSV', change: 'downgraded', reason: 'export moves to a later release', approved_by: 'agent', approved_at: '2026-12-10' }];
  assert.equal(findSilentDowngrades(specified, lowered).length, 1, 'an agent cannot approve a downgrade');
  lowered.amendments[0].approved_by = 'Rafa Ochoa';
  assert.deepEqual(findSilentDowngrades(specified, lowered), []);
});

test('criteria must be measurable, must-haves need a failure case and more than documentation', () => {
  const record = clone(specified);
  record.capabilities[0].acceptance[0].text = 'The export is fast and user-friendly.';
  record.capabilities[0].scenarios = record.capabilities[0].scenarios.filter(item => item.kind !== 'failure');
  record.capabilities[0].evidence = ['documentation'];
  const violations = validateRequirements(record);
  assert.ok(violations.some(item => item.includes('not measurable')));
  assert.ok(violations.some(item => item.includes('needs at least one failure scenario')));
  assert.ok(violations.some(item => item.includes('documentation alone')));
});

test('a material change needs a risk assessment, a record of what was inspected, and no secrets', () => {
  const record = clone(specified);
  delete record.risk;
  record.inspected = [];
  record.intent += ' token ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  const violations = validateRequirements(record);
  assert.ok(violations.some(item => item.startsWith('risk is required')));
  assert.ok(violations.some(item => item.startsWith('inspected must list')));
  assert.ok(violations.some(item => item.includes('secret-like')));
});

test('r8stack clarify: exit codes per outcome, and an intent record only from an approved refinement', async () => {
  assert.equal(cli('clarify', '--record', 'examples/requirements/copy-fix.json').status, 0);
  const ask = cli('clarify', '--record', 'examples/requirements/recording-lifecycle.json');
  assert.equal(ask.status, 2);
  assert.match(ask.stdout, /next question \(2 open, one at a time\)/);
  const dir = await mkdtemp(join(tmpdir(), 'r8stack-clarify-'));
  try {
    const out = join(dir, 'intent.json');
    const ok = cli('clarify', '--record', 'examples/requirements/export-csv.json', '--intent-out', out, '--base', 'b'.repeat(40), '--json');
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).handoff.review.mode, 'fresh-context');
    assert.deepEqual(validateIntent(JSON.parse(await readFile(out, 'utf8'))), []);
    const refused = cli('clarify', '--record', 'examples/requirements/recording-lifecycle.json', '--intent-out', out, '--base', 'b'.repeat(40));
    assert.equal(refused.status, 3);
    assert.match(refused.stderr, /not approved and answered/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('definition of done: compatibility expectations are required, and a capability with too many criteria is split', () => {
  const record = clone(specified);
  delete record.compatibility;
  assert.ok(validateRequirements(record).some(item => item.startsWith('compatibility must state')));
  const big = clone(specified);
  big.capabilities[0].acceptance = Array.from({ length: 7 }, (_, i) => ({ id: `AC-${i + 1}`, text: `Row ${i + 1} has the finished date in YYYY-MM-DD.`, measure: 'unit test on the CSV writer' }));
  assert.ok(assessRequirements(big).notes.some(note => note.includes('split it into independently verifiable units')));
});
