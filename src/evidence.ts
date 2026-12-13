// Revision-bound evidence receipts (format r8stack-evidence/v1).
// A receipt records what a runner observed for one exact revision. This module
// validates its structure and decides whether it can support a verdict for the
// revision under review. It never upgrades missing, stale or agent-reported
// evidence to a pass.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { findSecretLikeValues } from './redact.ts';
import { isInTheFuture } from './clock.ts';

export const EVIDENCE_FORMAT = 'r8stack-evidence/v1';

export const CHECK_STATUSES = ['passed', 'failed', 'timed-out', 'error', 'skipped', 'inconclusive'] as const;
export const DEPLOYMENT_STATUSES = ['pending', 'succeeded', 'failed', 'skipped', 'inconclusive'] as const;
export const EVIDENCE_SOURCES = ['runner', 'agent-reported'] as const;
export const CRITERION_STATUSES = ['passed', 'failed', 'skipped', 'inconclusive'] as const;

export type CheckStatus = typeof CHECK_STATUSES[number];
export type DeploymentStatus = typeof DEPLOYMENT_STATUSES[number];
export type CriterionStatus = typeof CRITERION_STATUSES[number];

export interface Artifact {
  path: string;
  sha256: string;
  bytes: number;
}

export interface CheckResult {
  id: string;
  command: string[];
  status: CheckStatus;
  exit_code: number | null;
  signal?: string | null;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  reason?: string;
  artifacts: Artifact[];
}

export interface DeploymentReceipt {
  approved_revision: string;
  deployed_revision: string | null;
  environment: string;
  provider: string;
  deployment_id: string | null;
  status: DeploymentStatus;
  observed_at: string;
  smoke_checks: CheckResult[];
}

// One row of the acceptance-to-evidence matrix. `verifiers` name the checks
// that prove the criterion (`<check id>` or `smoke:<smoke check id>`);
// `artifacts` name files those checks recorded.
export interface CriterionEvidence {
  id: string;
  expected: string;
  verifiers: string[];
  artifacts: string[];
  status: CriterionStatus;
  reason?: string;
}

export interface EvidenceReceipt {
  format: typeof EVIDENCE_FORMAT;
  source: typeof EVIDENCE_SOURCES[number];
  producer: { name: string; version: string };
  revision: string;
  dirty: boolean;
  dirty_paths?: string[];
  created_at: string;
  environment: { platform: string; arch: string; node: string; ci: boolean };
  checks: CheckResult[];
  criteria?: CriterionEvidence[];
  deployment?: DeploymentReceipt;
  // Which verification config ran, and the protected files it relied on.
  trust?: TrustRecord;
}

export interface TrustRecord {
  config: { path: string; sha256: string; version: number };
  protected: { path: string; sha256: string }[];
}

export type EvidenceState = 'current' | 'stale' | 'missing' | 'invalid';
export type EvidenceVerdict = 'passed' | 'failed' | 'incomplete';

export interface DeploymentAssessment {
  status: DeploymentStatus;
  verdict: EvidenceVerdict;
  reasons: string[];
}

export interface Assessment {
  state: EvidenceState;
  verdict: EvidenceVerdict;
  reasons: string[];
  violations: string[];
  // Present when the receipt has an acceptance-to-evidence matrix.
  criteria?: Array<{ id: string; status: CriterionStatus }>;
  // Present when the receipt has a deployment receipt. Reported on its own:
  // a deployment never turns a failing or incomplete check verdict into a pass.
  deployment?: DeploymentAssessment;
}

export interface AssessOptions {
  currentRevision: string;
  currentDirty?: boolean;
  now?: Date;
  maxAgeMs?: number;
  requiredChecks?: string[];
  requiredCriteria?: string[];
  artifactRoot?: string;
}

const shaPattern = /^[0-9a-f]{40}$/;
const artifactHashPattern = /^[0-9a-f]{64}$/;
const criterionIdPattern = /^[A-Za-z][A-Za-z0-9_.-]*$/;
// Receipts are shared in CI logs and PR summaries, so they must not carry
// personal data. Email addresses are the shape we can detect reliably.
// SSH remotes (git@host) and no-reply addresses are not personal data.
const emailPattern = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

export function findEmailAddresses(text: string): string[] {
  return (text.match(emailPattern) ?? []).filter(address => !/^git@/i.test(address) && !/(?:^|[.@+-])no-?reply/i.test(address));
}

export function validateReceiptStructure(receipt: unknown): string[] {
  const violations: string[] = [];
  if (receipt === null || typeof receipt !== 'object') return ['receipt must be a JSON object'];
  const value = receipt as Record<string, any>;

  if (value.format !== EVIDENCE_FORMAT) violations.push(`format must be ${EVIDENCE_FORMAT}`);
  if (!EVIDENCE_SOURCES.includes(value.source)) violations.push('source must be runner or agent-reported');
  if (!isNonEmptyString(value.producer?.name) || !isNonEmptyString(value.producer?.version)) {
    violations.push('producer.name and producer.version are required');
  }
  if (!isSha(value.revision)) violations.push('revision must be a 40-character lowercase Git commit SHA');
  if (typeof value.dirty !== 'boolean') violations.push('dirty must be a boolean');
  if (value.dirty_paths !== undefined && !isStringArray(value.dirty_paths)) violations.push('dirty_paths must be an array of strings');
  if (!isTimestamp(value.created_at)) violations.push('created_at must be an ISO-8601 timestamp');
  const environment = value.environment;
  if (!isNonEmptyString(environment?.platform) || !isNonEmptyString(environment?.arch) || !isNonEmptyString(environment?.node) || typeof environment?.ci !== 'boolean') {
    violations.push('environment must record platform, arch, node and ci');
  }

  if (!Array.isArray(value.checks)) {
    violations.push('checks must be an array');
  } else {
    const ids = new Set<string>();
    value.checks.forEach((check: unknown, index: number) => {
      violations.push(...validateCheck(check, `checks[${index}]`));
      const id = (check as Record<string, unknown>)?.id;
      if (typeof id === 'string') {
        if (ids.has(id)) violations.push(`checks[${index}].id must be unique`);
        ids.add(id);
      }
    });
  }

  if (value.deployment !== undefined) violations.push(...validateDeployment(value.deployment));
  if (value.criteria !== undefined) violations.push(...validateCriteria(value.criteria, value.checks, value.deployment));
  if (value.trust !== undefined) {
    const trust = value.trust;
    if (!isRelativeInsideRoot(trust?.config?.path) || typeof trust?.config?.sha256 !== 'string' || !artifactHashPattern.test(trust.config.sha256) || !Number.isInteger(trust?.config?.version)) violations.push('trust.config must record a relative path, a SHA-256 and the config version');
    if (!Array.isArray(trust?.protected) || !trust.protected.every((item: any) => isRelativeInsideRoot(item?.path) && typeof item?.sha256 === 'string' && (artifactHashPattern.test(item.sha256) || item.sha256 === 'missing'))) violations.push('trust.protected must list relative paths with SHA-256 hashes');
  }

  const serialized = JSON.stringify(receipt);
  const secretKinds = findSecretLikeValues(serialized);
  if (secretKinds.length > 0) violations.push(`receipt contains secret-like values (${secretKinds.join(', ')})`);
  if (findEmailAddresses(serialized).length > 0) violations.push('receipt contains personal data (an email address)');

  return violations;
}

function validateCheck(check: unknown, prefix: string): string[] {
  const violations: string[] = [];
  if (check === null || typeof check !== 'object') return [`${prefix} must be an object`];
  const value = check as Record<string, any>;
  if (!isNonEmptyString(value.id)) violations.push(`${prefix}.id must be a non-empty string`);
  if (!isStringArray(value.command) || value.command.length === 0) violations.push(`${prefix}.command must be a non-empty argv array`);
  if (!CHECK_STATUSES.includes(value.status)) violations.push(`${prefix}.status must be one of ${CHECK_STATUSES.join(', ')}`);
  if (!(value.exit_code === null || Number.isInteger(value.exit_code))) violations.push(`${prefix}.exit_code must be an integer or null`);
  if (!isTimestamp(value.started_at) || !isTimestamp(value.finished_at)) violations.push(`${prefix} must record started_at and finished_at`);
  if (typeof value.duration_ms !== 'number' || value.duration_ms < 0) violations.push(`${prefix}.duration_ms must be a non-negative number`);
  if (isTimestamp(value.started_at) && isTimestamp(value.finished_at) && Date.parse(value.finished_at) < Date.parse(value.started_at)) {
    violations.push(`${prefix}.finished_at must not precede started_at`);
  }
  if (value.status === 'passed' && value.exit_code !== 0) violations.push(`${prefix} passed checks must have exit_code 0`);
  if (value.status === 'failed' && (value.exit_code === 0 || value.exit_code === null)) violations.push(`${prefix} failed checks must have a non-zero exit_code`);
  if (['skipped', 'inconclusive', 'error', 'timed-out'].includes(value.status) && !isNonEmptyString(value.reason)) {
    violations.push(`${prefix} ${value.status} checks must record a reason`);
  }
  if (!Array.isArray(value.artifacts)) {
    violations.push(`${prefix}.artifacts must be an array`);
  } else {
    value.artifacts.forEach((artifact: any, index: number) => {
      const artifactPrefix = `${prefix}.artifacts[${index}]`;
      if (!isRelativeInsideRoot(artifact?.path)) violations.push(`${artifactPrefix}.path must be a relative path inside the artifact root`);
      if (typeof artifact?.sha256 !== 'string' || !artifactHashPattern.test(artifact.sha256)) violations.push(`${artifactPrefix}.sha256 must be a SHA-256 hex digest`);
      if (!Number.isInteger(artifact?.bytes) || artifact.bytes < 0) violations.push(`${artifactPrefix}.bytes must be a non-negative integer`);
    });
  }
  return violations;
}

export function validateDeployment(deployment: unknown): string[] {
  const violations: string[] = [];
  if (deployment === null || typeof deployment !== 'object') return ['deployment must be an object'];
  const value = deployment as Record<string, any>;
  if (!isSha(value.approved_revision)) violations.push('deployment.approved_revision must be a 40-character Git commit SHA');
  if (!(value.deployed_revision === null || isSha(value.deployed_revision))) violations.push('deployment.deployed_revision must be a Git commit SHA or null');
  if (!isNonEmptyString(value.environment) || !isNonEmptyString(value.provider)) violations.push('deployment.environment and deployment.provider are required');
  if (!DEPLOYMENT_STATUSES.includes(value.status)) violations.push(`deployment.status must be one of ${DEPLOYMENT_STATUSES.join(', ')}`);
  if (!isTimestamp(value.observed_at)) violations.push('deployment.observed_at must be an ISO-8601 timestamp');
  if (value.status === 'succeeded') {
    if (!isNonEmptyString(value.deployment_id)) violations.push('a succeeded deployment must record deployment_id');
    if (value.deployed_revision === null) violations.push('a succeeded deployment must record deployed_revision');
  }
  if (isSha(value.approved_revision) && isSha(value.deployed_revision) && value.approved_revision !== value.deployed_revision) {
    violations.push('deployment.deployed_revision does not match deployment.approved_revision');
  }
  if (!Array.isArray(value.smoke_checks)) {
    violations.push('deployment.smoke_checks must be an array');
  } else {
    value.smoke_checks.forEach((check: unknown, index: number) => violations.push(...validateCheck(check, `deployment.smoke_checks[${index}]`)));
  }
  return violations;
}

// Validates the acceptance-to-evidence matrix against the checks in the same
// receipt. A mapping to an unknown check or artifact, or a criterion that
// claims more than its verifiers observed, is a mismatch and invalidates the
// receipt. A criterion may honestly report less than its verifiers (for
// example inconclusive when the test passed but did not cover the behaviour).
export function validateCriteria(criteria: unknown, checks: unknown, deployment?: unknown): string[] {
  if (!Array.isArray(criteria)) return ['criteria must be an array'];
  const violations: string[] = [];
  const byVerifier = new Map<string, Record<string, any>>();
  if (Array.isArray(checks)) for (const check of checks) if (typeof check?.id === 'string') byVerifier.set(check.id, check);
  const smoke = (deployment as Record<string, any> | undefined)?.smoke_checks;
  if (Array.isArray(smoke)) for (const check of smoke) if (typeof check?.id === 'string') byVerifier.set(`smoke:${check.id}`, check);

  const ids = new Set<string>();
  criteria.forEach((criterion: any, index: number) => {
    const prefix = `criteria[${index}]`;
    if (criterion === null || typeof criterion !== 'object') { violations.push(`${prefix} must be an object`); return; }
    if (typeof criterion.id !== 'string' || !criterionIdPattern.test(criterion.id)) {
      violations.push(`${prefix}.id must be a stable identifier (letters, digits, ".", "_", "-"; starting with a letter)`);
    } else {
      if (ids.has(criterion.id)) violations.push(`${prefix}.id ${criterion.id} must be unique`);
      ids.add(criterion.id);
    }
    if (!isNonEmptyString(criterion.expected)) violations.push(`${prefix}.expected must describe the expected behaviour`);
    if (!CRITERION_STATUSES.includes(criterion.status)) violations.push(`${prefix}.status must be one of ${CRITERION_STATUSES.join(', ')}`);
    if (criterion.status !== 'passed' && !isNonEmptyString(criterion.reason)) violations.push(`${prefix} ${criterion.status} criteria must record a reason`);
    if (!isStringArray(criterion.verifiers) || criterion.verifiers.length === 0) {
      violations.push(`${prefix}.verifiers must name at least one check`);
      return;
    }
    if (!isStringArray(criterion.artifacts)) { violations.push(`${prefix}.artifacts must be an array of artifact paths`); return; }

    const verifierChecks: Array<Record<string, any>> = [];
    for (const verifier of criterion.verifiers) {
      const check = byVerifier.get(verifier);
      if (check === undefined) violations.push(`${prefix} maps to ${verifier}, which is not a check in this receipt`);
      else verifierChecks.push(check);
    }
    const recorded = new Set(verifierChecks.flatMap(check => Array.isArray(check.artifacts) ? check.artifacts.map((artifact: any) => artifact?.path) : []));
    for (const path of criterion.artifacts) {
      if (!recorded.has(path)) violations.push(`${prefix} references artifact ${path}, which none of its verifiers recorded`);
    }
    if (verifierChecks.length === criterion.verifiers.length) {
      const observed = criterionStatusFromChecks(verifierChecks);
      if (criterion.status === 'passed' && observed !== 'passed') {
        violations.push(`${prefix} claims passed but its verifiers observed ${observed}`);
      }
    }
  });
  return violations;
}

function criterionStatusFromChecks(checks: Array<Record<string, any>>): CriterionStatus {
  if (checks.some(check => ['failed', 'timed-out', 'error'].includes(check.status))) return 'failed';
  if (checks.some(check => check.status === 'inconclusive')) return 'inconclusive';
  if (checks.some(check => check.status === 'skipped')) return 'skipped';
  return 'passed';
}

export async function assessEvidence(receipt: unknown, options: AssessOptions): Promise<Assessment> {
  if (receipt === undefined || receipt === null) {
    return { state: 'missing', verdict: 'incomplete', reasons: ['no evidence receipt was provided'], violations: [] };
  }
  if (!isSha(options.currentRevision)) throw new Error('currentRevision must be a 40-character Git commit SHA');

  const violations = validateReceiptStructure(receipt);
  if (violations.length > 0) return { state: 'invalid', verdict: 'incomplete', reasons: [], violations };
  const value = receipt as EvidenceReceipt;

  if (options.artifactRoot !== undefined) {
    violations.push(...await verifyArtifacts(value, options.artifactRoot));
    if (violations.length > 0) return { state: 'invalid', verdict: 'incomplete', reasons: [], violations };
  }

  const reasons: string[] = [];
  let state: EvidenceState = 'current';
  if (value.revision !== options.currentRevision) {
    state = 'stale';
    reasons.push(`receipt is for ${value.revision.slice(0, 12)}, current revision is ${options.currentRevision.slice(0, 12)}`);
  }
  if (options.currentDirty === true) {
    state = 'stale';
    reasons.push('the working tree has uncommitted changes, so no receipt can describe it');
  }
  // A date in the future makes any receipt look new: it is not fresh evidence,
  // with or without a maximum age.
  if (isInTheFuture(value.created_at, options.now ?? new Date())) { state = 'stale'; reasons.push('receipt created_at is in the future; check the producing clock'); }
  if (options.maxAgeMs !== undefined) {
    const age = (options.now ?? new Date()).getTime() - Date.parse(value.created_at);
    if (age > options.maxAgeMs) {
      state = 'stale';
      reasons.push(`receipt is older than ${options.maxAgeMs} ms`);
    }
  }

  let verdict = verdictFromChecks(value.checks, options.requiredChecks ?? [], reasons);
  verdict = combineVerdicts(verdict, verdictFromCriteria(value.criteria, options.requiredCriteria ?? [], reasons));
  if (value.dirty) {
    reasons.push('receipt was produced from a dirty working tree and is not bound to a revision');
    if (verdict === 'passed') verdict = 'incomplete';
  }
  if (value.source !== 'runner') {
    reasons.push('agent-reported evidence is not independently observed');
    if (verdict === 'passed') verdict = 'incomplete';
  }
  if (state !== 'current' && verdict === 'passed') verdict = 'incomplete';

  const assessment: Assessment = { state, verdict, reasons, violations };
  if (value.criteria !== undefined) assessment.criteria = value.criteria.map(criterion => ({ id: criterion.id, status: criterion.status }));
  if (value.deployment !== undefined) assessment.deployment = assessDeployment(value.deployment, options.currentRevision);
  return assessment;
}

function combineVerdicts(a: EvidenceVerdict, b: EvidenceVerdict): EvidenceVerdict {
  if (a === 'failed' || b === 'failed') return 'failed';
  if (a === 'incomplete' || b === 'incomplete') return 'incomplete';
  return 'passed';
}

function verdictFromCriteria(criteria: CriterionEvidence[] | undefined, required: string[], reasons: string[]): EvidenceVerdict {
  const list = criteria ?? [];
  const ids = new Set(list.map(criterion => criterion.id));
  const missing = required.filter(id => !ids.has(id));
  if (missing.length > 0) reasons.push(`required acceptance criteria without evidence: ${missing.join(', ')}`);
  const failed = list.filter(criterion => criterion.status === 'failed');
  if (failed.length > 0) {
    reasons.push(`acceptance criteria failed: ${failed.map(criterion => criterion.id).join(', ')}`);
    return 'failed';
  }
  const unresolved = list.filter(criterion => criterion.status === 'skipped' || criterion.status === 'inconclusive');
  if (unresolved.length > 0) reasons.push(`acceptance criteria unresolved: ${unresolved.map(criterion => `${criterion.id} (${criterion.status})`).join(', ')}`);
  return missing.length > 0 || unresolved.length > 0 ? 'incomplete' : 'passed';
}

// A deployment passes only when it succeeded, deployed the approved revision,
// that revision is the one under review, and every smoke check passed.
export function assessDeployment(deployment: DeploymentReceipt, currentRevision: string): DeploymentAssessment {
  const reasons: string[] = [];
  const smokeFailing = deployment.smoke_checks.filter(check => ['failed', 'timed-out', 'error'].includes(check.status));
  const smokeUnresolved = deployment.smoke_checks.filter(check => check.status === 'skipped' || check.status === 'inconclusive');
  if (deployment.status === 'failed' || smokeFailing.length > 0) {
    if (deployment.status === 'failed') reasons.push('deployment failed');
    if (smokeFailing.length > 0) reasons.push(`smoke checks not passing: ${smokeFailing.map(check => `${check.id} (${check.status})`).join(', ')}`);
    return { status: deployment.status, verdict: 'failed', reasons };
  }
  if (deployment.status !== 'succeeded') reasons.push(`deployment is ${deployment.status}`);
  if (deployment.approved_revision !== currentRevision) {
    reasons.push(`deployment approved ${deployment.approved_revision.slice(0, 12)}, current revision is ${currentRevision.slice(0, 12)}`);
  }
  if (deployment.smoke_checks.length === 0) reasons.push('deployment has no smoke or health checks');
  if (smokeUnresolved.length > 0) reasons.push(`smoke checks unresolved: ${smokeUnresolved.map(check => `${check.id} (${check.status})`).join(', ')}`);
  return { status: deployment.status, verdict: reasons.length === 0 ? 'passed' : 'incomplete', reasons };
}

function verdictFromChecks(checks: CheckResult[], requiredChecks: string[], reasons: string[]): EvidenceVerdict {
  if (checks.length === 0) {
    reasons.push('receipt contains no checks');
    return 'incomplete';
  }
  const ids = new Set(checks.map(check => check.id));
  const missing = requiredChecks.filter(id => !ids.has(id));
  if (missing.length > 0) reasons.push(`required checks missing: ${missing.join(', ')}`);

  const failing = checks.filter(check => check.status === 'failed' || check.status === 'timed-out' || check.status === 'error');
  if (failing.length > 0) {
    reasons.push(`not passing: ${failing.map(check => `${check.id} (${check.status})`).join(', ')}`);
    return 'failed';
  }
  const unresolved = checks.filter(check => check.status === 'skipped' || check.status === 'inconclusive');
  if (unresolved.length > 0) reasons.push(`unresolved: ${unresolved.map(check => `${check.id} (${check.status})`).join(', ')}`);
  return missing.length > 0 || unresolved.length > 0 ? 'incomplete' : 'passed';
}

async function verifyArtifacts(receipt: EvidenceReceipt, artifactRoot: string): Promise<string[]> {
  const violations: string[] = [];
  const allChecks = [...receipt.checks, ...(receipt.deployment?.smoke_checks ?? [])];
  for (const check of allChecks) {
    for (const artifact of check.artifacts) {
      try {
        const content = await readFile(join(artifactRoot, artifact.path));
        if (sha256(content) !== artifact.sha256) violations.push(`artifact ${artifact.path} does not match its recorded sha256`);
        else if (content.byteLength !== artifact.bytes) violations.push(`artifact ${artifact.path} does not match its recorded size`);
      } catch {
        violations.push(`artifact ${artifact.path} is missing`);
      }
    }
  }
  return violations;
}

export function sha256(content: Uint8Array | string): string {
  return createHash('sha256').update(content).digest('hex');
}

function isSha(value: unknown): value is string {
  return typeof value === 'string' && shaPattern.test(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isTimestamp(value: unknown): boolean {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value));
}

function isRelativeInsideRoot(value: unknown): boolean {
  if (!isNonEmptyString(value) || isAbsolute(value)) return false;
  const normalized = normalize(value);
  return normalized !== '..' && !normalized.startsWith(`..${sep}`) && !normalized.startsWith('../');
}
