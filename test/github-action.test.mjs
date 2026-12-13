import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readInputs, runAction } from '../src/github-action.ts';

const repositoryPath = join(import.meta.dirname, '..');

async function pullRequestFixture() {
  const root = await mkdtemp(join(tmpdir(), 'r8-action-'));
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, work], { stdio: 'pipe' }); // quiet: "cloned an empty repository" is expected here
  git(work, 'config', 'user.email', 'fixture@example.invalid');
  git(work, 'config', 'user.name', 'Fixture');
  git(work, 'checkout', '-q', '-b', 'main');
  await writeFile(join(work, 'ok.mjs'), 'console.log("ok")\n');
  await writeFile(join(work, 'fail.mjs'), 'process.exit(1)\n');
  await writeFile(join(work, 'r8stack.verify.json'), JSON.stringify({ version: 1, checks: [{ id: 'ok', command: ['node', 'ok.mjs'] }] }));
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'base');
  execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: work, stdio: 'pipe' });
  // The pull request tries to add its own command to the allowlist.
  git(work, 'checkout', '-q', '-b', 'pr');
  await writeFile(join(work, 'r8stack.verify.json'), JSON.stringify({ version: 1, checks: [{ id: 'ok', command: ['node', 'ok.mjs'] }, { id: 'added-by-pr', command: ['node', 'fail.mjs'] }] }));
  git(work, 'commit', '-qam', 'pr');
  return { work, root };
}

function inputs(work, root, overrides = {}) {
  return {
    workspace: work,
    configPath: 'r8stack.verify.json',
    configSource: 'base',
    baseRef: 'main',
    failOn: 'never',
    outputDir: join(root, 'evidence'),
    stepSummaryPath: join(root, 'summary.md'),
    ...overrides
  };
}

const env = { PATH: process.env.PATH };

test('on a pull request the allowlist comes from the base branch, so the PR cannot add commands', async () => {
  const { work, root } = await pullRequestFixture();
  const result = await runAction(inputs(work, root), env);
  assert.equal(result.verdict, 'verified');
  assert.doesNotMatch(result.markdown, /added-by-pr/);
  assert.match(result.markdown, /Allowlist from base branch main/);
  assert.match(await readFile(join(root, 'summary.md'), 'utf8'), /all checks passed/);
});

test('failures are advisory by default and fail the job only when fail-on asks for it', async () => {
  const { work, root } = await pullRequestFixture();
  const advisory = await runAction(inputs(work, root, { configSource: 'head' }), env);
  assert.deepEqual([advisory.verdict, advisory.exitCode], ['failed', 0]);
  const blocking = await runAction(inputs(work, root, { configSource: 'head', failOn: 'failed', outputDir: join(root, 'evidence-2') }), env);
  assert.deepEqual([blocking.verdict, blocking.exitCode], ['failed', 1]);
});

test('a base branch without an allowlist stops with an explanation', async () => {
  const { work, root } = await pullRequestFixture();
  await assert.rejects(runAction(inputs(work, root, { configPath: 'missing.json' }), env), /trusted only from the base branch/);
});

test('inputs are validated', () => {
  assert.throws(() => readInputs({ INPUT_FAIL_ON: 'always' }), /fail-on/);
  assert.equal(readInputs({}).configSource, 'base');
});

test('the example workflow is opt-in, least-privilege and pinned', async () => {
  const workflow = await readFile(join(repositoryPath, 'examples/github-actions/r8stack-verify.yml'), 'utf8');
  const code = workflow.split('\n').filter(line => !line.trim().startsWith('#')).join('\n');
  assert.match(code, /^on:\n {2}pull_request:\n/m);
  assert.doesNotMatch(code, /pull_request_target|workflow_run|secrets\.|: write/);
  assert.match(code, /^permissions:\n {2}contents: read\n\n/m);
  assert.match(code, /persist-credentials: false/);
  assert.match(code, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  for (const [, ref] of code.matchAll(/uses: [^@\s]+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/, `unpinned action reference ${ref}`);
});

test('the composite action pins its dependencies and uses no secrets', async () => {
  const action = await readFile(join(repositoryPath, 'action.yml'), 'utf8');
  assert.doesNotMatch(action, /secrets\.|GITHUB_TOKEN/);
  for (const [, ref] of action.matchAll(/uses: [^@\s]+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
  assert.match(action, /default: never/);
  assert.match(action, /default: base/);
});

// Closest local equivalent to a GitHub run: execute the composite action's own
// bash steps from action.yml, with the runner's environment and the input
// defaults substituted the way the runner expands ${{ }} expressions.
test('the composite action steps from action.yml run end to end in a pull-request checkout', async () => {
  const { work, root } = await pullRequestFixture();
  const yaml = await readFile(join(repositoryPath, 'action.yml'), 'utf8');
  const defaults = Object.fromEntries([...yaml.matchAll(/^  ([a-z-]+):\n(?:    .*\n)*?    default: (.+)$/gm)].map(([, name, value]) => [name, value.trim()]));
  const runnerTemp = join(root, 'runner-temp');
  const expand = text => text
    .replace(/\$\{\{ inputs\.([a-z-]+) \}\}/g, (_, name) => defaults[name])
    .replace(/\$\{\{ runner\.temp \}\}/g, runnerTemp);
  const steps = yaml.split(/\n    - name: /).slice(1).filter(step => /\n      shell: bash/.test(step));
  assert.equal(steps.length, 2, 'expected the Node check and the Verify step');
  const summaryPath = join(root, 'step-summary.md');
  for (const step of steps) {
    const stepEnv = Object.fromEntries([...step.matchAll(/^        ([A-Z_]+): (.+)$/gm)].map(([, key, value]) => [key, expand(value)]));
    const run = expand(step.match(/\n      run: (.+)/)[1]);
    execFileSync('bash', ['-c', run], {
      cwd: work,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GITHUB_ACTION_PATH: repositoryPath, GITHUB_WORKSPACE: work, GITHUB_BASE_REF: 'main', GITHUB_STEP_SUMMARY: summaryPath, RUNNER_TEMP: runnerTemp, ...stepEnv }
    });
  }
  const summary = await readFile(summaryPath, 'utf8');
  assert.match(summary, /Allowlist from base branch main/);
  assert.doesNotMatch(summary, /added-by-pr/);
  const receipt = JSON.parse(await readFile(join(runnerTemp, 'r8stack-evidence', 'receipt.json'), 'utf8'));
  assert.equal(receipt.revision, execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim());
});
