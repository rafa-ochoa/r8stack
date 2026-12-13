// Versioned invariant registry (format r8stack-invariants/v1).
// The registry is an index of guardrails that the enforceable-guardrails skill
// has already justified. It does not enforce anything itself: every rule names
// the verifier that does (a frontend-check rule, a command, or manual review).
// Behavior acceptance criteria are not invariants; they belong to the feature
// map or the intent record of one change (see intent-drift.ts).

import { looksLikeAgent } from './review-triggers.ts';

export const INVARIANTS_FORMAT = 'r8stack-invariants/v1';

export const RULE_STATUSES = ['candidate', 'shadow', 'enforced', 'retired'] as const;
export const RULE_SEVERITIES = ['blocking', 'advisory'] as const;
export const VERIFIER_KINDS = ['frontend-rule', 'command', 'manual-review'] as const;
export const EXPECTATIONS = ['required', 'forbidden'] as const;
export const PROVENANCE_SOURCES = ['review-feedback', 'incident', 'audit', 'ticket', 'skill-contract'] as const;

// Exceptions must expire. A longer exception is a rule change, not an exception.
export const MAX_EXCEPTION_DAYS = 180;

export type RuleStatus = typeof RULE_STATUSES[number];

export interface RuleScope { paths: string[]; surfaces?: string[] }
export interface Verifier { kind: typeof VERIFIER_KINDS[number]; ref?: string; command?: string[] }
export interface Provenance { source: typeof PROVENANCE_SOURCES[number]; ref: string; summary: string }
export interface Approval { by: string; at: string }
export interface RuleException { id: string; scope: RuleScope; reason: string; approved_by: string; approved_at: string; expires_at: string }
export interface PromotionGate {
  max_false_positive_rate: number;
  max_false_negative_rate: number;
  min_fixtures: number;
  rollback: string;
  approved_by: string;
  approved_at: string;
}

export interface InvariantRule {
  id: string;
  version: number;
  kind: 'invariant';
  intent: string;
  contract: string;
  scope: RuleScope;
  asserts: { subject: string; expectation: typeof EXPECTATIONS[number] };
  verifier: Verifier;
  severity: typeof RULE_SEVERITIES[number];
  status: RuleStatus;
  provenance: Provenance[];
  owner: string;
  approved?: Approval;
  review_by: string;
  exceptions: RuleException[];
  fixtures: { positive: string[]; negative: string[] };
  promotion?: PromotionGate;
  supersedes?: string;
}

export interface InvariantRegistry { format: typeof INVARIANTS_FORMAT; rules: InvariantRule[] }

export interface RegistryConflict { kind: 'contradiction' | 'duplicate'; rules: [string, string]; subject: string; detail: string }

export interface RegistryAssessment {
  violations: string[];
  conflicts: RegistryConflict[];
  overdue_reviews: string[];
  expired_exceptions: string[];
  active_exceptions: string[];
}

const ruleId = /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/;
const isDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value));
const nonEmpty = (value: unknown) => typeof value === 'string' && value.trim() !== '';
// Owners answer for a rule; an agent or a bot cannot.
const agentOwner = { test: (identity: string) => looksLikeAgent(identity) };

export function validateRegistry(registry: unknown): string[] {
  const value = registry as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['registry must be an object'];
  const violations: string[] = [];
  if (value.format !== INVARIANTS_FORMAT) violations.push(`format must be ${INVARIANTS_FORMAT}`);
  if (!Array.isArray(value.rules)) return [...violations, 'rules must be an array'];
  const seen = new Set<string>();
  value.rules.forEach((rule: any, index: number) => {
    const at = nonEmpty(rule?.id) ? rule.id : `rules[${index}]`;
    if (typeof rule?.id !== 'string' || !ruleId.test(rule.id)) violations.push(`${at}: id must be a stable dotted slug such as frontend.no-horizontal-overflow`);
    else if (seen.has(rule.id)) violations.push(`${at}: id must be unique; publish a new version instead of a second entry`);
    else seen.add(rule.id);
    if (rule?.kind !== 'invariant') violations.push(`${at}: kind must be invariant; acceptance criteria for one change belong in its feature map or intent record`);
    if (!Number.isInteger(rule?.version) || rule.version < 1) violations.push(`${at}: version must be a positive integer`);
    for (const field of ['intent', 'contract', 'owner']) if (!nonEmpty(rule?.[field])) violations.push(`${at}: ${field} is required`);
    if (nonEmpty(rule?.owner) && agentOwner.test(rule.owner)) violations.push(`${at}: owner must be a person who answers for the rule, not an agent`);
    if (!Array.isArray(rule?.scope?.paths) || rule.scope.paths.length === 0 || !rule.scope.paths.every(nonEmpty)) violations.push(`${at}: scope.paths must list at least one path pattern`);
    if (!nonEmpty(rule?.asserts?.subject) || !EXPECTATIONS.includes(rule?.asserts?.expectation)) violations.push(`${at}: asserts needs a subject and an expectation of required or forbidden`);
    if (!RULE_SEVERITIES.includes(rule?.severity)) violations.push(`${at}: severity must be blocking or advisory`);
    if (!RULE_STATUSES.includes(rule?.status)) violations.push(`${at}: status must be one of ${RULE_STATUSES.join(', ')}`);
    if (!isDate(rule?.review_by)) violations.push(`${at}: review_by must be a date`);
    violations.push(...validateVerifier(at, rule?.verifier));
    if (!Array.isArray(rule?.provenance) || rule.provenance.length === 0) violations.push(`${at}: provenance must cite at least one source`);
    else rule.provenance.forEach((item: any, i: number) => {
      if (!PROVENANCE_SOURCES.includes(item?.source) || !nonEmpty(item?.ref) || !nonEmpty(item?.summary)) violations.push(`${at}: provenance[${i}] needs source (${PROVENANCE_SOURCES.join(', ')}), ref and summary`);
    });
    const fixtures = rule?.fixtures;
    if (!Array.isArray(fixtures?.positive) || !Array.isArray(fixtures?.negative)) violations.push(`${at}: fixtures.positive and fixtures.negative must be arrays`);
    if (!Array.isArray(rule?.exceptions)) violations.push(`${at}: exceptions must be an array (empty when there are none)`);
    else rule.exceptions.forEach((item: any, i: number) => violations.push(...validateException(`${at}: exceptions[${i}]`, item)));

    // What each lifecycle stage requires.
    const status = rule?.status as RuleStatus;
    const hasFixtures = Array.isArray(fixtures?.positive) && Array.isArray(fixtures?.negative) && fixtures.positive.length > 0 && fixtures.negative.length > 0;
    if ((status === 'shadow' || status === 'enforced') && !hasFixtures) violations.push(`${at}: a ${status} rule needs at least one positive and one negative fixture`);
    if ((status === 'shadow' || status === 'enforced') && rule?.verifier?.kind === 'manual-review') violations.push(`${at}: a ${status} rule needs an executable verifier, not manual review`);
    if (status === 'enforced' && !(nonEmpty(rule?.approved?.by) && isDate(rule?.approved?.at))) violations.push(`${at}: an enforced rule needs a recorded human approval`);
    if (status === 'enforced' && rule?.severity === 'blocking') violations.push(...validatePromotion(at, rule?.promotion));
    if (status !== 'enforced' && rule?.severity === 'blocking') violations.push(`${at}: only an enforced rule may block; use advisory while it is ${status}`);
  });
  return violations;
}

function validateVerifier(at: string, verifier: any): string[] {
  if (!VERIFIER_KINDS.includes(verifier?.kind)) return [`${at}: verifier.kind must be one of ${VERIFIER_KINDS.join(', ')}`];
  if (verifier.kind === 'frontend-rule' && !nonEmpty(verifier.ref)) return [`${at}: a frontend-rule verifier names the r8stack frontend rule in ref`];
  if (verifier.kind === 'command' && (!Array.isArray(verifier.command) || verifier.command.length === 0 || !verifier.command.every(nonEmpty))) return [`${at}: a command verifier needs command as an argument array (no shell)`];
  return [];
}

function validateException(at: string, item: any): string[] {
  const violations: string[] = [];
  if (!nonEmpty(item?.id) || !nonEmpty(item?.reason) || !nonEmpty(item?.approved_by)) violations.push(`${at} needs id, reason and approved_by`);
  if (!Array.isArray(item?.scope?.paths) || item.scope.paths.length === 0) violations.push(`${at} needs scope.paths`);
  if (!isDate(item?.approved_at) || !isDate(item?.expires_at)) return [...violations, `${at} needs approved_at and expires_at dates; exceptions must expire`];
  const days = (Date.parse(item.expires_at) - Date.parse(item.approved_at)) / 86_400_000;
  if (days <= 0) violations.push(`${at} expires before it was approved`);
  if (days > MAX_EXCEPTION_DAYS) violations.push(`${at} lasts ${Math.round(days)} days; the limit is ${MAX_EXCEPTION_DAYS}, so change the rule instead`);
  return violations;
}

function validatePromotion(at: string, gate: any): string[] {
  const rate = (value: unknown) => typeof value === 'number' && value >= 0 && value <= 1;
  if (gate === undefined || gate === null) return [`${at}: a blocking rule needs a promotion gate with thresholds, rollback and approval`];
  const violations: string[] = [];
  if (!rate(gate.max_false_positive_rate) || !rate(gate.max_false_negative_rate)) violations.push(`${at}: promotion thresholds must be rates between 0 and 1`);
  if (!Number.isInteger(gate.min_fixtures) || gate.min_fixtures < 2) violations.push(`${at}: promotion.min_fixtures must be at least 2`);
  if (!nonEmpty(gate.rollback)) violations.push(`${at}: promotion.rollback must say how to stop blocking`);
  if (!nonEmpty(gate.approved_by) || !isDate(gate.approved_at)) violations.push(`${at}: promotion thresholds need a recorded human approval`);
  return violations;
}

// Conflicts, overdue reviews and exception state at a point in time. The
// registry is still valid when it has conflicts: they are surfaced for a person
// to resolve, never resolved automatically.
export function assessRegistry(registry: InvariantRegistry, now: Date = new Date()): RegistryAssessment {
  const violations = validateRegistry(registry);
  const live = Array.isArray(registry?.rules) ? registry.rules.filter(rule => rule?.status !== 'retired') : [];
  const conflicts: RegistryConflict[] = [];
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i];
      const b = live[j];
      if (a.asserts?.subject !== b.asserts?.subject || !scopesOverlap(a.scope, b.scope)) continue;
      if (a.supersedes === b.id || b.supersedes === a.id) continue;
      const kind = a.asserts.expectation === b.asserts.expectation ? 'duplicate' : 'contradiction';
      conflicts.push({ kind, rules: [a.id, b.id], subject: a.asserts.subject, detail: kind === 'contradiction' ? `${a.id} says ${a.asserts.expectation} and ${b.id} says ${b.asserts.expectation} for overlapping paths` : `${a.id} and ${b.id} assert the same thing for overlapping paths` });
    }
  }
  const overdue = live.filter(rule => isDate(rule.review_by) && Date.parse(rule.review_by) < now.getTime()).map(rule => `${rule.id}: review was due ${rule.review_by}`);
  const expired: string[] = [];
  const active: string[] = [];
  for (const rule of live) {
    for (const exception of rule.exceptions ?? []) {
      (Date.parse(exception.expires_at) <= now.getTime() ? expired : active).push(`${rule.id}#${exception.id}`);
    }
  }
  return { violations, conflicts, overdue_reviews: overdue, expired_exceptions: expired, active_exceptions: active };
}

// Whether a rule applies to a path now, and which unexpired exception waives it.
export function ruleApplies(rule: InvariantRule, path: string, now: Date = new Date()): { applies: boolean; waived_by?: string } {
  if (rule.status === 'retired' || !rule.scope.paths.some(pattern => matchesGlob(path, pattern))) return { applies: false };
  const exception = rule.exceptions.find(item => Date.parse(item.expires_at) > now.getTime() && item.scope.paths.some(pattern => matchesGlob(path, pattern)));
  return exception === undefined ? { applies: true } : { applies: false, waived_by: exception.id };
}

export function matchesGlob(path: string, pattern: string): boolean {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '*' && pattern[i + 1] === '*') {
      i++;
      if (pattern[i + 1] === '/') { i++; source += '(?:.*/)?'; } else source += '.*';
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  // s: "**" must also cross a line break in a file name.
  return new RegExp(`^${source}$`, 's').test(path.replace(/\\/g, '/'));
}

// Conservative overlap: two patterns overlap when the literal prefix of one is
// a prefix of the other. It can report an overlap that does not exist, never
// miss one; a person then decides.
export function scopesOverlap(a: RuleScope, b: RuleScope): boolean {
  const prefix = (pattern: string) => pattern.split(/[*?]/)[0];
  return a.paths.some(p => b.paths.some(q => prefix(p).startsWith(prefix(q)) || prefix(q).startsWith(prefix(p))));
}
