import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { assessTestRemoval, proveRegression, validateProofConfig } from '../src/regression-proof.ts';
import { applyMutant, findMutant, listMutants, readStrykerReport, validateStrykerReport } from '../src/stryker.ts';

const cli = join(import.meta.dirname, '..', 'bin', 'r8stack.ts');

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'r8-proof-repo-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  await writeFile(join(directory, 'price.mjs'), [
    'export function total(items) {',
    '  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);',
    '}',
    'export function label(value) {',
    '  return `$${value}`;',
    '}',
    ''
  ].join('\n'));
  await writeFile(join(directory, 'price.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import test from 'node:test';",
    "import { total } from './price.mjs';",
    "test('total multiplies price by quantity', () => {",
    '  assert.equal(total([{ price: 3, quantity: 2 }]), 6);',
    '});',
    ''
  ].join('\n'));
  await writeFile(join(directory, '.gitignore'), '.r8stack/\n');
  const patch = (name, from, to, file = 'price.mjs') => writeFile(join(directory, name), [
    `--- a/${file}`, `+++ b/${file}`, '@@ -1,6 +1,6 @@',
    ...(file === 'price.mjs' ? [
      ' export function total(items) {',
      from === 'total' ? '-  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);' : '   return items.reduce((sum, item) => sum + item.price * item.quantity, 0);',
      ...(from === 'total' ? [`+${to}`] : []),
      ' }',
      ' export function label(value) {',
      from === 'label' ? '-  return `$${value}`;' : '   return `$${value}`;',
      ...(from === 'label' ? [`+${to}`] : []),
      ' }'
    ] : []),
    ''
  ].join('\n'));
  await patch('break-total.patch', 'total', '  return items.reduce((sum, item) => sum + item.price, 0);');
  await patch('break-label.patch', 'label', '  return `USD ${value}`;');
  await patch('break-syntax.patch', 'total', '  return items.reduce((sum, item) => sum + , 0);');
  git('add', '-A');
  git('commit', '-qm', 'fixture');
  return { directory, git };
}

function config(overrides = {}) {
  return {
    version: 1,
    name: 'total multiplies price by quantity',
    test: { command: ['node', '--test', 'price.test.mjs'], fixed_paths: ['price.test.mjs'], timeout_ms: 30000 },
    intended_failure: 'Expected values to be strictly equal',
    defect: { kind: 'patch', patch: 'break-total.patch' },
    durability: 'durable',
    ...overrides
  };
}

const env = { PATH: process.env.PATH };

test('caught: the test passes on working code, fails at the right line on broken code, passes again once restored, and nothing is left behind', async () => {
  const { directory, git } = await fixture();
  const record = await proveRegression(directory, config(), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'caught', record.reason);
  assert.deepEqual(record.runs.map(run => [run.phase, run.result.status]), [['working', 'passed'], ['working', 'passed'], ['broken', 'failed'], ['restored', 'passed']]);
  assert.equal(record.runs[2].intended_failure_observed, true);
  assert.deepEqual(record.cleanup, { worktrees_removed: true, original_checkout_unchanged: true });
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1);
});

test('missed: a defect the test does not observe is reported as missed', async () => {
  const { directory } = await fixture();
  const record = await proveRegression(directory, config({ defect: { kind: 'patch', patch: 'break-label.patch' } }), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'missed');
});

// A test that needs an installed dependency (like a browser test needing
// Playwright) skips when it cannot resolve it from the directory it runs in.
async function dependencyFixture({ installed }) {
  const fixtureRepo = await fixture();
  const { directory, git } = fixtureRepo;
  await writeFile(join(directory, 'price-dep.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import { createRequire } from 'node:module';",
    "import { join } from 'node:path';",
    "import test from 'node:test';",
    "import { total } from './price.mjs';",
    "let found = true;",
    "try { createRequire(join(process.cwd(), 'noop.js')).resolve('fake-browser'); } catch { found = false; }",
    "test('total multiplies price by quantity', { skip: found ? false : 'fake-browser is not installed' }, () => {",
    '  assert.equal(total([{ price: 3, quantity: 2 }]), 6);',
    '});',
    ''
  ].join('\n'));
  await writeFile(join(directory, '.gitignore'), '.r8stack/\nnode_modules/\n');
  git('add', '-A');
  git('commit', '-qm', 'dependency test');
  if (installed) {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(directory, 'node_modules', 'fake-browser'), { recursive: true });
    await writeFile(join(directory, 'node_modules', 'fake-browser', 'package.json'), '{"name":"fake-browser","main":"index.js"}');
    await writeFile(join(directory, 'node_modules', 'fake-browser', 'index.js'), 'module.exports = {};');
  }
  return fixtureRepo;
}
const dependencyConfig = () => config({ test: { command: ['node', '--test', 'price-dep.test.mjs'], fixed_paths: ['price-dep.test.mjs'], timeout_ms: 30000 } });

test('a dependency installed in the repository is reachable from the proof worktrees, so a browser-style test runs and catches the defect', async () => {
  const { directory, git } = await dependencyFixture({ installed: true });
  const record = await proveRegression(directory, dependencyConfig(), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'caught', record.reason);
  assert.deepEqual(record.cleanup, { worktrees_removed: true, original_checkout_unchanged: true });
  assert.equal(git('status', '--porcelain').trim(), '');
});

test('inconclusive, never missed: a test that skipped because a dependency is missing proves nothing', async () => {
  const { directory } = await dependencyFixture({ installed: false });
  const record = await proveRegression(directory, dependencyConfig(), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'inconclusive');
  assert.match(record.reason, /no passing test/);
});

test('inconclusive: a syntax error is a setup failure, not a caught regression', async () => {
  const { directory } = await fixture();
  const record = await proveRegression(directory, config({ defect: { kind: 'patch', patch: 'break-syntax.patch' } }), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'inconclusive');
  assert.match(record.reason, /not with the intended assertion/);
});

test('inconclusive: a flaky baseline cannot establish proof', async () => {
  const { directory, git } = await fixture();
  await writeFile(join(directory, 'flaky.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import { existsSync, writeFileSync } from 'node:fs';",
    "import test from 'node:test';",
    "test('passes once', () => { const seen = existsSync('.seen'); writeFileSync('.seen', ''); assert.equal(seen, false); });",
    ''
  ].join('\n'));
  git('add', 'flaky.test.mjs');
  git('commit', '-qm', 'flaky');
  const record = await proveRegression(directory, config({ test: { command: ['node', '--test', 'flaky.test.mjs'], fixed_paths: ['flaky.test.mjs'] } }), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'inconclusive');
  assert.match(record.reason, /unstable/);
  assert.equal(record.cleanup.worktrees_removed, true);
});

test('inconclusive: the planted bug may not change the test files themselves', async () => {
  const { directory, git } = await fixture();
  await writeFile(join(directory, 'weaken-test.patch'), [
    '--- a/price.test.mjs', '+++ b/price.test.mjs', '@@ -5 +5 @@',
    '-  assert.equal(total([{ price: 3, quantity: 2 }]), 6);',
    '+  assert.ok(true);',
    ''
  ].join('\n'));
  git('add', '-A');
  git('commit', '-qm', 'weaken');
  const record = await proveRegression(directory, config({ defect: { kind: 'patch', patch: 'weaken-test.patch' } }), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'inconclusive');
  assert.match(record.reason, /fixed test inputs/);
});

test('the broken version is tested with the exact test files from the working version', async () => {
  const { directory, git } = await fixture();
  const working = git('rev-parse', 'HEAD').trim();
  git('apply', 'break-total.patch');
  // The defect revision also carries an older, weaker test; the proof must not use it.
  await writeFile(join(directory, 'price.test.mjs'), "import test from 'node:test';\ntest('nothing', () => {});\n");
  git('commit', '-qam', 'introduce defect');
  const broken = git('rev-parse', 'HEAD').trim();
  git('checkout', '-q', working);
  const record = await proveRegression(directory, config({ defect: { kind: 'revision', revision: broken } }), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'caught', record.reason);
});

test('untestable cases are recorded without running anything', async () => {
  const { directory } = await fixture();
  const record = await proveRegression(directory, config({ untestable_reason: 'requires the production payment provider' }), join(directory, '.r8stack'), env);
  assert.deepEqual([record.classification, record.runs.length], ['untestable', 0]);
});

test('removing a long-lived test needs a reason and proof that another test covers it; nothing is deleted', () => {
  assert.equal(assessTestRemoval({ durability: 'durable', rationale: 'superseded' }).allowed, false);
  assert.equal(assessTestRemoval({ durability: 'durable', rationale: 'superseded', replacementProof: { classification: 'caught' } }).allowed, true);
  assert.equal(assessTestRemoval({ durability: 'temporary' }).allowed, false);
  assert.equal(assessTestRemoval({ durability: 'temporary', rationale: 'migration finished' }).allowed, true);
  assert.ok(validateProofConfig({ version: 1 }).length > 3);
});

test('the CLI reports a caught proof with exit code 0', async () => {
  const { directory } = await fixture();
  await writeFile(join(directory, 'proof.json'), JSON.stringify(config()));
  const result = spawnSync(process.execPath, [cli, 'proof', '--config', 'proof.json'], { cwd: directory, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /broken\s+failed \(intended assertion\)/);
  assert.match(result.stderr, /result: caught/);
});

// Stryker reuse: the fixture report was written by a real StrykerJS 10.1.1 run
// (command runner, `node --test price.test.mjs`) on exactly this price.mjs.
const strykerReport = join(import.meta.dirname, 'fixtures', 'stryker', 'price-mutation.json');

async function strykerFixture() {
  const repo = await fixture();
  await copyFile(strykerReport, join(repo.directory, 'mutation.json'));
  repo.git('add', 'mutation.json');
  repo.git('commit', '-qm', 'stryker report');
  return repo;
}

test('Stryker report: a change Stryker says was caught is proven caught at the right line, and both agree', async () => {
  const { directory, git } = await strykerFixture();
  const record = await proveRegression(directory, config({ defect: { kind: 'stryker', report: 'mutation.json', mutant: '2' } }), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'caught', record.reason);
  assert.deepEqual(record.stryker, { mutant: '2', file: 'price.mjs', mutator: 'ArithmeticOperator', replacement: 'sum - item.price * item.quantity', status: 'Killed', agrees: true });
  assert.deepEqual(record.cleanup, { worktrees_removed: true, original_checkout_unchanged: true });
  assert.equal(git('status', '--porcelain').trim(), '');
});

test('Stryker report: a change Stryker says survived is proven missed', async () => {
  const { directory } = await strykerFixture();
  const record = await proveRegression(directory, config({ defect: { kind: 'stryker', report: 'mutation.json', mutant: '5' } }), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'missed');
  assert.equal(record.stryker.agrees, true);
});

test('Stryker report: "caught" by the wrong failure is inconclusive, and the disagreement is recorded', async () => {
  const { directory } = await strykerFixture();
  const record = await proveRegression(directory, config({ intended_failure: 'label must start with a dollar sign', defect: { kind: 'stryker', report: 'mutation.json', mutant: '2' } }), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'inconclusive');
  assert.equal(record.stryker.agrees, false);
});

test('Stryker report: a report made for different code is outdated, and nothing is changed', async () => {
  const { directory, git } = await strykerFixture();
  await writeFile(join(directory, 'price.mjs'), 'export function total(items) { return items.reduce((sum, item) => sum + item.price * item.quantity, 0); }\nexport function label(value) { return "$" + value; }\n');
  git('commit', '-qam', 'reformat');
  const record = await proveRegression(directory, config({ defect: { kind: 'stryker', report: 'mutation.json', mutant: '2' } }), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'inconclusive');
  assert.match(record.reason, /report is stale/);
  assert.equal(record.runs.filter(run => run.phase === 'broken').length, 0);
});

test('Stryker report: a change inside a test file is rejected', async () => {
  const { directory } = await strykerFixture();
  const record = await proveRegression(directory, config({ test: { command: ['node', '--test', 'price.test.mjs'], fixed_paths: ['price.test.mjs', 'price.mjs'] }, defect: { kind: 'stryker', report: 'mutation.json', mutant: '2' } }), join(directory, '.r8stack'), env);
  assert.equal(record.classification, 'inconclusive');
  assert.match(record.reason, /fixed test input/);
});

test('Stryker report: each change lands exactly where Stryker reported it, and changes can be listed by status', async () => {
  const report = await readStrykerReport(strykerReport);
  const { source, mutant } = findMutant(report, '3');
  assert.match(applyMutant(source, mutant), /sum \+ item\.price \/ item\.quantity, 0\)/);
  assert.deepEqual(listMutants(report, ['survived']).map(item => item.id), ['4', '5']);
  assert.ok(validateStrykerReport({ schemaVersion: '1.0', files: { '/abs.js': { source: '', mutants: [] } } }).some(v => v.includes('relative')));
});

test('a refactor that keeps behavior must pass; a test that fails it is checking how the code is written, not what it does', async () => {
  const { directory, git } = await fixture();
  await writeFile(join(directory, 'refactor-total.patch'), [
    '--- a/price.mjs', '+++ b/price.mjs', '@@ -1,3 +1,5 @@',
    ' export function total(items) {',
    '-  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);',
    '+  let sum = 0;',
    '+  for (const item of items) sum += item.price * item.quantity;',
    '+  return sum;',
    ' }',
    ''
  ].join('\n'));
  await writeFile(join(directory, 'implementation.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import test from 'node:test';",
    "import { total } from './price.mjs';",
    "test('total multiplies price by quantity', () => {",
    '  assert.equal(total([{ price: 3, quantity: 2 }]), 6);',
    '  assert.match(total.toString(), /reduce/);',
    '});',
    ''
  ].join('\n'));
  git('add', '-A');
  git('commit', '-qm', 'variants');
  const variants = [{ name: 'loop instead of reduce', patch: 'refactor-total.patch' }];
  const behavioral = await proveRegression(directory, config({ valid_variants: variants }), join(directory, '.r8stack'), env);
  assert.equal(behavioral.classification, 'caught', behavioral.reason);
  assert.deepEqual(behavioral.variants, [{ name: 'loop instead of reduce', accepted: true }]);
  assert.deepEqual(behavioral.runs.map(run => run.phase), ['working', 'working', 'broken', 'restored', 'variant']);
  const pinned = await proveRegression(directory, config({ test: { command: ['node', '--test', 'implementation.test.mjs'], fixed_paths: ['implementation.test.mjs'] }, valid_variants: variants }), join(directory, '.r8stack'), env);
  assert.equal(pinned.classification, 'inconclusive');
  assert.match(pinned.reason, /rejects valid variant "loop instead of reduce"/);
  assert.equal(pinned.cleanup.original_checkout_unchanged, true);
});

// A test that runs normally except on its nth run, where it skips, exits
// early or is not registered at all: runs 1-2 are the baseline, run 3 the
// broken version, run 4 the restored version, run 5 the first valid variant.
async function skipOnRunFixture() {
  const fixtureRepo = await fixture();
  const { directory, git } = fixtureRepo;
  await writeFile(join(directory, 'counted.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "import test from 'node:test';",
    "import { total } from './price.mjs';",
    "const counter = process.env.PROOF_COUNTER;",
    "const run = Number(readFileSync(counter, 'utf8') || '0') + 1;",
    "writeFileSync(counter, String(run));",
    "if (run === Number(process.env.EXIT_ON_RUN)) process.exit(0);",
    "if (run !== Number(process.env.DROP_ON_RUN)) test('total multiplies price by quantity', { skip: run === Number(process.env.SKIP_ON_RUN) ? 'dependency vanished' : false }, () => {",
    '  assert.equal(total([{ price: 3, quantity: 2 }]), 6);',
    '});',
    "test('an empty cart costs nothing', () => assert.equal(total([]), 0));",
    ''
  ].join('\n'));
  await writeFile(join(directory, 'refactor-total.patch'), [
    '--- a/price.mjs', '+++ b/price.mjs', '@@ -1,3 +1,5 @@',
    ' export function total(items) {',
    '-  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);',
    '+  let sum = 0;',
    '+  for (const item of items) sum += item.price * item.quantity;',
    '+  return sum;',
    ' }',
    ''
  ].join('\n'));
  git('add', '-A');
  git('commit', '-qm', 'counted test');
  return fixtureRepo;
}

test('inconclusive: a restored run or a valid variant that skipped its test proves nothing', async () => {
  const proofConfig = config({ test: { command: ['node', '--test', 'counted.test.mjs'], fixed_paths: ['counted.test.mjs'], timeout_ms: 30000 }, valid_variants: [{ name: 'loop instead of reduce', patch: 'refactor-total.patch' }] });
  for (const [skipOn, phase] of [[4, 'restored'], [5, 'valid variant']]) {
    const { directory } = await skipOnRunFixture();
    const counter = join(await mkdtemp(join(tmpdir(), 'r8-proof-counter-')), 'runs');
    await writeFile(counter, '0');
    const record = await proveRegression(directory, proofConfig, join(directory, '.r8stack'), { ...env, PROOF_COUNTER: counter, SKIP_ON_RUN: String(skipOn) });
    assert.equal(record.classification, 'inconclusive', `${phase}: ${record.reason}`);
    assert.match(record.reason, /skipped|no passing test|fewer tests/, phase);
  }
  const { directory } = await skipOnRunFixture();
  const counter = join(await mkdtemp(join(tmpdir(), 'r8-proof-counter-')), 'runs');
  await writeFile(counter, '0');
  const record = await proveRegression(directory, proofConfig, join(directory, '.r8stack'), { ...env, PROOF_COUNTER: counter, SKIP_ON_RUN: '0' });
  assert.equal(record.classification, 'caught', record.reason);
});

test('inconclusive: a later run that exits cleanly without printing any test result proves nothing', async () => {
  // Run the file directly, not under --test: an early exit then prints nothing at all.
  const proofConfig = config({ test: { command: ['node', 'counted.test.mjs'], fixed_paths: ['counted.test.mjs'], timeout_ms: 30000 }, valid_variants: [{ name: 'loop instead of reduce', patch: 'refactor-total.patch' }] });
  for (const [exitOn, phase] of [[3, 'broken'], [4, 'restored'], [5, 'valid variant']]) {
    const { directory } = await skipOnRunFixture();
    const counter = join(await mkdtemp(join(tmpdir(), 'r8-proof-counter-')), 'runs');
    await writeFile(counter, '0');
    const record = await proveRegression(directory, proofConfig, join(directory, '.r8stack'), { ...env, PROOF_COUNTER: counter, SKIP_ON_RUN: '0', EXIT_ON_RUN: String(exitOn) });
    assert.equal(record.classification, 'inconclusive', `${phase}: ${record.reason}`);
    assert.match(record.reason, /no test result/, phase);
  }
});

test('inconclusive, never missed: a broken run that passes with fewer tests than the baseline did not run the test that matters', async () => {
  const proofConfig = config({ test: { command: ['node', '--test', 'counted.test.mjs'], fixed_paths: ['counted.test.mjs'], timeout_ms: 30000 } });
  const { directory } = await skipOnRunFixture();
  const counter = join(await mkdtemp(join(tmpdir(), 'r8-proof-counter-')), 'runs');
  await writeFile(counter, '0');
  const record = await proveRegression(directory, proofConfig, join(directory, '.r8stack'), { ...env, PROOF_COUNTER: counter, SKIP_ON_RUN: '0', DROP_ON_RUN: '3' });
  assert.equal(record.classification, 'inconclusive', record.reason);
  assert.match(record.reason, /the broken version ran fewer tests \(1\) than the working baseline \(2\)/);
});

test("the CLI lists Stryker's changes by status", () => {
  const result = spawnSync(process.execPath, [cli, 'mutants', '--report', strykerReport, '--status', 'Survived'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n').map(line => line.trim().split(/\s+/).slice(0, 3)), [['4', 'Survived', 'price.mjs:4'], ['5', 'Survived', 'price.mjs:5']]);
});

test('every example proof names a test that still exists, so a renamed test cannot turn a proof inconclusive', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const root = join(import.meta.dirname, '..');
  const directories = ['examples/regression-proof', 'examples/regression-proof/stryker'];
  let checked = 0;
  for (const directory of directories) {
    for (const name of (await readdir(join(root, directory))).filter(file => file.endsWith('.proof.json'))) {
      const config = JSON.parse(await readFile(join(root, directory, name), 'utf8'));
      const match = /^not ok \\d\+ - (.+)$/.exec(config.intended_failure);
      if (match === null) continue;
      const testFile = config.test.command.find(part => /\.test\.mjs$/.test(part));
      const source = await readFile(join(root, testFile), 'utf8');
      const names = [...source.matchAll(/^test\('((?:[^'\\]|\\.)*)'/gm)].map(found => found[1]);
      const pattern = new RegExp(`^${match[1]}`);
      assert.ok(names.some(testName => pattern.test(testName)), `${directory}/${name}: no test in ${testFile} matches "${match[1]}"`);
      checked += 1;
    }
  }
  assert.ok(checked >= 5, `only ${checked} proofs checked`);
});
