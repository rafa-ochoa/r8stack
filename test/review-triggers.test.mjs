import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { REQUIRED_CATEGORIES, buildReviewReport, checkAcceptance, classifyChanges, globToRegExp, readAuthors, readChangedFiles, validateReviewConfig } from '../src/review-triggers.ts';
import { runAction } from '../src/github-action.ts';

const repositoryPath = join(import.meta.dirname, '..');
const exampleConfig = JSON.parse(await readFile(join(repositoryPath, 'examples/review/r8stack.review.json'), 'utf8'));
const head = 'a'.repeat(40);

test('the example config covers every required category and validates', () => {
  assert.deepEqual(validateReviewConfig(exampleConfig), []);
  for (const category of REQUIRED_CATEGORIES) assert.ok(exampleConfig.triggers.some(trigger => trigger.category === category), category);
});

test('a config without a required category, an owner or an unknown owner is rejected', () => {
  const config = structuredClone(exampleConfig);
  config.triggers = config.triggers.filter(trigger => trigger.category !== 'concurrency');
  config.triggers[0].owner = '';
  delete config.unknown_owner;
  const violations = validateReviewConfig(config);
  assert.ok(violations.some(line => /required category "concurrency"/.test(line)));
  assert.ok(violations.some(line => /owner is required/.test(line)));
  assert.ok(violations.some(line => /unknown_owner/.test(line)));
});

test('an agent cannot be a risk owner', () => {
  const config = structuredClone(exampleConfig);
  config.triggers[0].owner = 'claude-code';
  config.unknown_owner = 'dependabot[bot]';
  const violations = validateReviewConfig(config);
  assert.ok(violations.some(line => /triggers\[0\]\.owner must be a person/.test(line)));
  assert.ok(violations.some(line => /unknown_owner must be a person/.test(line)));
});

test('file patterns: ** matches across folders, * stays inside one name', () => {
  assert.ok(globToRegExp('**/auth/**').test('app/auth/session.ts'));
  assert.ok(globToRegExp('**/auth/**').test('auth/x.ts'));
  assert.ok(globToRegExp('docs/**').test('docs/a/b.md'));
  assert.ok(!globToRegExp('*.md').test('docs/a.md'));
  assert.ok(globToRegExp('**/*.md').test('README.md'));
});

test('file patterns: ** also covers names with a line break, which git allows', async () => {
  const { matchesGlob } = await import('../src/invariants.ts');
  for (const path of ['hooks/one\nstep.sh', 'hooks/a\nb/c.sh']) {
    assert.ok(globToRegExp('hooks/**').test(path), JSON.stringify(path));
    assert.ok(globToRegExp('**/*.sh').test(path), JSON.stringify(path));
    assert.ok(matchesGlob(path, 'hooks/**'), JSON.stringify(path));
  }
  assert.ok(!globToRegExp('hooks/*').test('hooks/a\nb/c.sh'), '* still stays inside one folder');
});

test('each category triggers by path or by added content, and lists only its files for targeted review', () => {
  const files = [
    { path: 'app/auth/callback.ts', added_lines: ['export const x = 1;'] },
    { path: 'db/migrations/0004_add_column.sql', added_lines: ['ALTER TABLE users ADD COLUMN plan text;'] },
    { path: 'src/billing.ts', added_lines: ['const user = await getSession();'] },
    { path: 'src/jobs.ts', added_lines: ['const lock = new Mutex();'] },
    { path: 'src/profile.ts', added_lines: ['log(user.email);'] },
    { path: '.github/workflows/ci.yml', added_lines: ['permissions: write-all'] },
    { path: 'tsconfig.json', added_lines: ['"strict": false'] },
    { path: 'docs/guide.md', added_lines: ['Never run DROP TABLE or getSession() by hand.'] }
  ];
  const { reviews, lowRisk } = classifyChanges(files, exampleConfig);
  const byCategory = Object.fromEntries(reviews.map(review => [review.category, review]));
  assert.deepEqual(byCategory.auth.files, ['app/auth/callback.ts', 'src/billing.ts']);
  assert.deepEqual(byCategory.migrations.files, ['db/migrations/0004_add_column.sql']);
  assert.deepEqual(byCategory.concurrency.files, ['src/jobs.ts']);
  assert.deepEqual(byCategory.privacy.files, ['src/profile.ts']);
  assert.deepEqual(byCategory.security.files, ['.github/workflows/ci.yml']);
  assert.deepEqual(byCategory.architecture.files, ['tsconfig.json']);
  assert.equal(byCategory.unknown, undefined);
  assert.deepEqual(lowRisk, ['docs/guide.md']);
});

test('a change no category covers goes to the owner of unknown risks', () => {
  const report = buildReviewReport({ files: [{ path: 'src/new-thing.ts', added_lines: ['export {}'] }], config: exampleConfig, base: 'b'.repeat(40), head, authors: [] });
  assert.equal(report.outcome, 'human-review-required');
  assert.equal(report.reviews[0].category, 'unknown');
  assert.equal(report.reviews[0].owner, '@repo-owner');
  assert.equal(report.merge, 'human approval required');
});

test('only low-risk files trigger no review, but merging still needs a person', () => {
  const report = buildReviewReport({ files: [{ path: 'docs/a.md', added_lines: ['x'] }], config: exampleConfig, base: 'b'.repeat(40), head, authors: [] });
  assert.equal(report.outcome, 'no-triggered-review');
  assert.equal(report.merge, 'human approval required');
});

test('a risk acceptance counts only from the risk owner, for this revision, and never from an agent or the author', () => {
  const review = { category: 'migrations', owner: '@repo-owner' };
  const context = { head, authors: ['dev@example.com', 'dev-login'], agents: exampleConfig.agents };
  const valid = { category: 'migrations', revision: head, risk_owner: '@repo-owner', accepted_by: 'repo-owner', reason: 'nullable column only', accepted_at: '2026-12-06T00:00:00Z' };
  assert.deepEqual(checkAcceptance(valid, review, context), []);
  assert.match(checkAcceptance({ ...valid, revision: 'c'.repeat(40) }, review, context).join(), /not the reviewed revision/);
  assert.match(checkAcceptance({ ...valid, accepted_by: 'someone-else' }, review, context).join(), /only the risk owner/);
  assert.match(checkAcceptance({ ...valid, reason: '' }, review, context).join(), /reason/);
  // The agent that made the change cannot approve its own exception, even when listed as owner.
  const agentOwned = { category: 'migrations', owner: 'claude-code' };
  assert.match(checkAcceptance({ ...valid, risk_owner: 'claude-code', accepted_by: 'claude-code' }, agentOwned, context).join(), /an agent cannot accept a risk/);
  const authorOwned = { category: 'migrations', owner: 'dev-login' };
  assert.match(checkAcceptance({ ...valid, risk_owner: 'dev-login', accepted_by: 'dev-login' }, authorOwned, context).join(), /change author cannot accept their own exception/);
});

test('accepted and rejected acceptances are both visible in the report', () => {
  const files = [{ path: 'db/migrations/1.sql', added_lines: ['select 1;'] }, { path: 'app/auth/x.ts', added_lines: [''] }];
  const acceptances = [
    { category: 'migrations', revision: head, risk_owner: '@repo-owner', accepted_by: '@repo-owner', reason: 'tested restore', accepted_at: '2026-12-06T00:00:00Z' },
    { category: 'auth', revision: head, risk_owner: '@repo-owner', accepted_by: 'codex-cli', reason: 'looks fine', accepted_at: '2026-12-06T00:00:00Z' }
  ];
  const report = buildReviewReport({ files, config: exampleConfig, base: 'b'.repeat(40), head, authors: [], acceptances });
  const byCategory = Object.fromEntries(report.reviews.map(review => [review.category, review]));
  assert.equal(byCategory.migrations.status, 'risk-accepted');
  assert.equal(byCategory.auth.status, 'needs-human-review');
  assert.equal(byCategory.auth.rejected_acceptances.length, 1);
  assert.equal(report.outcome, 'human-review-required');
});

async function fixtureRepository({ reviewConfigOnBase }) {
  const root = await mkdtemp(join(tmpdir(), 'r8-review-'));
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  const git = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8' });
  const write = async (path, content) => { await mkdir(dirname(join(work, path)), { recursive: true }); await writeFile(join(work, path), content); };
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, work], { stdio: 'pipe' }); // quiet: "cloned an empty repository" is expected here
  git('config', 'user.email', 'author@example.invalid');
  git('config', 'user.name', 'Change Author');
  git('checkout', '-q', '-b', 'main');
  await write('ok.mjs', 'console.log("ok")\n');
  await write('r8stack.verify.json', JSON.stringify({ version: 1, checks: [{ id: 'ok', command: ['node', 'ok.mjs'] }] }));
  if (reviewConfigOnBase) await write('r8stack.review.json', JSON.stringify(exampleConfig));
  git('add', '-A');
  git('commit', '-qm', 'base');
  execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: work, stdio: 'pipe' });
  git('checkout', '-q', '-b', 'pr');
  await write('db/migrations/0002_drop.sql', 'DROP TABLE sessions;\n');
  await write('docs/notes.md', 'notes\n');
  // The pull request also tries to switch off the review it triggers.
  await write('r8stack.review.json', JSON.stringify({ ...exampleConfig, triggers: [] }));
  git('add', '-A');
  git('commit', '-qm', 'pr');
  return { root, work };
}

test('changed files and their authors are read from git', async () => {
  const { work } = await fixtureRepository({ reviewConfigOnBase: true });
  const files = readChangedFiles(work, 'main', 'HEAD');
  assert.deepEqual(files.map(file => file.path).sort(), ['db/migrations/0002_drop.sql', 'docs/notes.md', 'r8stack.review.json']);
  assert.deepEqual(files.find(file => file.path.endsWith('.sql')).added_lines, ['DROP TABLE sessions;']);
  assert.ok(readAuthors(work, 'main', 'HEAD').includes('author@example.invalid'));
});

test('paths with accents are read as written, not as git-quoted octal', async () => {
  const { work } = await fixtureRepository({ reviewConfigOnBase: true });
  await mkdir(join(work, 'test'), { recursive: true });
  await writeFile(join(work, 'test', 'diseño.test.mjs'), 'export {};\n');
  execFileSync('git', ['add', '-A'], { cwd: work });
  execFileSync('git', ['-c', 'core.quotePath=true', 'commit', '-qm', 'accents'], { cwd: work });
  assert.ok(readChangedFiles(work, 'main', 'HEAD').some(file => file.path === 'test/diseño.test.mjs'));
});

test('paths with a tab or a space are read whole, with their own added lines', async () => {
  const { work } = await fixtureRepository({ reviewConfigOnBase: true });
  await mkdir(join(work, 'db/migrations'), { recursive: true });
  await writeFile(join(work, 'db/migrations', '0003\tdrop users.sql'), 'DROP TABLE users;\n');
  execFileSync('git', ['add', '-A'], { cwd: work });
  execFileSync('git', ['commit', '-qm', 'tab'], { cwd: work });
  const files = readChangedFiles(work, 'main', 'HEAD');
  const odd = files.find(file => file.path === 'db/migrations/0003\tdrop users.sql');
  assert.ok(odd, JSON.stringify(files.map(file => file.path)));
  assert.deepEqual(odd.added_lines, ['DROP TABLE users;']);
  assert.deepEqual(files.find(file => file.path === 'db/migrations/0002_drop.sql').added_lines, ['DROP TABLE sessions;']);
});

test('the GitHub Action adds review triggers from the base branch, so the PR cannot remove them', async () => {
  const { root, work } = await fixtureRepository({ reviewConfigOnBase: true });
  const result = await runAction({ workspace: work, configPath: 'r8stack.verify.json', configSource: 'base', baseRef: 'main', failOn: 'never', outputDir: join(root, 'evidence'), stepSummaryPath: join(root, 'summary.md'), prAuthor: 'pr-author' }, { PATH: process.env.PATH });
  assert.equal(result.exitCode, 0, 'review triggers are advisory');
  const categories = result.review.reviews.map(review => review.category);
  assert.ok(categories.includes('migrations'));
  assert.ok(categories.includes('security'), 'changing the review config itself needs review');
  assert.ok(result.review.authors.includes('pr-author'));
  const summary = await readFile(join(root, 'summary.md'), 'utf8');
  assert.match(summary, /Human review triggers/);
  assert.match(summary, /\*\*migrations\*\*: needs human review, owner @repo-owner/);
  assert.match(summary, /`db\/migrations\/0002_drop\.sql`/);
  assert.match(summary, /Merging still needs human approval/);
});

test('without a review config on the base branch the action adds no review section', async () => {
  const { root, work } = await fixtureRepository({ reviewConfigOnBase: false });
  const result = await runAction({ workspace: work, configPath: 'r8stack.verify.json', configSource: 'base', baseRef: 'main', failOn: 'never', outputDir: join(root, 'evidence') }, { PATH: process.env.PATH });
  assert.equal(result.review, undefined);
  assert.doesNotMatch(result.markdown, /Human review triggers/);
});

test('the CLI review command exits 2 when a person has to review, and prints owners and files', async () => {
  const { work } = await fixtureRepository({ reviewConfigOnBase: true });
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  let output = '';
  let status = 0;
  try {
    execFileSync(process.execPath, [join(repositoryPath, 'bin/r8stack.ts'), 'review', '--base', 'main', '--config', join(repositoryPath, 'examples/review/r8stack.review.json'), '--json'], { cwd: work, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    status = error.status;
    output = error.stdout;
  }
  assert.equal(status, 2);
  const report = JSON.parse(output);
  assert.equal(report.outcome, 'human-review-required');
  assert.equal(report.merge, 'human approval required');
});
