import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { benchmarkSchedule, blockedFromPublication, publishableCases, seededOrder, summarizeObservations, validateCorpus, wilsonInterval } from '../src/corpus.ts';

const repositoryPath = join(import.meta.dirname, '..');
const sha = 'd'.repeat(40);

function corpusCase(overrides = {}) {
  return {
    id: 'case-a',
    title: 'A defect',
    category: 'layout',
    visibility: 'private',
    repository: 'private://product',
    working_revision: sha,
    defect: { kind: 'revision', revision: 'e'.repeat(40) },
    proof_config: 'proofs/case-a.json',
    acceptance_criteria: ['The layout does not shift after load'],
    holdout: false,
    publication: { permission: 'not-requested' },
    ...overrides
  };
}

test('the published example cases are valid and safe to publish', async () => {
  const manifest = JSON.parse(await readFile(join(repositoryPath, 'examples/benchmark/corpus.json'), 'utf8'));
  assert.deepEqual(validateCorpus(manifest), []);
  assert.deepEqual(blockedFromPublication(manifest), []);
});

test('private cases cannot be published without recorded owner permission', () => {
  const manifest = { format: 'r8stack-defect-corpus/v1', cases: [corpusCase(), corpusCase({ id: 'case-b', publication: { permission: 'granted', approved_by: 'owner', approved_at: '2026-12-05' } })] };
  assert.deepEqual(validateCorpus(manifest), []);
  assert.deepEqual(publishableCases(manifest).map(item => item.id), ['case-b']);
  assert.deepEqual(blockedFromPublication(manifest), [{ id: 'case-a', reason: 'owner permission is not-requested' }]);
  assert.ok(validateCorpus({ ...manifest, cases: [corpusCase({ visibility: 'public' })] }).some(v => v.includes('is public but')));
  assert.ok(validateCorpus({ ...manifest, cases: [corpusCase({ publication: { permission: 'granted' } })] }).some(v => v.includes('who approved')));
  assert.ok(validateCorpus({ ...manifest, cases: [corpusCase({ publication: { permission: 'not-required' } })] }).some(v => v.includes('is private')));
});

test('cases held back for final testing are never published, even with permission', () => {
  const manifest = { format: 'r8stack-defect-corpus/v1', cases: [corpusCase({ holdout: true, publication: { permission: 'granted', approved_by: 'owner', approved_at: '2026-12-05' } })] };
  assert.deepEqual(publishableCases(manifest), []);
  assert.match(blockedFromPublication(manifest)[0].reason, /holdout/);
});

test('runs are shuffled the same way for the same seed, and each side (with and without the skill) runs at least three times', () => {
  const schedule = benchmarkSchedule(['r8stack', 'plain-agent-ci'], ['case-a', 'case-b'], 3, 42);
  assert.equal(schedule.length, 12);
  assert.deepEqual(schedule, benchmarkSchedule(['r8stack', 'plain-agent-ci'], ['case-a', 'case-b'], 3, 42));
  assert.notDeepEqual(schedule, benchmarkSchedule(['r8stack', 'plain-agent-ci'], ['case-a', 'case-b'], 3, 7));
  assert.throws(() => benchmarkSchedule(['r8stack'], ['case-a'], 2, 1), /three runs/);
  for (const runs of [Number.NaN, 3.5, Infinity]) assert.throws(() => benchmarkSchedule(['r8stack'], ['case-a'], runs, 1), /three runs/, String(runs));
  assert.throws(() => benchmarkSchedule(['r8stack'], ['case-a'], 3, Number.NaN), /seed/);
  assert.throws(() => benchmarkSchedule(['r8stack'], [], 3, 1), /at least one case/);
  assert.throws(() => benchmarkSchedule([], ['case-a'], 3, 1), /at least one arm/);
  assert.deepEqual([...seededOrder([1, 2, 3, 4], 9)].sort(), [1, 2, 3, 4]);
});

test('success rates say how many runs they come from and give a confidence range', () => {
  const interval = wilsonInterval(3, 3);
  assert.equal(interval.rate, 1);
  assert.ok(interval.low > 0.4 && interval.low < 0.5, `three of three is weak evidence: ${interval.low}`);
  assert.deepEqual(wilsonInterval(0, 0), { rate: null, low: null, high: null, trials: 0 });
  assert.throws(() => wilsonInterval(4, 3));
});

test('a valid-change case is the denominator for false positives, and inconclusive runs are never dropped', () => {
  const manifest = { format: 'r8stack-defect-corpus/v1', cases: [corpusCase(), corpusCase({ id: 'case-valid', variant: 'valid-change' })] };
  assert.deepEqual(validateCorpus(manifest), []);
  assert.ok(validateCorpus({ ...manifest, cases: [corpusCase({ variant: 'maybe' })] }).some(v => v.includes('variant')));
  const observations = [
    { arm: 'oracle', case: 'case-a', run: 1, classification: 'caught' },
    { arm: 'oracle', case: 'case-a', run: 2, classification: 'caught' },
    { arm: 'oracle', case: 'case-a', run: 3, classification: 'inconclusive' },
    { arm: 'oracle', case: 'case-valid', run: 1, classification: 'missed' },
    { arm: 'oracle', case: 'case-valid', run: 2, classification: 'missed' },
    { arm: 'oracle', case: 'case-valid', run: 3, classification: 'caught' }
  ];
  const { oracle } = summarizeObservations(manifest, observations);
  assert.equal(oracle.runs, 6);
  assert.deepEqual([oracle.caught.count, oracle.caught.trials, oracle.caught.denominator], [2, 3, 'runs on seeded-defect cases']);
  assert.deepEqual([oracle.false_positives.count, oracle.false_positives.trials], [1, 3]);
  assert.deepEqual([oracle.inconclusive.count, oracle.inconclusive.trials], [1, 6]);
  assert.ok(oracle.caught.low > 0 && oracle.caught.high <= 1);
  assert.throws(() => summarizeObservations(manifest, [{ arm: 'oracle', case: 'unknown', run: 1, classification: 'caught' }]), /unknown case/);
});

test('run-corpus refuses a run count or seed that is not a whole number, instead of running nothing', async () => {
  const { spawnSync } = await import('node:child_process');
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  for (const args of [['--runs', 'abc'], ['--runs', '2'], ['--runs', '3.5'], ['--seed', 'x']]) {
    const result = spawnSync(process.execPath, ['scripts/run-corpus.mjs', '--corpus', 'examples/benchmark/corpus.json', ...args, '--out', join(repositoryPath, '.r8stack/never')], { cwd: repositoryPath, encoding: 'utf8', env: environment });
    assert.equal(result.status, 3, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /--runs|--seed/, args.join(' '));
  }
});

test('run-corpus scores the public example corpus: the seeded defect is caught and the valid change is not flagged', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const out = await mkdtemp(join(tmpdir(), 'r8-corpus-'));
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['scripts/run-corpus.mjs', '--corpus', 'examples/benchmark/corpus.json', '--runs', '3', '--seed', '7', '--out', out], { cwd: repositoryPath, encoding: 'utf8', env: environment });
  assert.equal(result.status, 0, result.stderr);
  const { oracle } = JSON.parse(result.stdout);
  assert.equal(oracle.runs, 6);
  assert.deepEqual([oracle.caught.count, oracle.caught.trials], [3, 3]);
  assert.deepEqual([oracle.false_positives.count, oracle.false_positives.trials], [0, 3]);
  assert.equal(oracle.inconclusive.count, 0);
  const { observations, schedule } = JSON.parse(await readFile(join(out, 'observations.json'), 'utf8'));
  assert.equal(observations.length, 6);
  assert.deepEqual(observations.map(item => [item.case, item.run]), schedule.map(item => [item.case, item.run]));
});
