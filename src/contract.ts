// Project verification contract (format r8stack-contract/v1).
// An opt-in, versioned file (r8stack.contract.json) that says, for one
// project, which capabilities must be proven, in which environments, by which
// evidence, how fresh that evidence must be, and which checks and approvals
// each risk lane requires. It adds no receipt format: proofs point at what the
// existing records already hold.
//   check:<id>       a check in an r8stack-evidence/v1 receipt (r8stack verify)
//   criterion:<id>   a row of the receipt's acceptance matrix
//   smoke:<id>       a deployment smoke check in the receipt
//   invariant:<id>   an enforced rule of the invariant registry whose command ran as a receipt check
//   feasibility:<capability id>  the feasibility gate result (r8stack feasibility)
//
// Missing, stale, mismatched or inconclusive proof never becomes a pass. The
// contract itself only counts when a person approved its exact content; a
// change that edits the contract without that approval is judged against the
// base branch's contract, so an implementer cannot loosen the policy to pass
// its own change.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { validateReceiptStructure } from './evidence.ts';
import type { EvidenceReceipt } from './evidence.ts';
import type { InvariantRegistry } from './invariants.ts';
import { gitFields } from './git-paths.ts';
import { classifyChanges, DEFAULT_AGENTS, globToRegExp, hasIdentity, looksLikeAgent, matchesAny, validateReviewConfig } from './review-triggers.ts';
import type { ChangedFile, ReviewConfig } from './review-triggers.ts';
import type { VerifyConfig } from './runner.ts';
import { validateConfig } from './runner.ts';
import { findSecretLikeValues, redact } from './redact.ts';
import { proposeConfig } from './init-config.ts';
import type { RequirementsRecord } from './requirements.ts';
import { isInTheFuture } from './clock.ts';

export const CONTRACT_FORMAT = 'r8stack-contract/v1';
export const CONTRACT_FILE = 'r8stack.contract.json';
export const CRITICALITY = ['critical', 'standard', 'optional'] as const;
export const PROOF_KINDS = ['check', 'criterion', 'smoke', 'invariant', 'feasibility'] as const;
export const LANES = ['low', 'medium', 'high'] as const;
export const EXPERIENCE_ASPECTS = ['primary-action', 'interaction', 'feedback', 'async-states', 'recovery', 'accessibility', 'stable-layout'] as const;
// The same identities the review triggers refuse; used when no review config is given.
export { DEFAULT_AGENTS };
export const MAX_EXCEPTION_DAYS = 90;

export type Criticality = typeof CRITICALITY[number];
export type Lane = typeof LANES[number];
export type ProofStatus = 'passed' | 'failed' | 'stale' | 'untested' | 'inconclusive' | 'mismatched';
export type EnvironmentStatus = ProofStatus | 'unsupported' | 'excepted';
export type Gate = 'PASS' | 'BLOCKED' | 'INCONCLUSIVE' | 'NOT APPLICABLE' | 'EXCEPTED';

export interface Environment { id: string; support: 'supported' | 'unsupported'; reason?: string }
export interface Proof { ref: string; environment?: string }
export interface ExperienceCriterion { aspect: typeof EXPERIENCE_ASPECTS[number]; expected: string; proof: string }
export interface ContractCapability {
  id: string;
  statement: string;
  criticality: Criticality;
  environments: Environment[];
  acceptance: string[];
  architecture?: string;
  proofs: Proof[];
  provenance: { source: 'requirements' | 'feature-map' | 'routes' | 'manual'; ref: string };
  freshness: { max_age_days: number; invalidate_on: string[] };
  surface?: 'ui' | 'api' | 'cli' | 'data' | 'platform';
  async?: boolean;
  experience?: ExperienceCriterion[];
}
export interface LanePolicy { required_checks: string[]; human_approval: boolean; rollback_evidence: string[] }
export interface ContractException { id: string; capability: string; environment?: string; reason: string; approved_by: string; approved_at: string; expires_at: string }
export interface Compatibility { id: string; repository: string; proof: string; recovery: string }
export interface Contract {
  format: typeof CONTRACT_FORMAT;
  version: number;
  project: string;
  generated_from?: Record<string, string>;
  checks: string[];
  routes: Array<{ path: string; source: string }>;
  journeys: Array<{ id: string; name: string; routes: string[]; flow?: string }>;
  capabilities: ContractCapability[];
  risk: { review_config?: string; critical_paths: string[]; lanes: Record<Lane, LanePolicy>; category_lanes: Record<string, Lane> };
  invariants?: string;
  compatibility: Compatibility[];
  exceptions: ContractException[];
  approved?: { by: string; at: string; sha256: string };
}

const capabilityId = /^CAP-[A-Z0-9][A-Z0-9-]*$/;
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value));
const laneRank: Record<Lane, number> = { low: 0, medium: 1, high: 2 };

// The hash a person approves: the contract without its approval block, with
// keys sorted so formatting does not change it.
export function contractHash(contract: unknown): string {
  const { approved: _approved, ...rest } = (contract ?? {}) as Record<string, unknown>;
  return createHash('sha256').update(canonical(rest)).digest('hex');
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function parseProof(ref: string): { kind: typeof PROOF_KINDS[number]; id: string } | null {
  const match = /^([a-z]+):(.+)$/.exec(ref);
  if (match === null || !PROOF_KINDS.includes(match[1] as any)) return null;
  return { kind: match[1] as typeof PROOF_KINDS[number], id: match[2] };
}

export function validateContract(contract: unknown, context: { verifyConfig?: VerifyConfig } = {}): string[] {
  const value = contract as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['contract must be an object'];
  const violations: string[] = [];
  if (value.format !== CONTRACT_FORMAT) violations.push(`format must be ${CONTRACT_FORMAT}`);
  if (!Number.isInteger(value.version) || value.version < 1) violations.push('version must be a positive integer; every approved change publishes a new version');
  if (!nonEmpty(value.project)) violations.push('project is required');
  const secrets = findSecretLikeValues(JSON.stringify(value));
  if (secrets.length > 0) violations.push(`contract contains secret-like values (${secrets.join(', ')}); r8stack contract init redacts them`);
  const knownChecks = new Set(context.verifyConfig?.checks.map(check => check.id) ?? []);
  if (!Array.isArray(value.checks) || !value.checks.every(nonEmpty)) violations.push('checks must list the r8stack.verify.json check ids the contract relies on');
  else if (context.verifyConfig !== undefined) for (const id of value.checks) if (!knownChecks.has(id)) violations.push(`check ${id} is not in r8stack.verify.json`);
  const declaredChecks = new Set<string>(Array.isArray(value.checks) ? value.checks : []);
  if (!Array.isArray(value.routes)) violations.push('routes must be an array');
  if (!Array.isArray(value.journeys)) violations.push('journeys must be an array');

  const ids = new Set<string>();
  if (!Array.isArray(value.capabilities)) violations.push('capabilities must be an array');
  else value.capabilities.forEach((cap: any, index: number) => {
    const at = nonEmpty(cap?.id) ? cap.id : `capabilities[${index}]`;
    if (!nonEmpty(cap?.id) || !capabilityId.test(cap.id)) violations.push(`${at}: id must be a stable capability id such as CAP-EXPORT`);
    else if (ids.has(cap.id)) violations.push(`${at}: id must be unique`);
    else ids.add(cap.id);
    if (!nonEmpty(cap?.statement)) violations.push(`${at}: statement is required`);
    if (!CRITICALITY.includes(cap?.criticality)) violations.push(`${at}: criticality must be one of ${CRITICALITY.join(', ')}`);
    if (!Array.isArray(cap?.environments) || cap.environments.length === 0) violations.push(`${at}: environments must name at least one target environment`);
    else cap.environments.forEach((env: any, i: number) => {
      if (!nonEmpty(env?.id) || (env?.support !== 'supported' && env?.support !== 'unsupported')) violations.push(`${at}: environments[${i}] needs id and support (supported or unsupported)`);
      if (env?.support === 'unsupported' && !nonEmpty(env?.reason)) violations.push(`${at}: environment ${env.id} is unsupported without a reason`);
    });
    const envIds = new Set((cap?.environments ?? []).map((env: any) => env?.id));
    if (!Array.isArray(cap?.acceptance)) violations.push(`${at}: acceptance must be an array of criterion ids`);
    if (!Array.isArray(cap?.proofs)) violations.push(`${at}: proofs must be an array`);
    else {
      if (cap.proofs.length === 0 && cap.criticality === 'critical') violations.push(`${at}: a critical capability names at least one proof`);
      cap.proofs.forEach((proof: any, i: number) => {
        const parsed = nonEmpty(proof?.ref) ? parseProof(proof.ref) : null;
        if (parsed === null) violations.push(`${at}: proofs[${i}].ref must be ${PROOF_KINDS.map(kind => `${kind}:<id>`).join(', ')}`);
        else if (parsed.kind === 'check' && !declaredChecks.has(parsed.id)) violations.push(`${at}: proof ${proof.ref} names a check the contract does not declare`);
        else if (parsed.kind === 'feasibility' && parsed.id !== cap.id) violations.push(`${at}: proof ${proof.ref} must name this capability`);
        if (proof?.environment !== undefined && !envIds.has(proof.environment)) violations.push(`${at}: proofs[${i}] names unknown environment ${proof.environment}`);
      });
      // A material architecture choice needs platform evidence before code.
      if (nonEmpty(cap?.architecture) && cap.criticality === 'critical' && !cap.proofs.some((proof: any) => proof?.ref === `feasibility:${cap.id}`)) {
        violations.push(`${at}: a critical capability with a candidate architecture needs proof feasibility:${cap.id}`);
      }
    }
    if (!['requirements', 'feature-map', 'routes', 'manual'].includes(cap?.provenance?.source) || !nonEmpty(cap?.provenance?.ref)) violations.push(`${at}: provenance needs source (requirements, feature-map, routes, manual) and ref`);
    if (!Number.isFinite(cap?.freshness?.max_age_days) || cap.freshness.max_age_days <= 0) violations.push(`${at}: freshness.max_age_days must be a positive number`);
    if (!Array.isArray(cap?.freshness?.invalidate_on) || cap.freshness.invalidate_on.length === 0) violations.push(`${at}: freshness.invalidate_on must list the paths whose change invalidates its proof`);
    violations.push(...validateExperience(at, cap));
  });

  const lanes = value.risk?.lanes;
  if (value.risk === undefined || lanes === undefined) violations.push('risk.lanes must define low, medium and high');
  else for (const lane of LANES) {
    const policy = lanes[lane];
    if (!Array.isArray(policy?.required_checks) || typeof policy?.human_approval !== 'boolean' || !Array.isArray(policy?.rollback_evidence)) { violations.push(`risk.lanes.${lane} needs required_checks, human_approval and rollback_evidence`); continue; }
    for (const id of policy.required_checks) if (!declaredChecks.has(id)) violations.push(`risk.lanes.${lane} requires check ${id}, which the contract does not declare`);
    for (const ref of policy.rollback_evidence) if (parseProof(ref) === null) violations.push(`risk.lanes.${lane}.rollback_evidence ${ref} is not a proof reference`);
  }
  // A fast lane may skip approvals, never the tests: every declared test-like
  // check stays required in every lane.
  if (lanes !== undefined) for (const id of declaredChecks) if (/(^|[-_.])(tests?|unit|security|audit)([-_.]|$)/.test(id)) for (const lane of LANES) {
    if (Array.isArray(lanes[lane]?.required_checks) && !lanes[lane].required_checks.includes(id)) violations.push(`risk.lanes.${lane} drops ${id}; test and security checks stay required in every lane`);
  }
  if (lanes?.high !== undefined && lanes.high.human_approval !== true) violations.push('risk.lanes.high must require human approval');
  if (lanes?.high !== undefined && Array.isArray(lanes.high.rollback_evidence) && lanes.high.rollback_evidence.length === 0) violations.push('risk.lanes.high must name rollback evidence');
  if (value.risk !== undefined) {
    if (!Array.isArray(value.risk.critical_paths)) violations.push('risk.critical_paths must be an array of path globs');
    if (value.risk.category_lanes === null || typeof value.risk.category_lanes !== 'object') violations.push('risk.category_lanes must map review categories to lanes');
    else for (const [category, lane] of Object.entries(value.risk.category_lanes)) if (!LANES.includes(lane as Lane)) violations.push(`risk.category_lanes.${category} must be low, medium or high`);
    if (value.risk.category_lanes?.unknown !== undefined && value.risk.category_lanes.unknown !== 'high') violations.push('risk.category_lanes.unknown must be high: unknown risk is never a fast lane');
  }
  if (!Array.isArray(value.compatibility)) violations.push('compatibility must be an array (empty when no other repository depends on this one)');
  else value.compatibility.forEach((item: any, i: number) => {
    if (!nonEmpty(item?.id) || !nonEmpty(item?.repository) || !nonEmpty(item?.recovery) || parseProof(item?.proof ?? '') === null) violations.push(`compatibility[${i}] needs id, repository, proof and recovery`);
  });
  if (!Array.isArray(value.exceptions)) violations.push('exceptions must be an array (empty when there are none)');
  else value.exceptions.forEach((item: any, i: number) => {
    const at = `exceptions[${i}]`;
    if (!nonEmpty(item?.id) || !nonEmpty(item?.reason) || !nonEmpty(item?.approved_by) || !ids.has(item?.capability)) violations.push(`${at} needs id, a declared capability, reason and approved_by`);
    if (nonEmpty(item?.approved_by) && looksLikeAgent(item.approved_by)) violations.push(`${at} was approved by an agent`);
    if (!isDate(item?.approved_at) || !isDate(item?.expires_at)) violations.push(`${at} needs approved_at and expires_at: exceptions must expire`);
    else {
      const days = (Date.parse(item.expires_at) - Date.parse(item.approved_at)) / 86_400_000;
      if (days <= 0 || days > MAX_EXCEPTION_DAYS) violations.push(`${at} must expire within ${MAX_EXCEPTION_DAYS} days of approval`);
    }
  });
  if (value.approved !== undefined && (!nonEmpty(value.approved?.by) || !isDate(value.approved?.at) || !/^[0-9a-f]{64}$/.test(value.approved?.sha256 ?? ''))) violations.push('approved needs by, at and the sha256 of the approved content');
  return violations;
}

// Experience criteria apply only where they mean something: a UI capability
// needs a primary action, feedback, accessibility and stable layout; loading,
// error and recovery states only when it waits on something asynchronous.
function validateExperience(at: string, cap: any): string[] {
  const list: any[] = Array.isArray(cap?.experience) ? cap.experience : [];
  const violations: string[] = [];
  for (const item of list) {
    if (!EXPERIENCE_ASPECTS.includes(item?.aspect) || !nonEmpty(item?.expected) || parseProof(item?.proof ?? '') === null) violations.push(`${at}: experience criteria need aspect (${EXPERIENCE_ASPECTS.join(', ')}), expected and proof`);
  }
  const aspects = new Set(list.map(item => item?.aspect));
  if (cap?.surface === 'ui') {
    for (const aspect of ['primary-action', 'feedback', 'accessibility', 'stable-layout']) if (!aspects.has(aspect)) violations.push(`${at}: a ui capability needs an experience criterion for ${aspect}`);
    if (cap.async === true) for (const aspect of ['async-states', 'recovery']) if (!aspects.has(aspect)) violations.push(`${at}: an asynchronous ui capability needs an experience criterion for ${aspect}`);
    if (cap.async !== true && aspects.has('async-states')) violations.push(`${at}: async-states is not relevant to a capability that waits on nothing`);
  } else if (list.length > 0) {
    violations.push(`${at}: experience criteria only apply to surface ui`);
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Checking a revision against the contract.

// evaluated_at is when the gate was assessed (the report's own date); a PASS
// without one cannot be aged, so it proves nothing.
export interface FeasibilityResult { capability: string; gate: Gate; revision?: string | null; evaluated_at?: string | null }
export interface CheckInput {
  head: Contract | null;
  base: Contract | null;
  headRevision: string;
  receipts: EvidenceReceipt[];
  verifyConfig: VerifyConfig;
  changedFiles: ChangedFile[];
  // Paths changed between a receipt's revision and the head revision, or null when unknown.
  changedSince: (revision: string) => string[] | null;
  authors: string[];
  reviewConfig?: ReviewConfig | null;
  registry?: InvariantRegistry | null;
  feasibility?: FeasibilityResult[];
  now?: Date;
}
export interface EnvironmentResult { id: string; status: EnvironmentStatus; reasons: string[]; proven_at?: string }
export interface CapabilityResult { id: string; criticality: Criticality; gate: Gate; environments: EnvironmentResult[] }
export interface ContractCheck {
  contract: { source: 'head' | 'base' | 'none'; version: number | null; sha256: string | null; approved: boolean };
  lane: Lane;
  lane_reasons: string[];
  required: Array<{ ref: string; status: ProofStatus; reason: string }>;
  capabilities: CapabilityResult[];
  compatibility: Array<{ id: string; repository: string; status: ProofStatus; recovery: string }>;
  human_approval: 'required' | 'not required';
  outcome: 'PASS' | 'BLOCKED' | 'INCONCLUSIVE';
  blockers: string[];
  violations: string[];
}

export function approvalProblems(contract: Contract, authors: string[], agents: string[]): string[] {
  const problems: string[] = [];
  if (contract.approved === undefined) return ['the contract has no recorded approval'];
  if (contract.approved.sha256 !== contractHash(contract)) problems.push('the approval is for different content: the contract changed after it was approved');
  if (!hasIdentity(contract.approved.by)) return [...problems, 'the approval names no one'];
  if (looksLikeAgent(contract.approved.by, agents)) problems.push('the approval was recorded by an agent');
  if (authors.some(author => author.trim().toLowerCase() === contract.approved!.by.trim().toLowerCase())) problems.push('the author of this change approved the contract it changes');
  return problems;
}

export function checkContract(input: CheckInput): ContractCheck {
  const now = input.now ?? new Date();
  const agents = input.reviewConfig?.agents ?? DEFAULT_AGENTS;
  const violations: string[] = [];
  const blockers: string[] = [];

  // 1. Which contract governs this change.
  let contract: Contract | null = null;
  let source: ContractCheck['contract']['source'] = 'none';
  const headViolations = input.head === null ? [] : validateContract(input.head, { verifyConfig: input.verifyConfig });
  const changed = input.head !== null && input.base !== null && contractHash(input.head) !== contractHash(input.base);
  if (input.head === null) {
    if (input.base !== null) { blockers.push('the change deletes the contract; removing a policy needs the same approval as changing it'); contract = input.base; source = 'base'; }
  } else if (headViolations.length > 0) {
    violations.push(...headViolations);
    if (input.base !== null) { contract = input.base; source = 'base'; blockers.push('the contract in this change is invalid; judged against the base contract'); }
  } else {
    const problems = approvalProblems(input.head, changed || input.base === null ? input.authors : [], agents);
    if (problems.length === 0) { contract = input.head; source = 'head'; }
    else if (input.base !== null && changed) {
      contract = input.base; source = 'base';
      blockers.push(`the contract changed in this change without a valid approval (${problems.join('; ')}); judged against the base contract`);
    } else if (input.base !== null) {
      contract = input.head; source = 'head';
      if (approvalProblems(input.base, [], agents).length > 0) blockers.push(`the contract is not approved (${problems.join('; ')})`);
    } else {
      contract = input.head; source = 'head';
      blockers.push(`the contract is not approved (${problems.join('; ')}); a proposal cannot gate anything`);
    }
  }
  if (contract === null) {
    return { contract: { source: 'none', version: null, sha256: null, approved: false }, lane: 'high', lane_reasons: ['no contract'], required: [], capabilities: [], compatibility: [], human_approval: 'required', outcome: 'BLOCKED', blockers: [...blockers, 'no contract to check against'], violations };
  }
  const approved = approvalProblems(contract, [], agents).length === 0;

  // 2. Receipts: only valid, runner-produced, clean ones count as proof.
  const receipts: EvidenceReceipt[] = [];
  for (const receipt of input.receipts) {
    const problems = validateReceiptStructure(receipt);
    if (problems.length > 0) { violations.push(`a receipt was ignored: ${problems[0]}`); continue; }
    receipts.push(receipt);
  }
  receipts.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

  const proof = (ref: string, freshness?: ContractCapability['freshness']): { status: ProofStatus; reason: string; revision?: string } =>
    evaluateProof(ref, { contract: contract!, receipts, verifyConfig: input.verifyConfig, headRevision: input.headRevision, changedSince: input.changedSince, registry: input.registry ?? null, feasibility: input.feasibility ?? [], now, freshness });

  // 3. Risk lane from the review categories and the critical paths.
  const laneReasons: string[] = [];
  let lane: Lane = 'low';
  const raise = (to: Lane, reason: string) => { laneReasons.push(reason); if (laneRank[to] > laneRank[lane]) lane = to; };
  for (const file of input.changedFiles) {
    const glob = matchesAny(file.path, contract.risk.critical_paths);
    if (glob !== undefined) raise('high', `${file.path} is on critical path ${glob}`);
  }
  if (input.reviewConfig) {
    for (const review of classifyChanges(input.changedFiles, input.reviewConfig).reviews) {
      const to = contract.risk.category_lanes[review.category] ?? (review.category === 'unknown' ? 'high' : 'medium');
      raise(to, `${review.category}: ${review.files.join(', ')}`);
    }
  } else if (input.changedFiles.length > 0) raise('medium', 'no review config: risk categories unknown, medium lane at least');
  const policy = contract.risk.lanes[lane];

  const required = [...policy.required_checks.map(id => `check:${id}`), ...policy.rollback_evidence].map(ref => {
    const result = proof(ref);
    // Required checks and rollback evidence describe this exact revision.
    if (result.status === 'passed' && result.revision !== input.headRevision) return { ref, status: 'stale' as const, reason: `proven at ${result.revision?.slice(0, 12)}, not at the head revision` };
    return { ref, status: result.status, reason: result.reason };
  });
  for (const item of required) if (item.status !== 'passed') blockers.push(`${lane} lane requires ${item.ref}: ${item.status} (${item.reason})`);

  // 4. Capabilities, per environment.
  const capabilities: CapabilityResult[] = contract.capabilities.map(cap => {
    const environments: EnvironmentResult[] = cap.environments.map(env => {
      if (env.support === 'unsupported') return { id: env.id, status: 'unsupported', reasons: [env.reason ?? 'declared unsupported'] };
      const proofs = cap.proofs.filter(item => item.environment === undefined || item.environment === env.id);
      const exception = contract!.exceptions.find(item => item.capability === cap.id && (item.environment === undefined || item.environment === env.id) && Date.parse(item.expires_at) > now.getTime());
      if (proofs.length === 0) return exception ? { id: env.id, status: 'excepted', reasons: [`exception ${exception.id} until ${exception.expires_at}: ${exception.reason}`] } : { id: env.id, status: 'untested', reasons: ['no proof is declared for this environment'] };
      const results = proofs.map(item => ({ ref: item.ref, ...proof(item.ref, cap.freshness) }));
      const worst = worstStatus(results.map(item => item.status));
      const reasons = results.filter(item => item.status !== 'passed').map(item => `${item.ref}: ${item.status} (${item.reason})`);
      if (worst !== 'passed' && exception) return { id: env.id, status: 'excepted', reasons: [`exception ${exception.id} until ${exception.expires_at}: ${exception.reason}`, ...reasons] };
      const provenAt = results.map(item => item.revision).filter(Boolean)[0];
      return { id: env.id, status: worst, reasons, ...(provenAt ? { proven_at: provenAt } : {}) };
    });
    return { id: cap.id, criticality: cap.criticality, gate: capabilityGate(cap.criticality, environments), environments };
  });
  for (const cap of capabilities) if (cap.gate === 'BLOCKED') blockers.push(`${cap.id} (critical) is not proven: ${cap.environments.filter(env => !['passed', 'unsupported', 'excepted'].includes(env.status)).map(env => `${env.id} ${env.status}`).join(', ')}`);

  const compatibility = contract.compatibility.map(item => {
    const result = proof(item.proof);
    if (result.status !== 'passed') blockers.push(`compatibility with ${item.repository} (${item.id}): ${result.status}; recovery: ${item.recovery}`);
    return { id: item.id, repository: item.repository, status: result.status, recovery: item.recovery };
  });

  const inconclusive = capabilities.some(cap => cap.gate === 'INCONCLUSIVE');
  const outcome = blockers.length > 0 || violations.some(item => !item.startsWith('a receipt was ignored')) ? 'BLOCKED' : inconclusive ? 'INCONCLUSIVE' : 'PASS';
  return {
    contract: { source, version: contract.version, sha256: contractHash(contract), approved },
    lane, lane_reasons: laneReasons, required, capabilities, compatibility,
    human_approval: policy.human_approval ? 'required' : 'not required',
    outcome, blockers, violations
  };
}

const statusOrder: ProofStatus[] = ['failed', 'mismatched', 'stale', 'untested', 'inconclusive', 'passed'];
function worstStatus(statuses: ProofStatus[]): ProofStatus {
  return statuses.reduce((worst, status) => statusOrder.indexOf(status) < statusOrder.indexOf(worst) ? status : worst, 'passed');
}

function capabilityGate(criticality: Criticality, environments: EnvironmentResult[]): Gate {
  const relevant = environments.filter(env => env.status !== 'unsupported');
  if (relevant.length === 0) return 'NOT APPLICABLE';
  if (relevant.every(env => env.status === 'passed')) return 'PASS';
  if (relevant.every(env => env.status === 'passed' || env.status === 'excepted')) return 'EXCEPTED';
  return criticality === 'critical' ? 'BLOCKED' : 'INCONCLUSIVE';
}

interface ProofContext {
  contract: Contract;
  receipts: EvidenceReceipt[];
  verifyConfig: VerifyConfig;
  headRevision: string;
  changedSince: (revision: string) => string[] | null;
  registry: InvariantRegistry | null;
  feasibility: FeasibilityResult[];
  now: Date;
  freshness?: ContractCapability['freshness'];
}

function evaluateProof(ref: string, context: ProofContext): { status: ProofStatus; reason: string; revision?: string } {
  const parsed = parseProof(ref);
  if (parsed === null) return { status: 'mismatched', reason: 'not a proof reference' };
  if (parsed.kind === 'feasibility') {
    const reports = context.feasibility.filter(item => item.capability === parsed.id);
    if (reports.length === 0) return { status: 'untested', reason: 'no feasibility report for this capability' };
    // A date in the future would read as the newest report and as zero days old.
    const ahead = reports.find(item => typeof item.evaluated_at === 'string' && isInTheFuture(item.evaluated_at, context.now));
    if (ahead !== undefined) return { status: 'inconclusive', reason: `a feasibility report is dated in the future (${ahead.evaluated_at}); fix its date before it can count` };
    // Several reports for one capability: the newest decides. If they disagree
    // and the newest cannot be told apart (no date, or a tie), none counts.
    const time = (item: FeasibilityResult) => typeof item.evaluated_at === 'string' ? Date.parse(item.evaluated_at) : Number.NaN;
    const ordered = [...reports].sort((a, b) => (Number.isNaN(time(b)) ? -Infinity : time(b)) - (Number.isNaN(time(a)) ? -Infinity : time(a)));
    const result = ordered[0];
    if (new Set(reports.map(item => item.gate)).size > 1) {
      const newest = time(result);
      if (Number.isNaN(newest) || reports.some(item => item !== result && item.gate !== result.gate && !(time(item) < newest))) {
        return { status: 'inconclusive', reason: `feasibility reports disagree (${[...new Set(reports.map(item => item.gate))].join(' vs ')}) and none is clearly the newest` };
      }
    }
    if (result.gate === 'PASS') {
      // A feasibility PASS is a proof like any other: bound to a revision and
      // subject to the capability's freshness rules.
      if (result.revision === undefined || result.revision === null) return { status: 'inconclusive', reason: 'feasibility report is not tied to a revision' };
      const evaluated = time(result);
      if (Number.isNaN(evaluated)) return { status: 'stale', reason: 'feasibility report has no evaluation date, so its age is unknown', revision: result.revision };
      if (context.freshness !== undefined) {
        const ageDays = (context.now.getTime() - evaluated) / 86_400_000;
        if (ageDays > context.freshness.max_age_days) return { status: 'stale', reason: `feasibility report is ${Math.floor(ageDays)} days old; the limit is ${context.freshness.max_age_days}`, revision: result.revision };
      }
      if (result.revision !== context.headRevision && context.freshness !== undefined) {
        const changed = context.changedSince(result.revision);
        if (changed === null) return { status: 'stale', reason: `cannot tell what changed since ${result.revision.slice(0, 12)}`, revision: result.revision };
        const hit = changed.find(path => context.freshness!.invalidate_on.some(glob => globToRegExp(glob).test(path)));
        if (hit !== undefined) return { status: 'stale', reason: `${hit} changed since the feasibility report at ${result.revision.slice(0, 12)}`, revision: result.revision };
      }
      return { status: 'passed', reason: 'feasibility gate passed', revision: result.revision };
    }
    if (result.gate === 'EXCEPTED') return { status: 'inconclusive', reason: 'feasibility gate EXCEPTED: a person accepted the risk in the feasibility record, which is not a proof; record a contract exception to accept it here too' };
    return { status: result.gate === 'BLOCKED' ? 'failed' : 'inconclusive', reason: `feasibility gate ${result.gate}` };
  }
  let command: string[] | undefined;
  if (parsed.kind === 'invariant') {
    const rule = context.registry?.rules.find(item => item.id === parsed.id);
    if (rule === undefined) return { status: 'untested', reason: 'no such rule in the invariant registry' };
    if (rule.status !== 'enforced' || rule.verifier.kind !== 'command' || rule.verifier.command === undefined) return { status: 'inconclusive', reason: `rule is ${rule.status} with a ${rule.verifier.kind} verifier; only an enforced command rule proves anything` };
    command = rule.verifier.command;
  }
  for (const receipt of context.receipts) {
    const found = findInReceipt(receipt, parsed.kind, parsed.id, command);
    if (found === null) continue;
    // Proof must come from the runner, from a clean tree.
    if (receipt.source !== 'runner' || receipt.dirty) return { status: 'inconclusive', reason: 'the newest proof is agent-reported or from a dirty tree', revision: receipt.revision };
    if (parsed.kind === 'check') {
      const configured = context.verifyConfig.checks.find(check => check.id === parsed.id);
      if (configured === undefined) return { status: 'mismatched', reason: 'the check is not in r8stack.verify.json' };
      if (JSON.stringify(configured.command) !== JSON.stringify(found.command)) return { status: 'mismatched', reason: 'the receipt ran a different command than r8stack.verify.json declares', revision: receipt.revision };
    }
    const status = found.status === 'passed' ? 'passed' : ['failed', 'timed-out', 'error'].includes(found.status) ? 'failed' : 'inconclusive';
    if (status !== 'passed') return { status, reason: `${found.status} at ${receipt.revision.slice(0, 12)}`, revision: receipt.revision };
    if (isInTheFuture(receipt.created_at, context.now)) return { status: 'stale', reason: `the receipt is dated in the future (${receipt.created_at}), so its age is unknown`, revision: receipt.revision };
    // Freshness: age, then scoped invalidation by the paths changed since.
    if (context.freshness !== undefined) {
      const ageDays = (context.now.getTime() - Date.parse(receipt.created_at)) / 86_400_000;
      if (ageDays > context.freshness.max_age_days) return { status: 'stale', reason: `proof is ${Math.floor(ageDays)} days old; the limit is ${context.freshness.max_age_days}`, revision: receipt.revision };
    }
    if (receipt.revision !== context.headRevision) {
      if (context.freshness === undefined) return { status: 'passed', reason: 'passed at an earlier revision', revision: receipt.revision };
      const changed = context.changedSince(receipt.revision);
      if (changed === null) return { status: 'stale', reason: `cannot tell what changed since ${receipt.revision.slice(0, 12)}`, revision: receipt.revision };
      const hit = changed.find(path => context.freshness!.invalidate_on.some(glob => globToRegExp(glob).test(path)));
      if (hit !== undefined) return { status: 'stale', reason: `${hit} changed since the proof at ${receipt.revision.slice(0, 12)}`, revision: receipt.revision };
      return { status: 'passed', reason: `proven at ${receipt.revision.slice(0, 12)}; nothing it depends on changed since`, revision: receipt.revision };
    }
    return { status: 'passed', reason: 'passed at the head revision', revision: receipt.revision };
  }
  return { status: 'untested', reason: 'no receipt contains this proof' };
}

function findInReceipt(receipt: EvidenceReceipt, kind: string, id: string, command?: string[]): { status: string; command?: string[] } | null {
  if (kind === 'check') return receipt.checks.find(check => check.id === id) ?? null;
  if (kind === 'smoke') return receipt.deployment?.smoke_checks.find(check => check.id === id) ?? null;
  if (kind === 'criterion') {
    const row = receipt.criteria?.find(item => item.id === id);
    return row === undefined ? null : { status: row.status };
  }
  if (kind === 'invariant' && command !== undefined) return receipt.checks.find(check => JSON.stringify(check.command) === JSON.stringify(command)) ?? null;
  return null;
}

// ---------------------------------------------------------------------------
// Generating a proposal from what the project already has.

export interface ProposalInput {
  project: string;
  packageJson: Record<string, any> | null;
  verifyConfig: VerifyConfig | null;
  routes: Array<{ path: string; source: string }>;
  featureMap?: { flows?: Array<{ id?: unknown; outcome?: unknown; criticality?: unknown }> } | null;
  requirements?: RequirementsRecord | null;
  previous?: Contract | null;
  files: (path: string) => boolean;
  onPath?: (command: string) => boolean;
}
export interface Proposal { contract: Contract; notes: string[]; problems: string[] }

export function proposeContract(input: ProposalInput): Proposal {
  const notes: string[] = [];
  const problems: string[] = [];
  let verify = input.verifyConfig;
  if (verify === null) {
    const proposal = proposeConfig(input.packageJson, input.files);
    verify = proposal.config;
    notes.push('no r8stack.verify.json: checks proposed from package.json (run r8stack init to write them)');
  }
  const checks = verify?.checks ?? [];
  if (verify !== null && validateConfig(verify).length > 0) problems.push(...validateConfig(verify));
  for (const check of checks) problems.push(...commandProblems(check.id, check.command, input));
  const checkIds = checks.map(check => check.id);
  const testLike = checkIds.filter(id => /test|e2e|browser/.test(id));
  const capabilities: ContractCapability[] = [];
  const journeys: Contract['journeys'] = [];

  for (const flow of input.featureMap?.flows ?? []) {
    if (typeof flow.id !== 'string') continue;
    const linked = checks.filter(check => check.flows?.includes(flow.id as string)).map(check => ({ ref: `check:${check.id}` }));
    journeys.push({ id: `J-${slug(flow.id)}`, name: redact(String(flow.outcome ?? flow.id)), routes: [], flow: flow.id });
    capabilities.push({
      id: `CAP-${slug(flow.id)}`,
      statement: redact(String(flow.outcome ?? flow.id)),
      criticality: flow.criticality === 'high' || flow.criticality === 'critical' ? 'critical' : 'standard',
      environments: [{ id: 'ci', support: 'supported' }],
      acceptance: [],
      proofs: linked,
      provenance: { source: 'feature-map', ref: flow.id },
      freshness: { max_age_days: 30, invalidate_on: ['src/**'] }
    });
    if (linked.length === 0) notes.push(`flow ${flow.id}: no check in r8stack.verify.json names it, so CAP-${slug(flow.id)} starts untested`);
  }

  const record = input.requirements ?? null;
  if (record !== null) {
    for (const cap of record.capabilities ?? []) {
      const environments = cap.targets.map(target => ({ id: [target.platform, target.browser, target.install].filter(Boolean).join('-').toLowerCase(), support: 'supported' as const }));
      const proofs: Proof[] = [];
      if (cap.feasibility === 'unknown' || cap.evidence.includes('real-device-proof')) proofs.push({ ref: `feasibility:${cap.id}` });
      if (cap.evidence.includes('automated-test') || cap.evidence.includes('browser-check')) proofs.push(...cap.acceptance.map(item => ({ ref: `criterion:${cap.id}.${item.id}` })));
      // A feature-map flow with the same id keeps its linked checks as extra proofs.
      const fromFlow = capabilities.findIndex(item => item.id === cap.id);
      if (fromFlow !== -1) proofs.push(...capabilities.splice(fromFlow, 1)[0].proofs.filter(item => !proofs.some(other => other.ref === item.ref)));
      capabilities.push({
        id: cap.id,
        statement: redact(cap.statement),
        criticality: cap.criticality === 'must' ? 'critical' : cap.criticality === 'should' ? 'standard' : 'optional',
        environments: dedupe(environments),
        acceptance: cap.acceptance.map(item => `${cap.id}.${item.id}`),
        ...(cap.feasibility === 'unknown' ? { architecture: 'to be chosen after the feasibility gate' } : {}),
        proofs,
        provenance: { source: 'requirements', ref: record.ticket },
        freshness: { max_age_days: 30, invalidate_on: record.scope?.paths?.length ? record.scope.paths : ['src/**'] }
      });
    }
    for (const journey of record.journeys ?? []) journeys.push({ id: journey.id, name: journey.name, routes: [] });
  }

  for (const route of input.routes) {
    if (capabilities.some(cap => cap.provenance.ref === route.path)) continue;
    notes.push(`route ${route.path} (${route.source}) is not covered by any capability yet; add one or leave it out on purpose`);
  }
  if (capabilities.length === 0) notes.push('no feature map or requirements record given: the proposal has checks and risk lanes but no capabilities');

  const contract: Contract = {
    format: CONTRACT_FORMAT,
    version: (input.previous?.version ?? 0) + 1,
    project: input.project,
    checks: checkIds,
    routes: input.routes,
    journeys,
    capabilities,
    risk: {
      review_config: input.files('r8stack.review.json') ? 'r8stack.review.json' : undefined,
      critical_paths: [],
      lanes: {
        low: { required_checks: checkIds, human_approval: false, rollback_evidence: [] },
        medium: { required_checks: checkIds, human_approval: false, rollback_evidence: [] },
        high: { required_checks: checkIds, human_approval: true, rollback_evidence: testLike.length > 0 ? [`check:${testLike[0]}`] : checkIds.slice(0, 1).map(id => `check:${id}`) }
      },
      category_lanes: { auth: 'high', privacy: 'high', security: 'high', migrations: 'high', concurrency: 'medium', architecture: 'medium', unknown: 'high' }
    },
    compatibility: [],
    exceptions: []
  };
  if (contract.risk.review_config === undefined) delete contract.risk.review_config;
  if (contract.risk.lanes.high.rollback_evidence.length === 0) problems.push('no check can serve as rollback evidence for the high lane; add one to r8stack.verify.json');
  notes.push('this is a proposal: nothing counts until a person reviews it and records an approval (r8stack contract approve)');
  return { contract, notes, problems };
}

function commandProblems(id: string, command: string[], input: ProposalInput): string[] {
  const [program, first, second] = command;
  if (['pnpm', 'npm', 'yarn', 'bun'].includes(program)) {
    const script = first === 'run' ? second : first;
    const builtins = new Set(['test', 'exec', 'install', 'dlx']);
    if (script !== undefined && !builtins.has(script) && typeof input.packageJson?.scripts?.[script] !== 'string') return [`check ${id}: ${program} script "${script}" does not exist in package.json`];
    if (script === 'test' && typeof input.packageJson?.scripts?.test !== 'string') return [`check ${id}: package.json has no test script`];
    return [];
  }
  if (program === 'node' && first !== undefined && !first.startsWith('-') && !first.includes('*') && !input.files(first)) return [`check ${id}: ${first} does not exist`];
  if (input.onPath !== undefined && !input.onPath(program)) return [`check ${id}: ${program} is not installed here`];
  return [];
}

function slug(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'X';
}

function dedupe<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter(item => !seen.has(item.id) && seen.add(item.id));
}

// Routes a person can open: Next.js app and pages directories, plain HTML in
// public/ or the root, and the pages an r8stack frontend config already lists.
export async function discoverRoutes(directory: string): Promise<Array<{ path: string; source: string }>> {
  const routes: Array<{ path: string; source: string }> = [];
  for (const base of ['app', 'src/app']) {
    for (const file of await walk(join(directory, base))) {
      const rel = relative(join(directory, base), file);
      if (!/(^|\/)page\.(tsx|jsx|ts|js|mdx)$/.test(rel)) continue;
      const segments = rel.split('/').slice(0, -1).filter(segment => !/^\(.*\)$/.test(segment) && !segment.startsWith('@'));
      routes.push({ path: `/${segments.join('/')}`, source: join(base, rel) });
    }
  }
  for (const base of ['pages', 'src/pages']) {
    for (const file of await walk(join(directory, base))) {
      const rel = relative(join(directory, base), file);
      if (!/\.(tsx|jsx|ts|js)$/.test(rel) || /^(api\/|_)/.test(rel)) continue;
      const route = rel.replace(/\.(tsx|jsx|ts|js)$/, '').replace(/(^|\/)index$/, '');
      routes.push({ path: `/${route}`, source: join(base, rel) });
    }
  }
  for (const base of ['public', '.']) {
    const entries = await readdir(join(directory, base)).catch(() => [] as string[]);
    for (const entry of entries) if (entry.endsWith('.html')) routes.push({ path: `/${entry === 'index.html' ? '' : entry}`, source: base === '.' ? entry : join(base, entry) });
  }
  const frontend = await readFile(join(directory, 'r8stack.frontend.json'), 'utf8').then(JSON.parse).catch(() => null);
  for (const page of frontend?.pages ?? []) if (typeof page?.url === 'string') routes.push({ path: page.url, source: 'r8stack.frontend.json' });
  const seen = new Set<string>();
  return routes.filter(route => !seen.has(route.path) && seen.add(route.path)).sort((a, b) => a.path.localeCompare(b.path));
}

async function walk(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path));
    else files.push(path);
  }
  return files;
}

export function onPath(command: string): boolean {
  if (command.includes('/')) return existsSync(command);
  return spawnSync(process.platform === 'win32' ? 'where' : 'which', [command], { stdio: 'ignore' }).status === 0;
}

export function readContractAt(cwd: string, revision: string, path = CONTRACT_FILE): Contract | null {
  const result = spawnSync('git', ['show', `${revision}:${path}`], { cwd, encoding: 'utf8' });
  if (result.status !== 0) return null;
  try { return JSON.parse(result.stdout) as Contract; } catch { return null; }
}

export function pathsChangedSince(cwd: string, from: string, to: string): string[] | null {
  const result = gitFields(cwd, ['diff', '--name-only', '--no-renames', from, to]);
  return result.ok ? result.fields : null;
}

export { validateReviewConfig };
