import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { buildReviewPacket, checkApprovals, openBlockingFindings, requiredApprovals, settleFindings } from '../src/review-packet.ts';
import { assessMergeRisk } from '../src/merge-risk.ts';
import { buildReviewReport } from '../src/review-triggers.ts';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const requirements = { source: 'PER-1', text: 'Users can turn off email notifications.', acceptance_criteria: ['The toggle persists after reload'] };
const config = JSON.parse(await readFile(join(import.meta.dirname, '..', 'examples/merge-risk/review-config.json'), 'utf8'));

test('the reviewer gets requirements, the exact diff and evidence, never the implementer\'s reasoning', () => {
  const { packet, problems } = buildReviewPacket({ requirements, revision: head, base, diff: '+ toggle', evidence: { head_sha: head, verdict: 'verified' }, implementer: { rationale: 'I kept it simple', self_assessment: 'looks good', transcript: '...' } });
  assert.deepEqual(problems, []);
  assert.deepEqual(packet.excluded, ['rationale', 'self_assessment', 'transcript']);
  const text = JSON.stringify(packet);
  assert.doesNotMatch(text, /I kept it simple|looks good/);
  assert.match(packet.instructions, /not seen the implementer's reasoning/);
});

test('no packet without requirements, for evidence of another commit, or with a secret in the diff', () => {
  assert.match(buildReviewPacket({ requirements: { source: 'x', text: '', acceptance_criteria: [] }, revision: head, base, diff: '+x', evidence: null }).problems.join(), /requirements are missing/);
  assert.match(buildReviewPacket({ requirements, revision: head, base, diff: '+x', evidence: { head_sha: base } }).problems.join(), /evidence is for/);
  assert.match(buildReviewPacket({ requirements, revision: head, base, diff: '+const key = "ghp_' + 'a'.repeat(36) + '"', evidence: null }).problems.join(), /secret-like/);
});

test('a finding counts only when someone else reproduces it; otherwise it stays uncertain', () => {
  const evidence = { kind: 'reproduction', steps: ['reload'], observed: 'toggle resets', expected: 'toggle stays off' };
  const findings = [
    { id: 'F1', raised_by: 'reviewer', material: true, summary: 'toggle resets' },
    { id: 'F2', raised_by: 'reviewer', material: true, summary: 'typo' },
    { id: 'F3', raised_by: 'reviewer', material: true, summary: 'race' },
    { id: 'F4', raised_by: 'reviewer', material: false, summary: 'naming' }
  ];
  const settled = settleFindings(findings, [
    { finding_id: 'F1', by: 'maintainer', reproduced: true, evidence, note: 'reloaded twice' },
    { finding_id: 'F2', by: 'maintainer', reproduced: false, note: 'the label is correct in the diff' },
    { finding_id: 'F3', by: 'reviewer', reproduced: true, evidence, note: 'saw it once' }
  ]);
  assert.deepEqual(settled.map(item => item.disposition), ['confirmed', 'rejected', 'uncertain', 'uncertain']);
  assert.match(settled[2].reason, /only the reviewer who raised it/);
  assert.deepEqual(openBlockingFindings(settled).map(item => item.id), ['F1', 'F3']);
});

function assess(files) {
  const review = buildReviewReport({ files: files.map(path => ({ path, added_lines: [] })), config, base, head, authors: ['dev'] });
  return { review, assessment: assessMergeRisk({ revision: head, base, scope: 's', review, diff: { files, added_lines: 5, removed_lines: 1 }, evidence: { state: 'current', verdict: 'passed' } }) };
}

test('approvals scale with risk and never drop an owner the project already requires', () => {
  const docs = assess(['docs/a.md']);
  assert.equal(requiredApprovals(docs.assessment, docs.review).approvals, 1);
  assert.equal(requiredApprovals(docs.assessment, docs.review, { allow_docs_without_review: true }).approvals, 0);
  const ordinary = assess(['src/app/a.tsx']);
  const ordinaryNeed = requiredApprovals(ordinary.assessment, ordinary.review, { allow_docs_without_review: true });
  assert.deepEqual([ordinaryNeed.class, ordinaryNeed.approvals, ordinaryNeed.must_include], ['ordinary', 1, ['@repo-owner']]);
  const sensitive = assess(['src/auth/session.ts']);
  const sensitiveNeed = requiredApprovals(sensitive.assessment, sensitive.review);
  assert.deepEqual([sensitiveNeed.class, sensitiveNeed.approvals, sensitiveNeed.must_include], ['sensitive', 2, ['@security-owner']]);
});

test('the author, an agent, or an approval of another commit does not count', () => {
  const sensitive = assess(['src/auth/session.ts']);
  const need = requiredApprovals(sensitive.assessment, sensitive.review);
  const result = checkApprovals([
    { by: 'dev', revision: head, at: '2026-12-10T00:00:00Z' },
    { by: 'claude-code', revision: head, at: '2026-12-10T00:00:00Z' },
    { by: '@security-owner', revision: base, at: '2026-12-10T00:00:00Z' },
    { by: 'maintainer', revision: head, at: '2026-12-10T00:00:00Z' }
  ], need, { revision: head, authors: ['dev'], agents: config.agents });
  assert.equal(result.satisfied, false);
  assert.deepEqual(result.counted, ['maintainer']);
  assert.deepEqual(result.rejected.map(item => item.reason), ['the author cannot approve their own change', 'an agent cannot approve', `approved ${base.slice(0, 12)}, not ${head.slice(0, 12)}`]);
  assert.deepEqual(result.missing, ['1 more approval(s)', 'approval from @security-owner']);
});
