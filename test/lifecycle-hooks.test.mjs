import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { editedFiles, hookSettings, missingHooks, runHook, validateHooksConfig } from '../src/lifecycle-hooks.ts';

const cli = join(import.meta.dirname, '..', 'bin', 'r8stack.ts');
const lint = `import { readFileSync } from 'node:fs';\nconst bad = process.argv.slice(2).filter(f => readFileSync(f, 'utf8').includes('TODO'));\nif (bad.length) { console.error('TODO left in ' + bad.join(', ')); process.exit(1); }\n`;

async function project(testScript = 'process.exit(0)\n') {
  const directory = await mkdtemp(join(tmpdir(), 'r8-hooks-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'dev@example.invalid');
  git('config', 'user.name', 'Dev');
  await writeFile(join(directory, 'lint.mjs'), lint);
  await writeFile(join(directory, 'unit.mjs'), testScript);
  await writeFile(join(directory, 'app.ts'), 'export const a = 1\n');
  await writeFile(join(directory, '.gitignore'), '.r8stack/\n');
  const config = {
    version: 1,
    checks: [{ id: 'lint', command: ['node', 'lint.mjs'], timeout_ms: 20000 }, { id: 'unit', command: ['node', 'unit.mjs'], timeout_ms: 20000 }],
    hooks: { after_edit: { check: 'lint', files: ['**/*.ts'] }, task_complete: ['unit'] }
  };
  await writeFile(join(directory, 'r8stack.verify.json'), JSON.stringify(config));
  git('add', '-A');
  git('commit', '-qm', 'init');
  return { directory, config };
}

test('the files an edit touched are read from either agent\'s hook input', () => {
  assert.deepEqual(editedFiles({ cwd: '/repo', tool_input: { file_path: '/repo/src/a.ts' } }), ['src/a.ts']);
  assert.deepEqual(editedFiles({ tool_input: { edits: [{ file_path: 'b.ts' }], file_path: 'b.ts' } }), ['b.ts']);
  const patch = '*** Begin Patch\n*** Update File: src/c.ts\n@@\n-x\n+y\n*** Add File: src/d.ts\n+z\n*** End Patch';
  assert.deepEqual(editedFiles({ tool_name: 'apply_patch', tool_input: { command: patch } }), ['src/c.ts', 'src/d.ts']);
});

test('after an edit only the edited files are linted, and a failure is put in front of the agent (exit 2)', async () => {
  const { directory, config } = await project();
  await writeFile(join(directory, 'app.ts'), '// TODO remove\n');
  const failed = await runHook('after-edit', 'claude-code', { cwd: directory, tool_name: 'Edit', tool_input: { file_path: join(directory, 'app.ts') } }, config, directory);
  assert.equal(failed.exit, 2);
  assert.match(failed.stderr, /lint failed on app.ts/);
  assert.match(failed.stderr, /TODO left in app.ts/);
  await writeFile(join(directory, 'app.ts'), 'export const a = 2\n');
  assert.equal((await runHook('after-edit', 'codex', { tool_name: 'apply_patch', tool_input: { command: '*** Update File: app.ts\n' } }, config, directory)).exit, 0);
  const skipped = await runHook('after-edit', 'claude-code', { tool_input: { file_path: 'README.md' } }, config, directory);
  assert.deepEqual([skipped.exit, skipped.ran], [0, []]);
});

test('a hanging linter is stopped by the hook budget and reported, not waited on', async () => {
  const { directory, config } = await project();
  await writeFile(join(directory, 'lint.mjs'), 'setInterval(() => {}, 1000)\n');
  const slow = { ...config, checks: [{ ...config.checks[0], timeout_ms: 500 }, config.checks[1]] };
  const outcome = await runHook('after-edit', 'claude-code', { tool_input: { file_path: 'app.ts' } }, slow, directory);
  assert.equal(outcome.exit, 2);
  assert.match(outcome.stderr, /timed-out/);
});

test('when the agent says it is done, failing tests keep it working once, then it may stop but is told it is not verified', async () => {
  const { directory, config } = await project('console.error("expected 2"); process.exit(1)\n');
  const first = await runHook('task-complete', 'codex', { stop_hook_active: false }, config, directory);
  assert.equal(first.exit, 2);
  assert.match(first.stderr, /unit failed/);
  const second = await runHook('task-complete', 'codex', { stop_hook_active: true }, config, directory);
  assert.equal(second.exit, 0);
  assert.match(JSON.parse(second.stdout).systemMessage, /still failing after one retry.*Not verified/);
});

test('tests that already passed on the same files are not run again', async () => {
  const { directory, config } = await project();
  assert.deepEqual((await runHook('task-complete', 'claude-code', {}, config, directory)).ran, ['unit']);
  assert.deepEqual((await runHook('task-complete', 'claude-code', {}, config, directory)).ran, []);
  await writeFile(join(directory, 'app.ts'), 'export const a = 3\n');
  assert.deepEqual((await runHook('task-complete', 'claude-code', {}, config, directory)).ran, ['unit']);
});

test('session end runs nothing: it cannot block and has seconds, so the full suite stays with verify', async () => {
  const { directory, config } = await project();
  const outcome = await runHook('session-end', 'claude-code', { reason: 'other' }, config, directory);
  assert.deepEqual([outcome.exit, outcome.ran], [0, []]);
  const settings = hookSettings('claude-code');
  assert.equal(settings.hooks.SessionEnd, undefined);
});

test('missing hooks are named, and without them the handoff check still finds no evidence', async () => {
  const { directory } = await project();
  assert.deepEqual(missingHooks('claude-code', hookSettings('claude-code')), []);
  assert.deepEqual(missingHooks('codex', { hooks: { Stop: hookSettings('codex').hooks.Stop } }), ['after-edit']);
  assert.deepEqual(missingHooks('codex', null), ['after-edit', 'task-complete']);
  // Bypass: no hook ran and nobody ran verify. The handoff check is not fooled.
  const assess = spawnSync(process.execPath, [cli, 'assess'], { cwd: directory, encoding: 'utf8' });
  assert.notEqual(assess.status, 0);
  assert.match(assess.stdout, /state: missing/);
});

test('the hook config must point at real checks, and the CLI hook reads its input on stdin', async () => {
  const { directory, config } = await project();
  assert.deepEqual(validateHooksConfig(config.hooks, config), []);
  assert.match(validateHooksConfig({ task_complete: ['nope'] }, config).join(), /must list checks/);
  await writeFile(join(directory, 'app.ts'), '// TODO\n');
  const run = spawnSync(process.execPath, [cli, 'hook', 'after-edit', '--agent', 'claude-code'], { cwd: directory, encoding: 'utf8', input: JSON.stringify({ tool_input: { file_path: 'app.ts' } }) });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /lint failed on app.ts/);
  const hooks = spawnSync(process.execPath, [cli, 'hooks', '--agent', 'codex', '--json'], { cwd: directory, encoding: 'utf8' });
  assert.equal(JSON.parse(hooks.stdout).settings.hooks.PostToolUse[0].matcher, 'apply_patch|Edit|Write');
});

test('editing a new, untracked file after its checks passed runs them again', async () => {
  const { directory, config } = await project();
  await writeFile(join(directory, 'new.ts'), 'export const b = 1\n');
  assert.deepEqual((await runHook('task-complete', 'claude-code', {}, config, directory)).ran, ['unit']);
  assert.deepEqual((await runHook('task-complete', 'claude-code', {}, config, directory)).ran, []);
  await writeFile(join(directory, 'new.ts'), 'export const b = 2\n');
  assert.deepEqual((await runHook('task-complete', 'claude-code', {}, config, directory)).ran, ['unit']);
});

test('after an edit, paths outside the repository never reach the linter and a leading dash is not an option', async () => {
  const { directory, config } = await project();
  const outside = await runHook('after-edit', 'claude-code', { tool_input: { file_path: '/etc/passwd.ts' } }, config, directory);
  assert.deepEqual([outside.exit, outside.ran], [0, []]);
  const parent = await runHook('after-edit', 'claude-code', { tool_input: { file_path: '../other/app.ts' } }, config, directory);
  assert.deepEqual([parent.exit, parent.ran], [0, []]);
  await writeFile(join(directory, '-x.ts'), '// TODO\n');
  const dashed = await runHook('after-edit', 'claude-code', { tool_input: { file_path: '-x.ts' } }, config, directory);
  assert.equal(dashed.exit, 2);
  assert.match(dashed.stderr, /TODO left in \.\/-x\.ts/);
});
