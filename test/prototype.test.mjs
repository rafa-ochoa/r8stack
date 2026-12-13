import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadPlaywright, runFrontendChecks } from '../src/frontend-check.ts';
import { approvedVariant, validatePrototypeRecord } from '../src/prototype-record.ts';

const repositoryPath = join(import.meta.dirname, '..');
const skip = loadPlaywright() === null ? 'Playwright is not installed' : false;
const record = JSON.parse(await readFile(join(repositoryPath, 'examples/prototypes/trip-stops/prototype.json'), 'utf8'));

test('the example record is valid and approves one variant', () => {
  assert.deepEqual(validatePrototypeRecord(record), []);
  assert.equal(approvedVariant(record), 'a');
});

test('more than three variants, a variant without a hypothesis, or a missing reference is rejected', () => {
  const variants = ['a', 'b', 'c', 'd'].map(id => ({ id, summary: id, hypothesis: 'bets on something specific' }));
  assert.ok(validatePrototypeRecord({ ...record, variants }).some(v => v.includes('one to three')));
  assert.ok(validatePrototypeRecord({ ...record, variants: [{ id: 'a', summary: 'x' }] }).some(v => v.includes('hypothesis')));
  assert.ok(validatePrototypeRecord({ ...record, references: [] }).some(v => v.includes('references')));
});

test('production starts only from a variant a person approved', () => {
  const proposed = { ...record, decision: { status: 'proposed' } };
  assert.deepEqual(validatePrototypeRecord(proposed), []);
  assert.equal(approvedVariant(proposed), null);
  const unsigned = { ...record, decision: { ...record.decision, approved_by: '' } };
  assert.ok(validatePrototypeRecord(unsigned).some(v => v.includes('approved_by')));
  assert.equal(approvedVariant(unsigned), null);
  assert.ok(validatePrototypeRecord({ ...record, decision: { ...record.decision, variant: 'z' } }).some(v => v.includes('decision.variant')));
});

test('every variant and state of the example prototype passes the frontend, design and motion checks', { skip }, async () => {
  const url = query => `file:examples/prototypes/trip-stops/index.html?${query}`;
  const pages = [
    ...['a', 'b', 'c'].map(variant => ({ id: `${variant}-loaded`, url: url(`variant=${variant}&state=loaded&controls=0`), settle_ms: 200 })),
    ...['empty', 'loading', 'error'].map(state => ({ id: `a-${state}`, url: url(`variant=a&state=${state}&controls=0`), settle_ms: 200 })),
    { id: 'review-controls', url: url('variant=b&state=loaded'), settle_ms: 200 }
  ];
  const report = await runFrontendChecks({
    version: 1,
    viewports: [{ name: 'desktop', width: 1280, height: 800 }, { name: 'small-mobile', width: 320, height: 640, mobile: true }],
    pages,
    layout_shift_threshold: 0,
    design: { tokens: { colors: ['#1b1b1f', '#fbfaf7', '#0b57d0', '#d7d4cc'], radii: [8, '50%'], spacing: [8, 16, 24], font_sizes: [16, 24] }, composition: true },
    motion: { pages: ['a-loading'], observe_ms: 600 }
  }, { outputDir: await mkdtemp(join(tmpdir(), 'r8-prototype-')), baseDir: repositoryPath });
  const unexpected = report.findings.filter(finding => !(finding.page === 'a-loading' && finding.rule === 'motion:infinite'));
  assert.deepEqual(unexpected, []);
  // The loading skeleton pulses when motion is allowed (a review signal) and stops under reduced motion (no reduced-motion finding).
  assert.equal(report.findings.filter(finding => finding.rule === 'motion:infinite').length, 2);
  assert.equal(report.verdict, 'passed');
});
