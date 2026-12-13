import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { detectPackageManager, proposeConfig } from '../src/init-config.ts';
import { validateConfig } from '../src/runner.ts';

const cli = join(import.meta.dirname, '..', 'bin', 'r8stack.ts');
const none = () => false;

test('init proposes checks from known scripts, in a fixed order, with the project package manager', () => {
  const proposal = proposeConfig({ scripts: { build: 'vite build', test: 'vitest run', lint: 'eslint .', typecheck: 'tsc --noEmit', dev: 'vite' } }, name => name === 'pnpm-lock.yaml');
  assert.equal(proposal.packageManager, 'pnpm');
  assert.deepEqual(proposal.config.checks.map(check => check.id), ['typecheck', 'lint', 'tests', 'build']);
  assert.deepEqual(proposal.config.checks[2].command, ['pnpm', 'run', 'test']);
  assert.deepEqual(validateConfig(proposal.config), [], 'the proposal must be a valid config');
});

test('init skips the default placeholder test script and says why', () => {
  const proposal = proposeConfig({ scripts: { test: 'echo "Error: no test specified" && exit 1', lint: 'eslint .' } }, none);
  assert.deepEqual(proposal.config.checks.map(check => check.id), ['lint']);
  assert.ok(proposal.notes.some(note => note.includes('placeholder')));
});

test('init returns no config when there is nothing to run, instead of an empty allowlist', () => {
  assert.equal(proposeConfig({ scripts: { dev: 'vite' } }, none).config, null);
  assert.equal(proposeConfig(null, none).config, null);
});

test('package manager comes from packageManager first, then the lockfile, then pnpm', () => {
  assert.equal(detectPackageManager({ packageManager: 'yarn@4.1.0' }, name => name === 'package-lock.json'), 'yarn');
  assert.equal(detectPackageManager({}, name => name === 'package-lock.json'), 'npm');
  assert.equal(detectPackageManager({}, name => name === 'bun.lock'), 'bun');
  assert.equal(detectPackageManager({}, none), 'pnpm');
});

test('the CLI writes the config once, refuses to overwrite it, and --dry-run prints the same config', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'r8-init-'));
  spawnSync('git', ['init', '-q'], { cwd: directory });
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'x', private: true, packageManager: 'pnpm@10.28.0', scripts: { test: 'node ok.mjs' } }));
  await writeFile(join(directory, 'ok.mjs'), 'process.exit(0)\n');

  const first = spawnSync(process.execPath, [cli, 'init'], { cwd: directory, encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  const written = JSON.parse(await readFile(join(directory, 'r8stack.verify.json'), 'utf8'));
  assert.deepEqual(written.checks.map(check => check.command), [['pnpm', 'run', 'test']]);

  const second = spawnSync(process.execPath, [cli, 'init'], { cwd: directory, encoding: 'utf8' });
  assert.equal(second.status, 3);
  assert.match(second.stderr, /already exists; nothing written/);

  const dry = spawnSync(process.execPath, [cli, 'init', '--dry-run'], { cwd: directory, encoding: 'utf8' });
  assert.equal(dry.status, 0);
  assert.deepEqual(JSON.parse(dry.stdout), written);
});

test('the documented first run works: init ignores .r8stack/, and after one commit verify and summary pass on a clean tree', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'r8-first-run-'));
  const git = (...args) => spawnSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'dev@example.invalid');
  git('config', 'user.name', 'Dev');
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'first-run', scripts: { test: 'node -e 0' } }));
  git('add', '-A');
  git('commit', '-qm', 'app');
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: directory, encoding: 'utf8' });
  const init = run('init');
  assert.equal(init.status, 0, init.stderr);
  assert.match(await readFile(join(directory, '.gitignore'), 'utf8'), /^\.r8stack\/$/m);
  assert.match(init.stderr, /commit/i, 'init says to commit before verifying');
  git('add', 'r8stack.verify.json', '.gitignore');
  git('commit', '-qm', 'add r8stack checks');
  for (const attempt of ['first', 'second']) {
    const verify = run('verify');
    assert.equal(verify.status, 0, `${attempt}: ${verify.stdout}${verify.stderr}`);
    assert.doesNotMatch(verify.stdout + verify.stderr, /dirty|incomplete/, attempt);
  }
  const summary = run('summary');
  assert.equal(summary.status, 0, summary.stderr);
  assert.doesNotMatch(summary.stdout, /incomplete/);
  assert.equal(run('init', '--force').status, 0);
  assert.equal((await readFile(join(directory, '.gitignore'), 'utf8')).match(/\.r8stack\//g).length, 1, 'init adds the ignore line once');
});

test('verify without a config points to init', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'r8-init-missing-'));
  const result = spawnSync(process.execPath, [cli, 'verify'], { cwd: directory, encoding: 'utf8' });
  assert.equal(result.status, 3);
  assert.match(result.stderr, /r8stack init/);
});
