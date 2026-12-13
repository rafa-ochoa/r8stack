import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { checkContract, contractHash, discoverRoutes, pathsChangedSince, proposeContract, validateContract } from '../src/contract.ts';

const root = join(import.meta.dirname, '..');
const cliPath = join(root, 'bin/r8stack.ts');
const example = JSON.parse(await readFile(join(root, 'examples/contract/r8stack.contract.json'), 'utf8'));
const verifyConfig = JSON.parse(await readFile(join(root, 'examples/contract/r8stack.verify.json'), 'utf8'));
const requirements = JSON.parse(await readFile(join(root, 'examples/requirements/export-csv.json'), 'utf8'));
const clone = value => structuredClone(value);
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const NOW = new Date('2026-12-10T12:00:00Z');

function approve(contract, by = 'Rafa Ochoa') {
  const copy = clone(contract);
  delete copy.approved;
  return { ...copy, approved: { by, at: '2026-12-10', sha256: contractHash(copy) } };
}
function receipt({ revision = HEAD, created = '2026-12-10T11:00:00Z', checks = {}, criteria = [], source = 'runner', dirty = false } = {}) {
  return {
    format: 'r8stack-evidence/v1', source, producer: { name: 'r8stack-verify', version: '0.1.0' }, revision, dirty, created_at: created,
    environment: { platform: 'linux', arch: 'x64', node: 'v22', ci: true },
    checks: verifyConfig.checks.filter(check => checks[check.id] !== undefined).map(check => ({
      id: check.id, command: check.command, status: checks[check.id], exit_code: checks[check.id] === 'passed' ? 0 : 1,
      started_at: created, finished_at: created, duration_ms: 1, artifacts: [], ...(checks[check.id] === 'passed' || checks[check.id] === 'failed' ? {} : { reason: 'not run' })
    })),
    ...(criteria.length > 0 ? { criteria } : {})
  };
}
const allPassed = { lint: 'passed', tests: 'passed', 'export-e2e': 'passed' };
const criterion = { id: 'CAP-EXPORT-CSV.AC-2', expected: 'A request for another person\'s export returns 403.', verifiers: ['export-e2e'], artifacts: [], status: 'passed' };
const feasibilityPass = [{ capability: 'CAP-RECORD-BACKGROUND', gate: 'PASS', revision: HEAD, evaluated_at: '2026-12-09T12:00:00Z' }];
function run(overrides = {}) {
  const contract = approve(example);
  return checkContract({
    head: contract, base: contract, headRevision: HEAD,
    receipts: [receipt({ checks: allPassed, criteria: [criterion] })],
    verifyConfig, changedFiles: [{ path: 'src/settings/page.tsx', added_lines: [] }],
    changedSince: () => [], authors: ['Dev Person'], feasibility: feasibilityPass, now: NOW, ...overrides
  });
}
const cap = (result, id) => result.capabilities.find(item => item.id === id);

test('the example contract is valid; every proof present and current passes', () => {
  assert.deepEqual(validateContract(example, { verifyConfig }), []);
  const result = run();
  assert.equal(result.outcome, 'PASS', JSON.stringify(result.blockers));
  assert.equal(result.lane, 'medium');
  assert.deepEqual(cap(result, 'CAP-RECORD-BACKGROUND').environments.map(env => env.status), ['passed', 'passed', 'unsupported']);
});

test('missing proof blocks a critical capability and is reported as untested, not unsupported', () => {
  const result = run({ feasibility: [] });
  assert.equal(result.outcome, 'BLOCKED');
  assert.equal(cap(result, 'CAP-RECORD-BACKGROUND').gate, 'BLOCKED');
  assert.deepEqual(cap(result, 'CAP-RECORD-BACKGROUND').environments.map(env => env.status), ['untested', 'untested', 'unsupported']);
});

test('inconclusive or failed critical proof blocks; an optional one only makes the result inconclusive', () => {
  assert.equal(run({ feasibility: [{ capability: 'CAP-RECORD-BACKGROUND', gate: 'INCONCLUSIVE' }] }).outcome, 'BLOCKED');
  const contract = approve({ ...clone(example), capabilities: example.capabilities.filter(item => item.id === 'CAP-WAVEFORM'), compatibility: [] });
  const result = run({ head: contract, base: contract, receipts: [receipt({ checks: { lint: 'passed', tests: 'inconclusive', 'export-e2e': 'passed' } })] });
  assert.equal(cap(result, 'CAP-WAVEFORM').gate, 'INCONCLUSIVE');
  assert.equal(result.outcome, 'BLOCKED', 'the lane still requires tests to pass');
});

test('scoped invalidation: an older proof survives unrelated changes and goes stale when its paths change', () => {
  const old = receipt({ revision: OLD, checks: allPassed, criteria: [criterion] });
  const current = receipt({ checks: { lint: 'passed', tests: 'passed' } });
  const unrelated = run({ receipts: [current, old], changedSince: () => ['src/recorder/index.ts'] });
  assert.equal(cap(unrelated, 'CAP-EXPORT-CSV').gate, 'PASS', JSON.stringify(cap(unrelated, 'CAP-EXPORT-CSV')));
  const touched = run({ receipts: [current, old], changedSince: () => ['src/export/csv.ts'] });
  assert.equal(cap(touched, 'CAP-EXPORT-CSV').gate, 'BLOCKED');
  assert.match(cap(touched, 'CAP-EXPORT-CSV').environments[0].reasons.join(), /src\/export\/csv.ts changed since the proof/);
  const aged = run({ receipts: [receipt({ checks: allPassed, criteria: [criterion], created: '2026-10-01T00:00:00Z' })] });
  assert.equal(cap(aged, 'CAP-EXPORT-CSV').environments[0].status, 'stale');
});

test('mismatched proof: a receipt that ran a different command than the allowlist does not count', () => {
  const tampered = receipt({ checks: allPassed, criteria: [criterion] });
  tampered.checks.find(check => check.id === 'export-e2e').command = ['node', '-e', 'process.exit(0)'];
  const result = run({ receipts: [tampered] });
  assert.equal(cap(result, 'CAP-EXPORT-CSV').environments[0].status, 'mismatched');
  assert.equal(result.outcome, 'BLOCKED');
});

test('agent-reported or dirty-tree evidence is never a pass', () => {
  for (const options of [{ source: 'agent-reported' }, { dirty: true }]) {
    const result = run({ receipts: [receipt({ checks: allPassed, criteria: [criterion], ...options })] });
    assert.equal(cap(result, 'CAP-EXPORT-CSV').environments[0].status, 'inconclusive');
    assert.equal(result.outcome, 'BLOCKED');
  }
});

test('an exception must be approved by a person, expire, and never reads as a pass', () => {
  const withException = clone(example);
  withException.exceptions = [{ id: 'EX-1', capability: 'CAP-RECORD-BACKGROUND', environment: 'ios-safari-home-screen', reason: 'Device lab booked for next week', approved_by: 'Rafa Ochoa', approved_at: '2026-12-09', expires_at: '2026-12-20' }];
  const contract = approve(withException);
  const result = run({ head: contract, base: contract, feasibility: [] });
  assert.deepEqual(cap(result, 'CAP-RECORD-BACKGROUND').environments.map(env => env.status), ['excepted', 'untested', 'unsupported']);
  assert.equal(result.outcome, 'BLOCKED', 'android still has no proof');
  const expired = clone(withException);
  expired.exceptions[0].expires_at = '2026-12-10';
  assert.equal(cap(run({ head: approve(expired), base: approve(expired), feasibility: [], now: new Date('2026-12-11') }), 'CAP-RECORD-BACKGROUND').environments[0].status, 'untested');
  const longOne = clone(withException);
  longOne.exceptions[0].expires_at = '2027-12-01';
  longOne.exceptions[0].approved_by = 'claude';
  const violations = validateContract(longOne, { verifyConfig });
  assert.ok(violations.some(item => item.includes('approved by an agent')));
  assert.ok(violations.some(item => item.includes('must expire within')));
});

test('the implementer cannot loosen the contract to pass its own change', () => {
  const base = approve(example);
  const loosened = clone(example);
  loosened.capabilities = loosened.capabilities.filter(item => item.id !== 'CAP-RECORD-BACKGROUND');
  loosened.version = 4;
  const selfApproved = approve(loosened, 'Dev Person');
  const result = run({ head: selfApproved, base, feasibility: [] });
  assert.equal(result.contract.source, 'base');
  assert.equal(result.outcome, 'BLOCKED');
  assert.ok(result.blockers.some(item => item.includes('the author of this change approved the contract it changes')));
  const edited = { ...approve(example), version: 4 };
  assert.ok(run({ head: edited, base }).blockers.some(item => item.includes('changed after it was approved')));
  const ownerApproved = approve(loosened, 'Rafa Ochoa');
  assert.equal(run({ head: ownerApproved, base, feasibility: [] }).contract.source, 'head');
  assert.ok(run({ head: null, base }).blockers.some(item => item.includes('deletes the contract')));
});

test('risk lanes: a critical path or unknown risk needs every check, rollback evidence and human approval', () => {
  const result = run({ changedFiles: [{ path: 'src/export/csv.ts', added_lines: [] }], receipts: [receipt({ checks: { lint: 'passed', tests: 'passed' }, criteria: [] })] });
  assert.equal(result.lane, 'high');
  assert.equal(result.human_approval, 'required');
  assert.ok(result.blockers.some(item => item.startsWith('high lane requires check:export-e2e: untested')));
  const review = JSON.parse(execFileSync('cat', [join(root, 'examples/review/r8stack.review.json')], { encoding: 'utf8' }));
  const unknown = run({ reviewConfig: review, changedFiles: [{ path: 'lib/mystery.ts', added_lines: [] }] });
  assert.equal(unknown.lane, 'high');
  const lowRisk = run({ reviewConfig: review, changedFiles: [{ path: 'docs/readme.md', added_lines: [] }] });
  assert.equal(lowRisk.lane, 'low');
  assert.equal(lowRisk.human_approval, 'not required');
});

test('no lane may drop the tests, and experience criteria apply only where relevant', () => {
  const weak = clone(example);
  weak.risk.lanes.low.required_checks = ['lint'];
  weak.capabilities[0].experience = weak.capabilities[0].experience.filter(item => item.aspect !== 'recovery');
  weak.capabilities[2].experience = [{ aspect: 'feedback', expected: 'x', proof: 'check:tests' }];
  const violations = validateContract(weak, { verifyConfig });
  assert.ok(violations.includes('risk.lanes.low drops tests; test and security checks stay required in every lane'));
  assert.ok(violations.some(item => item.includes('needs an experience criterion for recovery')));
  assert.ok(violations.some(item => item.includes('only apply to surface ui')));
});

test('a critical capability with a candidate architecture needs feasibility proof; secrets are rejected', () => {
  const contract = clone(example);
  contract.capabilities[1].proofs = [{ ref: 'check:tests' }];
  contract.project = 'app token=ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  const violations = validateContract(contract, { verifyConfig });
  assert.ok(violations.some(item => item.includes('needs proof feasibility:CAP-RECORD-BACKGROUND')));
  assert.ok(violations.some(item => item.includes('secret-like')));
});

test('proposal: built from scripts, routes, journeys and requirements; commands validated; secrets redacted; unapproved', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'r8stack-contract-'));
  try {
    await mkdir(join(dir, 'app/settings'), { recursive: true });
    await mkdir(join(dir, 'app/(marketing)/about'), { recursive: true });
    await writeFile(join(dir, 'app/page.tsx'), '');
    await writeFile(join(dir, 'app/settings/page.tsx'), '');
    await writeFile(join(dir, 'app/(marketing)/about/page.tsx'), '');
    const routes = await discoverRoutes(dir);
    assert.deepEqual(routes.map(route => route.path), ['/', '/about', '/settings']);
    const proposal = proposeContract({
      project: 'demo',
      packageJson: { scripts: { test: 'node --test' } },
      verifyConfig: { version: 1, checks: [{ id: 'tests', command: ['pnpm', 'run', 'test'] }, { id: 'lint', command: ['pnpm', 'run', 'lint'] }, { id: 'e2e', command: ['node', 'e2e/run.mjs'], flows: ['export-csv'] }] },
      routes,
      featureMap: { flows: [{ id: 'export-csv', outcome: 'Export works with Bearer abcdefghijklmnopqrstuvwxyz', criticality: 'high' }] },
      requirements,
      files: () => false
    });
    assert.deepEqual(proposal.problems, ['check lint: pnpm script "lint" does not exist in package.json', 'check e2e: e2e/run.mjs does not exist']);
    assert.equal(proposal.contract.approved, undefined);
    assert.equal(proposal.contract.version, 1);
    assert.deepEqual(proposal.contract.capabilities.map(item => [item.id, item.criticality, item.provenance.source]), [['CAP-EXPORT-CSV', 'critical', 'requirements']]);
    assert.deepEqual(proposal.contract.capabilities[0].proofs.map(item => item.ref), ['criterion:CAP-EXPORT-CSV.AC-1', 'criterion:CAP-EXPORT-CSV.AC-2', 'check:e2e']);
    assert.ok(!JSON.stringify(proposal.contract).includes('abcdefghijklmnopqrstuvwxyz'));
    assert.ok(proposal.notes.some(note => note.includes('route /about')));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('r8stack contract end to end in a git repository: proposal blocks, approval by a person passes, and the result is the same under Claude Code, Codex or no agent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'r8stack-contract-e2e-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  const env = extra => { const base = { ...process.env }; for (const name of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'CODEX_CI']) delete base[name]; return { ...base, ...extra }; };
  const cli = (args, extra = {}) => spawnSync(process.execPath, [cliPath, ...args], { cwd: dir, encoding: 'utf8', env: env(extra) });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'dev@example.invalid');
    git('config', 'user.name', 'Dev Person');
    await mkdir(join(dir, 'test'));
    await writeFile(join(dir, 'test/ok.test.mjs'), "import test from 'node:test';\ntest('ok', () => {});\n");
    await writeFile(join(dir, '.gitignore'), '.r8stack/\n');
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { test: 'node --test' } }));
    await writeFile(join(dir, 'r8stack.verify.json'), JSON.stringify({ version: 1, checks: [{ id: 'tests', command: ['node', '--test', 'test/ok.test.mjs'] }] }));
    await writeFile(join(dir, 'feature-map.json'), JSON.stringify({ flows: [{ id: 'smoke', outcome: 'The app starts', criticality: 'high' }] }));
    const init = cli(['contract', 'init', '--feature-map', 'feature-map.json']);
    assert.equal(init.status, 0, init.stderr);
    const proposal = JSON.parse(await readFile(join(dir, 'r8stack.contract.json'), 'utf8'));
    proposal.capabilities[0].proofs = [{ ref: 'check:tests' }];
    proposal.capabilities[0].freshness.invalidate_on = ['test/**'];
    await writeFile(join(dir, 'r8stack.contract.json'), JSON.stringify(proposal, null, 2));
    git('add', '.');
    git('commit', '-qm', 'proposal');
    git('branch', 'base');
    const verify = cli(['verify', '--json']);
    assert.equal(verify.status, 0, verify.stderr);
    const unapproved = cli(['contract', 'check', '--base', 'base']);
    assert.equal(unapproved.status, 1);
    assert.match(unapproved.stdout, /NOT approved/);
    assert.equal(cli(['contract', 'approve', '--by', 'Rafa Ochoa'], { CLAUDECODE: '1' }).status, 3, 'an agent session cannot approve');
    const approved = cli(['contract', 'approve', '--by', 'Rafa Ochoa']);
    assert.equal(approved.status, 0, approved.stderr);
    git('commit', '-qam', 'approve contract');
    git('branch', '-f', 'base');
    const fresh = cli(['verify', '--json']);
    assert.equal(fresh.status, 0, fresh.stderr);
    const outputs = [{}, { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' }, { CODEX_SANDBOX: 'seatbelt', CODEX_THREAD_ID: 't-1' }].map(extra => cli(['contract', 'check', '--base', 'base', '--json'], extra));
    for (const output of outputs) assert.equal(output.status, 0, output.stdout + output.stderr);
    assert.equal(outputs[1].stdout, outputs[0].stdout);
    assert.equal(outputs[2].stdout, outputs[0].stdout);
    assert.equal(JSON.parse(outputs[0].stdout).outcome, 'PASS');
    // A change that keeps the contract but loosens the check's command is judged with the base config.
    git('checkout', '-q', '-b', 'loosen');
    await writeFile(join(dir, 'r8stack.verify.json'), JSON.stringify({ version: 1, checks: [{ id: 'tests', command: ['node', '-e', '0'] }] }));
    git('commit', '-qam', 'loosen the tests check');
    assert.equal(cli(['verify', '--json']).status, 0);
    const loosened = cli(['contract', 'check', '--base', 'base', '--json']);
    assert.notEqual(JSON.parse(loosened.stdout).outcome, 'PASS', loosened.stdout);
    assert.ok(JSON.parse(loosened.stdout).required.some(item => item.status === 'mismatched'), loosened.stdout);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('an invariant proves a capability only when it is enforced and its command ran as a receipt check', () => {
  const registry = { format: 'r8stack-invariants/v1', rules: [
    { id: 'export.no-other-users', status: 'enforced', verifier: { kind: 'command', command: ['node', '--test', 'e2e/export.test.mjs'] } },
    { id: 'export.csv-escaping', status: 'shadow', verifier: { kind: 'command', command: ['node', 'lint.mjs'] } }
  ] };
  const contract = clone(example);
  contract.capabilities[0].proofs = [{ ref: 'invariant:export.no-other-users' }];
  contract.capabilities[2].proofs = [{ ref: 'invariant:export.csv-escaping' }];
  const result = run({ head: approve(contract), base: approve(contract), registry });
  assert.equal(cap(result, 'CAP-EXPORT-CSV').gate, 'PASS');
  assert.equal(cap(result, 'CAP-WAVEFORM').environments[0].status, 'inconclusive');
  assert.match(cap(result, 'CAP-WAVEFORM').environments[0].reasons[0], /only an enforced command rule proves anything/);
});

test('paths with accents come back as written, so a glob still matches them and an older proof goes stale', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'r8-contract-paths-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  await mkdir(join(directory, 'src'));
  await writeFile(join(directory, 'src', 'café.ts'), 'export const a = 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'one');
  const first = git('rev-parse', 'HEAD');
  await writeFile(join(directory, 'src', 'café.ts'), 'export const a = 2;\n');
  git('commit', '-qam', 'two');
  assert.deepEqual(pathsChangedSince(directory, first, 'HEAD'), ['src/café.ts']);
});

test('a feasibility PASS has an age: an old or undated one is stale, and contradictory reports do not pass', () => {
  const statuses = result => cap(result, 'CAP-RECORD-BACKGROUND').environments.map(env => env.status);
  const pass = feasibilityPass[0];
  // The capability allows 14 days; this report is from 2020.
  const old = run({ feasibility: [{ ...pass, evaluated_at: '2020-01-01T00:00:00Z' }] });
  assert.notEqual(old.outcome, 'PASS');
  assert.ok(statuses(old).includes('stale'), JSON.stringify(statuses(old)));
  const undated = run({ feasibility: [{ ...pass, evaluated_at: undefined }] });
  assert.notEqual(undated.outcome, 'PASS');
  // An old PASS listed first must not hide a current BLOCKED.
  const blockedNow = { capability: 'CAP-RECORD-BACKGROUND', gate: 'BLOCKED', revision: HEAD, evaluated_at: '2026-12-10T00:00:00Z' };
  const mixed = run({ feasibility: [{ ...pass, evaluated_at: '2026-12-01T00:00:00Z' }, blockedNow] });
  assert.notEqual(mixed.outcome, 'PASS');
  assert.ok(statuses(mixed).includes('failed'), JSON.stringify(statuses(mixed)));
  // Two reports that disagree with no way to tell which is current prove nothing.
  const tied = run({ feasibility: [pass, { ...blockedNow, evaluated_at: pass.evaluated_at }] });
  assert.notEqual(tied.outcome, 'PASS');
  assert.match(JSON.stringify(cap(tied, 'CAP-RECORD-BACKGROUND')), /disagree/);
  // A report dated in the future is not newer than a current BLOCKED, and never passes on its own.
  const future = run({ feasibility: [blockedNow, { ...pass, evaluated_at: '2099-01-01T00:00:00Z' }] });
  assert.notEqual(future.outcome, 'PASS');
  assert.match(JSON.stringify(cap(future, 'CAP-RECORD-BACKGROUND')), /in the future/);
  assert.notEqual(run({ feasibility: [{ ...pass, evaluated_at: '2099-01-01T00:00:00Z' }] }).outcome, 'PASS');
  // A newer PASS after a fix replaces an older BLOCKED.
  assert.equal(run({ feasibility: [{ ...blockedNow, evaluated_at: '2026-12-01T00:00:00Z' }, pass] }).outcome, 'PASS');
});

test('a receipt dated in the future is not fresh evidence', () => {
  const result = run({ receipts: [receipt({ checks: allPassed, criteria: [criterion], created: '2099-01-01T00:00:00Z' })] });
  assert.notEqual(result.outcome, 'PASS');
  assert.match(JSON.stringify(result.capabilities), /in the future/);
});

test('a feasibility PASS is a proof like any other: it needs a revision and goes stale when its paths change', () => {
  const older = 'b'.repeat(40);
  const statuses = result => cap(result, 'CAP-RECORD-BACKGROUND').environments.map(env => env.status);
  assert.ok(!statuses(run({ feasibility: [{ capability: 'CAP-RECORD-BACKGROUND', gate: 'PASS' }] })).includes('passed'));
  const unrelated = run({ feasibility: [{ ...feasibilityPass[0], revision: older }], changedSince: () => ['README.md'] });
  assert.equal(unrelated.outcome, 'PASS', JSON.stringify(unrelated.blockers));
  const touched = run({ feasibility: [{ ...feasibilityPass[0], revision: older }], changedSince: () => ['src/recorder/session.ts'] });
  assert.notEqual(touched.outcome, 'PASS');
  assert.ok(statuses(touched).includes('stale'), JSON.stringify(statuses(touched)));
});

test('one agent check everywhere: names like ci-bot, deploy bot or my-gpt cannot approve a contract change', () => {
  const base = approve(example);
  const changed = clone(example);
  changed.version = 4;
  for (const by of ['ci-bot', 'deploy bot', 'my-gpt']) {
    const result = run({ head: approve(changed, by), base, feasibility: [] });
    assert.equal(result.contract.source, 'base', by);
    assert.ok(result.blockers.some(item => item.includes('recorded by an agent')), `${by}: ${JSON.stringify(result.blockers)}`);
  }
});

test('an approval that names no one is no approval', () => {
  const base = approve(example);
  const changed = clone(example);
  changed.version = 4;
  const result = run({ head: approve(changed, '  '), base, feasibility: [] });
  assert.equal(result.contract.source, 'base');
  assert.ok(result.blockers.some(item => /names no one|invalid/.test(item)), JSON.stringify(result.blockers));
});
