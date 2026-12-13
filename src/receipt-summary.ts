// Concise, revision-bound verification receipt for a terminal or a pull request.
// It renders only what the runner, regression proofs and frontend checks
// observed. Author narrative is kept in a separate, labelled section and never
// changes the verdict. The receipt is advisory: it never authorizes merge or
// deploy.

import { assessEvidence } from './evidence.ts';
import type { Assessment, CheckResult, EvidenceReceipt } from './evidence.ts';
import type { FrontendReport } from './frontend-check.ts';
import { nextAction } from './next-action.ts';
import { findSecretLikeValues, redact } from './redact.ts';
import { renderReceiptHtml } from './report-pages.ts';
import type { ProofRecord } from './regression-proof.ts';
import { assessmentApplies, renderMergeRisk } from './merge-risk.ts';
import type { MergeRiskAssessment } from './merge-risk.ts';

export const SUMMARY_FORMAT = 'r8stack-receipt-summary/v1';
export const ACCEPTANCE_FORMAT = 'r8stack-acceptance/v1';

export interface AcceptanceCriterion {
  id: string;
  text: string;
  checks?: string[];
  proofs?: string[];
  // A criterion that needs human judgment (for example visual quality). It is
  // listed for review and never shown as machine-verified.
  manual?: boolean;
}

export interface AcceptanceMap {
  format: typeof ACCEPTANCE_FORMAT;
  criteria: AcceptanceCriterion[];
}

export interface FrontendInput {
  report: FrontendReport;
  // SHA-256 of the report file, used to bind it to a check artifact in the receipt.
  sha256: string;
}

export interface AuthorNotes {
  intent?: string;
  decisions?: string;
  risk?: string;
  rollback?: string;
  follow_up?: string;
}

export interface SummaryInput {
  headSha: string;
  receipt: EvidenceReceipt | null;
  baselineReceipt?: EvidenceReceipt | null;
  proofs?: ProofRecord[];
  acceptance?: AcceptanceMap;
  frontend?: FrontendInput;
  artifactBaseUrl?: string;
  artifactRoot?: string;
  authorNotes?: AuthorNotes;
  requiredChecks?: string[];
  // Advisory merge-risk assessment for the same revision (r8stack-merge-risk/v1).
  mergeRisk?: MergeRiskAssessment;
}

export type SummaryVerdict = 'verified' | 'failed' | 'blocked' | 'incomplete' | 'stale' | 'missing' | 'invalid';
export type CriterionStatus = 'met' | 'failed' | 'unverified' | 'needs-human-review';

export interface SummaryResult {
  verdict: SummaryVerdict;
  markdown: string;
  text: string;
  // A static page with the same content (report-kit: no scripts, works offline).
  html: string;
  machine: Record<string, unknown>;
}

const statusLabels: Record<string, string> = {
  passed: 'passed', failed: 'FAILED', 'timed-out': 'TIMED OUT', error: 'ERROR', skipped: 'skipped', inconclusive: 'inconclusive'
};

// Glanceable marks: an emoji in Markdown and a plain symbol in terminals,
// always next to the word, so the status never depends on color alone.
const verdictMark: Record<SummaryVerdict, { md: string }> = { verified: { md: '✅' }, failed: { md: '⛔' }, blocked: { md: '⛔' }, incomplete: { md: '⚠️' }, stale: { md: '⚠️' }, missing: { md: '⚠️' }, invalid: { md: '⛔' } };
const criterionMark: Record<CriterionStatus, { md: string; tx: string }> = { met: { md: '✅', tx: '✓' }, failed: { md: '⛔', tx: '✗' }, unverified: { md: '⚠️', tx: '!' }, 'needs-human-review': { md: '👤', tx: '?' } };
function statusMark(status: string): { md: string; tx: string } {
  if (status === 'passed') return { md: '✅', tx: '✓' };
  if (status === 'failed' || status === 'timed-out' || status === 'error') return { md: '⛔', tx: '✗' };
  return { md: '⚠️', tx: '!' };
}
// A one-line bar of check results for terminals, for example ✓✓✗!.
function meter(marks: string[]): string { return `[${marks.join('')}]`; }

const criterionLabels: Record<CriterionStatus, string> = {
  met: 'met', failed: 'FAILED', unverified: 'unverified', 'needs-human-review': 'needs human review'
};

export function validateAcceptanceMap(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return ['acceptance map must be a JSON object'];
  const map = value as Record<string, any>;
  const violations: string[] = [];
  if (map.format !== ACCEPTANCE_FORMAT) violations.push(`format must be ${ACCEPTANCE_FORMAT}`);
  if (!Array.isArray(map.criteria) || map.criteria.length === 0) return [...violations, 'criteria must be a non-empty list'];
  const ids = new Set<string>();
  map.criteria.forEach((criterion: any, index: number) => {
    const where = `criteria[${index}]`;
    if (typeof criterion?.id !== 'string' || criterion.id === '') violations.push(`${where}.id must be a non-empty string`);
    else if (ids.has(criterion.id)) violations.push(`${where}.id must be unique`);
    else ids.add(criterion.id);
    if (typeof criterion?.text !== 'string' || criterion.text.trim() === '') violations.push(`${where}.text must be a non-empty string`);
    for (const key of ['checks', 'proofs']) {
      if (criterion?.[key] !== undefined && (!Array.isArray(criterion[key]) || criterion[key].some((item: unknown) => typeof item !== 'string'))) violations.push(`${where}.${key} must be a list of strings`);
    }
    if (criterion?.manual !== undefined && typeof criterion.manual !== 'boolean') violations.push(`${where}.manual must be a boolean`);
  });
  const secrets = findSecretLikeValues(JSON.stringify(value));
  if (secrets.length > 0) violations.push(`acceptance map contains secret-like values (${secrets.join(', ')})`);
  return violations;
}

export async function buildSummary(input: SummaryInput): Promise<SummaryResult> {
  const assessment = await assessEvidence(input.receipt, { currentRevision: input.headSha, requiredChecks: input.requiredChecks, artifactRoot: input.artifactRoot });
  const current = assessment.state === 'current';
  const receipt = assessment.state === 'invalid' ? null : input.receipt;
  const action = nextAction(assessment, receipt);
  const short = input.headSha.slice(0, 12);

  if (input.acceptance !== undefined) {
    const violations = validateAcceptanceMap(input.acceptance);
    if (violations.length > 0) throw new Error(`invalid acceptance map:\n- ${violations.join('\n- ')}`);
  }

  // Checks, with new versus already-failing split against the base receipt.
  const newFailures: string[] = [];
  const existingFailures: string[] = [];
  const fixedSinceBase: string[] = [];
  const checkRows = (receipt?.checks ?? []).map(check => {
    const baseline = input.baselineReceipt?.checks.find(item => item.id === check.id);
    const failing = isFailing(check);
    if (failing) (baseline !== undefined && isFailing(baseline) ? existingFailures : newFailures).push(check.id);
    if (check.status === 'passed' && baseline !== undefined && isFailing(baseline)) fixedSinceBase.push(check.id);
    const suffix = baseline === undefined ? '' : failing ? (isFailing(baseline) ? ' (also failing on base)' : ' (new: passes on base)') : check.status === 'passed' && isFailing(baseline) ? ' (fixed: fails on base)' : '';
    return { check, result: `${statusLabels[check.status]}${suffix}${check.reason ? ` — ${clean(check.reason)}` : ''}`, artifact: artifactLabel(check, input.artifactBaseUrl) };
  });

  const proofs = input.proofs ?? [];
  const proofRows = proofs.map(proof => ({
    proof,
    current: proof.working_revision === input.headSha,
    phases: proof.runs.map(run => `${run.phase} ${run.result.status}${run.intended_failure_observed ? ' (intended assertion)' : ''}`).join(' → ')
  }));

  // Frontend findings. A report counts as evidence for this revision only when
  // its hash is a check artifact in the current receipt. Deterministic findings
  // block a green verdict whether or not the report is bound.
  const frontend = input.frontend;
  const frontendBound = frontend !== undefined && current && (receipt?.checks ?? []).some(check => check.artifacts.some(artifact => artifact.sha256 === frontend.sha256));
  const blocking = frontend?.report.findings.filter(finding => finding.kind === 'deterministic') ?? [];
  const forReview = frontend?.report.findings.filter(finding => finding.kind === 'heuristic') ?? [];

  const criteria = (input.acceptance?.criteria ?? []).map(criterion => ({ criterion, ...criterionStatus(criterion, receipt, current, proofRows) }));

  let verdict = summaryVerdict(assessment);
  const verdictReasons: string[] = [];
  if (verdict === 'verified' && blocking.length > 0) {
    verdict = 'blocked';
    verdictReasons.push(`${blocking.length} blocking frontend finding(s) unresolved`);
  }
  if (verdict === 'verified') {
    const open = criteria.filter(row => row.status === 'failed' || row.status === 'unverified');
    if (open.length > 0) {
      verdict = 'incomplete';
      verdictReasons.push(`acceptance criteria without passing evidence: ${open.map(row => row.criterion.id).join(', ')}`);
    }
    if (frontend !== undefined && !frontendBound) {
      verdict = 'incomplete';
      verdictReasons.push('frontend report is not an artifact of this receipt, so it is not bound to this revision');
    }
  }
  // Merge risk: shown only for the revision it assessed. Unresolved blocking
  // findings mean the receipt can never read as verified.
  const mergeRisk = input.mergeRisk;
  const mergeRiskProblem = mergeRisk === undefined ? null : assessmentApplies(mergeRisk, input.headSha);
  const mergeRiskCard = mergeRisk !== undefined && mergeRiskProblem === null ? renderMergeRisk(mergeRisk) : null;
  const blockingFindings = mergeRisk !== undefined && mergeRiskProblem === null ? mergeRisk.unresolved_findings.filter(finding => finding.severity === 'blocking') : [];
  if (verdict === 'verified' && blockingFindings.length > 0) {
    verdict = 'blocked';
    verdictReasons.push(`${blockingFindings.length} blocking review finding(s) unresolved: ${blockingFindings.map(finding => finding.id).join(', ')}`);
  }
  const nextSummary = verdict === 'blocked' && blockingFindings.length > 0 && blocking.length === 0 ? 'Resolve the blocking review findings, then assess again.' : verdict === 'blocked' ? 'Fix the blocking frontend findings, then run verification again.' : action.summary;

  const gaps = [
    ...(receipt?.checks.filter(check => check.status === 'skipped' || check.status === 'inconclusive').map(check => `\`${check.id}\` ${check.status}: ${clean(check.reason ?? '')}`) ?? []),
    ...(input.requiredChecks ?? []).filter(id => !receipt?.checks.some(check => check.id === id)).map(id => `\`${id}\` required but not run`),
    ...(frontend?.report.checks.filter(check => check.status === 'skipped').map(check => `frontend \`${check.rule}\` skipped: ${clean(check.reason ?? '')}`) ?? [])
  ];

  const deployment = receipt?.deployment;
  const notes = Object.entries(input.authorNotes ?? {}).filter(([, value]) => typeof value === 'string' && value.trim() !== '').map(([key, value]) => [key.replace('_', ' '), clean(value as string)]);

  // ---- Markdown (pull request comment, job summary) ----
  const md: string[] = [];
  md.push(`### ${verdictMark[verdict].md} r8stack verification — ${headline(verdict)} for \`${short}\``);
  md.push('');
  md.push(`**Outcome:** ${verdict} · **Revision:** \`${short}\` · **Next:** ${nextSummary}`);
  md.push('');
  if (!current) {
    md.push(`**No current evidence for this revision.** ${action.summary}`);
    for (const reason of [...assessment.violations, ...assessment.reasons]) md.push(`- ${clean(reason)}`);
    md.push('');
  }
  if (receipt !== null && receipt !== undefined) {
    md.push(`${countLine(receipt.checks)} · ${receipt.environment.ci ? 'CI' : 'local'} ${receipt.environment.platform}, Node ${receipt.environment.node}`);
    md.push('');
    md.push('| Check | Result | Time | Evidence |');
    md.push('| --- | --- | --- | --- |');
    for (const row of checkRows) md.push(`| \`${row.check.id}\` | ${statusMark(row.check.status).md} ${cell(row.result)} | ${(row.check.duration_ms / 1000).toFixed(1)}s | ${row.artifact.markdown} |`);
    md.push('');
    if (input.baselineReceipt) {
      md.push(`Base \`${input.baselineReceipt.revision.slice(0, 12)}\`: ${newFailures.length} new failure(s), ${existingFailures.length} already failing on base, ${fixedSinceBase.length} fixed.`);
      md.push('');
    }
  }
  if (criteria.length > 0) {
    md.push('**Acceptance criteria**');
    md.push('');
    md.push('| Criterion | Status | Evidence |');
    md.push('| --- | --- | --- |');
    for (const row of criteria) md.push(`| ${cell(`${row.criterion.id}: ${clean(row.criterion.text)}`)} | ${criterionMark[row.status].md} ${criterionLabels[row.status]} | ${cell(row.evidence)} |`);
    md.push('');
  }
  if (proofRows.length > 0) {
    md.push('**Regression proof** (working → broken → restored)');
    md.push('');
    for (const row of proofRows) {
      md.push(`- **${row.proof.classification}**: ${clean(row.proof.name)}${row.current ? '' : ` — earlier evidence from \`${row.proof.working_revision.slice(0, 12)}\``}`);
      if (row.phases) md.push(`  ${row.phases}`);
    }
    md.push('');
  }
  if (frontend !== undefined) {
    md.push(`**Frontend checks** — ${frontend.report.verdict}${frontendBound ? '' : ' (not bound to this revision: report hash is not a check artifact in the receipt)'}`);
    md.push('');
    for (const finding of blocking) md.push(`- BLOCKING ${clean(finding.page)}@${clean(finding.viewport)} \`${finding.rule}\`: ${clean(finding.message)}`);
    for (const finding of forReview) md.push(`- review ${clean(finding.page)}@${clean(finding.viewport)} \`${finding.rule}\`: ${clean(finding.message)} (heuristic, needs a person)`);
    for (const [id, count] of Object.entries(frontend.report.behavior?.statecharts ?? {})) md.push(`- statechart \`${id}\`: ${count} transition(s) checked`);
    if (frontend.report.artifacts.length > 0) md.push(`- screenshots and traces: ${frontend.report.artifacts.slice(0, 6).map(path => `\`${clean(path)}\``).join(', ')}${frontend.report.artifacts.length > 6 ? `, and ${frontend.report.artifacts.length - 6} more` : ''}`);
    md.push('');
  }
  if (mergeRiskCard !== null) md.push(mergeRiskCard.markdown);
  else if (mergeRiskProblem !== null) md.push(`**Merge risk:** not shown — ${clean(mergeRiskProblem)}`, '');
  if (deployment !== undefined) {
    md.push(`**Deployment** (observed): ${deployment.status} to ${clean(deployment.environment)} via ${clean(deployment.provider)}, ${deploymentRevision(deployment.deployed_revision, input.headSha)}${deployment.smoke_checks.length > 0 ? `; smoke checks ${countLine(deployment.smoke_checks)}` : ''}`);
    md.push('');
  }
  const why = [...verdictReasons, ...(current && assessment.verdict !== 'passed' ? assessment.reasons : [])];
  if (why.length > 0) {
    md.push('**Why not verified**');
    for (const reason of why) md.push(`- ${clean(reason)}`);
  }
  if (gaps.length > 0) {
    md.push('');
    md.push('**Known gaps**');
    for (const gap of gaps) md.push(`- ${gap}`);
  }
  if (notes.length > 0) {
    md.push('');
    md.push('<details><summary>Author notes (not verified by r8stack)</summary>');
    md.push('');
    for (const [key, value] of notes) md.push(`- ${key}: ${value}`);
    md.push('');
    md.push('</details>');
  }
  md.push('');
  md.push('_Advisory evidence. It does not approve, merge or deploy anything; a person decides._');

  const machine = {
    format: SUMMARY_FORMAT,
    head_sha: input.headSha,
    verdict,
    evidence_state: assessment.state,
    receipt_revision: input.receipt?.revision ?? null,
    checks: receipt?.checks.map(check => ({ id: check.id, status: check.status })) ?? [],
    new_failures: newFailures,
    existing_failures: existingFailures,
    fixed_since_base: fixedSinceBase,
    acceptance: criteria.map(row => ({ id: row.criterion.id, status: row.status })),
    proofs: proofRows.map(row => ({ name: row.proof.name, classification: row.proof.classification, revision: row.proof.working_revision, current: row.current })),
    frontend: frontend === undefined ? null : { verdict: frontend.report.verdict, bound: frontendBound, blocking: blocking.length, for_review: forReview.length },
    deployment: deployment === undefined ? null : { status: deployment.status, environment: deployment.environment, deployed_revision: deployment.deployed_revision, matches_head: deployment.deployed_revision === input.headSha },
    merge_risk: mergeRisk === undefined ? null : mergeRiskProblem !== null ? { applies: false, reason: mergeRiskProblem } : { applies: true, advisory: true, route: mergeRisk.route, overall: mergeRisk.overall, round: mergeRisk.round, dimensions: Object.fromEntries(mergeRisk.dimensions.map(rating => [rating.dimension, rating.level])), unresolved_findings: mergeRisk.unresolved_findings.map(finding => ({ id: finding.id, severity: finding.severity })), required_reviewers: mergeRisk.required_reviewers, next_action: mergeRisk.next_action },
    next_action: verdict === 'blocked' ? 'fix-blocking-findings' : action.action,
    approval_required_for: action.approval_required_for
  };
  md.push(`<!-- r8stack-receipt ${JSON.stringify(machine).replace(/--/g, '\\u002d\\u002d')} -->`);

  // ---- Plain text (terminal; no tables or HTML, reads in order for screen readers) ----
  const tx: string[] = [];
  tx.push(`r8stack verification: ${verdict.toUpperCase()} (${headline(verdict)}) for ${short}`);
  tx.push(`next: ${nextSummary}`);
  for (const reason of current ? why : [...assessment.violations, ...assessment.reasons]) tx.push(`  - ${clean(reason)}`);
  if (receipt !== null && receipt !== undefined) {
    tx.push('');
    tx.push(`checks: ${meter(receipt.checks.map(check => statusMark(check.status).tx))} ${countLine(receipt.checks)} (${receipt.environment.ci ? 'CI' : 'local'} ${receipt.environment.platform}, Node ${receipt.environment.node})`);
    for (const row of checkRows) tx.push(`  ${statusMark(row.check.status).tx} ${row.check.id}: ${row.result}, ${(row.check.duration_ms / 1000).toFixed(1)}s${row.artifact.text ? `, ${row.artifact.text}` : ''}`);
    if (input.baselineReceipt) tx.push(`  base ${input.baselineReceipt.revision.slice(0, 12)}: ${newFailures.length} new failure(s), ${existingFailures.length} already failing on base, ${fixedSinceBase.length} fixed`);
  }
  if (criteria.length > 0) {
    tx.push('');
    tx.push('acceptance:');
    for (const row of criteria) tx.push(`  ${criterionMark[row.status].tx} ${row.criterion.id} ${criterionLabels[row.status]}: ${clean(row.criterion.text)} [${row.evidence}]`);
  }
  if (proofRows.length > 0) {
    tx.push('');
    tx.push('regression proof:');
    for (const row of proofRows) tx.push(`  ${row.proof.classification}: ${clean(row.proof.name)}${row.current ? '' : ` (earlier evidence from ${row.proof.working_revision.slice(0, 12)})`}${row.phases ? ` — ${row.phases}` : ''}`);
  }
  if (frontend !== undefined) {
    tx.push('');
    tx.push(`frontend: ${frontend.report.verdict}${frontendBound ? '' : ' (not bound to this revision)'}, ${blocking.length} blocking, ${forReview.length} for human review`);
    for (const finding of blocking) tx.push(`  BLOCKING ${clean(finding.page)}@${clean(finding.viewport)} ${finding.rule}: ${clean(finding.message)}`);
    for (const finding of forReview) tx.push(`  review ${clean(finding.page)}@${clean(finding.viewport)} ${finding.rule}: ${clean(finding.message)}`);
  }
  if (mergeRiskCard !== null) tx.push('', mergeRiskCard.text.trimEnd());
  else if (mergeRiskProblem !== null) tx.push('', `merge risk: not shown - ${clean(mergeRiskProblem)}`);
  if (deployment !== undefined) tx.push('', `deployment (observed): ${deployment.status} to ${clean(deployment.environment)}, ${deploymentRevision(deployment.deployed_revision, input.headSha)}`);
  if (gaps.length > 0) {
    tx.push('');
    tx.push('known gaps:');
    for (const gap of gaps) tx.push(`  ${gap.replace(/`/g, '')}`);
  }
  if (notes.length > 0) {
    tx.push('');
    tx.push('author notes (not verified by r8stack):');
    for (const [key, value] of notes) tx.push(`  ${key}: ${value}`);
  }
  tx.push('');
  tx.push('Advisory evidence. It does not approve, merge or deploy anything; a person decides.');

  const html = renderReceiptHtml({
    verdict,
    headline: `${headline(verdict).charAt(0).toUpperCase()}${headline(verdict).slice(1)}.`,
    revision: short,
    next: nextSummary,
    why: current ? why.map(clean) : [...assessment.violations, ...assessment.reasons].map(clean),
    environment: receipt ? `${receipt.environment.ci ? 'CI' : 'local'} ${receipt.environment.platform}, Node ${receipt.environment.node}` : null,
    checks: checkRows.map(row => ({ id: row.check.id, status: row.check.status, result: row.result, seconds: `${(row.check.duration_ms / 1000).toFixed(1)} s`, artifact: row.artifact.text })),
    base: input.baselineReceipt ? { revision: input.baselineReceipt.revision.slice(0, 12), new_failures: newFailures.length, existing: existingFailures.length, fixed: fixedSinceBase.length } : null,
    criteria: criteria.map(row => ({ id: row.criterion.id, text: clean(row.criterion.text), status: row.status, evidence: row.evidence })),
    proofs: proofRows.map(row => ({ name: clean(row.proof.name), classification: row.proof.classification, current: row.current, revision: row.proof.working_revision.slice(0, 12), phases: row.proof.runs.map(run => ({ phase: run.phase, status: run.result.status, intended: run.intended_failure_observed === true })) })),
    frontend: frontend === undefined ? null : {
      verdict: frontend.report.verdict,
      bound: frontendBound,
      blocking: blocking.map(finding => `${clean(finding.page)}@${clean(finding.viewport)} ${finding.rule}: ${clean(finding.message)}`),
      review: forReview.map(finding => `${clean(finding.page)}@${clean(finding.viewport)} ${finding.rule}: ${clean(finding.message)}`)
    },
    mergeRisk: mergeRisk !== undefined && mergeRiskProblem === null ? mergeRisk : null,
    mergeRiskProblem: mergeRiskProblem === null ? null : clean(mergeRiskProblem),
    deployment: deployment === undefined ? null : `${deployment.status} to ${clean(deployment.environment)} via ${clean(deployment.provider)}, ${deploymentRevision(deployment.deployed_revision, input.headSha).replace(/`/g, '')}`,
    gaps: gaps.map(gap => gap.replace(/`/g, '')),
    notes: notes as Array<[string, string]>
  });

  return { verdict, markdown: `${md.join('\n')}\n`, text: `${tx.join('\n')}\n`, html, machine };
}

function criterionStatus(criterion: AcceptanceCriterion, receipt: EvidenceReceipt | null | undefined, current: boolean, proofs: Array<{ proof: ProofRecord; current: boolean }>): { status: CriterionStatus; evidence: string } {
  if (criterion.manual === true) return { status: 'needs-human-review', evidence: 'human judgment; not machine-verified' };
  const checkIds = criterion.checks ?? [];
  const proofNames = criterion.proofs ?? [];
  if (checkIds.length === 0 && proofNames.length === 0) return { status: 'unverified', evidence: 'no linked check or proof' };
  if (!current) return { status: 'unverified', evidence: 'no current evidence for this revision' };
  const parts: string[] = [];
  let failed = false;
  let open = false;
  for (const id of checkIds) {
    const check = receipt?.checks.find(item => item.id === id);
    if (check === undefined) { open = true; parts.push(`${id} not run`); continue; }
    parts.push(`${id} ${check.status}`);
    if (isFailing(check)) failed = true;
    else if (check.status !== 'passed') open = true;
  }
  for (const name of proofNames) {
    const row = proofs.find(item => item.proof.name === name);
    if (row === undefined) { open = true; parts.push(`proof "${name}" missing`); continue; }
    parts.push(`proof ${row.proof.classification}${row.current ? '' : ' (earlier revision)'}`);
    if (row.proof.classification === 'missed') failed = true;
    else if (row.proof.classification !== 'caught' || !row.current) open = true;
  }
  return { status: failed ? 'failed' : open ? 'unverified' : 'met', evidence: parts.join(', ') };
}

function summaryVerdict(assessment: Assessment): SummaryVerdict {
  if (assessment.state !== 'current') return assessment.state;
  return assessment.verdict === 'passed' ? 'verified' : assessment.verdict;
}

function headline(verdict: SummaryVerdict): string {
  return {
    verified: 'all checks passed',
    failed: 'checks failed',
    blocked: 'blocking findings unresolved',
    incomplete: 'incomplete evidence',
    stale: 'stale evidence',
    missing: 'no evidence',
    invalid: 'invalid evidence'
  }[verdict];
}

function countLine(checks: CheckResult[]): string {
  const counts: Record<string, number> = {};
  for (const check of checks) counts[check.status] = (counts[check.status] ?? 0) + 1;
  return Object.entries(counts).map(([status, count]) => `${count} ${status}`).join(' · ');
}

function deploymentRevision(deployed: string | null, head: string): string {
  if (deployed === null) return 'no deployed revision recorded';
  return deployed === head ? `deployed \`${deployed.slice(0, 12)}\` (this revision)` : `deployed \`${deployed.slice(0, 12)}\` (not this revision)`;
}

function isFailing(check: CheckResult): boolean {
  return check.status === 'failed' || check.status === 'timed-out' || check.status === 'error';
}

function artifactLabel(check: CheckResult, base: string | undefined): { markdown: string; text: string } {
  const artifact = check.artifacts[0];
  if (artifact === undefined) return { markdown: '—', text: '' };
  const label = `${artifact.path} (sha256 ${artifact.sha256.slice(0, 12)})`;
  return { markdown: base === undefined ? `\`${label}\`` : `[${label}](${base.replace(/\/$/, '')}/${encodeURI(artifact.path)})`, text: label };
}

// Redact secret-like values and neutralise anything that could close the
// machine-readable comment or break a table row.
function clean(text: string): string {
  return redact(text).replace(/\n/g, ' ').replace(/<!--/g, '&lt;!--').replace(/-->/g, '--&gt;');
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|');
}
