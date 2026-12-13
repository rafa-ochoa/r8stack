import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadPlaywright, runFrontendChecks } from '../src/frontend-check.ts';
import { assessMergeRisk, renderMergeRisk } from '../src/merge-risk.ts';
import { bar, esc, hero, matrix, page, pill, R8STACK_VERSION } from '../src/report-kit.ts';
import { renderMergeRiskHtml } from '../src/report-pages.ts';
import { buildReviewReport } from '../src/review-triggers.ts';
import { buildGallery } from '../scripts/report-gallery.mjs';

const repository = join(import.meta.dirname, '..');
const skip = loadPlaywright() === null ? 'Playwright is not installed' : false;
const axePath = (() => { try { return createRequire(join(process.cwd(), 'noop.js')).resolve('axe-core/axe.min.js'); } catch { return null; } })();
const gallery = await mkdtemp(join(tmpdir(), 'r8-gallery-'));
const files = await buildGallery(gallery);
const read = file => readFile(join(gallery, file), 'utf8');

test('the gallery builds every report page', () => {
  assert.deepEqual(files.sort(), ['architecture.html', 'contract.html', 'dashboard.html', 'feasibility.html', 'guardrails.html', 'maintainability.html', 'merge-risk-blocked.html', 'merge-risk-low.html', 'receipt-blocked.html', 'receipt-verified.html']);
});

test('every page is static, offline and starts with one verdict', async () => {
  for (const file of [...files, 'index.html']) {
    const html = await read(file);
    const icon = html.match(/<link rel="icon" href="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)">/);
    assert.ok(icon, file);
    assert.equal(Buffer.from(icon[1], 'base64').toString(), (await readFile(join(repository, 'docs/assets/r8.svg'), 'utf8')).trim());
    assert.doesNotMatch(html.replace(icon[0], ''), /<script|<iframe|<img|<link|<form|@import|url\(|\bsrc=/i, file);
    assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'/, file);
    assert.match(html, /<html lang="en">/, file);
    assert.match(html, /name="viewport"/, file);
    assert.equal(html.match(/<h1[ >]/g).length, 1, `${file}: one h1`);
    if (file !== 'index.html') {
      const heroAt = html.indexOf('class="hero');
      assert.ok(heroAt > 0 && heroAt < html.indexOf('<section'), `${file}: the verdict comes before any section`);
      assert.match(html, /class="hero t-(pass|warn|block|none)" role="status"/, file);
    }
  }
});

test('a status is never color alone: every pill and cell carries an icon and a word', async () => {
  for (const file of files) {
    const html = await read(file);
    const bare = html.match(/<(?:span|div) class="(?:pill|cell) t-\w+"[^>]*>(?!<span class="ic" aria-hidden="true">[^<]+<\/span>[^<\s])/);
    assert.equal(bare, null, `${file}: ${bare?.[0]}`);
    for (const match of html.matchAll(/<div class="bar" role="img" aria-label="([^"]*)"/g)) assert.match(match[1], /\d+ \w/, `${file}: bars are described in words`);
  }
});

test('verdicts match the result they show', async () => {
  const tone = async file => (await read(file)).match(/class="hero t-(\w+)"/)[1];
  assert.equal(await tone('receipt-verified.html'), 'pass');
  assert.equal(await tone('receipt-blocked.html'), 'block');
  assert.equal(await tone('merge-risk-low.html'), 'pass');
  assert.equal(await tone('merge-risk-blocked.html'), 'block');
  assert.equal(await tone('feasibility.html'), 'block');
  assert.match(await read('feasibility.html'), /Blocked for production/);
  assert.match(await read('receipt-blocked.html'), /Why not verified[\s\S]*1 blocking frontend finding/);
});

test('numbers say what they count, and pages compute no score', async () => {
  for (const file of files) {
    const html = await read(file);
    for (const match of html.matchAll(/<div class="tile[^"]*"><div class="v">[^<]*(?:<small>[^<]*<\/small>)?<\/div><div class="l">([^<]*)<\/div>/g)) assert.ok(match[1].trim().length > 3, `${file}: tile label`);
    assert.doesNotMatch(html, /\bscore\s*[:=]\s*\d|\d+\s*\/\s*100\b|confidence:\s*\d/i, file);
  }
});

test('every page ends with the r8stack footer: version, revision when known, and when it was made', async () => {
  const pkg = JSON.parse(await readFile(join(repository, 'package.json'), 'utf8'));
  assert.equal(R8STACK_VERSION, pkg.version, 'footer version matches package.json');
  for (const file of [...files, 'index.html']) {
    const html = await read(file);
    const footer = html.slice(html.indexOf('<footer class="brand'));
    assert.ok(html.indexOf('</main>') < html.indexOf('<footer class="brand'), `${file}: footer after main`);
    assert.match(footer, new RegExp(`r8stack[\\s\\S]*v${pkg.version.replace(/\./g, '\\.')}[\\s\\S]*generated \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC`), file);
    const wordmark = await readFile(join(repository, 'docs/assets/r8stack.svg'), 'utf8');
    const artwork = wordmark.slice(wordmark.indexOf('<rect'), wordmark.indexOf('</svg>')).trim();
    assert.ok(footer.includes(artwork), file);
    const links = [...footer.matchAll(/<a [^>]*href="([^"]+)"/g)];
    assert.deepEqual(links.map(match => match[1]), ['https://github.com/rafa-ochoa/r8stack'], file);
    assert.match(links[0][0], /rel="noreferrer"/);
  }
  assert.match(await read('feasibility.html'), /<footer class="brand[\s\S]*revision aaaaaaaaaaaa/);
  assert.match(page({ title: 't', body: '', revision: 'f'.repeat(40), generatedAt: '2026-12-11T10:00:00.000Z' }), /v[\d.]+<\/span><span aria-hidden="true"> · <\/span><span>revision ffffffffffff<\/span>.*generated 2026-12-11 10:00 UTC/);
});

test('text from records is escaped', () => {
  const evil = '<script>alert(1)</script>';
  const html = page({ title: evil, body: `${hero({ tone: 'block', kicker: evil, verdict: evil, sub: evil })}${pill('warn', evil)}${matrix({ caption: evil, corner: evil, columns: [evil], rows: [{ head: esc(evil), cells: [{ tone: 'pass', label: evil, title: evil }] }] })}${bar([{ tone: 'pass', count: 1, label: evil }], evil)}` });
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /&lt;script&gt;/);
});

test('the Markdown and text cards lead with a mark next to the word', async () => {
  const config = JSON.parse(await readFile(join(repository, 'examples/merge-risk/review-config.json'), 'utf8'));
  const review = buildReviewReport({ files: [{ path: 'docs/a.md', added_lines: [] }], config, base: 'b'.repeat(40), head: 'a'.repeat(40), authors: ['x'] });
  const assessment = assessMergeRisk({ revision: 'a'.repeat(40), base: 'b'.repeat(40), scope: 'docs', review, diff: { files: ['docs/a.md'], added_lines: 1, removed_lines: 0 }, evidence: { state: 'current', verdict: 'passed' }, rollback: { steps: 'revert', tested: true } });
  const card = renderMergeRisk(assessment);
  assert.match(card.markdown, /^✅ \*\*Merge risk \(advisory\)\*\*/);
  assert.match(card.markdown, /🟩⬜⬜ low/);
  assert.match(card.text, /\[#  \] blast radius: low/);
  assert.match(renderMergeRiskHtml(assessment), /Ready for a person to decide/);
});

test('--html writes the page next to the usual output', async () => {
  const out = join(await mkdtemp(join(tmpdir(), 'r8-html-')), 'pages', 'receipt.html');
  const fixture = join(repository, 'test', 'fixtures', 'receipt-pr');
  const run = spawnSync(process.execPath, ['bin/r8stack.ts', 'summary', '--receipt', join(fixture, 'evidence', 'receipt.json'), '--head', 'c0ffee0000000000000000000000000000000263', '--format', 'text', '--html', out], { cwd: repository, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^r8stack verification: VERIFIED/);
  assert.match(await readFile(out, 'utf8'), /class="hero t-pass"[\s\S]*Verified/);
});

test('every page passes the browser checks at 320 px and on desktop', { skip }, async () => {
  // The CSP would also block the axe script the checker injects, so it is removed in this copy only.
  const site = await mkdtemp(join(tmpdir(), 'r8-gallery-site-'));
  for (const file of files) await writeFile(join(site, file), (await read(file)).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''));
  const report = await runFrontendChecks({
    version: 1,
    viewports: [{ name: 'narrow', width: 320, height: 800, mobile: true }, { name: 'desktop', width: 1280, height: 800 }],
    pages: files.map(file => ({ id: file.replace('.html', ''), url: `file:${file}` }))
  }, { outputDir: join(site, 'report'), baseDir: site });
  assert.deepEqual(report.findings, [], 'no deterministic or heuristic findings (axe runs when axe-core is installed)');
});

test('the report keeps its CSP and loads offline before the GitHub link is activated', { skip }, async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage();
    const external = [];
    await tab.route(/^https?:/, route => {
      external.push(route.request().url());
      return route.abort();
    });
    for (const file of [...files, 'index.html']) {
      await tab.goto(`file://${join(gallery, file)}`);
      const link = tab.getByRole('link', { name: 'r8stack on GitHub' });
      await link.focus();
      assert.ok(await link.evaluate(element => element === document.activeElement), file);
      assert.deepEqual(external, [], file);
    }
    const navigation = tab.waitForRequest('https://github.com/rafa-ochoa/r8stack', { timeout: 5000 });
    await tab.keyboard.press('Enter');
    assert.equal((await navigation).headers().referer, undefined);
  } finally {
    await browser.close();
  }
});

test('dark mode keeps text contrast and nothing overflows at 320 px', { skip }, async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  try {
    for (const colorScheme of ['dark', 'light']) {
      const context = await browser.newContext({ viewport: { width: 320, height: 800 }, colorScheme, reducedMotion: 'reduce', bypassCSP: true });
      const tab = await context.newPage();
      const requests = [];
      tab.on('request', request => requests.push(request.url()));
      for (const file of files) {
        await tab.goto(`file://${join(gallery, file)}`);
        assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${file} (${colorScheme}) fits 320 px`);
        if (axePath !== null) {
          // Open every <details> so collapsed text is checked too.
          await tab.evaluate(() => document.querySelectorAll('details').forEach(item => { item.open = true; }));
          await tab.addScriptTag({ path: axePath });
          const violations = await tab.evaluate(async () => (await window.axe.run({ runOnly: ['color-contrast'] })).violations.map(item => `${item.id}: ${item.nodes.map(node => node.target.join(' ')).slice(0, 3).join(', ')}`));
          assert.deepEqual(violations, [], `${file} (${colorScheme})`);
        }
      }
      assert.ok(requests.every(url => url.startsWith('file://')), `no network requests: ${requests.filter(url => !url.startsWith('file://')).join(', ')}`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
});
