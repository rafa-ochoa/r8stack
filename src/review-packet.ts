// What an independent reviewer receives, and how its findings are settled
// (PER-326). The reviewer gets the original requirements, the exact revision
// and its diff, and the observed evidence; never the implementer's rationale,
// self-assessment or transcript, so it cannot simply agree with them. Material
// findings are independently reproduced before they count; each ends
// confirmed, rejected or uncertain. Approval needs depend on risk, and can
// only add to the controls the project already has.

import { evidenceProblem } from './independent-review.ts';
import type { Evidence } from './independent-review.ts';
import type { MergeRiskAssessment } from './merge-risk.ts';
import { findSecretLikeValues } from './redact.ts';
import { hasIdentity, looksLikeAgent, sameIdentity } from './review-triggers.ts';
import type { ReviewReport } from './review-triggers.ts';

export const PACKET_FORMAT = 'r8stack-review-packet/v1';

// Fields an implementer may try to pass along. They are dropped and listed.
const IMPLEMENTER_FIELDS = ['rationale', 'self_assessment', 'author_notes', 'transcript', 'summary_of_changes', 'confidence', 'why'] as const;

export interface PacketInput {
  requirements: { source: string; text: string; acceptance_criteria: string[] };
  revision: string;
  base: string;
  diff: string;
  evidence: Record<string, unknown> | null;   // the receipt summary's machine fields
  implementer?: Partial<Record<typeof IMPLEMENTER_FIELDS[number], unknown>> & Record<string, unknown>;
}

export interface ReviewPacket {
  format: typeof PACKET_FORMAT;
  revision: string;
  base: string;
  requirements: PacketInput['requirements'];
  diff: string;
  evidence: Record<string, unknown> | null;
  excluded: string[];
  instructions: string;
}

export function buildReviewPacket(input: PacketInput): { packet: ReviewPacket | null; problems: string[] } {
  const problems: string[] = [];
  if (!/^[0-9a-f]{40}$/.test(input.revision)) problems.push('revision must be the exact 40-character commit');
  if (typeof input.requirements?.text !== 'string' || input.requirements.text.trim() === '') problems.push('the original requirements are missing; a reviewer cannot judge a diff against nothing');
  if (!Array.isArray(input.requirements?.acceptance_criteria) || input.requirements.acceptance_criteria.length === 0) problems.push('acceptance criteria are missing');
  if (typeof input.diff !== 'string' || input.diff.trim() === '') problems.push('the diff is empty');
  const evidenceRevision = (input.evidence as { head_sha?: unknown } | null)?.head_sha;
  if (input.evidence !== null && evidenceRevision !== undefined && evidenceRevision !== input.revision) problems.push(`the evidence is for ${String(evidenceRevision).slice(0, 12)}, not ${input.revision.slice(0, 12)}`);
  const secrets = findSecretLikeValues(`${input.requirements?.text ?? ''}\n${input.diff ?? ''}`);
  if (secrets.length > 0) problems.push(`secret-like values (${secrets.join(', ')}); nothing is sent to the reviewer`);
  const excluded = Object.keys(input.implementer ?? {}).sort();
  if (problems.length > 0) return { packet: null, problems };
  return {
    packet: {
      format: PACKET_FORMAT,
      revision: input.revision,
      base: input.base,
      requirements: input.requirements,
      diff: input.diff,
      evidence: input.evidence,
      excluded,
      instructions: 'Review this exact revision against the requirements and acceptance criteria. You have not seen the implementer\'s reasoning on purpose. Report each finding with evidence (a failing test, reproduction steps, or a cited invariant with file and line). Do not approve, merge or push.'
    },
    problems
  };
}

export type Disposition = 'confirmed' | 'rejected' | 'uncertain';

export interface RaisedFinding { id: string; raised_by: string; material: boolean; summary: string; evidence?: Evidence }
export interface Reproduction { finding_id: string; by: string; reproduced: boolean; evidence?: Evidence; note: string }
export interface SettledFinding { id: string; material: boolean; disposition: Disposition; reason: string }

// A finding is confirmed only when someone other than the reviewer who raised
// it reproduced it with checkable evidence; rejected only when a reproduction
// attempt failed and says why; otherwise it stays uncertain. A material
// uncertain finding stays open: it is not dropped and not counted as a defect.
export function settleFindings(findings: RaisedFinding[], reproductions: Reproduction[]): SettledFinding[] {
  return findings.map(finding => {
    const attempts = reproductions.filter(item => item.finding_id === finding.id);
    const independent = attempts.filter(item => !sameIdentity(item.by, finding.raised_by));
    const confirmed = independent.find(item => item.reproduced && evidenceProblem(item.evidence) === null);
    if (confirmed !== undefined) return { id: finding.id, material: finding.material, disposition: 'confirmed', reason: `reproduced by ${confirmed.by}: ${confirmed.note}` };
    const failed = independent.find(item => !item.reproduced && item.note.trim() !== '');
    if (failed !== undefined) return { id: finding.id, material: finding.material, disposition: 'rejected', reason: `not reproduced by ${failed.by}: ${failed.note}` };
    const why = attempts.length > 0 && independent.length === 0 ? 'only the reviewer who raised it tried to reproduce it' : attempts.some(item => item.reproduced) ? 'reproduction recorded without checkable evidence' : 'not reproduced yet';
    return { id: finding.id, material: finding.material, disposition: 'uncertain', reason: why };
  });
}

export function openBlockingFindings(settled: SettledFinding[]): { id: string; severity: 'blocking'; summary: string }[] {
  return settled.filter(item => item.material && item.disposition !== 'rejected').map(item => ({ id: item.id, severity: 'blocking', summary: `${item.disposition}: ${item.reason}` }));
}

// ---- Risk-based human approval ----

export interface ApprovalPolicy {
  // Off by default. When on, documentation or copy changes rated
  // advisory-eligible need no reviewer, unless a risk owner is triggered.
  allow_docs_without_review?: boolean;
}

export interface ApprovalRequirement { class: 'docs-copy' | 'ordinary' | 'sensitive'; approvals: number; must_include: string[]; reason: string }

export function requiredApprovals(assessment: MergeRiskAssessment, review: ReviewReport, policy: ApprovalPolicy = {}): ApprovalRequirement {
  const owners = [...new Set(review.reviews.map(item => item.owner))];
  const damage = assessment.dimensions.find(item => item.dimension === 'potential_damage')?.level;
  if (assessment.route === 'blocked' || damage === 'high' || damage === 'unknown') {
    return { class: 'sensitive', approvals: 2, must_include: owners, reason: 'sensitive or unknown risk: two people who did not write the change, including every triggered risk owner' };
  }
  // Existing controls are never weakened: a triggered owner is always required.
  if (assessment.route === 'advisory-eligible' && review.reviews.length === 0) {
    return policy.allow_docs_without_review === true
      ? { class: 'docs-copy', approvals: 0, must_include: [], reason: 'documentation or copy only, and the project policy allows it without a reviewer' }
      : { class: 'docs-copy', approvals: 1, must_include: [], reason: 'documentation or copy only; the project policy still asks for one reviewer' };
  }
  return { class: 'ordinary', approvals: 1, must_include: owners, reason: 'ordinary change: one reviewer who did not write it' };
}

export interface Approval { by: string; revision: string; at: string }

export function checkApprovals(approvals: Approval[], requirement: ApprovalRequirement, context: { revision: string; authors: string[]; agents: string[] }): { satisfied: boolean; counted: string[]; rejected: { by: string; reason: string }[]; missing: string[] } {
  const counted: string[] = [];
  const rejected: { by: string; reason: string }[] = [];
  for (const approval of approvals) {
    let reason = '';
    if (approval.revision !== context.revision) reason = `approved ${String(approval.revision).slice(0, 12)}, not ${context.revision.slice(0, 12)}`;
    else if (!hasIdentity(approval.by)) reason = 'an approval must name a person';
    else if (looksLikeAgent(approval.by, context.agents)) reason = 'an agent cannot approve';
    else if (context.authors.some(author => sameIdentity(author, approval.by))) reason = 'the author cannot approve their own change';
    else if (counted.some(name => sameIdentity(name, approval.by))) reason = 'already counted';
    if (reason === '') counted.push(approval.by); else rejected.push({ by: approval.by, reason });
  }
  const missing: string[] = [];
  if (counted.length < requirement.approvals) missing.push(`${requirement.approvals - counted.length} more approval(s)`);
  for (const owner of requirement.must_include) if (!counted.some(name => sameIdentity(name, owner))) missing.push(`approval from ${owner}`);
  return { satisfied: missing.length === 0, counted, rejected, missing };
}
