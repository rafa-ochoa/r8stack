// Periodic guardrail review (format r8stack-guardrail-observations/v1).
// Builds a review agenda from the invariant registry, shadow-mode records,
// field observations (hits, false positives, missed regressions, deferred
// risks) and mined candidates. It proposes additions, revisions, rollbacks and
// retirements with provenance and an owner. It never changes policy on its own:
// a proposal changes the registry only through applyProposal, which requires a
// recorded human approval and a tracked follow-up.

import type { InvariantRegistry, InvariantRule } from './invariants.ts';
import { looksLikeAgent } from './review-triggers.ts';
import type { ShadowRecord } from './shadow-mode.ts';
import type { Candidate } from './review-mining.ts';

export const OBSERVATIONS_FORMAT = 'r8stack-guardrail-observations/v1';

export interface Observation {
  rule: string;
  kind: 'hit' | 'false-positive' | 'missed-regression' | 'deferred-risk';
  at: string;
  ref: string;
  note?: string;
}

export type ProposalAction = 'add' | 'revise' | 'rollback' | 'retire' | 'review' | 'resolve-exception' | 'review-deferred-risk';

export interface Proposal {
  id: string;
  action: ProposalAction;
  rule: string;
  reason: string;
  provenance: string[];
  owner: string | null;
  requires_review: true;
}

export interface RuleMetrics { hits: number; false_positives: number; missed_regressions: number; deferred_risks: number; false_positive_rate: number | null }

export interface ReviewAgenda {
  period: { from: string; to: string };
  metrics: Record<string, RuleMetrics>;
  proposals: Proposal[];
}

export interface ReviewOptions {
  now: Date;
  periodDays?: number;
  // Above this share of false positives among reported matches a rule is revised. Used when the rule has no promotion gate.
  defaultMaxFalsePositiveRate?: number;
  // An enforced rule that matched nothing for this many days is proposed for retirement review.
  idleDays?: number;
  deferredRiskDays?: number;
}

const day = 86_400_000;

export function planReview(input: { registry: InvariantRegistry; observations?: Observation[]; shadow?: ShadowRecord[]; candidates?: Candidate[] }, options: ReviewOptions): ReviewAgenda {
  const now = options.now.getTime();
  const from = now - (options.periodDays ?? 30) * day;
  const observations = (input.observations ?? []).filter(item => Date.parse(item.at) <= now);
  const inPeriod = observations.filter(item => Date.parse(item.at) >= from);
  const proposals: Proposal[] = [];
  const propose = (action: ProposalAction, rule: string, reason: string, provenance: string[], owner: string | null) => proposals.push({ id: `${action}:${rule}:${proposals.length + 1}`, action, rule, reason, provenance, owner, requires_review: true });

  const metrics: Record<string, RuleMetrics> = {};
  const live = input.registry.rules.filter(rule => rule.status !== 'retired');
  for (const rule of live) {
    const mine = inPeriod.filter(item => item.rule === rule.id);
    const count = (kind: Observation['kind']) => mine.filter(item => item.kind === kind).length;
    const hits = count('hit');
    const falsePositives = count('false-positive');
    metrics[rule.id] = { hits, false_positives: falsePositives, missed_regressions: count('missed-regression'), deferred_risks: count('deferred-risk'), false_positive_rate: hits + falsePositives === 0 ? null : Math.round((falsePositives / (hits + falsePositives)) * 1000) / 1000 };
  }

  for (const rule of live) {
    const m = metrics[rule.id];
    const refs = (kind: Observation['kind']) => inPeriod.filter(item => item.rule === rule.id && item.kind === kind).map(item => item.ref);
    const limit = rule.promotion?.max_false_positive_rate ?? options.defaultMaxFalsePositiveRate ?? 0.2;
    if (m.false_positive_rate !== null && m.false_positive_rate > limit) {
      if (rule.severity === 'blocking') propose('rollback', rule.id, `false positive rate ${m.false_positive_rate} is above ${limit}; stop blocking while the verifier is revised (${rule.promotion?.rollback ?? 'set severity to advisory'})`, refs('false-positive'), rule.owner);
      propose('revise', rule.id, `false positive rate ${m.false_positive_rate} is above ${limit}; narrow the verifier and add the reported cases as clean fixtures`, refs('false-positive'), rule.owner);
    }
    if (m.missed_regressions > 0) propose('revise', rule.id, `${m.missed_regressions} regression(s) got past this rule; add them as violating fixtures and fix the verifier`, refs('missed-regression'), rule.owner);
    const lastHit = observations.filter(item => item.rule === rule.id && item.kind === 'hit').map(item => Date.parse(item.at)).sort().pop();
    const idleSince = lastHit ?? (rule.approved ? Date.parse(rule.approved.at) : undefined);
    if (rule.status === 'enforced' && idleSince !== undefined && now - idleSince > (options.idleDays ?? 180) * day) {
      propose('retire', rule.id, `no match since ${new Date(idleSince).toISOString().slice(0, 10)}; confirm the risk still exists or retire the rule`, [], rule.owner);
    }
    if (Date.parse(rule.review_by) < now) propose('review', rule.id, `scheduled review was due ${rule.review_by}`, [], rule.owner);
    for (const exception of rule.exceptions) {
      if (Date.parse(exception.expires_at) <= now) proposals.push({ id: `resolve-exception:${rule.id}#${exception.id}`, action: 'resolve-exception', rule: rule.id, reason: `exception ${exception.id} expired ${exception.expires_at}; remove it or approve a rule change`, provenance: [], owner: rule.owner, requires_review: true });
    }
    const oldRisks = observations.filter(item => item.rule === rule.id && item.kind === 'deferred-risk' && now - Date.parse(item.at) > (options.deferredRiskDays ?? 90) * day);
    if (oldRisks.length > 0) propose('review-deferred-risk', rule.id, `${oldRisks.length} deferred risk(s) older than ${options.deferredRiskDays ?? 90} days`, oldRisks.map(item => item.ref), rule.owner);
  }

  for (const record of input.shadow ?? []) {
    const rule = live.find(item => item.id === record.rule.id);
    if (rule === undefined || rule.status !== 'shadow') continue;
    if (record.decision === 'eligible-for-owner-approval') propose('revise', rule.id, `shadow run is within approved thresholds (${record.decision_reason}); the owner may enforce it`, [`shadow:${record.created_at}`], rule.owner);
    else if (record.decision === 'keep-in-shadow') propose('revise', rule.id, `shadow run: ${record.decision_reason}`, [`shadow:${record.created_at}`], rule.owner);
  }

  const known = new Set(input.registry.rules.flatMap(rule => rule.provenance.map(item => item.ref)));
  for (const candidate of input.candidates ?? []) {
    if (candidate.provenance.every(ref => known.has(ref))) continue;
    propose('add', candidate.root_cause, `mined candidate seen ${candidate.frequency} time(s), score ${candidate.score}`, candidate.provenance, null);
  }

  return { period: { from: new Date(from).toISOString(), to: new Date(now).toISOString() }, metrics, proposals };
}

export interface ApprovedChange {
  proposal: Proposal;
  approved_by: string;
  approved_at: string;
  follow_up: string;
  // The new or edited rule for add and revise; ignored for rollback and retire.
  rule?: InvariantRule;
}

const agentName = { test: (identity: string) => looksLikeAgent(identity) };

// The only path from a proposal to the registry. Returns a new registry and
// leaves the input untouched.
export function applyProposal(registry: InvariantRegistry, change: ApprovedChange): InvariantRegistry {
  if (typeof change.approved_by !== 'string' || change.approved_by.trim() === '' || agentName.test(change.approved_by)) throw new Error('a policy change needs a person\'s approval; agents cannot approve');
  if (typeof change.approved_at !== 'string' || Number.isNaN(Date.parse(change.approved_at))) throw new Error('approved_at must be a date');
  if (typeof change.follow_up !== 'string' || change.follow_up.trim() === '') throw new Error('a policy change needs a tracked follow-up (ticket or issue)');
  const rules = structuredClone(registry.rules);
  const index = rules.findIndex(rule => rule.id === (change.rule?.id ?? change.proposal.rule));
  const { action } = change.proposal;
  const note = { source: 'ticket' as const, ref: change.follow_up, summary: `${action} approved by ${change.approved_by} on ${change.approved_at}: ${change.proposal.reason}` };
  if (action === 'add') {
    if (change.rule === undefined) throw new Error('add needs the new rule');
    if (index !== -1) throw new Error(`rule ${change.rule.id} already exists`);
    rules.push({ ...change.rule, provenance: [...change.rule.provenance, note] });
  } else {
    if (index === -1) throw new Error(`rule ${change.proposal.rule} is not in the registry`);
    const current = rules[index];
    if (action === 'revise' || action === 'review' || action === 'resolve-exception' || action === 'review-deferred-risk') {
      const next = change.rule ?? current;
      rules[index] = { ...next, id: current.id, version: current.version + 1, provenance: [...next.provenance, note] };
    } else if (action === 'rollback') {
      rules[index] = { ...current, version: current.version + 1, severity: 'advisory', provenance: [...current.provenance, note] };
    } else if (action === 'retire') {
      rules[index] = { ...current, version: current.version + 1, status: 'retired', severity: 'advisory', provenance: [...current.provenance, note] };
    }
  }
  return { ...registry, rules };
}
