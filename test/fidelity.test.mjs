import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { checkFidelity, validateFidelityConfig } from '../src/fidelity.ts';
import { loadPlaywright } from '../src/frontend-check.ts';

const repositoryPath = join(import.meta.dirname, '..');
const skip = loadPlaywright() === null ? 'Playwright is not installed' : false;
const example = JSON.parse(await readFile(join(repositoryPath, 'examples/prototypes/trip-stops/fidelity.json'), 'utf8'));
const out = () => mkdtemp(join(tmpdir(), 'r8-fidelity-'));
const drifted = { ...example, implementation: 'file:test/fixtures/fidelity/trip-drifted.html?state={state}' };
const summary = report => [...new Set(report.findings.map(finding => `${finding.state}:${finding.rule}:${finding.element}:${finding.property}`))].sort();

test('config is local only, names elements and needs a reason for every deviation', () => {
  assert.deepEqual(validateFidelityConfig(example), []);
  assert.ok(validateFidelityConfig({ ...example, implementation: 'https://example.com/' }).some(v => v.includes('local URL')));
  assert.ok(validateFidelityConfig({ ...example, elements: [] }).some(v => v.includes('elements')));
  assert.ok(validateFidelityConfig({ ...example, deviations: [{ element: 'title', property: '*', reason: 'ok' }] }).some(v => v.includes('reason')));
});

test('a faithful implementation matches the approved variant in every state and viewport, after the same interaction', { skip }, async () => {
  const report = await checkFidelity(example, { outputDir: await out(), baseDir: repositoryPath });
  assert.equal(report.variant, 'a');
  assert.deepEqual(report.findings, []);
  assert.equal(report.verdict, 'passed');
  assert.equal(report.compared, 32);
  assert.ok(report.artifacts.includes('prototype-small-mobile-started.png') && report.artifacts.includes('implementation-small-mobile-started.png'));
});

test('drift is reported per element; documented deviations are accepted with their reason', { skip }, async () => {
  const before = await checkFidelity(drifted, { outputDir: await out(), baseDir: repositoryPath });
  assert.equal(before.verdict, 'failed');
  assert.ok(summary(before).includes('loaded:fidelity:style:title:font-size'));
  const reason = 'Title enlarged to 28px after the readability review; content below moves down 6px.';
  const deviations = [{ element: 'title', property: '*', reason }, ...['status', 'first-stop', 'start', 'add'].map(element => ({ element, property: 'y', reason }))];
  const after = await checkFidelity({ ...drifted, deviations }, { outputDir: await out(), baseDir: repositoryPath });
  assert.deepEqual(summary(after), [
    'error:fidelity:missing:retry:presence',
    'loaded:fidelity:style:start:background-color',
    'loaded:fidelity:style:start:border-top-left-radius',
    'started:fidelity:geometry:start:width',
    'started:fidelity:style:start:background-color',
    'started:fidelity:style:start:border-top-left-radius',
    'started:fidelity:text:start:text'
  ]);
  assert.ok(after.accepted.length > 0 && after.accepted.every(item => item.reason === reason));
  assert.equal(new Set(after.findings.map(finding => finding.viewport)).size, 2, 'found on both viewports');
});

test('nothing is compared against a prototype that no one approved', async () => {
  const record = JSON.parse(await readFile(join(repositoryPath, example.prototype_record), 'utf8'));
  const dir = await out();
  await writeFile(join(dir, 'prototype.json'), JSON.stringify({ ...record, decision: { status: 'proposed' } }));
  const report = await checkFidelity({ ...example, prototype_record: join(dir, 'prototype.json') }, { outputDir: dir, baseDir: repositoryPath });
  assert.equal(report.verdict, 'skipped');
  assert.match(report.reason, /proposed; fidelity is only checked against an approved variant/);
});
