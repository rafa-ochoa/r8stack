// Opt-in post-deployment smoke checks with revision matching. It reads a
// deployment's reported revision and a few pages with plain GET requests, and
// records the result as an r8stack-evidence/v1 deployment receipt. It sends no
// credentials or custom headers, never mutates the deployment and never rolls
// back or remediates: a mismatch or a failed check is reported to a person.

import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Artifact, CheckResult, DeploymentReceipt } from './evidence.ts';
import { validateDeployment } from './evidence.ts';
import { redact } from './redact.ts';

export interface SmokeCheck {
  id: string;
  url: string;
  expect_status?: number;
  contains?: string;
}

export interface SmokeConfig {
  version: 1;
  environment: string;
  provider: string;
  deployment_id?: string | null;
  // Where the deployment reports the revision it serves.
  revision: { url: string; json_field?: string };
  checks: SmokeCheck[];
  timeout_ms?: number;
}

const allowedTopLevel = ['version', 'environment', 'provider', 'deployment_id', 'revision', 'checks', 'timeout_ms'];
const allowedCheckKeys = ['id', 'url', 'expect_status', 'contains'];
const maxBodyBytes = 1024 * 1024;

export function validateSmokeConfig(config: unknown): string[] {
  const violations: string[] = [];
  if (config === null || typeof config !== 'object') return ['smoke config must be an object'];
  const value = config as Record<string, any>;
  for (const key of Object.keys(value)) if (!allowedTopLevel.includes(key)) violations.push(`unknown key "${key}": smoke checks send plain GET requests without headers, credentials or bodies`);
  if (value.version !== 1) violations.push('version must be 1');
  if (!isNonEmptyString(value.environment) || !isNonEmptyString(value.provider)) violations.push('environment and provider are required');
  if (!(value.deployment_id === undefined || value.deployment_id === null || isNonEmptyString(value.deployment_id))) violations.push('deployment_id must be a string or null');
  if (value.revision === null || typeof value.revision !== 'object') violations.push('revision.url is required: smoke checks match the deployed revision');
  else {
    for (const key of Object.keys(value.revision)) if (!['url', 'json_field'].includes(key)) violations.push(`unknown key "revision.${key}"`);
    violations.push(...validateUrl(value.revision.url, 'revision.url'));
  }
  if (!Array.isArray(value.checks) || value.checks.length === 0) violations.push('checks must list at least one page');
  else {
    const ids = new Set<string>();
    value.checks.forEach((check: any, index: number) => {
      const prefix = `checks[${index}]`;
      if (check === null || typeof check !== 'object') { violations.push(`${prefix} must be an object`); return; }
      for (const key of Object.keys(check)) if (!allowedCheckKeys.includes(key)) violations.push(`unknown key "${prefix}.${key}": smoke checks send plain GET requests without headers, credentials or bodies`);
      if (!isNonEmptyString(check.id) || !/^[a-z0-9][a-z0-9._-]*$/i.test(check.id)) violations.push(`${prefix}.id must be a simple identifier`);
      else if (ids.has(check.id)) violations.push(`${prefix}.id must be unique`);
      else ids.add(check.id);
      violations.push(...validateUrl(check.url, `${prefix}.url`));
      if (check.expect_status !== undefined && !(Number.isInteger(check.expect_status) && check.expect_status >= 100 && check.expect_status < 600)) violations.push(`${prefix}.expect_status must be an HTTP status code`);
    });
  }
  if (value.timeout_ms !== undefined && !(Number.isInteger(value.timeout_ms) && value.timeout_ms > 0 && value.timeout_ms <= 120000)) violations.push('timeout_ms must be between 1 and 120000');
  return violations;
}

function validateUrl(value: unknown, label: string): string[] {
  if (!isNonEmptyString(value)) return [`${label} is required`];
  let url: URL;
  try { url = new URL(value); } catch { return [`${label} must be an absolute URL`]; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return [`${label} must use https (plain http only for localhost)`];
  if (url.username || url.password) return [`${label} must not embed credentials`];
  return [];
}

export function extractRevision(body: string, jsonField?: string): string | null {
  let candidate: unknown = body.trim();
  if (jsonField !== undefined) {
    try {
      candidate = jsonField.split('.').reduce<any>((value, key) => (value === null || value === undefined ? undefined : value[key]), JSON.parse(body));
    } catch { return null; }
  }
  return typeof candidate === 'string' && /^[0-9a-f]{40}$/.test(candidate.trim()) ? candidate.trim() : null;
}

async function get(url: string, timeoutMs: number): Promise<{ status: number; body: string } | { error: string }> {
  try {
    const response = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'r8stack-smoke' } });
    const buffer = Buffer.from(await response.arrayBuffer());
    return { status: response.status, body: buffer.subarray(0, maxBodyBytes).toString('utf8') };
  } catch (error) {
    return { error: (error as Error).name === 'TimeoutError' ? `timed out after ${timeoutMs} ms` : (error as Error).message };
  }
}

export async function runSmokeChecks(config: SmokeConfig, options: { approvedRevision: string; outputDir: string; now?: () => Date }): Promise<{ deployment: DeploymentReceipt; path: string }> {
  const violations = validateSmokeConfig(config);
  if (violations.length > 0) throw new Error(`invalid smoke config:\n- ${violations.join('\n- ')}`);
  if (!/^[0-9a-f]{40}$/.test(options.approvedRevision)) throw new Error('approved revision must be a 40-character Git commit SHA');
  const now = options.now ?? (() => new Date());
  const timeoutMs = config.timeout_ms ?? 10000;
  const outputDir = resolve(options.outputDir);
  await mkdir(join(outputDir, 'smoke'), { recursive: true });

  const revisionResponse = await get(config.revision.url, timeoutMs);
  const deployedRevision = 'body' in revisionResponse && revisionResponse.status >= 200 && revisionResponse.status < 300
    ? extractRevision(revisionResponse.body, config.revision.json_field)
    : null;

  const smokeChecks: CheckResult[] = [];
  for (const check of config.checks) {
    const started = now();
    const response = await get(check.url, timeoutMs);
    const finished = now();
    const expected = check.expect_status ?? 200;
    const base = { id: check.id, command: ['GET', check.url], started_at: started.toISOString(), finished_at: finished.toISOString(), duration_ms: Math.max(0, finished.getTime() - started.getTime()) };
    if ('error' in response) {
      smokeChecks.push({ ...base, status: response.error.startsWith('timed out') ? 'timed-out' : 'error', exit_code: null, reason: response.error, artifacts: [] });
      continue;
    }
    const artifact = await writeArtifact(outputDir, `smoke/${check.id}.txt`, `HTTP ${response.status}\n\n${response.body}`);
    const problems: string[] = [];
    if (response.status !== expected) problems.push(`expected HTTP ${expected}, got ${response.status}`);
    if (check.contains !== undefined && !response.body.includes(check.contains)) problems.push(`response does not contain ${JSON.stringify(check.contains)}`);
    smokeChecks.push(problems.length === 0
      ? { ...base, status: 'passed', exit_code: 0, artifacts: [artifact] }
      : { ...base, status: 'failed', exit_code: 1, reason: problems.join('; '), artifacts: [artifact] });
  }

  const deploymentId = config.deployment_id ?? null;
  const mismatch = deployedRevision !== null && deployedRevision !== options.approvedRevision;
  const anyFailed = smokeChecks.some(check => check.status === 'failed');
  const allPassed = smokeChecks.every(check => check.status === 'passed');
  let status: DeploymentReceipt['status'];
  if (mismatch || anyFailed) status = 'failed';
  else if (deployedRevision !== null && allPassed && deploymentId !== null) status = 'succeeded';
  else status = 'inconclusive';

  const deployment: DeploymentReceipt = {
    approved_revision: options.approvedRevision,
    // A mismatched revision is recorded in the reason, not as deployed_revision, so the receipt stays
    // structurally valid while still failing; the observed value is kept for the reviewer.
    deployed_revision: mismatch ? null : deployedRevision,
    environment: config.environment,
    provider: config.provider,
    deployment_id: deploymentId,
    status,
    observed_at: now().toISOString(),
    smoke_checks: smokeChecks
  };
  const record = {
    ...deployment,
    observed_revision: deployedRevision,
    reasons: reasonsFor(deployment, deployedRevision, mismatch, revisionResponse)
  };
  const structure = validateDeployment(deployment);
  if (structure.length > 0) throw new Error(`internal error: invalid deployment receipt:\n- ${structure.join('\n- ')}`);
  const path = join(outputDir, 'deployment.json');
  await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
  return { deployment, path };
}

function reasonsFor(deployment: DeploymentReceipt, observed: string | null, mismatch: boolean, revisionResponse: { status: number; body: string } | { error: string }): string[] {
  const reasons: string[] = [];
  if ('error' in revisionResponse) reasons.push(`could not read the deployed revision: ${revisionResponse.error}`);
  else if (observed === null) reasons.push(`the revision endpoint (HTTP ${revisionResponse.status}) did not report a 40-character commit SHA`);
  if (mismatch) reasons.push(`deployed revision ${observed?.slice(0, 12)} does not match approved revision ${deployment.approved_revision.slice(0, 12)}`);
  for (const check of deployment.smoke_checks) if (check.status !== 'passed') reasons.push(`${check.id}: ${check.status}${check.reason ? ` (${check.reason})` : ''}`);
  if (deployment.deployment_id === null && deployment.status === 'inconclusive' && reasons.length === 0) reasons.push('no deployment_id recorded, so the receipt cannot claim a succeeded deployment');
  reasons.push('No rollback or remediation was attempted; a person decides what to do next.');
  return reasons;
}

async function writeArtifact(root: string, relativePath: string, content: string): Promise<Artifact> {
  const bytes = Buffer.from(redact(content), 'utf8');
  await writeFile(join(root, relativePath), bytes);
  return { path: relativePath, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
