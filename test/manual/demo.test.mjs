import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runDemo, unsourcedClaims, validateDemoConfig } from '../../src/demo.ts';
import { loadPlaywright } from '../../src/frontend-check.ts';

const repositoryPath = join(import.meta.dirname, '..', '..');
const skip = loadPlaywright() === null ? 'Playwright is not installed' : false;
const example = JSON.parse(await readFile(join(repositoryPath, 'examples/demos/trip-stops.demo.json'), 'utf8'));
const out = () => mkdtemp(join(tmpdir(), 'r8-demo-'));
const live = { version: 1, id: 'live', url: 'file:test/fixtures/frontend/demo-live.html', viewport: { width: 600, height: 400 }, clock: '2026-12-06T09:00:00Z', seed: 3, steps: [{ caption: 'The board' }, { fill: { selector: '#name', text: 'Ana' } }, { click: '#save', caption: 'Saved with the name typed' }] };

test('a demo needs a local URL, a fixed clock, a seed and at least two replays', () => {
  assert.deepEqual(validateDemoConfig(example), []);
  assert.ok(validateDemoConfig({ ...example, url: 'https://example.com/' }).some(v => v.includes('local URL')));
  assert.ok(validateDemoConfig({ ...example, clock: 'now' }).some(v => v.includes('clock')));
  assert.ok(validateDemoConfig({ ...example, seed: undefined }).some(v => v.includes('seed')));
  assert.ok(validateDemoConfig({ ...example, runs: 1 }).some(v => v.includes('runs')));
  assert.ok(validateDemoConfig({ ...example, steps: [{ click: '#a', press: 'Enter' }] }).some(v => v.includes('more than one action')));
});

test('captions with numbers, rankings or superlatives need a source', () => {
  const findings = unsourcedClaims([
    { caption: 'One tap starts the trip.' },
    { caption: 'Saves in 2 seconds' },
    { caption: 'The fastest way to plan' },
    { caption: 'Cuts rework by 40%', source: 'docs/case-studies/alineo.md' }
  ]);
  assert.deepEqual(findings.map(finding => finding.step), [2, 3]);
});

test('live dates and random values replay identically under the fixed clock and seed; the seed is what decides them', { skip }, async () => {
  const first = await runDemo(live, { outputDir: await out(), baseDir: repositoryPath });
  assert.deepEqual(first.findings, []);
  assert.equal(first.verdict, 'passed');
  assert.equal(first.frames.length, 3);
  const otherSeed = await runDemo({ ...live, seed: 4 }, { outputDir: await out(), baseDir: repositoryPath });
  assert.notEqual(otherSeed.frames[0].sha256, first.frames[0].sha256);
  const again = await runDemo(live, { outputDir: await out(), baseDir: repositoryPath });
  assert.deepEqual(again.frames.map(frame => frame.sha256), first.frames.map(frame => frame.sha256), 'same script, same frames across separate runs');
});

test('a value the demo cannot control is caught as nondeterministic', { skip }, async () => {
  const report = await runDemo({ ...live, id: 'unstable', url: 'file:test/fixtures/frontend/demo-unstable.html', steps: [{ caption: 'The board' }] }, { outputDir: await out(), baseDir: repositoryPath });
  assert.equal(report.verdict, 'failed');
  assert.equal(report.findings[0].rule, 'demo:nondeterministic');
});

test('the example demo replays the real screen, writes a storyboard and can record video', { skip }, async () => {
  const dir = await out();
  const report = await runDemo({ ...example, video: true }, { outputDir: dir, baseDir: repositoryPath });
  assert.equal(report.verdict, 'passed', JSON.stringify(report.findings));
  assert.ok(report.artifacts.some(name => name.endsWith('.webm')));
  const storyboard = await readFile(join(dir, 'trip-stops-storyboard.md'), 'utf8');
  assert.match(storyboard, /\| 2 \| !\[step 2\]\(trip-stops-run1-step02\.png\) \| One tap starts the trip; the button confirms it\. \|/);
});
