import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';

import { collectDashboard, renderDashboardHtml } from '../src/dashboard.ts';
import { loadPlaywright, runFrontendChecks } from '../src/frontend-check.ts';

const repositoryPath = join(import.meta.dirname, '..');
const fixture = join(repositoryPath, 'test/fixtures/dashboard/loaded');
const comparison = join(repositoryPath, 'docs/evaluations/skill-revisions/judgment-led-delivery-comparison.json');
const head = `c0ffee${'0'.repeat(34)}`;
const now = new Date('2026-12-02T10:00:06.000Z');
const metric = (model, id) => model.metrics.find(item => item.id === id);
const skip = loadPlaywright() === null ? 'Playwright is not installed' : false;

// macOS temp folders look like /var/folders/zz/<32 characters>/T/: long
// paths with no place to break. Page checks must survive them at 320 px.
const longTmp = join(tmpdir(), 'folders', 'zz', 'x7k2m9q4w8e1r5t3y6u0i2o4p8a1s3d5', 'T');

async function copyFixture() {
  await mkdir(longTmp, { recursive: true });
  const dir = await mkdtemp(join(longTmp, 'r8-dashboard-'));
  await cp(fixture, dir, { recursive: true });
  return dir;
}

async function snapshot(dir) {
  const out = {};
  async function walk(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out[relative(dir, full)] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  }
  await walk(dir);
  return out;
}

test('no records yet: the page shows no numbers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'r8-dashboard-empty-'));
  const model = await collectDashboard({ dir, head, now });
  assert.equal(model.state, 'empty');
  assert.ok(model.metrics.every(item => item.status === 'not-measured' && item.numerator === null && item.display === 'not measured'));
  const html = renderDashboardHtml(model);
  assert.match(html, /No data yet/);
  assert.match(html, /0 of 17 metrics measured/);
  assert.doesNotMatch(html, /\$\d/);
});

test('with records: each number says what it counts, out of how many, and links its proof; costs are shown separately', async () => {
  const model = await collectDashboard({ dir: fixture, head, now, comparisons: [comparison], linkBase: repositoryPath });
  assert.equal(model.state, 'loaded');
  assert.equal(model.freshness.matches_head, true);
  assert.equal(model.freshness.age_ms, 24 * 3600 * 1000);

  const verified = metric(model, 'verified-revisions');
  assert.deepEqual([verified.numerator, verified.denominator, verified.grain], [0, 1, 'revision']);
  assert.equal(verified.breakdown.incomplete, 1, 'a skipped check keeps the revision incomplete, not verified');
  assert.deepEqual(verified.sources, ['test/fixtures/dashboard/loaded/evidence/receipt.json']);

  assert.equal(metric(model, 'regressions-caught').display, '1 of 1');
  assert.equal(metric(model, 'regressions-missed').display, '0 of 1');
  assert.equal(metric(model, 'inconclusive-or-skipped').display, '2 of 6');
  assert.match(metric(model, 'time-to-proof').display, /first result 2\.5 s, verdict 5\.6 s \(median of 2\)/);
  assert.equal(metric(model, 'measured-usage').display, '1 of 2');

  const observed = metric(model, 'cost-observed');
  const estimated = metric(model, 'cost-estimated');
  assert.equal(observed.status, 'not-measured', 'a client estimate is never shown as billed cost');
  assert.equal(observed.basis, 'observed');
  assert.equal(estimated.display, '$0.42 over 1 of 2 run(s)');
  assert.equal(estimated.basis, 'estimated');

  for (const id of ['false-positives', 'interventions', 'review-time', 'escaped-defects', 'reverts', 'actionable-findings', 'guardrail-false-positives', 'review-token-cost', 'human-escalations']) {
    assert.equal(metric(model, id).status, 'not-measured', id);
  }
  assert.match(metric(model, 'false-positives').note, /1 heuristic finding\(s\) are waiting for review/);
  assert.ok(model.metrics.every(item => item.grain && item.definition));

  assert.equal(model.comparisons.length, 1);
  assert.deepEqual(model.comparisons[0].cases.find(row => row.id === '7'), { id: '7', baseline: 'unclear', candidate: 'inconclusive' });

  const html = renderDashboardHtml(model);
  assert.match(html, /All sources present/);
  assert.match(html, /href="test\/fixtures\/dashboard\/loaded\/proof\/proof.json"/);
  assert.match(html, /changed<\/span>/);
  assert.doesNotMatch(html, /score\s*[:=]\s*\d|\d+\s*\/\s*100\b|saved \$/i, 'no composite score or invented savings');
});

test('time to first result counts until the first check finishes, not until the first progress line', async () => {
  const dir = await copyFixture();
  try {
    await writeFile(join(dir, 'evidence', 'events.jsonl'), [
      { at: '2026-12-01T10:00:00.000Z', type: 'run-start', total: 2, revision: head, dirty: false },
      { at: '2026-12-01T10:00:00.001Z', type: 'check-start', index: 1, total: 2, id: 'tests' },
      { at: '2026-12-01T10:03:49.400Z', type: 'check-finish', index: 1, total: 2, id: 'tests', status: 'passed', elapsed_ms: 229400 },
      { at: '2026-12-01T10:03:49.500Z', type: 'run-finish', elapsed_ms: 229500, first_feedback_ms: 0 },
    ].map(event => JSON.stringify(event)).join('\n') + '\n');
    const model = await collectDashboard({ dir, head, now });
    assert.match(metric(model, 'time-to-proof').display, /first result 229\.4 s, verdict 229\.5 s/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('outdated: the newest receipt is for a different commit', async () => {
  const model = await collectDashboard({ dir: fixture, head: 'd'.repeat(40), now });
  assert.equal(model.state, 'stale');
  assert.equal(model.freshness.matches_head, false);
  assert.match(model.state_reasons[0], /not the current revision dddddddddddd/);
  assert.match(renderDashboardHtml(model), /does <strong>not<\/strong> match/);
});

test('partial records: anything missing says not measured instead of showing a number', async () => {
  const dir = await copyFixture();
  await rm(join(dir, 'agent-runs'), { recursive: true });
  await rm(join(dir, 'proof'), { recursive: true });
  const model = await collectDashboard({ dir, head, now });
  assert.equal(model.state, 'partial');
  assert.match(model.state_reasons[0], /regression proof, agent-run record/);
  for (const id of ['regressions-caught', 'measured-usage', 'cost-observed', 'cost-estimated']) assert.equal(metric(model, id).status, 'not-measured', id);
  assert.equal(metric(model, 'verified-revisions').status, 'measured');
});

test('broken records: unreadable files are listed and never counted', async () => {
  const dir = await copyFixture();
  await writeFile(join(dir, 'proof', 'proof.json'), '{ not json');
  await writeFile(join(dir, 'agent-runs', 'other.json'), JSON.stringify({ format: 'something-else' }));
  await writeFile(join(dir, 'evidence', 'events.jsonl'), 'garbage\n');
  const model = await collectDashboard({ dir, head, now, comparisons: [join(dir, 'missing.json')] });
  assert.equal(model.state, 'error');
  const problems = Object.fromEntries(model.sources.filter(item => item.status === 'invalid').map(item => [item.path.split('/').pop(), item.problem]));
  assert.equal(problems['proof.json'], 'not valid JSON');
  assert.equal(problems['other.json'], 'not an r8stack agent-run record');
  assert.equal(problems['events.jsonl'], '1 line(s) are not valid JSON');
  assert.equal(problems['missing.json'], 'file not found');
  assert.equal(metric(model, 'regressions-caught').status, 'not-measured');
  assert.equal(metric(model, 'time-to-proof').status, 'not-measured');
  assert.equal(metric(model, 'measured-usage').denominator, 2, 'the invalid record is not in the denominator');
  assert.match(renderDashboardHtml(model), /Some files could not be read/);
});

test('secrets are never rendered and receipts holding them are rejected', async () => {
  const dir = await copyFixture();
  const token = `ghp_${'A1b2'.repeat(9)}`;
  const receipt = JSON.parse(await readFile(join(dir, 'evidence', 'receipt.json'), 'utf8'));
  receipt.checks[1].reason = `browser unavailable GITHUB_TOKEN=${token}`;
  await writeFile(join(dir, 'evidence', 'receipt.json'), JSON.stringify(receipt));
  const cmp = JSON.parse(await readFile(comparison, 'utf8'));
  cmp.skill = `leaky <img src=x onerror=alert(1)> ${token}`;
  cmp.candidate['7'] = `Bearer ${'z'.repeat(24)}`;
  await writeFile(join(dir, 'cmp.json'), JSON.stringify(cmp));

  const model = await collectDashboard({ dir, head, now, comparisons: [join(dir, 'cmp.json')] });
  const receiptSource = model.sources.find(item => item.kind === 'receipt');
  assert.equal(receiptSource.status, 'invalid');
  assert.equal(metric(model, 'verified-revisions').status, 'not-measured');
  const html = renderDashboardHtml(model);
  assert.ok(!html.includes(token));
  assert.ok(!html.includes('z'.repeat(24)));
  assert.ok(!html.includes('<img'));
  assert.match(html, /\[REDACTED\]/);
});

test('the page has no scripts, works offline and has accessible structure', async () => {
  const model = await collectDashboard({ dir: fixture, head, now, comparisons: [comparison] });
  const html = renderDashboardHtml(model);
  const offline = html.replace(/<link rel="icon" href="data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+">/, '')
    .replace('<a rel="noreferrer" href="https://github.com/rafa-ochoa/r8stack">', '');
  assert.doesNotMatch(offline, /<script|<iframe|<img|<link|<form|@import|url\(/i);
  assert.doesNotMatch(offline, /\b(?:https?:)?\/\/[a-z]/i, 'no remote URLs');
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /name="viewport"/);
  assert.equal(html.match(/<h1>/g).length, 1);
  assert.match(html, /role="status"/);
  const headers = html.match(/<th(?: [^>]*)?>/g);
  assert.ok(headers.every(tag => /scope="(?:row|col)"/.test(tag)), 'every header cell has a scope');
  assert.ok(html.match(/class="scroll"[^>]*/g).every(tag => /aria-label(?:ledby)?=/.test(tag) && /tabindex="0"/.test(tag)), 'scrollable regions are named and focusable');
  assert.ok(html.match(/<td data-label/g).length >= model.metrics.length * 4, 'cells keep their label in the stacked mobile layout');
});

test('CLI writes only the page; --json writes nothing', async () => {
  const dir = await copyFixture();
  const before = await snapshot(dir);
  const out = join(await mkdtemp(join(tmpdir(), 'r8-dashboard-out-')), 'site', 'index.html');
  const cli = args => spawnSync(process.execPath, [join(repositoryPath, 'bin/r8stack.ts'), 'dashboard', '--dir', dir, '--head', head, ...args], { encoding: 'utf8', cwd: dir });

  const json = cli(['--json', '--out', out]);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).read_only, true);
  await assert.rejects(readFile(out));

  const run = cli(['--out', out, '--comparison', comparison]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /state: loaded/);
  assert.match(run.stderr, /metrics: 7 of 17 measured/);
  assert.match(await readFile(out, 'utf8'), /r8stack local dashboard/);
  assert.deepEqual(await snapshot(dir), before, 'source files are untouched');
  assert.deepEqual(await readdir(join(out, '..')), ['index.html']);
});

test('the page passes the browser checks on a 320 px phone and on desktop, with no network', { skip }, async () => {
  const site = await mkdtemp(join(tmpdir(), 'r8-dashboard-site-'));
  await mkdir(longTmp, { recursive: true });
  const empty = await mkdtemp(join(longTmp, 'r8-dashboard-empty-'));
  // The CSP is asserted above; it is removed here only because it would also block the axe script the checker injects.
  const page = async options => renderDashboardHtml(await collectDashboard({ head, now, ...options })).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
  const broken = await copyFixture();
  await writeFile(join(broken, 'proof', 'proof.json'), '{ not json');
  await writeFile(join(site, 'loaded.html'), await page({ dir: fixture, comparisons: [comparison] }));
  await writeFile(join(site, 'empty.html'), await page({ dir: empty }));
  await writeFile(join(site, 'stale.html'), await page({ dir: fixture, head: 'd'.repeat(40) }));
  await writeFile(join(site, 'error.html'), await page({ dir: broken }));
  await writeFile(join(site, 'real.html'), renderDashboardHtml(await collectDashboard({ dir: fixture, head, now, comparisons: [comparison] })));
  const outputDir = join(site, 'report');
  await mkdir(outputDir);
  const report = await runFrontendChecks({
    version: 1,
    viewports: [{ name: 'narrow', width: 320, height: 800, mobile: true }, { name: 'desktop', width: 1280, height: 800 }],
    pages: ['loaded', 'empty', 'stale', 'error'].map(id => ({ id, url: `file:${id}.html` }))
  }, { outputDir, baseDir: site });
  assert.deepEqual(report.findings, [], 'no deterministic or heuristic findings (axe runs when axe-core is installed)');
  assert.equal(report.verdict, 'passed');

  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage({ viewport: { width: 320, height: 800 } });
    const requests = [];
    tab.on('request', request => requests.push(request.url()));
    await tab.goto(`file://${join(site, 'real.html')}`);
    assert.deepEqual(requests, [`file://${join(site, 'real.html')}`]);
    assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  } finally {
    await browser.close();
  }
});
