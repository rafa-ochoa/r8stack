// Working → broken → restored regression proof in disposable git worktrees.
// Automates the verify-regression-tests contract: the same test command and
// fixed inputs run against working code, a faithful defect and restored code;
// only an intended assertion failure on the broken version counts as caught.

import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, posix, resolve } from 'node:path';
import type { CheckResult } from './evidence.ts';
import { redact, secretEnvironmentValues } from './redact.ts';
import { readGitState, runCheck } from './runner.ts';
import { applyMutant, findMutant, readStrykerReport } from './stryker.ts';

export const PROOF_FORMAT = 'r8stack-regression-proof/v1';

export type ProofClassification = 'caught' | 'missed' | 'inconclusive' | 'untestable';
export type TestDurability = 'durable' | 'temporary';
export type ProofDefect =
  | { kind: 'patch'; patch: string }
  | { kind: 'revision'; revision: string }
  | { kind: 'stryker'; report: string; mutant: string; project_dir?: string };
export type ProofPhase = 'working' | 'broken' | 'restored' | 'variant';

export interface ProofConfig {
  version: 1;
  name: string;
  working_revision?: string;
  test: { command: string[]; timeout_ms?: number; fixed_paths: string[] };
  intended_failure: string;
  defect: ProofDefect;
  // Behavior-preserving changes (refactors, alternative implementations) the
  // test must accept. A test that rejects one pins implementation, not behavior.
  valid_variants?: { name: string; patch: string }[];
  baseline_runs?: number;
  durability: TestDurability;
  untestable_reason?: string;
}

export interface ProofRecord {
  format: typeof PROOF_FORMAT;
  name: string;
  working_revision: string;
  defect: ProofDefect;
  test_command: string[];
  fixed_paths: string[];
  intended_failure: string;
  durability: TestDurability;
  classification: ProofClassification;
  reason: string;
  runs: { phase: ProofPhase; result: CheckResult; intended_failure_observed?: boolean; variant?: string }[];
  variants?: { name: string; accepted: boolean }[];
  stryker?: { mutant: string; file: string; mutator: string; replacement: string; status: string; agrees: boolean | null };
  cleanup: { worktrees_removed: boolean; original_checkout_unchanged: boolean };
  created_at: string;
}

export function validateProofConfig(config: unknown): string[] {
  const value = config as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['proof config must be an object'];
  const violations: string[] = [];
  if (value.version !== 1) violations.push('version must be 1');
  if (typeof value.name !== 'string' || value.name.trim() === '') violations.push('name is required');
  if (!Array.isArray(value.test?.command) || value.test.command.length === 0) violations.push('test.command must be a non-empty argv array');
  if (!Array.isArray(value.test?.fixed_paths) || value.test.fixed_paths.length === 0) violations.push('test.fixed_paths must list the test file(s) and configuration kept identical across runs');
  else if (value.test.fixed_paths.some((path: unknown) => typeof path !== 'string' || isAbsolute(path) || path.startsWith('..'))) violations.push('test.fixed_paths must be repository-relative');
  if (typeof value.intended_failure !== 'string' || value.intended_failure === '') violations.push('intended_failure must be a pattern for the expected assertion failure');
  else { try { new RegExp(value.intended_failure); } catch { violations.push('intended_failure must be a valid regular expression'); } }
  if (value.defect?.kind === 'patch') { if (typeof value.defect.patch !== 'string') violations.push('defect.patch must be a path'); }
  else if (value.defect?.kind === 'revision') { if (typeof value.defect.revision !== 'string') violations.push('defect.revision is required'); }
  else if (value.defect?.kind === 'stryker') {
    if (typeof value.defect.report !== 'string') violations.push('defect.report must be the path of a Stryker JSON report');
    if (typeof value.defect.mutant !== 'string' || value.defect.mutant === '') violations.push('defect.mutant must be a mutant id from the Stryker report');
    if (value.defect.project_dir !== undefined && (typeof value.defect.project_dir !== 'string' || isAbsolute(value.defect.project_dir) || value.defect.project_dir.startsWith('..'))) violations.push('defect.project_dir must be repository-relative');
  }
  else violations.push('defect.kind must be patch, revision or stryker');
  if (value.valid_variants !== undefined) {
    if (!Array.isArray(value.valid_variants)) violations.push('valid_variants must be an array');
    else if (value.valid_variants.some((variant: any) => typeof variant?.name !== 'string' || variant.name === '' || typeof variant?.patch !== 'string')) violations.push('every valid variant needs a name and a patch path');
  }
  if (value.baseline_runs !== undefined && (!Number.isInteger(value.baseline_runs) || value.baseline_runs < 1 || value.baseline_runs > 10)) violations.push('baseline_runs must be 1–10');
  if (value.durability !== 'durable' && value.durability !== 'temporary') violations.push('durability must be durable or temporary');
  return violations;
}

export async function proveRegression(repository: string, config: ProofConfig, outputDir: string, environment: NodeJS.ProcessEnv = process.env): Promise<ProofRecord> {
  const violations = validateProofConfig(config);
  if (violations.length > 0) throw new Error(`invalid proof config:\n- ${violations.join('\n- ')}`);
  const repo = resolve(repository);
  const output = resolve(outputDir);
  await mkdir(output, { recursive: true });
  const originalState = readGitState(repo);
  const workingRevision = git(repo, ['rev-parse', '--verify', `${config.working_revision ?? 'HEAD'}^{commit}`]).trim();
  const runs: ProofRecord['runs'] = [];
  const intended = new RegExp(config.intended_failure);
  const record = (classification: ProofClassification, reason: string, cleanup: ProofRecord['cleanup']): ProofRecord => ({
    format: PROOF_FORMAT,
    name: config.name,
    working_revision: workingRevision,
    defect: config.defect,
    test_command: config.test.command,
    fixed_paths: config.test.fixed_paths,
    intended_failure: config.intended_failure,
    durability: config.durability,
    classification,
    reason,
    runs,
    cleanup,
    created_at: new Date().toISOString()
  });

  if (config.untestable_reason !== undefined) {
    return record('untestable', config.untestable_reason, { worktrees_removed: true, original_checkout_unchanged: true });
  }

  const scratch = await mkdtemp(join(tmpdir(), 'r8-proof-'));
  const workingTree = join(scratch, 'working');
  const brokenTree = join(scratch, 'broken');
  const context = (cwd: string) => ({
    cwd,
    environment,
    extraSecrets: secretEnvironmentValues(environment),
    outputDir: output,
    heartbeatMs: 30_000,
    onHeartbeat: () => {}
  });
  const run = async (phase: ProofPhase, id: string, cwd: string, variant?: string) => {
    const result = await runCheck({ id, command: config.test.command, timeout_ms: config.test.timeout_ms }, context(cwd));
    const entry: ProofRecord['runs'][number] = variant === undefined ? { phase, result } : { phase, result, variant };
    runs.push(entry);
    return { result, entry };
  };

  let classification: ProofClassification = 'inconclusive';
  let reason = '';
  let strykerInfo: ProofRecord['stryker'];
  let variants: ProofRecord['variants'];
  const isFixed = (path: string) => config.test.fixed_paths.some(fixed => path === fixed || path.startsWith(`${fixed.replace(/\/$/, '')}/`));
  const patchPaths = (cwd: string, patch: string) => git(cwd, ['apply', '--numstat', resolve(repo, patch)]).split('\n').filter(Boolean).map(line => line.split('\t')[2]);
  const finish = (result: ProofRecord, extra = {}) => Object.assign(result, strykerInfo ? { stryker: strykerInfo } : {}, variants ? { variants } : {}, extra);
  try {
    git(repo, ['worktree', 'add', '--detach', '--quiet', workingTree, workingRevision]);
    git(repo, ['worktree', 'add', '--detach', '--quiet', brokenTree, workingRevision]);
    // Worktrees live outside the repository, so installed dependencies (Playwright,
    // axe-core) would not resolve from them and browser tests would skip. Link the
    // repository's own node_modules in; git ignores the untracked link.
    if (existsSync(join(repo, 'node_modules'))) {
      for (const tree of [workingTree, brokenTree]) {
        if (!existsSync(join(tree, 'node_modules'))) await symlink(join(repo, 'node_modules'), join(tree, 'node_modules'), 'dir');
      }
    }

    // 1. Working baseline, repeated to expose flakiness.
    let baselinePassed: number | null | undefined;
    // A later passing run proves something only if it ran the tests the
    // baseline ran: a skip (a missing browser, say) is not a pass.
    const ranLikeBaseline = async (result: CheckResult, what: string): Promise<string | null> => {
      const log = await readLog(output, result);
      const passed = passedTests(log);
      const skipped = skippedTests(log);
      // The baseline printed test totals; a run that prints none (it exited
      // early, or a wrapper swallowed the output) ran nothing we can see.
      if (passed === null && typeof baselinePassed === 'number') return `${what} printed no test result although the working baseline did (${baselinePassed} passed); it may have exited before running the tests`;
      if (passed === 0) return `${what} passed with no passing test${skipped > 0 ? ` (${skipped} skipped)` : ''}; a skipped test proves nothing`;
      if (skipped > 0) return `${what} passed with ${skipped} skipped test(s); a skipped test proves nothing (is a dependency such as Playwright missing?)`;
      if (passed !== null && typeof baselinePassed === 'number' && passed < baselinePassed) return `${what} ran fewer tests (${passed}) than the working baseline (${baselinePassed})`;
      return null;
    };
    const baselineRuns = config.baseline_runs ?? 2;
    for (let index = 1; index <= baselineRuns; index += 1) {
      const { result } = await run('working', `working-${index}`, workingTree);
      if (result.status !== 'passed') {
        const outcome = index === 1 ? 'fails' : 'is unstable (passed, then did not)';
        return record('inconclusive', `the working baseline ${outcome}: ${result.status}${result.reason ? ` (${result.reason})` : ''}; proof needs a stable passing baseline`, await cleanup());
      }
      const baselineLog = await readLog(output, result);
      if (passedTests(baselineLog) === 0) {
        return record('inconclusive', 'the working baseline ran no passing test (every test was skipped or filtered out), so the proof cannot observe the behavior', await cleanup());
      }
      baselinePassed ??= passedTests(baselineLog);
    }

    // 2. Faithful defect with the test and configuration held fixed.
    if (config.defect.kind === 'patch') {
      const patchPath = resolve(repo, config.defect.patch);
      const fixedTouched = patchPaths(brokenTree, config.defect.patch).filter(isFixed);
      if (fixedTouched.length > 0) return record('inconclusive', `the defect patch changes fixed test inputs (${fixedTouched.join(', ')}); only production behavior may change`, await cleanup());
      git(brokenTree, ['apply', patchPath]);
    } else if (config.defect.kind === 'stryker') {
      const report = await readStrykerReport(resolve(repo, config.defect.report));
      const { file, source, mutant } = findMutant(report, config.defect.mutant);
      const target = posix.normalize(posix.join(config.defect.project_dir ?? '.', file));
      strykerInfo = { mutant: mutant.id, file: target, mutator: mutant.mutatorName, replacement: mutant.replacement, status: mutant.status, agrees: null };
      if (target.startsWith('..') || isAbsolute(target)) return finish(record('inconclusive', `mutant ${mutant.id} points outside the repository (${target})`, await cleanup()));
      if (isFixed(target)) return finish(record('inconclusive', `mutant ${mutant.id} changes a fixed test input (${target}); only production behavior may change`, await cleanup()));
      const current = await readFile(join(brokenTree, target), 'utf8').catch(() => null);
      if (current !== source) return finish(record('inconclusive', `the Stryker report is stale: ${target} at the working revision differs from the source Stryker mutated; rerun Stryker on this revision`, await cleanup()));
      await writeFile(join(brokenTree, target), applyMutant(source, mutant));
    } else {
      const brokenRevision = git(repo, ['rev-parse', '--verify', `${config.defect.revision}^{commit}`]).trim();
      git(brokenTree, ['checkout', '--detach', '--quiet', brokenRevision]);
      // Copy the fixed inputs from the working revision so only production code differs.
      git(brokenTree, ['checkout', workingRevision, '--', ...config.test.fixed_paths]);
    }
    const fixedDiff = git(brokenTree, ['diff', workingRevision, '--stat', '--', ...config.test.fixed_paths]).trim();
    if (fixedDiff !== '') return finish(record('inconclusive', `fixed inputs differ from the working revision: ${fixedDiff}`, await cleanup()));

    const { result: broken, entry: brokenEntry } = await run('broken', 'broken', brokenTree);
    const brokenOutput = await readLog(output, broken);
    // A broken run that passes proves the test missed the defect only if it
    // ran what the baseline ran: no skips, totals printed, no fewer tests.
    const brokenProblem = broken.status === 'passed' ? await ranLikeBaseline(broken, 'the broken version') : null;
    if (brokenProblem !== null) {
      brokenEntry.intended_failure_observed = false;
      return finish(record('inconclusive', brokenProblem, await cleanup()));
    }
    if (broken.status === 'passed') {
      classification = 'missed';
      reason = 'the test passed against the broken version, so it does not protect this behavior';
    } else if (broken.status === 'failed' && intended.test(brokenOutput)) {
      brokenEntry.intended_failure_observed = true;
      classification = 'caught';
      reason = 'the broken version failed at the intended assertion';
    } else {
      brokenEntry.intended_failure_observed = false;
      if (strykerInfo) strykerInfo.agrees = strykerInfo.status === 'Killed' ? false : null;
      return finish(record('inconclusive', broken.status === 'failed'
        ? 'the broken version failed, but not with the intended assertion (setup, import, type or unrelated failure)'
        : `the broken version run did not complete: ${broken.status}${broken.reason ? ` (${broken.reason})` : ''}`, await cleanup()));
    }
    if (strykerInfo) {
      // Stryker's "Killed" means any test failed; caught additionally requires the intended assertion.
      const expected = strykerInfo.status === 'Killed' ? 'caught' : strykerInfo.status === 'Survived' ? 'missed' : null;
      strykerInfo.agrees = expected === null ? null : expected === classification;
    }

    // 3. Restore working behavior in the same tree and rerun the same test.
    if (config.defect.kind === 'patch') git(brokenTree, ['apply', '-R', resolve(repo, config.defect.patch)]);
    else if (config.defect.kind === 'stryker') git(brokenTree, ['checkout', workingRevision, '--', strykerInfo!.file]);
    else git(brokenTree, ['checkout', '--detach', '--quiet', '--force', workingRevision]);
    const residue = git(brokenTree, ['diff', workingRevision, '--stat']).trim();
    if (residue !== '') return finish(record('inconclusive', `restoration left differences from the working revision: ${residue}`, await cleanup()));
    const { result: restored } = await run('restored', 'restored', brokenTree);
    if (restored.status !== 'passed') {
      return finish(record('inconclusive', `the restored version did not pass (${restored.status}); the comparison is not trustworthy`, await cleanup()));
    }
    const restoredProblem = await ranLikeBaseline(restored, 'the restored version');
    if (restoredProblem) return finish(record('inconclusive', restoredProblem, await cleanup()));

    // 4. Valid variants: behavior-preserving changes the test must accept.
    for (const variant of config.valid_variants ?? []) {
      variants ??= [];
      const fixedTouched = patchPaths(brokenTree, variant.patch).filter(isFixed);
      if (fixedTouched.length > 0) return finish(record('inconclusive', `valid variant "${variant.name}" changes fixed test inputs (${fixedTouched.join(', ')})`, await cleanup()));
      git(brokenTree, ['apply', resolve(repo, variant.patch)]);
      const { result } = await run('variant', `variant-${variants.length + 1}`, brokenTree, variant.name);
      git(brokenTree, ['apply', '-R', resolve(repo, variant.patch)]);
      variants.push({ name: variant.name, accepted: result.status === 'passed' });
      if (result.status !== 'passed') {
        return finish(record('inconclusive', `the test rejects valid variant "${variant.name}" (${result.status}); it pins implementation rather than behavior, so a ${classification} result cannot be trusted`, await cleanup()));
      }
      const variantProblem = await ranLikeBaseline(result, `valid variant "${variant.name}"`);
      if (variantProblem) {
        variants[variants.length - 1].accepted = false;
        return finish(record('inconclusive', variantProblem, await cleanup()));
      }
    }
    return finish(record(classification, reason, await cleanup()));
  } catch (error) {
    return finish(record('inconclusive', redact(`proof setup failed: ${(error as Error).message}`), await cleanup()));
  }

  async function cleanup(): Promise<ProofRecord['cleanup']> {
    for (const tree of [workingTree, brokenTree]) {
      spawnSync('git', ['worktree', 'remove', '--force', tree], { cwd: repo });
    }
    spawnSync('git', ['worktree', 'prune'], { cwd: repo });
    await rm(scratch, { recursive: true, force: true });
    const listed = git(repo, ['worktree', 'list', '--porcelain']);
    const after = readGitState(repo);
    return {
      worktrees_removed: !listed.includes(workingTree) && !listed.includes(brokenTree),
      original_checkout_unchanged: after.revision === originalState.revision && after.dirtyPaths.join('\n') === originalState.dirtyPaths.join('\n')
    };
  }
}

export async function writeProofRecord(record: ProofRecord, outputDir: string): Promise<string> {
  const path = join(resolve(outputDir), 'proof.json');
  await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
  return path;
}

// Durable behavior, regression and architecture tests may only be removed with
// a rationale and a caught proof for equivalent coverage. This function only
// answers the question; nothing in r8stack deletes tests.
export function assessTestRemoval(input: { durability: TestDurability; rationale?: string; replacementProof?: ProofRecord | null }): { allowed: boolean; reason: string } {
  if (input.durability === 'temporary') {
    return input.rationale ? { allowed: true, reason: 'temporary change-verification check with a recorded rationale' } : { allowed: false, reason: 'record why the temporary check is no longer needed' };
  }
  if (!input.rationale) return { allowed: false, reason: 'durable tests need a recorded rationale before removal' };
  if (input.replacementProof?.classification !== 'caught') return { allowed: false, reason: 'durable tests need a caught working/broken/restored proof for equivalent replacement coverage' };
  return { allowed: true, reason: 'rationale recorded and replacement coverage proven; removal still needs human review' };
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

// node:test prints totals in both its TAP ("# pass 3") and spec ("ℹ pass 3")
// reporters. Other runners print neither; then the counts are unknown (null).
function summaryCount(output: string, label: 'pass' | 'skipped'): number | null {
  const match = new RegExp(`^(?:#|ℹ) ${label} (\\d+)\\s*$`, 'm').exec(output);
  return match === null ? null : Number(match[1]);
}
function passedTests(output: string): number | null { return summaryCount(output, 'pass'); }
function skippedTests(output: string): number { return summaryCount(output, 'skipped') ?? 0; }

async function readLog(outputDir: string, result: CheckResult): Promise<string> {
  return readFile(join(outputDir, result.artifacts[0].path), 'utf8').catch(() => '');
}
