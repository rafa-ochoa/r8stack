// Requirement refinement before implementation (format r8stack-requirements/v1).
// A refinement record is written before code for a material change: a new
// product, an architecture or platform change, or a new critical requirement.
// It lists the journeys and capabilities the change must support, the
// questions only the owner can answer (one at a time, each with a recommended
// default), a preliminary risk assessment, and the owner's approval.
//
// The module never answers a question and never approves anything: a
// recommended default is a proposal until a person accepts it. It hands the
// approved record to the next stages instead of inventing new formats:
//   - intent-drift.ts (r8stack-intent/v1) gets the approved intent and criteria,
//   - the feasibility gate (feasibility.ts) gets the capabilities that need proof,
//   - independent-review.ts gets risk signals for a preliminary review mode.

import type { IntentRecord } from './intent-drift.ts';
import { RISK_TRIGGERS, selectReviewMode } from './independent-review.ts';
import type { ModeSelection, RiskTrigger } from './independent-review.ts';
import { findSecretLikeValues } from './redact.ts';
import { looksLikeAgent } from './review-triggers.ts';

export const REQUIREMENTS_FORMAT = 'r8stack-requirements/v1';

export const CHANGE_KINDS = ['new-product', 'architecture-change', 'platform-change', 'new-critical-requirement', 'trivial'] as const;
export const CRITICALITY = ['must', 'should', 'optional'] as const;
export const CAPABILITY_SOURCES = ['explicit', 'implicit'] as const;
export const SCENARIO_KINDS = ['normal', 'lifecycle', 'failure'] as const;
export const EVIDENCE_KINDS = ['automated-test', 'browser-check', 'real-device-proof', 'manual-review', 'documentation'] as const;
export const MAX_CRITERIA_PER_UNIT = 5;
export const LEVELS = ['low', 'medium', 'high', 'unknown'] as const;
export const REVERSIBILITY = ['reversible', 'costly', 'irreversible', 'unknown'] as const;

export type ChangeKind = typeof CHANGE_KINDS[number];
export type Criticality = typeof CRITICALITY[number];
export type Level = typeof LEVELS[number];

export interface Target { platform: string; os?: string; device?: string; browser?: string; install?: string }
export interface Scenario { id: string; kind: typeof SCENARIO_KINDS[number]; given: string; expected: string; question?: string }
export interface AcceptanceCriterion { id: string; text: string; measure: string }
export interface Capability {
  id: string;
  statement: string;
  source: typeof CAPABILITY_SOURCES[number];
  criticality: Criticality;
  journeys: string[];
  targets: Target[];
  scenarios: Scenario[];
  acceptance: AcceptanceCriterion[];
  owner: string;
  evidence: Array<typeof EVIDENCE_KINDS[number]>;
  // "unknown" means nobody knows yet whether the platform can do it.
  feasibility: 'known' | 'unknown';
}
export interface Journey { id: string; name: string; steps: string[]; critical: boolean }
export interface Question {
  id: string;
  question: string;
  why: string;
  options: string[];
  recommended: string;
  capability?: string;
  irreversible?: boolean;
  status: 'open' | 'answered';
  answer?: string;
  answered_by?: string;
  answered_at?: string;
}
export interface RiskAssessment {
  blast_radius: Level;
  behavioral_complexity: Level;
  potential_damage: Level;
  reversibility: typeof REVERSIBILITY[number];
  evidence_gaps: string[];
  triggers: RiskTrigger[];
}
export interface Amendment { capability: string; change: 'removed' | 'downgraded'; reason: string; approved_by: string; approved_at: string }
export interface RequirementsRecord {
  format: typeof REQUIREMENTS_FORMAT;
  ticket: string;
  intent: string;
  change: { kind: ChangeKind; rationale: string };
  // What the agent read in the repository before asking anything. A question
  // the repository already answers should not reach the owner.
  inspected: Array<{ path: string; finding: string }>;
  scope?: { paths: string[] };
  // Migration and compatibility expectations: existing data, clients, links
  // and versions this change must keep working, or "none" with the reason.
  compatibility?: string[];
  journeys: Journey[];
  capabilities: Capability[];
  questions: Question[];
  risk?: RiskAssessment;
  approved?: { by: string; at: string };
  amendments?: Amendment[];
}

export type RefinementOutcome = 'skipped' | 'needs-answer' | 'escalate' | 'needs-approval' | 'ready' | 'invalid';
export interface RefinementAssessment {
  outcome: RefinementOutcome;
  ticket: string | null;
  // At most one question: the owner answers one thing at a time.
  next_question: Pick<Question, 'id' | 'question' | 'why' | 'options' | 'recommended'> | null;
  open_questions: number;
  escalations: string[];
  violations: string[];
  notes: string[];
}

const capabilityId = /^CAP-[A-Z0-9][A-Z0-9-]*$/;
const stableId = /^[A-Z][A-Z0-9]*-[A-Z0-9][A-Z0-9-]*$/;
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value));
// The same rule as the invariant registry: an agent or bot cannot own, answer or approve.
const agentIdentity = { test: (identity: string) => looksLikeAgent(identity) };
// Words that make a criterion untestable as written.
const vague = /\b(?:tbd|todo|etc\.?|as needed|and so on|somehow|if possible|fast|quickly|user[- ]friendly|intuitive|seamless(?:ly)?|robust|properly|works well)\b/i;
const criticalityRank: Record<Criticality, number> = { must: 0, should: 1, optional: 2 };

export function isTrivial(record: Pick<RequirementsRecord, 'change'>): boolean {
  return record?.change?.kind === 'trivial';
}

export function validateRequirements(record: unknown): string[] {
  const value = record as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['requirements record must be an object'];
  const violations: string[] = [];
  if (value.format !== REQUIREMENTS_FORMAT) violations.push(`format must be ${REQUIREMENTS_FORMAT}`);
  if (!nonEmpty(value.ticket) || !nonEmpty(value.intent)) violations.push('ticket and intent are required');
  if (!CHANGE_KINDS.includes(value.change?.kind)) violations.push(`change.kind must be one of ${CHANGE_KINDS.join(', ')}`);
  if (!nonEmpty(value.change?.rationale)) violations.push('change.rationale must say why the change is (or is not) material');
  if (!Array.isArray(value.inspected) || value.inspected.length === 0 || !value.inspected.every((item: any) => nonEmpty(item?.path) && nonEmpty(item?.finding))) {
    violations.push('inspected must list what was read in the repository (path and finding) before any question was asked');
  }
  const secrets = findSecretLikeValues(JSON.stringify(value));
  if (secrets.length > 0) violations.push(`record contains secret-like values (${secrets.join(', ')})`);
  if (value.approved !== undefined) violations.push(...validatePerson('approved', value.approved?.by, value.approved?.at));

  if (value.change?.kind === 'trivial') {
    // A trivial change needs only its rationale. It may not smuggle in critical requirements.
    const critical = (Array.isArray(value.capabilities) ? value.capabilities : []).filter((cap: any) => cap?.criticality === 'must');
    if (critical.length > 0) violations.push(`a trivial change cannot add must-have capabilities (${critical.map((cap: any) => cap.id).join(', ')}); classify it as new-critical-requirement`);
    return violations;
  }

  if (!Array.isArray(value.compatibility) || value.compatibility.length === 0 || !value.compatibility.every(nonEmpty)) violations.push('compatibility must state the migration and compatibility expectations (existing data, clients, versions), or "none" with the reason');
  const journeys = Array.isArray(value.journeys) ? value.journeys : [];
  if (!Array.isArray(value.journeys) || journeys.length === 0) violations.push('journeys must list at least one user journey');
  const journeyIds = new Set<string>();
  journeys.forEach((journey: any, index: number) => {
    const at = nonEmpty(journey?.id) ? journey.id : `journeys[${index}]`;
    if (!nonEmpty(journey?.id) || !stableId.test(journey.id)) violations.push(`${at}: id must be a stable id such as J-RECORD`);
    else if (journeyIds.has(journey.id)) violations.push(`${at}: id must be unique`);
    else journeyIds.add(journey.id);
    if (!nonEmpty(journey?.name) || !Array.isArray(journey?.steps) || journey.steps.length === 0) violations.push(`${at}: needs a name and at least one step`);
    if (typeof journey?.critical !== 'boolean') violations.push(`${at}: critical must be true or false`);
  });

  const questions = Array.isArray(value.questions) ? value.questions : [];
  if (!Array.isArray(value.questions)) violations.push('questions must be an array (empty when nothing is ambiguous)');
  const questionIds = new Set<string>();
  questions.forEach((question: any, index: number) => {
    const at = nonEmpty(question?.id) ? question.id : `questions[${index}]`;
    if (!nonEmpty(question?.id)) violations.push(`${at}: id is required`);
    else if (questionIds.has(question.id)) violations.push(`${at}: id must be unique`);
    else questionIds.add(question.id);
    for (const field of ['question', 'why', 'recommended']) if (!nonEmpty(question?.[field])) violations.push(`${at}: ${field} is required; every question carries a recommended default and why it matters`);
    if (!Array.isArray(question?.options) || question.options.length < 2) violations.push(`${at}: options must list at least two real choices`);
    else if (nonEmpty(question?.recommended) && !question.options.includes(question.recommended)) violations.push(`${at}: recommended must be one of the options`);
    if (question?.status !== 'open' && question?.status !== 'answered') violations.push(`${at}: status must be open or answered`);
    if (question?.status === 'answered') {
      if (!nonEmpty(question.answer)) violations.push(`${at}: an answered question records the answer`);
      violations.push(...validatePerson(`${at}: answer`, question.answered_by, question.answered_at));
    }
    if (question?.status === 'open' && (question.answer !== undefined || question.answered_by !== undefined)) violations.push(`${at}: an open question cannot carry an answer; a recommended default is not an answer`);
  });

  const capabilities = Array.isArray(value.capabilities) ? value.capabilities : [];
  if (!Array.isArray(value.capabilities) || capabilities.length === 0) violations.push('capabilities must list at least one capability');
  const capabilityIds = new Set<string>();
  capabilities.forEach((cap: any, index: number) => {
    const at = nonEmpty(cap?.id) ? cap.id : `capabilities[${index}]`;
    if (!nonEmpty(cap?.id) || !capabilityId.test(cap.id)) violations.push(`${at}: id must be a stable capability id such as CAP-RECORD-LOCK`);
    else if (capabilityIds.has(cap.id)) violations.push(`${at}: id must be unique`);
    else capabilityIds.add(cap.id);
    if (!nonEmpty(cap?.statement)) violations.push(`${at}: statement is required`);
    if (!CAPABILITY_SOURCES.includes(cap?.source)) violations.push(`${at}: source must be explicit or implicit`);
    if (!CRITICALITY.includes(cap?.criticality)) violations.push(`${at}: criticality must be must, should or optional`);
    if (cap?.feasibility !== 'known' && cap?.feasibility !== 'unknown') violations.push(`${at}: feasibility must be known or unknown`);
    if (!Array.isArray(cap?.journeys) || cap.journeys.length === 0) violations.push(`${at}: journeys must name the journeys it serves`);
    else for (const journey of cap.journeys) if (!journeyIds.has(journey)) violations.push(`${at}: journey ${journey} is not declared`);
    if (!Array.isArray(cap?.targets) || cap.targets.length === 0 || !cap.targets.every((target: any) => nonEmpty(target?.platform))) violations.push(`${at}: targets must name at least one platform`);
    if (!Array.isArray(cap?.scenarios)) violations.push(`${at}: scenarios must be an array`);
    else cap.scenarios.forEach((scenario: any, i: number) => {
      if (!nonEmpty(scenario?.id) || !SCENARIO_KINDS.includes(scenario?.kind) || !nonEmpty(scenario?.given) || !nonEmpty(scenario?.expected)) violations.push(`${at}: scenarios[${i}] needs id, kind (normal, lifecycle, failure), given and expected`);
      if (scenario?.question !== undefined && !questionIds.has(scenario.question)) violations.push(`${at}: scenarios[${i}] points at unknown question ${scenario.question}`);
    });
    if (cap?.criticality === 'must' && Array.isArray(cap?.scenarios) && !cap.scenarios.some((scenario: any) => scenario?.kind === 'failure')) violations.push(`${at}: a must-have capability needs at least one failure scenario`);
    if (!Array.isArray(cap?.acceptance) || cap.acceptance.length === 0) violations.push(`${at}: acceptance must list at least one measurable criterion`);
    else cap.acceptance.forEach((criterion: any, i: number) => {
      if (!nonEmpty(criterion?.id) || !nonEmpty(criterion?.text) || !nonEmpty(criterion?.measure)) violations.push(`${at}: acceptance[${i}] needs id, text and measure (how a check observes it)`);
      else if (vague.test(criterion.text) || vague.test(criterion.measure)) violations.push(`${at}: acceptance ${criterion.id} is not measurable as written ("${criterion.text}")`);
    });
    if (!nonEmpty(cap?.owner)) violations.push(`${at}: owner is required`);
    else if (agentIdentity.test(cap.owner)) violations.push(`${at}: owner must be a person, not an agent`);
    if (!Array.isArray(cap?.evidence) || cap.evidence.length === 0 || !cap.evidence.every((kind: any) => EVIDENCE_KINDS.includes(kind))) violations.push(`${at}: evidence must list required proof kinds (${EVIDENCE_KINDS.join(', ')})`);
    else if (cap.criticality === 'must' && cap.evidence.every((kind: string) => kind === 'documentation')) violations.push(`${at}: documentation alone cannot prove a must-have capability`);
  });
  for (const question of questions) if (question?.capability !== undefined && !capabilityIds.has(question.capability)) violations.push(`${question.id}: capability ${question.capability} is not declared`);

  if (value.risk === undefined) violations.push('risk is required for a material change: blast radius, behavioral complexity, potential damage, reversibility, evidence gaps');
  else {
    for (const field of ['blast_radius', 'behavioral_complexity', 'potential_damage']) if (!LEVELS.includes(value.risk?.[field])) violations.push(`risk.${field} must be one of ${LEVELS.join(', ')}`);
    if (!REVERSIBILITY.includes(value.risk?.reversibility)) violations.push(`risk.reversibility must be one of ${REVERSIBILITY.join(', ')}`);
    if (!Array.isArray(value.risk?.evidence_gaps)) violations.push('risk.evidence_gaps must be an array (empty when there are none)');
    if (!Array.isArray(value.risk?.triggers) || !value.risk.triggers.every((trigger: any) => RISK_TRIGGERS.includes(trigger))) violations.push(`risk.triggers must use the review triggers: ${RISK_TRIGGERS.join(', ')}`);
  }
  if (value.amendments !== undefined) {
    if (!Array.isArray(value.amendments)) violations.push('amendments must be an array');
    else value.amendments.forEach((amendment: any, i: number) => {
      if (!nonEmpty(amendment?.capability) || (amendment?.change !== 'removed' && amendment?.change !== 'downgraded') || !nonEmpty(amendment?.reason)) violations.push(`amendments[${i}] needs capability, change (removed or downgraded) and reason`);
      violations.push(...validatePerson(`amendments[${i}]`, amendment?.approved_by, amendment?.approved_at));
    });
  }
  return violations;
}

function validatePerson(at: string, by: unknown, when: unknown): string[] {
  const violations: string[] = [];
  if (!nonEmpty(by) || !isDate(when)) violations.push(`${at} needs who (a person) and when (a date)`);
  else if (agentIdentity.test(by)) violations.push(`${at} was recorded by an agent; only a person can answer or approve`);
  return violations;
}

// A requirement may only shrink with an approved amendment. Compares the
// current record with the last approved one and reports every removed or
// downgraded capability that no approved amendment explains.
export function findSilentDowngrades(previous: RequirementsRecord, current: RequirementsRecord): string[] {
  const approvedAmendments = (current.amendments ?? []).filter(item => nonEmpty(item.approved_by) && !agentIdentity.test(item.approved_by) && isDate(item.approved_at) && nonEmpty(item.reason));
  const explained = (id: string, change: Amendment['change']) => approvedAmendments.some(item => item.capability === id && item.change === change);
  const now = new Map((current.capabilities ?? []).map(cap => [cap.id, cap]));
  const findings: string[] = [];
  for (const before of previous.capabilities ?? []) {
    const after = now.get(before.id);
    if (after === undefined) {
      if (!explained(before.id, 'removed')) findings.push(`${before.id} was removed without an approved amendment`);
    } else if (criticalityRank[after.criticality] > criticalityRank[before.criticality] && !explained(before.id, 'downgraded')) {
      findings.push(`${before.id} went from ${before.criticality} to ${after.criticality} without an approved amendment`);
    } else {
      const lost = before.acceptance.filter(item => !after.acceptance.some(other => other.id === item.id));
      if (lost.length > 0 && !explained(before.id, 'downgraded')) findings.push(`${before.id} lost acceptance criteria ${lost.map(item => item.id).join(', ')} without an approved amendment`);
    }
  }
  return findings;
}

// Orders open questions so the one that blocks the most comes first:
// irreversible decisions, then must-have capabilities, then the rest.
function rankQuestion(question: Question, capabilities: Map<string, Capability>): number {
  if (question.irreversible) return 0;
  const cap = question.capability === undefined ? undefined : capabilities.get(question.capability);
  if (cap === undefined) return 2;
  return 1 + criticalityRank[cap.criticality];
}

export function assessRequirements(record: RequirementsRecord, options: { previous?: RequirementsRecord } = {}): RefinementAssessment {
  const ticket = nonEmpty((record as any)?.ticket) ? record.ticket : null;
  const base = { ticket, next_question: null, open_questions: 0, escalations: [] as string[], notes: [] as string[] };
  const violations = validateRequirements(record);
  if (options.previous !== undefined) violations.push(...findSilentDowngrades(options.previous, record));
  if (violations.length > 0) return { ...base, outcome: 'invalid', violations };

  if (isTrivial(record)) {
    return { ...base, outcome: 'skipped', violations: [], notes: [`refinement skipped: ${record.change.rationale}`] };
  }

  const capabilities = new Map(record.capabilities.map(cap => [cap.id, cap]));
  const open = record.questions.filter(question => question.status === 'open')
    .map((question, index) => ({ question, index, rank: rankQuestion(question, capabilities) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
  const answered = new Set(record.questions.filter(question => question.status === 'answered').map(question => question.id));

  const escalations: string[] = [];
  for (const cap of record.capabilities) {
    if (cap.criticality === 'must' && cap.feasibility === 'unknown') escalations.push(`${cap.id}: must-have capability with unknown feasibility; prove it (feasibility gate) before committing to an architecture`);
    for (const scenario of cap.scenarios) if (scenario.question !== undefined && !answered.has(scenario.question)) escalations.push(`${cap.id}/${scenario.id}: expected behaviour depends on open question ${scenario.question}`);
  }
  const risk = record.risk!;
  if (risk.reversibility === 'irreversible' || risk.reversibility === 'unknown') escalations.push(`reversibility is ${risk.reversibility}: the owner approves the rollback boundary before architecture is committed`);
  for (const field of ['blast_radius', 'behavioral_complexity', 'potential_damage'] as const) if (risk[field] === 'unknown') escalations.push(`risk.${field} is unknown`);

  const next = open[0]?.question;
  const next_question = next === undefined ? null : { id: next.id, question: next.question, why: next.why, options: next.options, recommended: next.recommended };
  const notes = risk.evidence_gaps.map(gap => `evidence gap: ${gap}`);
  // Large capabilities are hard to prove in one step: suggest splitting them
  // into units that can each be verified and merged on their own.
  for (const cap of record.capabilities) if (cap.acceptance.length > MAX_CRITERIA_PER_UNIT) notes.push(`${cap.id} has ${cap.acceptance.length} acceptance criteria; split it into independently verifiable units of at most ${MAX_CRITERIA_PER_UNIT}`);

  if (open.length > 0) return { ...base, outcome: 'needs-answer', next_question, open_questions: open.length, escalations, violations: [], notes };
  if (record.approved === undefined) return { ...base, outcome: 'needs-approval', escalations, violations: [], notes: [...notes, 'every question is answered; the owner approves the record before implementation'] };
  // Approved and answered. Unknown feasibility still escalates: the next stage
  // is the feasibility gate, not production code.
  return { ...base, outcome: escalations.length > 0 ? 'escalate' : 'ready', escalations, violations: [], notes };
}

// Hand-off to intent-drift.ts: the approved intent and every acceptance
// criterion of the must and should capabilities, so drift is measured
// against what the owner approved. Optional capabilities stay out.
export function toIntentRecord(record: RequirementsRecord, baseRevision: string): IntentRecord {
  if (record.approved === undefined) throw new Error('the refinement record is not approved; an intent record needs a real approval');
  if (record.scope === undefined || record.scope.paths.length === 0) throw new Error('the refinement record needs scope.paths before it can become an intent record');
  const criteria = record.capabilities
    .filter(cap => cap.criticality !== 'optional')
    .flatMap(cap => cap.acceptance.map(item => ({ id: `${cap.id}.${item.id}`, text: `${item.text} (measured by: ${item.measure})` })));
  return {
    format: 'r8stack-intent/v1',
    ticket: record.ticket,
    intent: record.intent,
    base_revision: baseRevision,
    approved: { by: record.approved.by, at: record.approved.at },
    scope: { paths: [...record.scope.paths] },
    criteria,
    amendments: []
  };
}

// Hand-off to the feasibility gate: capabilities whose platform behaviour must
// be proven before an architecture is chosen.
export function capabilitiesNeedingProof(record: RequirementsRecord): Capability[] {
  return record.capabilities.filter(cap => cap.feasibility === 'unknown' || cap.evidence.includes('real-device-proof'));
}

// Hand-off to independent review: the preliminary review mode the recorded
// risk warrants. Irreversibility and unknown critical capabilities are added
// as triggers even when the author did not list them.
export function preliminaryReview(record: RequirementsRecord): ModeSelection & { triggers: RiskTrigger[] } {
  const triggers = new Set<RiskTrigger>(record.risk?.triggers ?? []);
  if (record.risk?.reversibility === 'irreversible') triggers.add('one-way-change');
  if (record.risk?.reversibility === 'unknown' || record.capabilities.some(cap => cap.criticality === 'must' && cap.feasibility === 'unknown')) triggers.add('unknown-risk');
  const list = [...triggers];
  return { ...selectReviewMode({ triggers: list }), triggers: list };
}
