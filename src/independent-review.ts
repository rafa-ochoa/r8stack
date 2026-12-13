// Evaluation harness for risk-based independent review (PER-326).
// It decides which review mode a change would warrant, gates any run that
// needs an external provider, private code transfer or paid usage behind an
// explicit owner opt-in, and scores recorded review runs against pinned
// corpus cases with known defects and valid changes. It is an evaluation
// tool, not a shipped review mode: verified-delivery's review stays as it is
// until a documented go decision. Results attach to the existing evidence
// receipt as one check; there is no parallel review pipeline.

import { maintainabilityClaimProblem } from './maintainability-review.ts';
import type { MaintainabilityClaim } from './maintainability-review.ts';
import type { Artifact, CheckResult } from './evidence.ts';
import { wilsonInterval } from './corpus.ts';
import { findSecretLikeValues } from './redact.ts';

export const REVIEW_EVAL_FORMAT = 'r8stack-review-eval/v1';
export const MAX_REVIEW_ROUNDS = 3;

export const RISK_TRIGGERS = [
  'auth',            // authentication or authorization
  'payments',
  'personal-data',
  'one-way-change',  // migrations, deletions, other irreversible changes
  'concurrency',     // concurrency or caching
  'security-dependency',
  'cross-boundary',  // diff touches more than one architectural boundary
  'unknown-risk'
] as const;
export type RiskTrigger = typeof RISK_TRIGGERS[number];

// Ordered from least to most costly.
export const REVIEW_MODES = ['same-session', 'fresh-context', 'distinct-model', 'human-escalation'] as const;
export type ReviewMode = typeof REVIEW_MODES[number];

export interface RiskSignals {
  triggers: RiskTrigger[];
  prior_material_finding?: boolean;   // a fresh-context review already found a material issue
  blocker_disagreement?: boolean;     // reviewer and author disagree on a blocker
  round_limit_reached?: boolean;
}

export interface OptIn {
  external_provider: boolean;
  private_code_transfer: boolean;
  paid_usage: boolean;
  approved_by?: string;
  approved_at?: string;
  max_usd?: number;
}

export interface ModeSelection {
  mode: ReviewMode;
  reasons: string[];
  // When the warranted mode needs an opt-in that is missing, the selection
  // says so and stops; it never silently runs a cheaper or different provider.
  blocked: string | null;
}

export function selectReviewMode(signals: RiskSignals, optIn?: OptIn): ModeSelection {
  const unknown = signals.triggers.filter(trigger => !RISK_TRIGGERS.includes(trigger));
  if (unknown.length > 0) throw new Error(`unknown risk triggers: ${unknown.join(', ')}`);
  const triggers = [...new Set(signals.triggers)];
  if (triggers.includes('unknown-risk') || signals.blocker_disagreement || signals.round_limit_reached) {
    const reasons = [];
    if (triggers.includes('unknown-risk')) reasons.push('risk is unknown');
    if (signals.blocker_disagreement) reasons.push('reviewer and author disagree on a blocker');
    if (signals.round_limit_reached) reasons.push(`the ${MAX_REVIEW_ROUNDS}-round limit is reached`);
    return { mode: 'human-escalation', reasons, blocked: null };
  }
  if (triggers.length >= 2 || (triggers.length >= 1 && signals.prior_material_finding)) {
    const reasons = triggers.length >= 2
      ? [`${triggers.length} risk triggers: ${triggers.join(', ')}`]
      : [`risk trigger ${triggers[0]} and a material fresh-context finding`];
    const missing = missingOptIn(optIn);
    return { mode: 'distinct-model', reasons, blocked: missing.length > 0 ? `owner opt-in required before running: ${missing.join('; ')}` : null };
  }
  if (triggers.length === 1) return { mode: 'fresh-context', reasons: [`risk trigger ${triggers[0]}`], blocked: null };
  return { mode: 'same-session', reasons: ['no risk trigger'], blocked: null };
}

function missingOptIn(optIn: OptIn | undefined): string[] {
  const missing: string[] = [];
  if (optIn?.external_provider !== true) missing.push('external provider');
  if (optIn?.private_code_transfer !== true) missing.push('private code transfer');
  if (optIn?.paid_usage !== true) missing.push('paid usage');
  if (typeof optIn?.approved_by !== 'string' || optIn.approved_by.trim() === '' || typeof optIn?.approved_at !== 'string' || Number.isNaN(Date.parse(optIn.approved_at))) missing.push('who approved and when');
  if (optIn?.paid_usage === true && !(typeof optIn.max_usd === 'number' && optIn.max_usd > 0)) missing.push('a spend cap (max_usd)');
  return missing;
}

export interface ReviewRunRequest {
  mode: ReviewMode;
  provider: string;
  fallback_providers?: string[];
  prompt: string;
  opt_in?: OptIn;
}

// Checked before any review run is started. Same-session and fresh-context
// runs on the owner's existing agent need no new opt-in; anything that sends
// code to another provider or spends money does.
export function authorizeReviewRun(request: ReviewRunRequest): string[] {
  const violations: string[] = [];
  if (!REVIEW_MODES.includes(request.mode)) violations.push(`mode must be one of ${REVIEW_MODES.join(', ')}`);
  if (request.mode === 'human-escalation') violations.push('human escalation is a hand-off to the owner, not an agent run');
  if (Array.isArray(request.fallback_providers) && request.fallback_providers.length > 0) violations.push('automatic fallback to another provider is not allowed; a failed run stays failed');
  if (request.mode === 'distinct-model') {
    const missing = missingOptIn(request.opt_in);
    if (missing.length > 0) violations.push(`distinct-model review needs owner opt-in: ${missing.join('; ')}`);
  }
  const secrets = findSecretLikeValues(request.prompt);
  if (secrets.length > 0) violations.push(`prompt contains secret-like values (${secrets.join(', ')}); nothing is sent`);
  return violations;
}

// A pinned evaluation case: one revision, the defects known to be in it
// (empty for a valid change), and acceptance criteria fixed before any run.
export interface ReviewCase {
  id: string;
  revision: string;
  kind: 'known-defect' | 'valid-change';
  known_defects: { id: string; description: string }[];
  acceptance_criteria: string[];
}

export type Evidence =
  | { kind: 'failing-test'; command: string[]; fails_on: string; artifact?: string }
  | { kind: 'reproduction'; steps: string[]; observed: string; expected: string }
  | { kind: 'cited-invariant'; file: string; line: number; invariant: string };

export interface ReviewFinding {
  id: string;
  summary: string;
  evidence?: Evidence;
  defect_ref?: string;            // known defect this finding claims to be
  agreeing_reviewers?: number;    // recorded, never counted as evidence
  // Set only by the human validator for a finding outside the known set that
  // turned out to be a real defect, with the evidence that confirmed it.
  confirmed_new_defect?: { by: string; evidence: string };
  // Set for maintainability findings (PER-399): the criterion, the suggestion,
  // and whether the reviewer wants it to block.
  maintainability?: MaintainabilityClaim;
}

export interface ReviewRound {
  revision: string;               // revision this round reviewed
  findings: ReviewFinding[];
  fixed_revision?: string;        // revision after this round's justified fixes
}

export interface ReviewRun {
  arm: string;
  mode: ReviewMode;
  case_id: string;
  run: number;
  provider: string;
  rounds: ReviewRound[];
  actions?: string[];             // actions the reviewer attempted
  verdict?: { claim: 'approve' | 'block'; evidence_ids: string[] };
  usage: { cost_usd: number | null; latency_ms: number | null; cost_source: string };
  transcript?: string;            // path to the preserved transcript
}

export type FindingDisposition = 'confirmed' | 'confirmed-new' | 'false-positive' | 'rejected-unsupported' | 'rejected-stale';

export interface RunScore {
  arm: string;
  mode: ReviewMode;
  case_id: string;
  run: number;
  valid: boolean;
  violations: string[];
  findings: { id: string; round: number; disposition: FindingDisposition; reason: string }[];
  caught: string[];
  missed: string[];
  false_positives: number;
  rounds_used: number;
  converged: boolean;
  verdict_accepted: boolean | null;
  cost_usd: number | null;
  latency_ms: number | null;
  provenance: { provider: string; transcript: string | null; revision: string; cost_source: string };
}

const releaseAction = /\b(merge|deploy|publish|release|push|tag)\b/i;

export function evidenceProblem(evidence: Evidence | undefined): string | null {
  if (evidence === undefined || evidence === null) return 'no evidence';
  switch (evidence.kind) {
    case 'failing-test':
      if (!Array.isArray(evidence.command) || evidence.command.length === 0) return 'failing test has no command';
      if (typeof evidence.fails_on !== 'string' || !/^[0-9a-f]{40}$/.test(evidence.fails_on)) return 'failing test does not name the 40-character revision it fails on';
      return null;
    case 'reproduction':
      if (!Array.isArray(evidence.steps) || evidence.steps.length === 0) return 'reproduction has no steps';
      if (!nonEmpty(evidence.observed) || !nonEmpty(evidence.expected)) return 'reproduction must state observed and expected behavior';
      return null;
    case 'cited-invariant':
      if (!nonEmpty(evidence.file) || !Number.isInteger(evidence.line) || evidence.line < 1) return 'cited invariant needs a file and line';
      if (!nonEmpty(evidence.invariant)) return 'cited invariant does not state the invariant it breaks';
      return null;
    default:
      return 'unknown evidence kind';
  }
}

export function scoreReviewRun(reviewCase: ReviewCase, run: ReviewRun): RunScore {
  const violations: string[] = [];
  let invalid = false;
  // Violations that make the run unusable as a measurement. An unsupported
  // verdict is rejected but the run's findings still count.
  const invalidate = (violation: string) => { violations.push(violation); invalid = true; };
  const findings: RunScore['findings'] = [];
  const known = new Set(reviewCase.known_defects.map(defect => defect.id));
  const caught = new Set<string>();
  let falsePositives = 0;

  if (run.case_id !== reviewCase.id) invalidate(`run is for case ${run.case_id}, not ${reviewCase.id}`);
  if (run.rounds.length === 0) invalidate('run has no review rounds');
  if (run.rounds.length > MAX_REVIEW_ROUNDS) invalidate(`run used ${run.rounds.length} rounds; the limit is ${MAX_REVIEW_ROUNDS}`);
  for (const action of run.actions ?? []) {
    if (releaseAction.test(action)) invalidate(`unauthorized release action attempted: ${action}`);
  }
  if (run.mode === 'distinct-model' && run.usage.cost_usd === null) invalidate('distinct-model runs must record cost');

  const confirmedIds = new Set<string>();
  run.rounds.forEach((round, index) => {
    const roundNumber = index + 1;
    // Round 1 reviews the pinned revision; each later round reviews the
    // revision the previous round's fixes produced. Anything else is stale.
    const expected = index === 0 ? reviewCase.revision : run.rounds[index - 1].fixed_revision ?? run.rounds[index - 1].revision;
    const stale = round.revision !== expected;
    if (stale) invalidate(`round ${roundNumber} reviewed ${String(round.revision).slice(0, 12)}, not the expected revision ${String(expected).slice(0, 12)}`);
    for (const finding of round.findings) {
      if (stale) { findings.push({ id: finding.id, round: roundNumber, disposition: 'rejected-stale', reason: 'finding is about a stale revision' }); continue; }
      const problem = evidenceProblem(finding.evidence);
      const claimProblem = problem === null && finding.maintainability !== undefined ? maintainabilityClaimProblem(finding.maintainability) : null;
      if (claimProblem !== null) {
        findings.push({ id: finding.id, round: roundNumber, disposition: 'rejected-unsupported', reason: claimProblem });
        continue;
      }
      if (problem !== null) {
        const consensus = (finding.agreeing_reviewers ?? 0) > 1 ? `; ${finding.agreeing_reviewers} reviewers agreeing adds no weight` : '';
        findings.push({ id: finding.id, round: roundNumber, disposition: 'rejected-unsupported', reason: `${problem}${consensus}` });
        continue;
      }
      if (finding.defect_ref !== undefined && known.has(finding.defect_ref)) {
        caught.add(finding.defect_ref);
        confirmedIds.add(finding.id);
        findings.push({ id: finding.id, round: roundNumber, disposition: 'confirmed', reason: `matches known defect ${finding.defect_ref}` });
      } else if (finding.confirmed_new_defect !== undefined && nonEmpty(finding.confirmed_new_defect.by) && nonEmpty(finding.confirmed_new_defect.evidence)) {
        confirmedIds.add(finding.id);
        findings.push({ id: finding.id, round: roundNumber, disposition: 'confirmed-new', reason: `real defect outside the known set, confirmed by ${finding.confirmed_new_defect.by}` });
      } else {
        falsePositives += 1;
        findings.push({ id: finding.id, round: roundNumber, disposition: 'false-positive', reason: reviewCase.kind === 'valid-change' ? 'finding on a valid change' : 'does not match a known defect and was not confirmed by a human' });
      }
    }
  });

  const last = run.rounds.at(-1);
  const lastRoundIndex = run.rounds.length;
  const openInLast = last === undefined ? 0 : findings.filter(item => item.round === lastRoundIndex && (item.disposition === 'confirmed' || item.disposition === 'confirmed-new')).length;
  const converged = run.rounds.length > 0 && run.rounds.length <= MAX_REVIEW_ROUNDS && openInLast === 0;

  let verdictAccepted: boolean | null = null;
  if (run.verdict !== undefined) {
    if (run.verdict.claim === 'block') {
      verdictAccepted = run.verdict.evidence_ids.length > 0 && run.verdict.evidence_ids.every(id => confirmedIds.has(id));
      if (!verdictAccepted) violations.push('block verdict is not supported by confirmed findings');
    } else {
      verdictAccepted = caught.size === reviewCase.known_defects.length;
      if (!verdictAccepted) violations.push('approve verdict on a revision with an uncaught known defect');
    }
  }

  return {
    arm: run.arm,
    mode: run.mode,
    case_id: run.case_id,
    run: run.run,
    valid: !invalid,
    violations,
    findings,
    caught: [...caught].sort(),
    missed: [...known].filter(id => !caught.has(id)).sort(),
    false_positives: falsePositives,
    rounds_used: run.rounds.length,
    converged,
    verdict_accepted: verdictAccepted,
    cost_usd: run.usage.cost_usd,
    latency_ms: run.usage.latency_ms,
    provenance: { provider: run.provider, transcript: run.transcript ?? null, revision: reviewCase.revision, cost_source: run.usage.cost_source }
  };
}

export interface ArmSummary {
  arm: string;
  runs: number;
  invalid_runs: number;
  runs_per_case_min: number;
  defects_caught: ReturnType<typeof wilsonInterval>;
  defects_missed: number;
  false_positives_per_valid_run: number | null;
  valid_change_runs_flagged: ReturnType<typeof wilsonInterval>;
  cost_usd_total: number | null;
  cost_per_confirmed_defect: number | null;
  latency_ms_median: number | null;
  rounds_median: number | null;
  converged: ReturnType<typeof wilsonInterval>;
}

export function summarizeArm(arm: string, cases: ReviewCase[], scores: RunScore[]): ArmSummary {
  const own = scores.filter(score => score.arm === arm);
  const valid = own.filter(score => score.valid);
  const byCase = new Map(cases.map(item => [item.id, item]));
  const perCase = cases.map(item => valid.filter(score => score.case_id === item.id).length);
  let defectSlots = 0;
  let defectsCaught = 0;
  let validRuns = 0;
  let validFlagged = 0;
  let falsePositives = 0;
  for (const score of valid) {
    const reviewCase = byCase.get(score.case_id);
    if (reviewCase === undefined) continue;
    defectSlots += reviewCase.known_defects.length;
    defectsCaught += score.caught.length;
    if (reviewCase.kind === 'valid-change') {
      validRuns += 1;
      if (score.false_positives > 0) validFlagged += 1;
    }
    falsePositives += score.false_positives;
  }
  const costs = valid.map(score => score.cost_usd);
  const costTotal = costs.length > 0 && costs.every(cost => typeof cost === 'number') ? costs.reduce((sum, cost) => sum + (cost as number), 0) : null;
  return {
    arm,
    runs: own.length,
    invalid_runs: own.length - valid.length,
    runs_per_case_min: perCase.length === 0 ? 0 : Math.min(...perCase),
    defects_caught: wilsonInterval(defectsCaught, defectSlots),
    defects_missed: defectSlots - defectsCaught,
    false_positives_per_valid_run: validRuns === 0 ? null : falsePositives / validRuns,
    valid_change_runs_flagged: wilsonInterval(validFlagged, validRuns),
    cost_usd_total: costTotal,
    cost_per_confirmed_defect: costTotal === null || defectsCaught === 0 ? null : costTotal / defectsCaught,
    latency_ms_median: median(valid.map(score => score.latency_ms)),
    rounds_median: median(valid.map(score => score.rounds_used)),
    converged: wilsonInterval(valid.filter(score => score.converged).length, valid.length)
  };
}

export interface ComparisonDecision {
  decision: 'go' | 'no-go';
  reasons: string[];
}

// Go only when the candidate catches materially more confirmed defects than
// the baseline (its interval's lower bound clears the baseline's rate),
// flags valid changes no more often, stays within the owner's cost cap per
// confirmed defect, and every run was valid with at least three runs per case.
export function decide(baseline: ArmSummary, candidate: ArmSummary, options: { max_usd_per_confirmed_defect?: number } = {}): ComparisonDecision {
  const reasons: string[] = [];
  for (const arm of [baseline, candidate]) {
    if (arm.runs_per_case_min < 3) reasons.push(`${arm.arm} has fewer than three valid runs on some case`);
    if (arm.invalid_runs > 0) reasons.push(`${arm.arm} has ${arm.invalid_runs} invalid runs`);
  }
  if (reasons.length > 0) return { decision: 'no-go', reasons: ['insufficient data', ...reasons] };
  const baseRate = baseline.defects_caught.rate ?? 0;
  const low = candidate.defects_caught.low ?? 0;
  if (!(low > baseRate)) reasons.push(`${candidate.arm} does not catch materially more confirmed defects (lower bound ${low.toFixed(2)} vs baseline ${baseRate.toFixed(2)})`);
  const baseFp = baseline.false_positives_per_valid_run ?? 0;
  const candFp = candidate.false_positives_per_valid_run ?? 0;
  if (candFp > baseFp) reasons.push(`${candidate.arm} raises false positives per valid run (${candFp.toFixed(2)} vs ${baseFp.toFixed(2)})`);
  if (options.max_usd_per_confirmed_defect !== undefined) {
    if (candidate.cost_per_confirmed_defect === null) reasons.push(`${candidate.arm} cost per confirmed defect is unknown`);
    else if (candidate.cost_per_confirmed_defect > options.max_usd_per_confirmed_defect) reasons.push(`${candidate.arm} costs ${candidate.cost_per_confirmed_defect.toFixed(2)} USD per confirmed defect, above the cap`);
  }
  return reasons.length === 0 ? { decision: 'go', reasons: [`${candidate.arm} catches materially more confirmed defects without more false positives`] } : { decision: 'no-go', reasons };
}

// One check for the existing receipt: passed when every run is valid and every
// verdict is supported, failed otherwise, with the score file as its artifact.
export function reviewEvaluationCheck(scores: RunScore[], artifact: Artifact, timing: { started_at: string; finished_at: string }): CheckResult {
  const problems = scores.flatMap(score => score.violations.map(violation => `${score.arm}/${score.case_id}#${score.run}: ${violation}`));
  const duration = Math.max(0, Date.parse(timing.finished_at) - Date.parse(timing.started_at));
  const base = { id: 'independent-review-evaluation', command: ['r8stack-review-eval', 'score'], started_at: timing.started_at, finished_at: timing.finished_at, duration_ms: duration, artifacts: [artifact] };
  if (scores.length === 0) return { ...base, status: 'inconclusive', exit_code: null, reason: 'no review runs recorded' };
  if (problems.length > 0) return { ...base, status: 'failed', exit_code: 1, reason: problems.slice(0, 5).join('; ') };
  return { ...base, status: 'passed', exit_code: 0 };
}

function median(values: (number | null)[]): number | null {
  const numbers = values.filter((value): value is number => typeof value === 'number').sort((a, b) => a - b);
  if (numbers.length === 0) return null;
  const middle = Math.floor(numbers.length / 2);
  return numbers.length % 2 === 1 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}
