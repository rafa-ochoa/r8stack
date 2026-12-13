// Local verification runner: executes only the commands a repository lists in
// its verification config, without a shell, with timeouts and redaction, and
// writes an r8stack-evidence/v1 receipt plus structured JSONL events.

import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile, appendFile, unlink } from 'node:fs/promises';
import { appendFileSync, unlinkSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { gitFields } from './git-paths.ts';
import { EVIDENCE_FORMAT, sha256, validateReceiptStructure } from './evidence.ts';
import type { CheckResult, CheckStatus, EvidenceReceipt, TrustRecord } from './evidence.ts';
import { globToRegExp } from './review-triggers.ts';
import { redact, secretEnvironmentValues } from './redact.ts';

export const RUNNER_NAME = 'r8stack-verify';
export const RUNNER_VERSION = '0.1.0';
const defaultTimeoutMs = 10 * 60 * 1000;
const killGraceMs = 2000;
const maxCapturedBytes = 5 * 1024 * 1024;

export interface CheckConfig {
  id: string;
  command: string[];
  timeout_ms?: number;
  // Feature-map flow ids this check verifies (see docs/evaluations/verification-cli.md).
  flows?: string[];
}

export interface VerifyConfig {
  version: 1;
  checks: CheckConfig[];
  // Globs of files that define how verification works (hooks, contracts,
  // fixtures the checks rely on). Their hashes go into the receipt, and a
  // change to them against the trusted base needs independent approval.
  protected_paths?: string[];
  // Lifecycle hooks for coding agents (see lifecycle-hooks.ts).
  hooks?: { after_edit?: { check: string; files?: string[] }; task_complete?: string[] };
}

export type ProgressEvent =
  | { type: 'run-start'; total: number; revision: string; dirty: boolean }
  | { type: 'check-start'; index: number; total: number; id: string }
  | { type: 'check-heartbeat'; index: number; total: number; id: string; elapsed_ms: number }
  | { type: 'check-finish'; index: number; total: number; id: string; status: CheckStatus; elapsed_ms: number }
  | { type: 'run-finish'; elapsed_ms: number; first_feedback_ms: number }
  | { type: 'lock-reclaimed'; previous_pid: number | null; previous_revision: string | null };

export interface RunOptions {
  cwd: string;
  config: VerifyConfig;
  only?: string[];
  flows?: string[];
  outputDir: string;
  environment?: NodeJS.ProcessEnv;
  onProgress?: (event: ProgressEvent) => void;
  heartbeatMs?: number;
  ci?: boolean;
  // CLI only: on SIGINT/SIGTERM, stop the running check, log the interruption and release the lock.
  handleSignals?: boolean;
  // Path of the verification config file. When given, the receipt records its
  // hash and the hashes of the config's protected_paths (see verification-trust.ts).
  configPath?: string;
}

export class LockHeldError extends Error {
  readonly lock: { pid: number; revision: string; started_at: string };
  constructor(lock: { pid: number; revision: string; started_at: string }) {
    super(`another verification run (pid ${lock.pid}, started ${lock.started_at}) holds the lock; wait for it to finish`);
    this.lock = lock;
  }
}

export const LOCK_FILE = 'verify.lock';

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

// Inspect the lock without taking it: used by next.
export async function readLock(outputDir: string): Promise<{ held: boolean; pid?: number; revision?: string; started_at?: string; stale?: boolean }> {
  try {
    const lock = JSON.parse(await readFile(join(resolve(outputDir), LOCK_FILE), 'utf8'));
    const alive = Number.isInteger(lock.pid) && processAlive(lock.pid);
    return { held: alive, pid: lock.pid, revision: lock.revision, started_at: lock.started_at, stale: !alive };
  } catch {
    return { held: false };
  }
}

async function acquireLock(outputDir: string, revision: string): Promise<{ reclaimed: { pid: number | null; revision: string | null } | null }> {
  const path = join(outputDir, LOCK_FILE);
  const body = JSON.stringify({ pid: process.pid, revision, started_at: new Date().toISOString() });
  try {
    await writeFile(path, body, { flag: 'wx' });
    return { reclaimed: null };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  let previous: Record<string, any> = {};
  try { previous = JSON.parse(await readFile(path, 'utf8')); } catch { /* unreadable lock: treat as stale */ }
  if (Number.isInteger(previous.pid) && processAlive(previous.pid)) {
    throw new LockHeldError({ pid: previous.pid, revision: String(previous.revision ?? ''), started_at: String(previous.started_at ?? '') });
  }
  // The holder is gone (killed or crashed): reclaim the lock, and say so.
  await unlink(path).catch(() => {});
  await writeFile(path, body, { flag: 'wx' });
  return { reclaimed: { pid: Number.isInteger(previous.pid) ? previous.pid : null, revision: typeof previous.revision === 'string' ? previous.revision : null } };
}

export function validateConfig(config: unknown): string[] {
  const violations: string[] = [];
  const value = config as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['config must be a JSON object'];
  if (value.version !== 1) violations.push('version must be 1');
  if (!Array.isArray(value.checks) || value.checks.length === 0) return [...violations, 'checks must list at least one allowlisted command'];
  const ids = new Set<string>();
  value.checks.forEach((check: any, index: number) => {
    const prefix = `checks[${index}]`;
    if (typeof check?.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(check.id)) violations.push(`${prefix}.id must be lowercase letters, digits, dot, dash or underscore`);
    else if (ids.has(check.id)) violations.push(`${prefix}.id must be unique`);
    else ids.add(check.id);
    if (!Array.isArray(check?.command) || check.command.length === 0 || !check.command.every((part: unknown) => typeof part === 'string' && part.length > 0)) {
      violations.push(`${prefix}.command must be a non-empty argv array of strings (no shell)`);
    }
    if (check?.timeout_ms !== undefined && (!Number.isInteger(check.timeout_ms) || check.timeout_ms <= 0)) violations.push(`${prefix}.timeout_ms must be a positive integer`);
    if (check?.flows !== undefined && (!Array.isArray(check.flows) || check.flows.length === 0 || !check.flows.every((flow: unknown) => typeof flow === 'string' && flow.trim().length > 0))) {
      violations.push(`${prefix}.flows must be a non-empty array of feature-map flow ids`);
    }
  });
  if (value.hooks !== undefined && (value.hooks === null || typeof value.hooks !== 'object')) violations.push('hooks must be an object (see docs/evaluations/agent-adapters.md)');
  if (value.protected_paths !== undefined && (!Array.isArray(value.protected_paths) || !value.protected_paths.every((glob: unknown) => typeof glob === 'string' && glob.trim().length > 0))) {
    violations.push('protected_paths must be an array of path globs');
  }
  return violations;
}

export async function loadConfig(configPath: string): Promise<VerifyConfig> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(configPath, 'utf8'));
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    throw new Error(`cannot read verification config ${configPath}: ${(error as Error).message}${missing ? '\nCreate one from your package.json scripts with: r8stack init' : ''}`);
  }
  const violations = validateConfig(parsed);
  if (violations.length > 0) throw new Error(`invalid verification config:\n- ${violations.join('\n- ')}`);
  return parsed as VerifyConfig;
}

export function selectChecks(config: VerifyConfig, only: string[] = [], flows: string[] = []): CheckConfig[] {
  const unknown = only.filter(id => !config.checks.some(check => check.id === id));
  if (unknown.length > 0) throw new Error(`not in the allowlist: ${unknown.join(', ')}`);
  const unlinked = flows.filter(flow => !config.checks.some(check => check.flows?.includes(flow)));
  if (unlinked.length > 0) throw new Error(`no allowlisted check verifies flow: ${unlinked.join(', ')}`);
  if (only.length === 0 && flows.length === 0) return config.checks;
  return config.checks.filter(check => only.includes(check.id) || flows.some(flow => check.flows?.includes(flow)));
}

export interface GitState {
  revision: string;
  dirtyPaths: string[];
}

export function readGitState(cwd: string): GitState {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  if (head.status !== 0) throw new Error(`not a git checkout with a commit: ${head.stderr.trim() || 'git rev-parse HEAD failed'}`);
  const status = gitFields(cwd, ['status', '--porcelain', '--untracked-files=normal']);
  if (!status.ok) throw new Error('git status failed');
  // Each entry is "XY path"; a rename or copy is followed by its source path.
  const dirtyPaths: string[] = [];
  for (let index = 0; index < status.fields.length; index += 1) {
    const entry = status.fields[index];
    dirtyPaths.push(entry.slice(3));
    if (/^[RC]/.test(entry) || /^.[RC]/.test(entry)) index += 1;
  }
  return { revision: head.stdout.trim(), dirtyPaths };
}

export async function runVerification(options: RunOptions): Promise<{ receipt: EvidenceReceipt; receiptPath: string }> {
  const environment = options.environment ?? process.env;
  const checks = selectChecks(options.config, options.only, options.flows);
  const outputDir = resolve(options.outputDir);
  await mkdir(outputDir, { recursive: true });
  const eventsPath = join(outputDir, 'events.jsonl');
  const lockPath = join(outputDir, LOCK_FILE);
  const runStarted = Date.now();
  let firstFeedbackMs = -1;
  const emit = async (event: ProgressEvent) => {
    if (firstFeedbackMs < 0) firstFeedbackMs = Date.now() - runStarted;
    // Record first, then print: whoever sees "running" (a person, or a script
    // that interrupts the run) can rely on the event log already holding it.
    await appendFile(eventsPath, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
    options.onProgress?.(event);
  };

  const before = readGitState(options.cwd);
  const { reclaimed } = await acquireLock(outputDir, before.revision);
  const active: { child: ReturnType<typeof spawn> | null } = { child: null };
  const onSignal = (signal: NodeJS.Signals) => {
    try {
      if (active.child?.pid !== undefined) {
        if (process.platform !== 'win32') process.kill(-active.child.pid, 'SIGKILL'); else active.child.kill('SIGKILL');
      }
    } catch { /* already gone */ }
    try { appendFileSync(eventsPath, `${JSON.stringify({ at: new Date().toISOString(), type: 'run-interrupted', signal, elapsed_ms: Date.now() - runStarted })}\n`); } catch { /* best effort */ }
    try { unlinkSync(lockPath); } catch { /* best effort */ }
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  if (options.handleSignals) { process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal); }
  try {
    if (reclaimed !== null) await emit({ type: 'lock-reclaimed', previous_pid: reclaimed.pid, previous_revision: reclaimed.revision });
    await emit({ type: 'run-start', total: checks.length, revision: before.revision, dirty: before.dirtyPaths.length > 0 });

    const trustBefore = options.configPath === undefined ? undefined : await recordTrust(options.cwd, options.configPath, options.config);
    const extraSecrets = secretEnvironmentValues(environment);
    const results: CheckResult[] = [];
    for (const [index, check] of checks.entries()) {
      await emit({ type: 'check-start', index: index + 1, total: checks.length, id: check.id });
      const result = await runCheck(check, {
        cwd: options.cwd,
        environment,
        extraSecrets,
        outputDir,
        heartbeatMs: options.heartbeatMs ?? 10_000,
        onSpawn: child => { active.child = child; },
        onHeartbeat: elapsed => { void emit({ type: 'check-heartbeat', index: index + 1, total: checks.length, id: check.id, elapsed_ms: elapsed }); }
      });
      results.push(result);
      await emit({ type: 'check-finish', index: index + 1, total: checks.length, id: check.id, status: result.status, elapsed_ms: result.duration_ms });
    }

    const after = readGitState(options.cwd);
    if (after.revision !== before.revision) {
      for (const result of results) {
        if (result.status === 'passed') {
          result.status = 'inconclusive';
          result.reason = `HEAD moved from ${before.revision.slice(0, 12)} to ${after.revision.slice(0, 12)} during verification`;
        }
      }
    }
    const trustAfter = options.configPath === undefined ? undefined : await recordTrust(options.cwd, options.configPath, options.config);
    if (trustBefore !== undefined && JSON.stringify(trustBefore) !== JSON.stringify(trustAfter)) {
      for (const result of results) {
        if (result.status === 'passed') {
          result.status = 'inconclusive';
          result.reason = 'the verification config or a protected file changed during the run';
        }
      }
    }
    const dirtyPaths = [...new Set([...before.dirtyPaths, ...after.dirtyPaths])];

    const receipt: EvidenceReceipt = {
      format: EVIDENCE_FORMAT,
      source: 'runner',
      producer: { name: RUNNER_NAME, version: RUNNER_VERSION },
      revision: before.revision,
      dirty: dirtyPaths.length > 0,
      ...(dirtyPaths.length > 0 ? { dirty_paths: dirtyPaths } : {}),
      created_at: new Date().toISOString(),
      environment: { platform: platform(), arch: arch(), node: process.version, ci: options.ci ?? environment.CI === 'true' },
      checks: results,
      ...(trustBefore === undefined ? {} : { trust: trustBefore })
    };
    const violations = validateReceiptStructure(receipt);
    if (violations.length > 0) throw new Error(`runner produced an invalid receipt:\n- ${violations.join('\n- ')}`);

    // Write atomically so an interrupted run never leaves a partial receipt.
    const receiptPath = join(outputDir, 'receipt.json');
    const temporaryPath = `${receiptPath}.${process.pid}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(receipt, null, 2)}\n`);
    await rename(temporaryPath, receiptPath);
    await emit({ type: 'run-finish', elapsed_ms: Date.now() - runStarted, first_feedback_ms: firstFeedbackMs });
    return { receipt, receiptPath };
  } finally {
    if (options.handleSignals) { process.off('SIGINT', onSignal); process.off('SIGTERM', onSignal); }
    await unlink(lockPath).catch(() => {});
  }
}

export interface CheckContext {
  cwd: string;
  environment: NodeJS.ProcessEnv;
  extraSecrets: string[];
  outputDir: string;
  heartbeatMs: number;
  onHeartbeat: (elapsedMs: number) => void;
  onSpawn?: (child: ReturnType<typeof spawn>) => void;
}

export function runCheck(check: CheckConfig, context: CheckContext): Promise<CheckResult> {
  const timeoutMs = check.timeout_ms ?? defaultTimeoutMs;
  const startedAt = new Date();
  const started = performance.now();

  return new Promise(resolvePromise => {
    const chunks: Buffer[] = [];
    let captured = 0;
    let truncated = false;
    let timedOut = false;
    let spawnError: Error | null = null;

    // A verification command always runs as a top-level process: inheriting
    // Node's test-runner context would make a nested `node --test` report to
    // the parent instead of running normally.
    const { NODE_TEST_CONTEXT: _ignored, ...childEnvironment } = context.environment;
    const child = spawn(check.command[0], check.command.slice(1), {
      cwd: context.cwd,
      env: childEnvironment,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32'
    });
    context.onSpawn?.(child);
    const collect = (chunk: Buffer) => {
      if (captured >= maxCapturedBytes) { truncated = true; return; }
      chunks.push(chunk.subarray(0, maxCapturedBytes - captured));
      captured += chunk.length;
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);

    const killTree = (signal: NodeJS.Signals) => {
      try {
        if (child.pid !== undefined && process.platform !== 'win32') process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch { /* already exited */ }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree('SIGTERM');
      setTimeout(() => killTree('SIGKILL'), killGraceMs).unref();
    }, timeoutMs);
    const heartbeat = setInterval(() => context.onHeartbeat(Math.round(performance.now() - started)), context.heartbeatMs);

    child.on('error', error => { spawnError = error; });
    child.on('close', async (code, signal) => {
      clearTimeout(timer);
      clearInterval(heartbeat);
      const durationMs = Math.round(performance.now() - started);
      const finishedAt = new Date();
      let output = redact(Buffer.concat(chunks).toString('utf8'), context.extraSecrets);
      if (truncated) output += `\n[r8stack: output truncated at ${maxCapturedBytes} bytes]\n`;

      let status: CheckStatus;
      let reason: string | undefined;
      if (spawnError !== null) {
        status = 'error';
        reason = redact(`could not start ${check.command[0]}: ${(spawnError as Error).message}`, context.extraSecrets);
      } else if (timedOut) {
        status = 'timed-out';
        reason = `exceeded timeout of ${timeoutMs} ms`;
      } else if (code === 0) {
        status = 'passed';
      } else if (code === null) {
        status = 'error';
        reason = `terminated by signal ${signal}`;
      } else {
        status = 'failed';
      }

      const logName = `${check.id}.log`;
      await writeFile(join(context.outputDir, logName), output);
      const bytes = Buffer.byteLength(output);
      resolvePromise({
        id: check.id,
        command: check.command.map(part => redact(part, context.extraSecrets)),
        status,
        exit_code: spawnError !== null ? null : code,
        signal: signal ?? null,
        started_at: startedAt.toISOString(),
        finished_at: finishedAt.toISOString(),
        duration_ms: durationMs,
        ...(reason !== undefined ? { reason } : {}),
        artifacts: [{ path: logName, sha256: sha256(output), bytes }]
      });
    });
  });
}

// Hashes of the verification config and of every tracked file matching its
// protected_paths, as they are on disk when the run starts.
export async function recordTrust(cwd: string, configPath: string, config: VerifyConfig): Promise<TrustRecord> {
  const absolute = resolve(cwd, configPath);
  const relativePath = relative(cwd, absolute).split(sep).join('/');
  const globs = (config.protected_paths ?? []).map(globToRegExp);
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8' });
  const tracked = listed.status === 0 ? listed.stdout.split('\0').filter(Boolean) : [];
  const protectedFiles = tracked.filter(path => path !== relativePath && globs.some(glob => glob.test(path))).sort();
  const hashes = await Promise.all(protectedFiles.map(async path => ({ path, sha256: await readFile(join(cwd, path)).then(sha256, () => 'missing') })));
  return { config: { path: relativePath, sha256: sha256(await readFile(absolute)), version: config.version }, protected: hashes };
}
