import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { assessDrift, collectChanges, validateIntent } from '../src/intent-drift.ts';

const root = join(import.meta.dirname, '..');
const example = JSON.parse(await readFile(join(root, 'examples/intent/PER-0000.json'), 'utf8'));
const exampleSpec = JSON.parse(await readFile(join(root, 'examples/intent/PER-0000.current-spec.json'), 'utf8'));
const base = 'a'.repeat(40);
const approved = { ...example, base_revision: base };
const clone = value => structuredClone(value);
const inScope = [{ path: 'src/export/csv.ts', status: 'modified' }];
const kinds = assessment => assessment.findings.map(item => `${item.severity}:${item.kind}:${item.subject}`);
const assess = (overrides = {}) => assessDrift({ approved, head: clone(approved), currentSpec: exampleSpec, changedFiles: inScope, testChanges: [], ...overrides });

test('the example ticket record is valid, and a change that stays in scope is aligned', () => {
  assert.deepEqual(validateIntent(example), []);
  const result = assess();
  assert.equal(result.verdict, 'aligned', JSON.stringify(result.findings));
  assert.deepEqual(result.criteria.map(item => [item.id, item.status]), [['AC-1', 'approved'], ['AC-2', 'approved']]);
});

test('a ticket nobody approved cannot be compared against', () => {
  const unapproved = { ...approved, approved: undefined };
  assert.ok(validateIntent(unapproved).some(v => v.includes('nobody approved')));
  assert.equal(assess({ approved: unapproved }).verdict, 'unresolved');
});

test('outdated ticket: the ticket text changed after approval', () => {
  const spec = clone(exampleSpec);
  spec.criteria[1].text = 'The CSV has one row per book with title, author, rating and finished date.';
  spec.criteria.push({ id: 'AC-3', text: 'The export is emailed when ready.' });
  const result = assess({ currentSpec: spec });
  assert.equal(result.verdict, 'drift');
  assert.deepEqual(kinds(result), ['drift:stale-spec:AC-2', 'drift:stale-spec:AC-3']);
});

test('without the current ticket text the result is unresolved, not aligned', () => {
  assert.deepEqual(kinds(assess({ currentSpec: null })), ['unresolved:stale-spec:PER-0000']);
  assert.equal(assess({ currentSpec: null }).verdict, 'unresolved');
});

test('out of scope: files changed outside the approved paths', () => {
  const result = assess({ changedFiles: [...inScope, { path: 'src/billing/plan.ts', status: 'modified' }] });
  assert.deepEqual(kinds(result), ['drift:unauthorized-scope:src/billing/plan.ts']);
  const widened = clone(approved);
  widened.scope.paths.push('src/billing/**');
  assert.ok(kinds(assess({ head: widened, changedFiles: [{ path: 'src/billing/plan.ts', status: 'modified' }] })).includes('drift:unauthorized-scope:scope'));
});

test('changed criteria: editing, deleting or adding approved criteria in the branch', () => {
  const edited = clone(approved);
  edited.criteria[0].text = 'Requesting an export eventually returns.';
  const removed = clone(approved);
  removed.criteria.pop();
  const added = clone(approved);
  added.criteria.push({ id: 'AC-9', text: 'Anything else the agent liked.', tests: ['test/export/csv.test.mjs'] });
  assert.ok(kinds(assess({ head: edited })).includes('drift:changed-criterion:AC-1'));
  assert.ok(kinds(assess({ head: removed })).includes('drift:changed-criterion:AC-2'));
  assert.ok(kinds(assess({ head: added })).includes('drift:changed-criterion:AC-9'));
});

test('approved amendments change criteria and scope without drift; unapproved ones are drift', () => {
  const amended = clone(approved);
  const spec = clone(exampleSpec);
  spec.criteria[1].text = 'The CSV has one row per book with title, author, rating and finished date.';
  amended.amendments.push(
    { id: 'AM-1', change: 'modified', criterion: 'AC-2', text: spec.criteria[1].text, reason: 'Ratings were added to the ticket on review.', approved_by: 'Example Owner', approved_at: '2026-12-07' },
    { id: 'AM-2', change: 'scope', paths: ['src/shared/csv-escape.ts'], reason: 'Shared escaping helper needed a fix.', approved_by: 'Example Owner', approved_at: '2026-12-07' }
  );
  const ok = assess({ head: amended, currentSpec: spec, changedFiles: [...inScope, { path: 'src/shared/csv-escape.ts', status: 'modified' }] });
  assert.equal(ok.verdict, 'aligned', JSON.stringify(ok.findings));
  assert.deepEqual(ok.criteria.map(item => [item.id, item.status]), [['AC-1', 'approved'], ['AC-2', 'amended']]);

  const selfApproved = clone(approved);
  selfApproved.amendments.push({ id: 'AM-3', change: 'removed', criterion: 'AC-1', reason: 'Too hard.' });
  const result = assess({ head: selfApproved });
  assert.ok(kinds(result).includes('drift:unapproved-amendment:AM-3'));
  assert.deepEqual(result.criteria.map(item => item.id), ['AC-1', 'AC-2'], 'an unapproved removal does not remove the criterion');
});

test('weakened tests: deleted, fewer assertions, skips, and unmapped tests', () => {
  const result = assess({
    changedFiles: [...inScope, { path: 'test/export/request.test.mjs', status: 'deleted' }],
    testChanges: [
      { path: 'test/export/request.test.mjs', deleted: true, removed_assertions: 0, added_assertions: 0, added_skips: 0 },
      { path: 'test/export/csv.test.mjs', deleted: false, removed_assertions: 3, added_assertions: 1, added_skips: 1 }
    ]
  });
  assert.deepEqual(kinds(result).sort(), [
    'drift:weakened-test:AC-1',
    'drift:weakened-test:test/export/csv.test.mjs',
    'drift:weakened-test:test/export/csv.test.mjs',
    'drift:weakened-test:test/export/request.test.mjs'
  ]);
  const unmapped = clone(approved);
  unmapped.criteria[1].tests = [];
  assert.ok(kinds(assess({ head: unmapped })).includes('drift:weakened-test:AC-2'));
});

test('ambiguity is unresolved: vague criteria and criteria without tests', () => {
  const vague = { ...clone(approved), criteria: [{ id: 'AC-1', text: 'Export works as needed', tests: ['test/export/request.test.mjs'] }, { id: 'AC-2', text: 'The CSV has one row per book.' }] };
  const spec = { ...exampleSpec, criteria: vague.criteria.map(({ id, text }) => ({ id, text })) };
  const result = assessDrift({ approved: vague, head: clone(vague), currentSpec: spec, changedFiles: inScope, testChanges: [] });
  assert.equal(result.verdict, 'unresolved');
  assert.deepEqual(kinds(result), ['unresolved:ambiguous:AC-1', 'unresolved:missing-test:AC-2']);
});

async function repository() {
  const dir = await mkdtemp(join(tmpdir(), 'r8stack-drift-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = async (path, text) => { await mkdir(dirname(join(dir, path)), { recursive: true }); await writeFile(join(dir, path), text); };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.test');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  await write('src/export/csv.ts', 'export const columns = ["title"];\n');
  await write('test/export/csv.test.mjs', "import assert from 'node:assert';\nassert.equal(1, 1);\nassert.ok(true);\n");
  await write('test/export/request.test.mjs', "import assert from 'node:assert';\nassert.ok(true);\n");
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  return { dir, git, write, base: git('rev-parse', 'HEAD') };
}

test('changed files and weakened tests are read from git, and the CLI reports the drift', async () => {
  const { dir, git, write, base: sha } = await repository();
  try {
    const record = { ...clone(example), base_revision: sha };
    await write('intent/PER-0000.json', `${JSON.stringify(record, null, 2)}\n`);
    git('add', '.');
    git('commit', '-q', '-m', 'approve intent');
    await write('src/export/csv.ts', 'export const columns = ["title", "author", "finished"];\n');
    git('commit', '-qam', 'implement');
    await write('intent/spec.json', JSON.stringify(exampleSpec));
    const cli = args => spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'drift', '--intent', 'intent/PER-0000.json', '--spec', 'intent/spec.json', ...args], { cwd: dir, encoding: 'utf8' });
    const aligned = cli(['--json']);
    assert.equal(aligned.status, 0, aligned.stdout + aligned.stderr);
    assert.equal(JSON.parse(aligned.stdout).verdict, 'aligned');

    // An agent weakens a test, edits an approved criterion and touches an unrelated file.
    await write('test/export/csv.test.mjs', "import assert from 'node:assert';\ntest.skip('later', () => {});\n");
    await write('src/billing/plan.ts', 'export const plan = "free";\n');
    record.criteria[1].text = 'The CSV has a row per book.';
    await write('intent/PER-0000.json', `${JSON.stringify(record, null, 2)}\n`);
    git('add', 'src', 'test', 'intent/PER-0000.json');
    git('commit', '-q', '-m', 'make it pass');
    const { testChanges } = collectChanges(dir, sha, 'HEAD');
    assert.deepEqual(testChanges, [{ path: 'test/export/csv.test.mjs', deleted: false, removed_assertions: 2, added_assertions: 0, added_skips: 1 }]);
    const drift = cli([]);
    assert.equal(drift.status, 1);
    assert.match(drift.stdout, /PER-0000: drift/);
    assert.match(drift.stdout, /changed-criterion AC-2/);
    assert.match(drift.stdout, /unauthorized-scope src\/billing\/plan.ts/);
    assert.match(drift.stdout, /weakened-test test\/export\/csv.test.mjs/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
