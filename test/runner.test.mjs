import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { assessEvidence } from '../src/evidence.ts';
import { detectInterruption, nextAction } from '../src/next-action.ts';
import { selectChecks, runVerification, validateConfig } from '../src/runner.ts';

const cli = join(import.meta.dirname, '..', 'bin', 'r8stack.ts');

async function fixtureRepository() {
  const directory = await mkdtemp(join(tmpdir(), 'r8-runner-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  await writeFile(join(directory, 'pass.mjs'), 'console.log("all good")\n');
  await writeFile(join(directory, 'fail.mjs'), 'console.error("assertion failed: expected 2"); process.exit(1)\n');
  await writeFile(join(directory, 'hang.mjs'), 'setInterval(() => {}, 1000)\n');
  await writeFile(join(directory, 'leak.mjs'), 'console.log("token " + process.env.FIXTURE_API_TOKEN + " and ghp_abcdefghijklmnopqrstuvwxyz0123456789")\n');
  await writeFile(join(directory, '.gitignore'), '.r8stack/\n');
  git('add', '-A');
  git('commit', '-qm', 'fixture');
  return { directory, git };
}

const checks = {
  pass: { id: 'pass', command: ['node', 'pass.mjs'] },
  fail: { id: 'fail', command: ['node', 'fail.mjs'] },
  hang: { id: 'hang', command: ['node', 'hang.mjs'], timeout_ms: 300 },
  missing: { id: 'missing', command: ['definitely-not-an-installed-binary-r8'] },
  leak: { id: 'leak', command: ['node', 'leak.mjs'] }
};

function config(...items) {
  return { version: 1, checks: items };
}

test('the config must list exact commands, run without a shell', () => {
  assert.deepEqual(validateConfig(config(checks.pass)), []);
  assert.ok(validateConfig({ version: 1, checks: [{ id: 'x', command: 'pnpm test && curl evil' }] }).some(v => v.includes('argv')));
  assert.throws(() => selectChecks(config(checks.pass), ['rm-rf']), /not in the allowlist/);
});

test('a real pass produces a current, passing receipt with a fingerprinted log', async () => {
  const { directory } = await fixtureRepository();
  const outputDir = join(directory, '.r8stack');
  const { receipt } = await runVerification({ cwd: directory, config: config(checks.pass), outputDir, environment: { PATH: process.env.PATH } });
  assert.equal(receipt.checks[0].status, 'passed');
  assert.equal(receipt.source, 'runner');
  const assessment = await assessEvidence(receipt, { currentRevision: receipt.revision, artifactRoot: outputDir });
  assert.deepEqual([assessment.state, assessment.verdict], ['current', 'passed']);
  assert.match(await readFile(join(outputDir, 'pass.log'), 'utf8'), /all good/);
});

test('a genuine failure, a timeout and a missing executable are each recorded distinctly', async () => {
  const { directory } = await fixtureRepository();
  const { receipt } = await runVerification({ cwd: directory, config: config(checks.fail, checks.hang, checks.missing), outputDir: join(directory, '.r8stack'), environment: { PATH: process.env.PATH } });
  const statuses = Object.fromEntries(receipt.checks.map(check => [check.id, check.status]));
  assert.deepEqual(statuses, { fail: 'failed', hang: 'timed-out', missing: 'error' });
  assert.equal(receipt.checks[0].exit_code, 1);
  assert.match(receipt.checks[1].reason, /timeout of 300 ms/);
  const assessment = await assessEvidence(receipt, { currentRevision: receipt.revision });
  assert.equal(assessment.verdict, 'failed');
});

test('secrets from the environment and known token shapes are redacted from logs', async () => {
  const { directory } = await fixtureRepository();
  const outputDir = join(directory, '.r8stack');
  await runVerification({ cwd: directory, config: config(checks.leak), outputDir, environment: { PATH: process.env.PATH, FIXTURE_API_TOKEN: 'super-secret-value-123' } });
  const log = await readFile(join(outputDir, 'leak.log'), 'utf8');
  assert.ok(!log.includes('super-secret-value-123'));
  assert.ok(!log.includes('ghp_abcdefghijklmnopqrstuvwxyz0123456789'));
  assert.match(log, /\[REDACTED\]/);
});

test('a receipt goes out of date after a new commit, and next asks for a rerun', async () => {
  const { directory, git } = await fixtureRepository();
  const { receipt } = await runVerification({ cwd: directory, config: config(checks.pass), outputDir: join(directory, '.r8stack'), environment: { PATH: process.env.PATH } });
  await writeFile(join(directory, 'pass.mjs'), 'console.log("changed")\n');
  git('commit', '-qam', 'change');
  const current = git('rev-parse', 'HEAD').trim();
  const assessment = await assessEvidence(receipt, { currentRevision: current });
  assert.equal(assessment.state, 'stale');
  assert.equal(nextAction(assessment, receipt).action, 'rerun-for-current-revision');
});

test('uncommitted changes give a receipt that cannot pass', async () => {
  const { directory } = await fixtureRepository();
  await writeFile(join(directory, 'pass.mjs'), 'console.log("uncommitted")\n');
  const { receipt } = await runVerification({ cwd: directory, config: config(checks.pass), outputDir: join(directory, '.r8stack'), environment: { PATH: process.env.PATH } });
  assert.equal(receipt.dirty, true);
  assert.deepEqual(receipt.dirty_paths, ['pass.mjs']);
  assert.equal((await assessEvidence(receipt, { currentRevision: receipt.revision })).verdict, 'incomplete');
});

test('next handles missing proof, failures, timeouts, interruptions and readiness, and never does what needs approval', async () => {
  const revision = 'c'.repeat(40);
  const missing = nextAction(await assessEvidence(null, { currentRevision: revision }), null);
  assert.equal(missing.action, 'run-verification');

  const interrupted = detectInterruption('{"type":"run-start"}\n{"type":"check-start","id":"unit"}\n');
  assert.deepEqual(interrupted, { interrupted: true, unfinished: ['unit'] });
  assert.equal(nextAction(await assessEvidence(null, { currentRevision: revision }), null, interrupted).summary.includes('interrupted'), true);
  assert.deepEqual(detectInterruption('{"type":"run-start"}\n{"type":"run-finish"}\n'), { interrupted: false, unfinished: [] });

  for (const action of [missing]) assert.deepEqual(action.approval_required_for, ['commit', 'push', 'merge', 'deploy', 'publish']);
  assert.equal(nextAction(await assessEvidence(null, { currentRevision: revision }), null, undefined, true).action, 'commit-or-stash-before-verifying');
});

test('the CLI verifies, assesses and reports the next action with meaningful exit codes', async () => {
  const { directory } = await fixtureRepository();
  await writeFile(join(directory, 'r8stack.verify.json'), JSON.stringify(config(checks.pass, checks.fail)));
  // Commit the config so the tree is clean.
  execFileSync('git', ['add', '-A'], { cwd: directory });
  execFileSync('git', ['commit', '-qm', 'config'], { cwd: directory });

  const verify = spawnSync(process.execPath, [cli, 'verify'], { cwd: directory, encoding: 'utf8' });
  assert.equal(verify.status, 1, verify.stderr);
  assert.match(verify.stderr, /\[1\/2\] pass: passed in/);
  assert.match(verify.stderr, /\[2\/2\] fail: failed in/);

  const passOnly = spawnSync(process.execPath, [cli, 'verify', '--check', 'pass'], { cwd: directory, encoding: 'utf8' });
  assert.equal(passOnly.status, 0, passOnly.stderr);
  const next = spawnSync(process.execPath, [cli, 'next', '--json'], { cwd: directory, encoding: 'utf8' });
  assert.equal(next.status, 0, next.stderr);
  assert.equal(JSON.parse(next.stdout).action, 'request-human-review');

  const unknown = spawnSync(process.execPath, [cli, 'verify', '--check', 'deploy'], { cwd: directory, encoding: 'utf8' });
  assert.equal(unknown.status, 3);
  assert.match(unknown.stderr, /not in the allowlist/);
});

// ---- Delivery state, bounded retries, interruption and restart, feature-map flows ----

const passedAssessment = async receipt => assessEvidence(receipt, { currentRevision: receipt.revision });

async function passingReceipt() {
  const { directory } = await fixtureRepository();
  const { receipt } = await runVerification({ cwd: directory, config: config(checks.pass), outputDir: join(directory, '.r8stack'), environment: { PATH: process.env.PATH } });
  return receipt;
}

test('next action covers CI failure, CI timeout, CI pending, review pending, changes requested and approval required', async () => {
  const receipt = await passingReceipt();
  const assessment = await passedAssessment(receipt);
  const revision = receipt.revision;
  const cases = [
    [{ revision, ci: { status: 'failed', url: 'https://ci.example.invalid/1' } }, 'fix-ci-failure', 'proceed'],
    [{ revision, ci: { status: 'timed-out' } }, 'investigate-ci-timeout', 'stop'],
    [{ revision, ci: { status: 'pending' } }, 'wait-for-ci', 'wait'],
    [{ revision, ci: { status: 'passed' }, review: { status: 'pending' } }, 'wait-for-review', 'wait'],
    [{ revision, ci: { status: 'passed' }, review: { status: 'changes-requested' } }, 'address-review', 'proceed'],
    [{ revision, ci: { status: 'passed' }, review: { status: 'approved' }, approval: { required: true, for: 'merge' } }, 'request-owner-approval', 'escalate'],
    [{ revision, ci: { status: 'passed' }, review: { status: 'approved' }, approval: { required: true, for: 'merge', granted: true } }, 'request-human-review', 'escalate'],
    [{ revision: 'd'.repeat(40), ci: { status: 'passed' } }, 'resolve-ambiguous-evidence', 'stop']
  ];
  for (const [delivery, action, control] of cases) {
    const result = nextAction(assessment, receipt, { delivery, currentRevision: revision });
    assert.deepEqual([result.action, result.control], [action, control], JSON.stringify(delivery));
    assert.deepEqual(result.approval_required_for, ['commit', 'push', 'merge', 'deploy', 'publish']);
  }
  // Local evidence comes first: CI state never overrides a failing or stale local receipt.
  const stale = await assessEvidence(receipt, { currentRevision: 'e'.repeat(40) });
  assert.equal(nextAction(stale, receipt, { delivery: { revision: 'e'.repeat(40), ci: { status: 'passed' } }, currentRevision: 'e'.repeat(40) }).action, 'rerun-for-current-revision');
});

test('retries per commit are limited, and the same inputs always get the same run id', async () => {
  const { directory, git } = await fixtureRepository();
  const outputDir = join(directory, '.r8stack');
  const run = () => runVerification({ cwd: directory, config: config(checks.fail), outputDir, environment: { PATH: process.env.PATH } });
  const decide = async () => {
    const receipt = JSON.parse(await readFile(join(outputDir, 'receipt.json'), 'utf8'));
    const revision = git('rev-parse', 'HEAD').trim();
    const events = await readFile(join(outputDir, 'events.jsonl'), 'utf8');
    return nextAction(await assessEvidence(receipt, { currentRevision: revision }), receipt, { interruption: detectInterruption(events, revision), currentRevision: revision });
  };
  await run();
  const first = await decide();
  assert.deepEqual([first.action, first.control], ['fix-failing-checks', 'proceed']);
  assert.equal((await decide()).key, first.key, 'asking twice does not change the answer');
  await run();
  const second = await decide();
  assert.deepEqual([second.action, second.control], ['escalate-repeated-failure', 'escalate']);
  assert.match(second.details[0], /fail: 2 failed/);
  // A new commit resets the budget: the rerun is at a different revision.
  await writeFile(join(directory, 'fail.mjs'), 'console.error("still failing"); process.exit(1)\n');
  git('commit', '-qam', 'attempt a fix');
  await run();
  assert.equal((await decide()).action, 'fix-failing-checks');
});

function waitForOutput(child, pattern) {
  return new Promise((resolvePromise, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${pattern}: ${buffer}`)), 15_000);
    child.stderr.on('data', chunk => {
      buffer += chunk;
      if (pattern.test(buffer)) { clearTimeout(timer); resolvePromise(buffer); }
    });
  });
}

function exitOf(child) {
  return new Promise(resolvePromise => child.on('close', (code, signal) => resolvePromise({ code, signal })));
}

async function cliRepository(extraChecks = [], slowScript = 'setTimeout(() => {}, 2500)\n') {
  const fixture = await fixtureRepository();
  await writeFile(join(fixture.directory, 'slow.mjs'), slowScript);
  await writeFile(join(fixture.directory, 'r8stack.verify.json'), JSON.stringify(config(checks.pass, { id: 'slow', command: ['node', 'slow.mjs'], timeout_ms: 20_000 }, ...extraChecks)));
  fixture.git('add', '-A');
  fixture.git('commit', '-qm', 'config');
  return fixture;
}

const runCli = (directory, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd: directory, encoding: 'utf8' });

test('a second verification while one is running is refused, and next says to wait', async () => {
  // Hold the real check until both CLI calls finish, even on a busy machine.
  const { directory } = await cliRepository([], `
    import { existsSync } from 'node:fs';
    import { setTimeout } from 'node:timers/promises';
    while (!existsSync('.r8stack/release')) await setTimeout(25);
  `);
  const first = spawn(process.execPath, [cli, 'verify'], { cwd: directory });
  const firstExit = exitOf(first);
  try {
    await waitForOutput(first, /slow: running/);
    const second = runCli(directory, 'verify');
    assert.equal(second.status, 2);
    assert.match(second.stderr, /holds the lock/);
    const next = runCli(directory, 'next', '--json');
    assert.equal(JSON.parse(next.stdout).action, 'wait-for-running-verification');
    assert.equal(JSON.parse(next.stdout).control, 'wait');
  } finally {
    await writeFile(join(directory, '.r8stack/release'), '');
  }
  assert.equal((await firstExit).code, 0);
  const events = (await readFile(join(directory, '.r8stack/evidence/events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.filter(event => event.type === 'run-start').length, 1, 'the refused run started nothing');
  assert.equal(JSON.parse(runCli(directory, 'next', '--json').stdout).action, 'request-human-review');
});

test('an interrupted run (SIGTERM) is logged, leaves no receipt or lock, and restart asks for a fresh run', async () => {
  const { directory } = await cliRepository();
  const child = spawn(process.execPath, [cli, 'verify'], { cwd: directory });
  const exit = exitOf(child);
  await waitForOutput(child, /slow: running/);
  child.kill('SIGTERM');
  assert.equal((await exit).code, 143);
  const evidence = join(directory, '.r8stack/evidence');
  await assert.rejects(readFile(join(evidence, 'receipt.json')));
  await assert.rejects(readFile(join(evidence, 'verify.lock')));
  assert.match(await readFile(join(evidence, 'events.jsonl'), 'utf8'), /"type":"run-interrupted","signal":"SIGTERM"/);
  const next = JSON.parse(runCli(directory, 'next', '--json').stdout);
  assert.deepEqual([next.action, next.outcome, next.control], ['run-verification', 'recoverable', 'proceed']);
  assert.deepEqual(next.details, ['unfinished check: slow']);
  assert.equal(runCli(directory, 'verify').status, 0, 'the restart completes normally');
});

test('a killed run (SIGKILL) leaves a stale lock that the next run reclaims and reports', async () => {
  const { directory } = await cliRepository();
  const child = spawn(process.execPath, [cli, 'verify'], { cwd: directory });
  const exit = exitOf(child);
  await waitForOutput(child, /slow: running/);
  child.kill('SIGKILL');
  await exit;
  const evidence = join(directory, '.r8stack/evidence');
  assert.ok(JSON.parse(await readFile(join(evidence, 'verify.lock'), 'utf8')).pid > 0, 'a hard kill cannot clean up');
  const next = JSON.parse(runCli(directory, 'next', '--json').stdout);
  assert.equal(next.action, 'run-verification', 'a dead holder does not count as a running verification');
  const restart = runCli(directory, 'verify');
  assert.equal(restart.status, 0, restart.stderr);
  assert.match(restart.stderr, /ended without finishing; its partial results are discarded/);
  await assert.rejects(readFile(join(evidence, 'verify.lock')));
});

test('an interruption on an older commit is reported as replaced, and a copied receipt is flagged as ambiguous', async () => {
  const { directory, git } = await cliRepository();
  const child = spawn(process.execPath, [cli, 'verify'], { cwd: directory });
  const exit = exitOf(child);
  await waitForOutput(child, /slow: running/);
  child.kill('SIGTERM');
  await exit;
  await writeFile(join(directory, 'pass.mjs'), 'console.log("moved on")\n');
  git('commit', '-qam', 'move on');
  const next = JSON.parse(runCli(directory, 'next', '--json').stdout);
  assert.equal(next.action, 'run-verification');
  assert.match(next.summary, /HEAD has since moved/);

  // Evidence from somewhere else, relabelled with the current revision, does not match the log.
  assert.equal(runCli(directory, 'verify').status, 0);
  const receiptPath = join(directory, '.r8stack/evidence/receipt.json');
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  await writeFile(join(directory, 'pass.mjs'), 'console.log("again")\n');
  git('commit', '-qam', 'again');
  receipt.revision = git('rev-parse', 'HEAD').trim();
  await writeFile(receiptPath, JSON.stringify(receipt));
  const ambiguous = JSON.parse(runCli(directory, 'next', '--json').stdout);
  assert.deepEqual([ambiguous.action, ambiguous.control], ['resolve-ambiguous-evidence', 'stop']);
});

test('next prints one concise action by default and the details on demand, without writing anything', async () => {
  const { directory } = await cliRepository();
  runCli(directory, 'verify');
  const statePath = join(await mkdtemp(join(tmpdir(), 'r8-state-')), 'state.json');
  await writeFile(statePath, JSON.stringify({ revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: directory, encoding: 'utf8' }).trim(), ci: { status: 'pending', url: 'https://ci.example.invalid/7' } }));
  const before = await readFile(join(directory, '.r8stack/evidence/events.jsonl'), 'utf8');
  const concise = runCli(directory, 'next', '--state', statePath);
  assert.equal(concise.status, 2);
  const lines = concise.stdout.trim().split('\n');
  assert.match(lines[0], /^next: wait-for-ci \[wait\] /);
  assert.equal(lines.length, 3);
  assert.match(concise.stdout, /--details/);
  assert.match(concise.stdout, /Always needs owner approval: commit, push, merge, deploy, publish/);
  const detailed = runCli(directory, 'next', '--state', statePath, '--details');
  assert.match(detailed.stdout, /see https:\/\/ci\.example\.invalid\/7/);
  assert.match(detailed.stdout, /key: [0-9a-f]{16}/);
  assert.equal(await readFile(join(directory, '.r8stack/evidence/events.jsonl'), 'utf8'), before, 'next is read-only');
  const invalid = runCli(directory, 'next', '--state', 'r8stack.verify.json');
  assert.equal(invalid.status, 3);
  assert.match(invalid.stderr, /invalid delivery state/);
});

test('feature-map flows link to allowed checks: verify --flow runs them and flows reports each one', async () => {
  const { directory, git } = await fixtureRepository();
  const featureMap = {
    feature: 'Fixture', revision: 'a'.repeat(40), risk: 'medium',
    flows: [
      { id: 'sign-in', outcome: 'A user signs in.', criticality: 'high', verification: [{ kind: 'test', command: 'node pass.mjs', status: 'passed' }] },
      { id: 'export', outcome: 'A user exports data.', criticality: 'medium', verification: [{ kind: 'test', command: 'node fail.mjs', status: 'failed' }] },
      { id: 'visual', outcome: 'The page looks right.', criticality: 'low', verification: [{ kind: 'manual', path: 'notes.md', status: 'recorded' }] }
    ]
  };
  await writeFile(join(directory, 'feature-map.json'), JSON.stringify(featureMap));
  await writeFile(join(directory, 'r8stack.verify.json'), JSON.stringify(config({ ...checks.pass, flows: ['sign-in'] }, { ...checks.fail, flows: ['export'] })));
  git('add', '-A');
  git('commit', '-qm', 'flows');

  assert.ok(validateConfig(config({ ...checks.pass, flows: [] })).some(v => v.includes('flows')));
  assert.throws(() => selectChecks(config({ ...checks.pass, flows: ['sign-in'] }), [], ['checkout']), /no allowlisted check verifies flow: checkout/);
  assert.deepEqual(selectChecks(config({ ...checks.pass, flows: ['sign-in'] }, checks.fail), [], ['sign-in']).map(check => check.id), ['pass']);

  const signIn = runCli(directory, 'verify', '--flow', 'sign-in');
  assert.equal(signIn.status, 0, signIn.stderr);
  assert.match(signIn.stderr, /1 check\(s\)/);
  let report = JSON.parse(runCli(directory, 'flows', '--feature-map', 'feature-map.json', '--json').stdout);
  assert.deepEqual(report.flows.map(flow => [flow.id, flow.status]), [['sign-in', 'verified'], ['export', 'unverified'], ['visual', 'no-runner-check']]);

  runCli(directory, 'verify');
  const flows = runCli(directory, 'flows', '--feature-map', 'feature-map.json');
  assert.equal(flows.status, 1);
  assert.match(flows.stdout, /failed\s+export \(medium\): fail=failed/);

  await writeFile(join(directory, 'r8stack.verify.json'), JSON.stringify(config({ ...checks.pass, flows: ['sign-in', 'typo-flow'] })));
  report = JSON.parse(runCli(directory, 'flows', '--feature-map', 'feature-map.json', '--json').stdout);
  assert.deepEqual(report.violations, ['check pass names flow typo-flow, which is not in the feature map']);
  assert.equal(report.verdict, 'incomplete');
});
