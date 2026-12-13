import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { SKILLS, runDoctor } from '../src/doctor.ts';

const cli = join(import.meta.dirname, '..', 'bin', 'r8stack.ts');

async function repository() {
  const directory = await mkdtemp(join(tmpdir(), 'r8-doctor-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory });
  git('init', '-q');
  git('-c', 'user.email=a@example.invalid', '-c', 'user.name=A', 'commit', '-q', '--allow-empty', '-m', 'start');
  return directory;
}

const byId = (report, id) => report.checks.find(check => check.id === id);

test('a fresh repository is not ready until it has a config, and says to run init', async () => {
  const cwd = await repository();
  const home = await mkdtemp(join(tmpdir(), 'r8-home-'));
  const report = await runDoctor({ cwd, home, nodeVersion: 'v22.18.0', playwrightAvailable: false });
  assert.equal(report.ready, false);
  assert.equal(byId(report, 'config').fix, 'run: r8stack init');
  assert.equal(byId(report, 'git').status, 'ok');
  assert.equal(byId(report, 'playwright').status, 'optional', 'Playwright never blocks readiness');
  assert.equal(byId(report, 'skills-codex').status, 'optional');
});

test('skills are found where each agent reads them, and an old Node blocks readiness', async () => {
  const cwd = await repository();
  const home = await mkdtemp(join(tmpdir(), 'r8-home-'));
  await writeFile(join(cwd, 'r8stack.verify.json'), JSON.stringify({ version: 1, checks: [{ id: 'tests', command: ['node', '-e', '0'] }] }));
  for (const skill of SKILLS) {
    await mkdir(join(home, '.agents', 'skills', skill), { recursive: true });
    await writeFile(join(home, '.agents', 'skills', skill, 'SKILL.md'), '---\nname: x\n---\n');
  }
  await mkdir(join(cwd, '.claude', 'skills', 'verified-delivery'), { recursive: true });
  await writeFile(join(cwd, '.claude', 'skills', 'verified-delivery', 'SKILL.md'), '---\nname: x\n---\n');

  const report = await runDoctor({ cwd, home, nodeVersion: 'v22.18.0', playwrightAvailable: true });
  assert.equal(report.ready, true);
  assert.match(byId(report, 'skills-codex').detail, /7 of 7 skills .*\(user\)/);
  assert.match(byId(report, 'skills-claude-code').detail, /1 of 7 skills .*\(project\)/);
  assert.equal(byId(report, 'skills-claude-code').status, 'partial', 'one skill of seven is not a full install');
  assert.match(byId(report, 'skills-claude-code').detail, /missing: judgment-led-delivery/);
  assert.match(byId(report, 'skills-claude-code').fix, /skills add/);
  assert.equal(byId(report, 'skills-codex').status, 'ok');

  const old = await runDoctor({ cwd, home, nodeVersion: 'v20.11.1', playwrightAvailable: true });
  assert.equal(old.ready, false);
  assert.equal(byId(old, 'node').status, 'missing');
});

test('Playwright counts as ready only when Chromium actually starts', async () => {
  const cwd = await repository();
  const home = await mkdtemp(join(tmpdir(), 'r8-home-'));
  const started = await runDoctor({ cwd, home, nodeVersion: 'v22.18.0', playwrightAvailable: true, browserLaunch: null });
  assert.equal(byId(started, 'playwright').status, 'ok');
  assert.match(byId(started, 'playwright').detail, /Chromium started/);
  const noBrowser = await runDoctor({ cwd, home, nodeVersion: 'v22.18.0', playwrightAvailable: true, browserLaunch: "Executable doesn't exist at /cache/chromium/chrome" });
  assert.equal(byId(noBrowser, 'playwright').status, 'partial');
  assert.match(byId(noBrowser, 'playwright').detail, /did not start: Executable doesn't exist/);
  assert.equal(byId(noBrowser, 'playwright').fix, 'pnpm exec playwright install chromium');
});

test('an invalid config is reported with the reason', async () => {
  const cwd = await repository();
  await writeFile(join(cwd, 'r8stack.verify.json'), JSON.stringify({ version: 1, checks: [{ id: 'Bad Id', command: 'npm test' }] }));
  const report = await runDoctor({ cwd, home: cwd, nodeVersion: 'v22.18.0', playwrightAvailable: false });
  assert.equal(byId(report, 'config').status, 'missing');
  assert.match(byId(report, 'config').detail, /argv array/);
});

test('the CLI exits 3 when not ready and prints the fix', async () => {
  const cwd = await repository();
  const result = spawnSync(process.execPath, [cli, 'doctor'], { cwd, encoding: 'utf8', env: { ...process.env, HOME: cwd } });
  assert.equal(result.status, 3);
  assert.match(result.stdout, /MISSING  no r8stack.verify.json\n\s+-> run: r8stack init/);
});
