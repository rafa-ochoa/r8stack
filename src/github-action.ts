// Entry point for the opt-in GitHub Action (action.yml). It runs the
// allowlisted checks for the checked-out revision, writes the receipt summary
// to the job summary, and is advisory by default: a failed check is reported,
// not turned into a merge decision.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { appendFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSummary } from './receipt-summary.ts';
import { loadConfig, runVerification } from './runner.ts';
import { buildReviewReport, readAuthors, readChangedFiles, readRevision, renderReviewMarkdown, validateReviewConfig } from './review-triggers.ts';
import type { ReviewConfig, ReviewReport } from './review-triggers.ts';

export interface ActionInputs {
  workspace: string;
  configPath: string;
  configSource: 'base' | 'head';
  baseRef?: string;
  failOn: 'never' | 'failed' | 'incomplete';
  outputDir: string;
  stepSummaryPath?: string;
  artifactBaseUrl?: string;
  reviewConfigPath?: string;
  prAuthor?: string;
}

export function readInputs(environment: NodeJS.ProcessEnv): ActionInputs {
  const configSource = environment.INPUT_CONFIG_SOURCE ?? 'base';
  const failOn = environment.INPUT_FAIL_ON ?? 'never';
  if (configSource !== 'base' && configSource !== 'head') throw new Error('config-source must be base or head');
  if (failOn !== 'never' && failOn !== 'failed' && failOn !== 'incomplete') throw new Error('fail-on must be never, failed or incomplete');
  return {
    workspace: environment.GITHUB_WORKSPACE ?? process.cwd(),
    configPath: environment.INPUT_CONFIG ?? 'r8stack.verify.json',
    configSource,
    baseRef: environment.GITHUB_BASE_REF || undefined,
    failOn,
    outputDir: environment.INPUT_OUTPUT_DIR ?? join(environment.RUNNER_TEMP ?? tmpdir(), 'r8stack-evidence'),
    stepSummaryPath: environment.GITHUB_STEP_SUMMARY || undefined,
    reviewConfigPath: environment.INPUT_REVIEW_CONFIG ?? 'r8stack.review.json',
    prAuthor: readPullRequestAuthor(environment.GITHUB_EVENT_PATH),
    artifactBaseUrl: environment.GITHUB_SERVER_URL && environment.GITHUB_REPOSITORY && environment.GITHUB_RUN_ID
      ? `${environment.GITHUB_SERVER_URL}/${environment.GITHUB_REPOSITORY}/actions/runs/${environment.GITHUB_RUN_ID}`
      : undefined
  };
}

// On pull requests the allowlist is read from the base branch by default, so a
// pull request cannot add commands to the list it is verified with.
export async function resolveConfigPath(inputs: ActionInputs): Promise<{ path: string; source: string }> {
  const headPath = resolve(inputs.workspace, inputs.configPath);
  if (inputs.configSource === 'head' || inputs.baseRef === undefined) return { path: headPath, source: 'checked-out revision' };
  const fetch = spawnSync('git', ['fetch', '--no-tags', 'origin', inputs.baseRef], { cwd: inputs.workspace, encoding: 'utf8' });
  const ref = fetch.status === 0 ? 'FETCH_HEAD' : `origin/${inputs.baseRef}`;
  const show = spawnSync('git', ['show', `${ref}:${inputs.configPath}`], { cwd: inputs.workspace, encoding: 'utf8' });
  if (show.status !== 0) throw new Error(`no ${inputs.configPath} on base branch ${inputs.baseRef}; add it there first (the allowlist is trusted only from the base branch)`);
  const directory = await mkdtemp(join(tmpdir(), 'r8-config-'));
  const path = join(directory, 'r8stack.verify.json');
  await writeFile(path, show.stdout);
  return { path, source: `base branch ${inputs.baseRef}` };
}

function readPullRequestAuthor(eventPath: string | undefined): string | undefined {
  if (!eventPath) return undefined;
  try { return JSON.parse(readFileSync(eventPath, 'utf8'))?.pull_request?.user?.login ?? undefined; } catch { return undefined; }
}

// Human review triggers run only on pull requests, and only when the base branch
// has a review config: like the allowlist, the triggers are trusted from the base
// branch, so a pull request cannot switch off the review it would trigger.
// Risk acceptances are not read in CI: in a pull request the owner's approving
// review is the acceptance, and r8stack only lists who has to give it.
export function runReviewTriggers(inputs: ActionInputs): { report?: ReviewReport; markdown: string } {
  if (inputs.baseRef === undefined) return { markdown: '' };
  const fetched = spawnSync('git', ['fetch', '--no-tags', 'origin', inputs.baseRef], { cwd: inputs.workspace, encoding: 'utf8' });
  const baseRef = fetched.status === 0 ? 'FETCH_HEAD' : `origin/${inputs.baseRef}`;
  const show = spawnSync('git', ['show', `${baseRef}:${inputs.reviewConfigPath ?? 'r8stack.review.json'}`], { cwd: inputs.workspace, encoding: 'utf8' });
  if (show.status !== 0) return { markdown: '' };
  let config: ReviewConfig;
  try { config = JSON.parse(show.stdout) as ReviewConfig; } catch { config = {} as ReviewConfig; }
  const violations = validateReviewConfig(config);
  if (violations.length > 0) return { markdown: `### Human review triggers\n\nThe base branch review config is invalid, so treat every change as needing human review:\n- ${violations.join('\n- ')}\n` };
  const base = readRevision(inputs.workspace, baseRef);
  const head = readRevision(inputs.workspace, 'HEAD');
  const report = buildReviewReport({
    files: readChangedFiles(inputs.workspace, base, head), config, base, head,
    authors: [...readAuthors(inputs.workspace, base, head), ...(inputs.prAuthor ? [inputs.prAuthor] : [])]
  });
  return { report, markdown: renderReviewMarkdown(report) };
}

export async function runAction(inputs: ActionInputs, environment: NodeJS.ProcessEnv = process.env): Promise<{ exitCode: number; verdict: string; markdown: string; review?: ReviewReport }> {
  const config = await resolveConfigPath(inputs);
  const loaded = await loadConfig(config.path);
  const { receipt } = await runVerification({ cwd: inputs.workspace, config: loaded, outputDir: inputs.outputDir, environment, ci: true });
  const summary = await buildSummary({ headSha: receipt.revision, receipt, artifactBaseUrl: undefined });
  const review = runReviewTriggers(inputs);
  const markdown = `${summary.markdown}\n${review.markdown ? `${review.markdown}\n` : ''}Allowlist from ${config.source}. Logs and the receipt are in the \`r8stack-evidence\` artifact${inputs.artifactBaseUrl ? ` of [this run](${inputs.artifactBaseUrl})` : ''}.\n`;
  if (inputs.stepSummaryPath !== undefined) await appendFile(inputs.stepSummaryPath, markdown);
  const failing = summary.verdict === 'failed';
  const incomplete = summary.verdict !== 'verified' && !failing;
  const exitCode = (inputs.failOn === 'failed' && failing) || (inputs.failOn === 'incomplete' && (failing || incomplete)) ? 1 : 0;
  return { exitCode, verdict: summary.verdict, markdown, review: review.report };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runAction(readInputs(process.env)).then(result => {
    console.log(result.markdown);
    console.log(`verdict: ${result.verdict}${result.exitCode === 0 && result.verdict !== 'verified' ? ' (advisory: not failing the job)' : ''}`);
    process.exitCode = result.exitCode;
  }, error => {
    console.error(`r8stack action: ${error.message}`);
    process.exitCode = 1;
  });
}
