import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { evaluatePilot, validatePilotLog } from '../src/doc-pilot.ts';

const root = join(import.meta.dirname, '..');
const template = JSON.parse(await readFile(join(root, 'examples/doc-pilot/pilot-log.template.json'), 'utf8'));
const baseline = { project: 'demo', weeks: 2, decisions_documented: 1, manual_minutes: 120, review_minutes: 200, actionable_findings: 3, false_positives: 1, missed_defects: 1 };
const week = (n, overrides = {}) => ({ project: 'demo', week: n, material_decisions: 5, captured: 5, duplicates: 0, manual_minutes: 20, retrieval_queries: 2, retrieval_useful: 2, storage_bytes: n * 1_000_000, review_minutes: 80, actionable_findings: 2, false_positives: 0, missed_defects: 0, cost_usd: 1.5, ...overrides });
const log = snapshots => ({ format: 'r8stack-doc-pilot/v1', started_at: '2027-01-04', baseline: [baseline], snapshots });
const verdicts = results => results.map(item => `${item.week}:${item.verdict}`);

test('the pilot log template for the three products is valid and reports insufficient data before the pilot', () => {
  assert.deepEqual(validatePilotLog(template), []);
  const results = evaluatePilot(template);
  assert.equal(results.length, 9);
  assert.ok(results.every(item => item.verdict === 'insufficient-data'));
});

test('a pilot that meets every target continues at weeks 2, 4 and 8', () => {
  const results = evaluatePilot(log([1, 2, 3, 4, 5, 6, 7, 8].map(n => week(n))));
  assert.deepEqual(verdicts(results), ['2:continue', '4:continue', '8:continue']);
  assert.equal(results[2].coverage, 1);
  assert.equal(results[2].manual_minutes_per_week, 20);
  assert.equal(results[2].baseline_manual_minutes_per_week, 60);
  assert.equal(results[2].review.minutes_per_week, 80);
  assert.equal(results[2].review.baseline_minutes_per_week, 100);
  assert.equal(results[2].review.cost_usd, 12);
});

test('low coverage at week 4, more manual effort than before, or useless retrieval at week 8 stop the pilot', () => {
  assert.deepEqual(verdicts(evaluatePilot(log([1, 2, 3, 4].map(n => week(n, { captured: 2 }))))), ['2:iterate', '4:stop', '8:insufficient-data']);
  const heavy = evaluatePilot(log([1, 2].map(n => week(n, { manual_minutes: 90 }))));
  assert.equal(heavy[0].verdict, 'stop');
  assert.match(heavy[0].reasons[0], /above the existing workflow's 60/);
  const useless = evaluatePilot(log([1, 2, 3, 4, 5, 6, 7, 8].map(n => week(n, { retrieval_useful: 0 }))));
  assert.equal(useless[2].verdict, 'stop');
});

test('duplicates, growing storage or nobody searching the notes mean adjust and keep going', () => {
  assert.match(evaluatePilot(log([1, 2].map(n => week(n, { captured: 6, duplicates: 1 }))))[0].reasons.join(), /duplicate rate 0.167/);
  assert.match(evaluatePilot(log([1, 2].map(n => week(n, { storage_bytes: 80_000_000 }))))[0].reasons.join(), /storage grows/);
  const silent = evaluatePilot(log([1, 2, 3, 4].map(n => week(n, { retrieval_queries: 0, retrieval_useful: 0 }))));
  assert.deepEqual(verdicts(silent).slice(0, 2), ['2:continue', '4:iterate']);
});

test('inconsistent counts are rejected', () => {
  assert.ok(validatePilotLog(log([week(1, { retrieval_useful: 5 })])).some(v => v.includes('retrieval_useful')));
  assert.ok(validatePilotLog({ ...log([]), baseline: [] }).some(v => v.includes('baseline')));
});

test('captured notes, duplicates and storage are measured from the notes, so the owner fills only the judgment fields', async () => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { renderDecision } = await import('../src/decisions.ts');
  const { measureDecisionNotes } = await import('../src/doc-pilot.ts');
  const dir = await mkdtemp(join(tmpdir(), 'r8stack-pilot-'));
  const note = async (title, date, ref, extra = {}) => {
    const { id, fileName, markdown } = renderDecision({ format: 'r8stack-decision/v1', kind: 'decision', project: 'demo', title, decided_at: date, status: 'approved', context: 'c', decision: 'd', rationale: 'r', alternatives: [{ option: 'o', rejected_because: 'b' }], uncertainty: 'none known', sources: [{ kind: 'doc', ref }], approval: { by: 'owner', at: date }, ...extra });
    await writeFile(join(dir, `${ref.replace(/\W/g, '')}-${fileName}`), markdown);
    return id;
  };
  try {
    const old = await note('Keep the old flow', '2026-11-02', 'page-a');
    await note('Keep the old flow', '2026-11-10', 'page-b');
    await note('Second decision from the same page', '2026-11-11', 'page-a');
    await note('Same page, same day', '2026-11-02', 'page-a');
    await note('Replace the old flow', '2026-11-12', 'page-c', { supersedes: old });
    await note('Outside the week', '2026-12-01', 'page-d');
    const counts = await measureDecisionNotes(dir, { from: '2026-11-01', to: '2026-11-30' });
    assert.equal(counts.captured, 5);
    assert.deepEqual(counts.duplicate_of.map(item => item.by), ['sources', 'title'], 'same sources on the same day, and the same title; not a second decision from one page, not a replacement');
    assert.ok(counts.storage_bytes > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the CLI evaluates a pilot log and measures a week of notes', async () => {
  const { spawnSync } = await import('node:child_process');
  const run = args => spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'doc-pilot', ...args], { cwd: root, encoding: 'utf8' });
  const evaluated = run(['--log', 'examples/doc-pilot/pilot-log.template.json']);
  assert.equal(evaluated.status, 0, evaluated.stderr);
  assert.match(evaluated.stdout, /^Mempo week 2: insufficient-data/);
  const measured = run(['--decisions', 'docs/decisions', '--since', '2026-12-01', '--until', '2026-12-31', '--json']);
  assert.equal(measured.status, 0, measured.stderr);
  assert.equal(JSON.parse(measured.stdout).captured, 3);
});
