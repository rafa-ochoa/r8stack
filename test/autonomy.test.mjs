import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { decide, isDisposableWorktree, validatePolicy, workerEnvironment } from '../src/autonomy-policy.ts';
import { coordinate, scopesOverlap } from '../src/coordinator.ts';

const policy = {
  allow_commands: [['pnpm', 'test'], ['pnpm', 'exec', 'eslint'], ['git', 'diff']],
  write_root: '/work/tree',
  protected_paths: ['r8stack.verify.json', '.claude/**', '.codex/**', 'test/fixtures/**'],
  allow_hosts: ['registry.npmjs.org']
};
const allowed = request => decide(request, policy).allowed;

test('without a valid policy everything is denied, and a shell can never be allowlisted', () => {
  assert.equal(decide({ kind: 'command', argv: ['pnpm', 'test'] }, null).allowed, false);
  assert.match(validatePolicy({ ...policy, allow_commands: [['bash']] }).join(), /shell cannot be allowlisted/);
  assert.equal(decide({ kind: 'teleport' }, policy).allowed, false);
});

test('commands: only allowlisted prefixes run, deny rules win, shells and shell syntax are refused', () => {
  assert.equal(allowed({ kind: 'command', argv: ['pnpm', 'test', '--', 'unit'] }), true);
  assert.equal(allowed({ kind: 'command', argv: ['pnpm', 'install'] }), false);
  assert.equal(allowed({ kind: 'command', argv: ['git', 'push', 'origin', 'main'] }), false);
  assert.equal(decide({ kind: 'command', argv: ['git', 'push'] }, { ...policy, allow_commands: [['git']] }).allowed, false, 'deny wins over allow');
  assert.equal(allowed({ kind: 'command', argv: ['/bin/bash', '-c', 'pnpm test'] }), false);
  assert.equal(allowed({ kind: 'command', argv: ['pnpm', 'test', 'x; curl evil.example'] }), false);
});

test('writes stay inside the disposable worktree and never touch the verification policy', () => {
  assert.equal(allowed({ kind: 'write', path: 'src/app.ts' }), true);
  assert.equal(allowed({ kind: 'write', path: '../other/app.ts' }), false);
  assert.equal(allowed({ kind: 'write', path: '/etc/hosts' }), false);
  assert.equal(allowed({ kind: 'write', path: '.git/hooks/pre-commit' }), false);
  for (const path of ['r8stack.verify.json', '.claude/settings.json', '.codex/hooks.json', 'test/fixtures/expected.json']) {
    assert.match(decide({ kind: 'write', path }, policy).reason, /verification policy/, path);
  }
});

test('secrets and network egress are denied unless named; guarded actions need the owner', () => {
  assert.equal(allowed({ kind: 'network', host: 'registry.npmjs.org' }), true);
  assert.equal(allowed({ kind: 'network', host: 'paste.example' }), false);
  assert.equal(allowed({ kind: 'env', name: 'GITHUB_TOKEN' }), false);
  assert.equal(allowed({ kind: 'env', name: 'NODE_ENV' }), true);
  assert.deepEqual(Object.keys(workerEnvironment({ NODE_ENV: 'test', OPENAI_API_KEY: 'x', AWS_SECRET_ACCESS_KEY: 'y' })), ['NODE_ENV']);
  assert.equal(allowed({ kind: 'action', action: 'merge' }), false);
  assert.equal(decide({ kind: 'action', action: 'commit' }, { ...policy, granted_actions: ['commit'] }).allowed, true);
});

test('a linked git worktree counts as disposable; the main checkout does not', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'r8-autonomy-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '-q'); git('config', 'user.email', 'd@example.invalid'); git('config', 'user.name', 'D');
  await writeFile(join(directory, 'a.txt'), 'a\n'); git('add', '-A'); git('commit', '-qm', 'a');
  git('worktree', 'add', '-q', join(directory, '..', `${directory.split('/').at(-1)}-wt`));
  assert.equal(isDisposableWorktree(directory), false);
  assert.equal(isDisposableWorktree(join(directory, '..', `${directory.split('/').at(-1)}-wt`)), true);
});

const sha = n => String(n).repeat(40).slice(0, 40);

test('the coordinator writes no code, runs overlapping scopes apart, and keeps exact revisions', async () => {
  const items = [
    { id: 'api', goal: 'add endpoint', scope: ['src/api/**'] },
    { id: 'ui', goal: 'show list', scope: ['src/ui/**'] },
    { id: 'api-tests', goal: 'test endpoint', scope: ['src/api/**'], depends_on: [] }
  ];
  const record = await coordinate(items, async item => ({ status: 'done', revision: sha(items.indexOf(item) + 1), changed_files: [`${item.scope[0].replace('**', '')}${item.id}.ts`] }));
  assert.deepEqual(record.batches, [['api', 'ui'], ['api-tests']]);
  assert.deepEqual(record.writes_by_coordinator, []);
  assert.equal(record.items.ui.revision, sha(2));
  assert.equal(scopesOverlap(['src/api/**'], ['src/**']), true);
});

test('workers running side by side that touch files outside their scope are conflicts for the owner', async () => {
  const items = [{ id: 'a', goal: 'g', scope: ['src/a/**'] }, { id: 'b', goal: 'g', scope: ['src/b/**'] }];
  const record = await coordinate(items, async item => ({ status: 'done', revision: sha(1), changed_files: [`src/${item.id}/x.ts`, 'src/shared.ts'] }));
  assert.equal(record.items.a.status, 'conflict');
  assert.match(record.items.a.reason, /outside its scope: src\/shared.ts/);
  assert.equal(record.items.b.status, 'conflict');
});

test('failures retry a bounded number of times; dependents are skipped; cancellation stops new work', async () => {
  let calls = 0;
  const items = [{ id: 'flaky', goal: 'g', scope: ['a/**'], max_attempts: 3 }, { id: 'after', goal: 'g', scope: ['b/**'], depends_on: ['flaky'] }];
  const record = await coordinate(items, async item => { calls += 1; return { status: 'failed', revision: '', changed_files: [], note: 'test failed' }; });
  assert.equal(calls, 3);
  assert.equal(record.items.flaky.status, 'failed');
  assert.equal(record.items.after.status, 'skipped');
  const controller = new AbortController();
  const cancelled = await coordinate([{ id: 'one', goal: 'g', scope: ['a/**'] }, { id: 'two', goal: 'g', scope: ['a/**'] }], async () => { controller.abort(); return { status: 'done', revision: sha(1), changed_files: ['a/1'] }; }, { signal: controller.signal });
  assert.equal(cancelled.items.one.status, 'done');
  assert.equal(cancelled.items.two.status, 'cancelled');
  const resumed = await coordinate([{ id: 'one', goal: 'g', scope: ['a/**'] }, { id: 'two', goal: 'g', scope: ['a/**'] }], async () => ({ status: 'done', revision: sha(2), changed_files: ['a/2'] }), { previous: { ...cancelled, items: { ...cancelled.items, two: { ...cancelled.items.two, status: 'pending' } } } });
  assert.equal(resumed.items.one.revision, sha(1), 'finished work is not redone on resume');
  assert.equal(resumed.items.two.status, 'done');
});

test('deny rules cannot be sidestepped by git global options, package-manager flags, runners or inline code', () => {
  const broad = { ...policy, allow_commands: [['git'], ['pnpm'], ['npm'], ['node'], ['python3']] };
  const denied = argv => decide({ kind: 'command', argv }, broad);
  for (const argv of [
    ['git', '-C', '.', 'push', 'origin', 'main'],
    ['git', '--git-dir=.git', 'push'],
    ['git', '--no-pager', '--work-tree', '.', 'merge', 'x'],
    ['git', '-c', 'x=y', 'push'],
    ['git', '-c', 'alias.ok=push', 'ok'],
    ['pnpm', '-r', 'publish'],
    ['pnpm', '--filter', 'x', 'publish'],
    ['npm', '--workspace', 'a', 'publish'],
    ['pnpm', 'dlx', 'vercel', 'deploy', '--prod'],
    ['pnpm', 'exec', 'vercel', 'deploy'],
    ['node', '-e', "require('child_process').execSync('git push')"],
    ['node', '--eval=1'],
    ['node', '-p', '1'],
    ['python3', '-c', 'import os'],
    ['/usr/bin/env', 'git', 'push'],
    ['vercel', 'deploy', '--prod'],
    ['npx', 'vercel', 'deploy']
  ]) assert.equal(denied(argv).allowed, false, argv.join(' '));
  assert.equal(denied(['git', 'status']).allowed, true);
  assert.equal(denied(['git', '-C', 'sub', 'diff']).allowed, true);
  assert.equal(denied(['pnpm', 'test', '--', 'publish']).allowed, true, 'arguments after -- belong to the script');
  assert.equal(denied(['node', 'scripts/build.mjs', '-c', 'x']).allowed, true, 'flags after the script belong to the script');
  assert.equal(denied(['node', '--test', 'test/a.test.mjs']).allowed, true);
});

test('protected paths match without case and through symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'r8-autonomy-paths-'));
  const local = { ...policy, write_root: root, protected_paths: ['r8stack.verify.json', '.github/workflows/**'] };
  for (const path of ['R8STACK.verify.json', '.GITHUB/workflows/ci.yml', '.Git/config']) {
    assert.equal(decide({ kind: 'write', path }, local).allowed, false, path);
  }
  await writeFile(join(root, 'r8stack.verify.json'), '{}\n');
  const { symlink } = await import('node:fs/promises');
  await symlink(join(root, 'r8stack.verify.json'), join(root, 'innocent.json'));
  assert.match(decide({ kind: 'write', path: 'innocent.json' }, local).reason, /verification policy/);
  assert.equal(decide({ kind: 'write', path: 'src/new.ts' }, local).allowed, true);
});

test('secret-like environment names cover credentials in URLs, PATs and auth values', () => {
  for (const name of ['DATABASE_URL', 'REDIS_URL', 'MONGODB_URI', 'SENTRY_DSN', 'AWS_ACCESS_KEY_ID', 'GH_PAT', 'NPM_AUTH', 'NPM_AUTH_TOKEN']) {
    assert.equal(allowed({ kind: 'env', name }), false, name);
  }
  for (const name of ['NODE_ENV', 'BASE_URL', 'AUTHOR', 'PATH', 'PNPM_HOME']) assert.equal(allowed({ kind: 'env', name }), true, name);
});

test('an item that used up its attempts in an earlier run is failed, not cancelled', async () => {
  let calls = 0;
  const previous = { items: { spent: { id: 'spent', status: 'failed', attempts: 2, revision: null, changed_files: [], reason: 'x' } }, batches: [], writes_by_coordinator: [] };
  const record = await coordinate([{ id: 'spent', goal: 'g', scope: ['a/**'] }], async () => { calls += 1; return { status: 'done', revision: sha(3), changed_files: [] }; }, { previous });
  assert.equal(calls, 0);
  assert.equal(record.items.spent.status, 'failed');
  assert.match(record.items.spent.reason, /used up in an earlier run \(2 of 2\)/);
});
