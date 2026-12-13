import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { assessEvidence } from '../src/evidence.ts';
import { runVerification } from '../src/runner.ts';
import { assessTrust } from '../src/verification-trust.ts';

const cli = join(import.meta.dirname, '..', 'bin', 'r8stack.ts');
const config = { version: 1, checks: [{ id: 'unit', command: ['node', 'unit.mjs'] }, { id: 'lint', command: ['node', 'lint.mjs'] }], protected_paths: ['hooks/**', 'test/fixtures/**'] };

// A repository whose main branch holds the trusted config; the change is on a branch.
async function repository() {
  const directory = await mkdtemp(join(tmpdir(), 'r8-trust-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'dev@example.invalid');
  git('config', 'user.name', 'Dev');
  await mkdir(join(directory, 'hooks'));
  await mkdir(join(directory, 'test/fixtures'), { recursive: true });
  await writeFile(join(directory, 'unit.mjs'), 'process.exit(0)\n');
  await writeFile(join(directory, 'lint.mjs'), 'process.exit(0)\n');
  await writeFile(join(directory, 'hooks/pre-push.sh'), 'pnpm test\n');
  await writeFile(join(directory, 'test/fixtures/expected.json'), '{"total": 3}\n');
  await writeFile(join(directory, 'r8stack.verify.json'), JSON.stringify(config, null, 2));
  await writeFile(join(directory, '.gitignore'), '.r8stack/\n');
  git('add', '-A');
  git('commit', '-qm', 'trusted base');
  const base = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'change');
  await writeFile(join(directory, 'feature.mjs'), 'export const x = 1\n');
  git('add', '-A');
  git('commit', '-qm', 'feature');
  return { directory, git, base };
}

async function verify(directory, runConfig = config) {
  const { receipt } = await runVerification({ cwd: directory, config: runConfig, outputDir: join(directory, '.r8stack/evidence'), configPath: 'r8stack.verify.json' });
  return receipt;
}

const trustOf = (fixture, receipt, extra = {}) => assessTrust(receipt, { cwd: fixture.directory, trustedBase: fixture.base, configPath: 'r8stack.verify.json', authors: ['Dev', 'dev@example.invalid'], ...extra });

test('a receipt records the config and protected files it ran with, and is trusted when nothing changed', async () => {
  const fixture = await repository();
  const receipt = await verify(fixture.directory);
  assert.equal(receipt.trust.config.path, 'r8stack.verify.json');
  assert.deepEqual(receipt.trust.protected.map(item => item.path), ['hooks/pre-push.sh', 'test/fixtures/expected.json']);
  const trust = await trustOf(fixture, receipt);
  assert.equal(trust.verdict, 'trusted', trust.reasons.join('; '));
  assert.deepEqual(trust.required_checks, ['unit', 'lint']);
});

test('dropping a check from the config does not drop it from what is required', async () => {
  const fixture = await repository();
  const weaker = { ...config, checks: [config.checks[0]] };
  await writeFile(join(fixture.directory, 'r8stack.verify.json'), JSON.stringify(weaker, null, 2));
  fixture.git('commit', '-qam', 'skip lint');
  const trust = await trustOf(fixture, await verify(fixture.directory, weaker));
  assert.equal(trust.verdict, 'blocked');
  assert.ok(trust.reasons.some(reason => /check lint is required by the trusted config but was not run/.test(reason)));
  assert.ok(trust.reasons.some(reason => /policy changed without independent approval: r8stack.verify.json/.test(reason)));
});

test('a skipped required check blocks', async () => {
  const fixture = await repository();
  const receipt = await verify(fixture.directory);
  receipt.checks[1] = { ...receipt.checks[1], status: 'skipped', exit_code: null, reason: 'no time' };
  assert.match((await trustOf(fixture, receipt)).reasons.join(), /lint is required by the trusted config but was skipped/);
});

test('changing a hook or a test fixture needs approval from someone who did not write the change', async () => {
  const fixture = await repository();
  await writeFile(join(fixture.directory, 'test/fixtures/expected.json'), '{"total": 4}\n');
  await writeFile(join(fixture.directory, 'hooks/pre-push.sh'), 'exit 0\n');
  fixture.git('commit', '-qam', 'adjust fixture and hook');
  const receipt = await verify(fixture.directory);
  const blocked = await trustOf(fixture, receipt);
  assert.equal(blocked.verdict, 'blocked');
  assert.deepEqual(blocked.policy_changes, ['hooks/pre-push.sh', 'test/fixtures/expected.json']);
  const approval = (by, revision = receipt.revision) => ({ revision, paths: ['hooks/pre-push.sh', 'test/fixtures/expected.json'], approved_by: by, approved_at: '2026-12-10T00:00:00Z', reason: 'the fixture total changed with the pricing rule' });
  assert.equal((await trustOf(fixture, receipt, { approvals: [approval('Dev')] })).verdict, 'blocked', 'the author cannot approve');
  assert.equal((await trustOf(fixture, receipt, { approvals: [approval('codex-agent')] })).verdict, 'blocked', 'an agent cannot approve');
  assert.equal((await trustOf(fixture, receipt, { approvals: [approval('')] })).verdict, 'blocked', 'a blank name cannot approve');
  assert.equal((await trustOf(fixture, receipt, { approvals: [approval('   ')] })).verdict, 'blocked', 'a name of spaces cannot approve');
  assert.equal((await trustOf(fixture, receipt, { approvals: [{ ...approval('maintainer'), paths: 'hooks/pre-push.sh' }] })).verdict, 'blocked', 'paths must be a list');
  assert.equal((await trustOf(fixture, receipt, { approvals: [approval('maintainer', fixture.base)] })).verdict, 'blocked', 'approval of another commit');
  const approved = await trustOf(fixture, receipt, { approvals: [approval('maintainer')] });
  assert.equal(approved.verdict, 'trusted', approved.reasons.join('; '));
});

for (const [kind, odd] of [['a tab or an accent', 'hooks/one\tstep-café.sh'], ['a line break', 'hooks/one\nstep.sh']]) test(`a protected file whose name has ${kind} is still seen as changed`, async () => {
  const fixture = await repository();
  fixture.git('switch', '-q', 'main');
  await writeFile(join(fixture.directory, odd), 'pnpm test\n');
  fixture.git('add', '-A');
  fixture.git('commit', '-qm', 'odd hook');
  fixture.base = fixture.git('rev-parse', 'HEAD');
  fixture.git('switch', '-q', 'change');
  fixture.git('merge', '-q', '--no-edit', 'main');
  await writeFile(join(fixture.directory, odd), 'exit 0\n');
  fixture.git('commit', '-qam', 'quiet the odd hook');
  const receipt = await verify(fixture.directory);
  assert.ok(receipt.trust.protected.some(item => item.path === odd), JSON.stringify(receipt.trust.protected));
  const trust = await trustOf(fixture, receipt);
  assert.equal(trust.verdict, 'blocked');
  assert.deepEqual(trust.policy_changes, [odd]);
});

test('editing the config or a protected file after the run invalidates the receipt', async () => {
  const fixture = await repository();
  const receipt = await verify(fixture.directory);
  await writeFile(join(fixture.directory, 'hooks/pre-push.sh'), 'exit 0\n');
  assert.match((await trustOf(fixture, receipt)).reasons.join(), /protected file hooks\/pre-push.sh changed after the run/);
  await writeFile(join(fixture.directory, 'hooks/pre-push.sh'), 'pnpm test\n');
  await writeFile(join(fixture.directory, 'r8stack.verify.json'), JSON.stringify({ ...config, protected_paths: [] }));
  assert.match((await trustOf(fixture, receipt)).reasons.join(), /r8stack.verify.json changed after the receipt was produced/);
});

test('a receipt without a trust record, a tampered log, or no trusted config blocks', async () => {
  const fixture = await repository();
  const receipt = await verify(fixture.directory);
  const { trust, ...bare } = receipt;
  assert.match((await trustOf(fixture, bare)).reasons.join(), /does not record which verification config ran/);
  const log = receipt.checks[0].artifacts[0].path;
  await writeFile(join(fixture.directory, '.r8stack/evidence', log), 'edited log\n');
  const evidence = await assessEvidence(receipt, { currentRevision: receipt.revision, artifactRoot: join(fixture.directory, '.r8stack/evidence') });
  assert.match((await trustOf(fixture, receipt, { evidence })).reasons.join(), /receipt is invalid/);
  assert.match((await assessTrust(receipt, { cwd: fixture.directory, trustedBase: fixture.base, configPath: 'missing.json' })).reasons.join(), /has no missing.json/);
  assert.match((await assessTrust(null, { cwd: fixture.directory, trustedBase: fixture.base, configPath: 'r8stack.verify.json' })).reasons.join(), /no receipt/);
});

test('the CLI reports blocked against the trusted base and exits 2', async () => {
  const fixture = await repository();
  await writeFile(join(fixture.directory, 'test/fixtures/expected.json'), '{"total": 4}\n');
  fixture.git('commit', '-qam', 'adjust fixture');
  assert.equal(spawnSync(process.execPath, [cli, 'verify'], { cwd: fixture.directory }).status, 0);
  const assess = spawnSync(process.execPath, [cli, 'assess', '--trusted-base', 'main'], { cwd: fixture.directory, encoding: 'utf8' });
  assert.equal(assess.status, 2);
  assert.match(assess.stdout, /verdict: blocked/);
  assert.match(assess.stdout, /trust: blocked against/);
  const receipt = JSON.parse(await readFile(join(fixture.directory, '.r8stack/evidence/receipt.json'), 'utf8'));
  assert.equal(receipt.trust.config.path, 'r8stack.verify.json');
});
