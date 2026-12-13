import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadPlaywright, runFrontendChecks, validateFrontendConfig } from '../src/frontend-check.ts';

const repositoryPath = join(import.meta.dirname, '..');
const playwright = loadPlaywright();
const skip = playwright === null ? 'Playwright is not installed' : false;

const viewports = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844, mobile: true }
];

async function run(ids) {
  const config = { version: 1, viewports, pages: ids.map(id => ({ id, url: `file:test/fixtures/frontend/${id}.html`, settle_ms: 800 })) };
  return runFrontendChecks(config, { outputDir: await mkdtemp(join(tmpdir(), 'r8-frontend-')), baseDir: repositoryPath });
}

const rules = (report, page, kind) => report.findings.filter(finding => finding.page === page && (kind === undefined || finding.kind === kind)).map(finding => `${finding.viewport}:${finding.rule}`).sort();

test('config only allows local targets', () => {
  assert.deepEqual(validateFrontendConfig({ version: 1, viewports, pages: [{ id: 'a', url: 'http://localhost:3000/' }] }), []);
  assert.ok(validateFrontendConfig({ version: 1, viewports, pages: [{ id: 'a', url: 'https://example.com/' }] }).some(v => v.includes('local URL')));
});

test('page ids and screen names become file names, so they may not leave the output folder', async () => {
  const page = { id: 'a', url: 'http://localhost:3000/' };
  for (const id of ['../outside', 'a/b', '..', '.hidden', '']) {
    assert.ok(validateFrontendConfig({ version: 1, viewports, pages: [{ ...page, id }] }).some(v => v.includes('pages[0].id')), id);
  }
  assert.ok(validateFrontendConfig({ version: 1, viewports: [{ name: '../../etc', width: 400, height: 800 }], pages: [page] }).some(v => v.includes('viewports[0].name')));
  assert.deepEqual(validateFrontendConfig({ version: 1, viewports: [{ name: 'phone_small-1.0', width: 400, height: 800 }], pages: [{ ...page, id: 'Checkout.v2' }] }), []);
  const { artifactPath } = await import('../src/safe-path.ts');
  assert.equal(artifactPath('/tmp/out', 'a-desktop.png'), '/tmp/out/a-desktop.png');
  assert.throws(() => artifactPath('/tmp/out', '../outside-desktop.png'), /outside/);
  assert.throws(() => artifactPath('/tmp/out', '/etc/passwd'), /outside/);
});

test('a browser check reaches only the exact origin of the page under test', async () => {
  const { isLocalRequest } = await import('../src/local-requests.ts');
  const origin = 'http://127.0.0.1:5321';
  assert.equal(isLocalRequest('http://127.0.0.1:5321/api/orders', origin), true);
  assert.equal(isLocalRequest('http://127.0.0.1:53210/api/orders', origin), false);
  assert.equal(isLocalRequest('http://127.0.0.1:5321.example.com/', origin), false);
  assert.equal(isLocalRequest('https://127.0.0.1:5321/', origin), false);
  assert.equal(isLocalRequest('data:text/plain,hi', origin), true);
  assert.equal(isLocalRequest('https://example.com/', null), false);
  assert.equal(isLocalRequest('not a url', origin), false);
});

test('a page that asks for a screen size the config does not have is rejected, so nothing passes without opening a page', async () => {
  const page = { id: 'a', url: 'http://127.0.0.1:9/' };
  const onlyMobile = { version: 1, viewports: [{ name: 'desktop', width: 1280, height: 800 }], pages: [{ ...page, viewports: ['mobile'] }] };
  assert.ok(validateFrontendConfig(onlyMobile).some(v => v.includes('pages[0].viewports names unknown screen size mobile')), JSON.stringify(validateFrontendConfig(onlyMobile)));
  assert.ok(validateFrontendConfig({ ...onlyMobile, pages: [{ ...page, viewports: [] }] }).some(v => v.includes('pages[0].viewports must list at least one')));
  await assert.rejects(runFrontendChecks(onlyMobile, { outputDir: await mkdtemp(join(tmpdir(), 'r8-none-')) }), /unknown screen size/);
  assert.deepEqual(validateFrontendConfig({ ...onlyMobile, pages: [{ ...page, viewports: ['desktop'] }] }), []);
});

test('every check context blocks service workers, whose requests would bypass the network rule', async () => {
  const { openLocalContext } = await import('../src/local-requests.ts');
  let options = null;
  let routed = null;
  const browser = { newContext: async given => { options = given; return { route: async (pattern) => { routed = pattern; } }; } };
  await openLocalContext(browser, 'http://127.0.0.1:5321/', { viewport: { width: 320, height: 640 }, serviceWorkers: 'allow' });
  assert.equal(options.serviceWorkers, 'block', 'a caller cannot switch it back on');
  assert.deepEqual(options.viewport, { width: 320, height: 640 });
  assert.equal(routed, '**/*');
});

test('correct pages produce no findings and save screenshots and traces', { skip }, async () => {
  const report = await run(['valid', 'reserved-space', 'reduced-motion']);
  assert.deepEqual(report.findings, []);
  assert.equal(report.verdict, 'passed');
  assert.ok(report.artifacts.includes('valid-mobile.png') && report.artifacts.includes('valid-mobile-trace.zip'));
  assert.deepEqual(report.checks.find(check => check.rule === 'lighthouse').status, 'skipped');
});

test('planted bugs are found at every screen size', { skip }, async () => {
  const report = await run(['overflow', 'runtime-error', 'layout-shift']);
  assert.equal(report.verdict, 'failed');
  assert.deepEqual(rules(report, 'overflow', 'deterministic'), ['desktop:horizontal-overflow', 'mobile:horizontal-overflow']);
  assert.deepEqual(rules(report, 'runtime-error', 'deterministic'), ['desktop:runtime-errors', 'mobile:runtime-errors']);
  assert.deepEqual(rules(report, 'layout-shift', 'deterministic'), ['desktop:layout-shift', 'mobile:layout-shift']);
  assert.match(report.findings.find(finding => finding.rule === 'horizontal-overflow').selector, /div#table/);
});

test('best-guess warnings are listed separately and do not fail the check', { skip }, async () => {
  const report = await run(['keyboard', 'small-targets', 'motion']);
  assert.equal(report.verdict, 'passed');
  assert.equal(report.deterministic_findings, 0);
  assert.ok(rules(report, 'keyboard').includes('desktop:keyboard-reachability'));
  assert.deepEqual(rules(report, 'small-targets'), ['mobile:touch-target-size']);
  assert.deepEqual(rules(report, 'motion'), ['desktop:reduced-motion', 'mobile:reduced-motion']);
});

test('phone basics: a missing viewport tag fails; tiny text and a hidden keyboard focus are flagged for review', { skip }, async () => {
  const report = await run(['no-viewport-meta', 'tiny-text', 'no-focus-style']);
  assert.deepEqual(rules(report, 'no-viewport-meta', 'deterministic'), ['mobile:viewport-meta']);
  assert.deepEqual(rules(report, 'tiny-text'), ['mobile:small-text']);
  assert.deepEqual(rules(report, 'no-focus-style'), ['desktop:focus-indicator', 'mobile:focus-indicator']);
  assert.equal(report.findings.find(finding => finding.rule === 'small-text').selector, 'p#fine-print');
});

const desktop = [{ name: 'desktop', width: 1280, height: 800 }];
const page = id => ({ id, url: `file:test/fixtures/frontend/${id}.html`, settle_ms: 300 });
async function runBehavior(pages, extra) {
  return runFrontendChecks({ version: 1, viewports: desktop, pages, ...extra }, { outputDir: await mkdtemp(join(tmpdir(), 'r8-behavior-')), baseDir: repositoryPath });
}

test('behavior checks need a seed and a list of states', () => {
  const base = { version: 1, viewports: desktop, pages: [page('valid')] };
  assert.ok(validateFrontendConfig({ ...base, explore: {} }).some(v => v.includes('explore.seed')));
  assert.ok(validateFrontendConfig({ ...base, properties: { seed: 1, width: [100, 50] } }).some(v => v.includes('properties.width')));
  assert.ok(validateFrontendConfig({ ...base, statecharts: [{ id: 'c', page: 'valid', initial: 'x', states: { a: { visible: 'main' } }, transitions: [] }] }).some(v => v.includes('initial')));
});

test('random clicking (same seed, same clicks) finds a crash that needs several steps, every time, and leaves working pages alone', { skip }, async () => {
  // Seed 7 reaches the crash at step 4 (add, add, a key, add); ten steps keep
  // the working page's full walk short. The repeat only needs the crashing page.
  const explore = { seed: 7, runs: 1, steps: 10 };
  const first = await runBehavior([page('explore-crash'), page('valid')], { explore });
  const crash = first.findings.filter(finding => finding.rule === 'explore' && finding.page === 'explore-crash');
  assert.equal(crash.length >= 1, true, JSON.stringify(first.findings));
  assert.match(crash[0].message, /cart overflow at third item/);
  assert.match(crash[0].message, /Reproduce: .*click button#add/);
  assert.deepEqual(first.findings.filter(finding => finding.page === 'valid'), []);
  const second = await runBehavior([page('explore-crash')], { explore });
  assert.equal(second.findings.find(finding => finding.rule === 'explore').message, crash[0].message, 'same seed, same sequence');
});

test('when a page overflows sideways, the check finds the exact screen width where it starts', { skip }, async () => {
  const report = await runBehavior([page('narrow-overflow'), page('valid')], { properties: { seed: 5, samples: 6, width: [320, 1280] } });
  const finding = report.findings.find(item => item.rule.startsWith('property:') && item.page === 'narrow-overflow');
  assert.ok(finding, JSON.stringify(report.findings));
  // 16px left padding + 328px min-width = 344px; overflow of 1px is tolerated, so 342px is the widest failing width.
  assert.equal(finding.value, 342);
  assert.match(finding.message, /passes at 343px/);
  assert.equal(report.findings.filter(item => item.page === 'valid').length, 0);
});

test('a state model catches a dialog that ignores Escape and a double-click bug; the correct dialog passes', { skip }, async () => {
  const chart = id => ({
    id: 'name-dialog', page: id, initial: 'closed',
    states: { closed: { visible: '#open', hidden: ['#dialog'] }, open: { visible: '#dialog', after_reload: 'closed' } },
    transitions: [
      { from: 'closed', event: { click: '#open' }, to: 'open', repeat_safe: true },
      { from: 'open', event: { press: 'Escape' }, to: 'closed' },
      { from: 'open', event: { click: '#close' }, to: 'closed' }
    ],
    forbidden: [{ from: 'closed', event: { press: 'Escape' }, reason: 'Escape must not open anything' }]
  });
  const buggy = await runBehavior([page('dialog-bugs')], { statecharts: [chart('dialog-bugs')] });
  const messages = buggy.findings.filter(item => item.rule === 'statechart:name-dialog').map(item => item.message);
  assert.ok(messages.some(message => /closed --click #open--> open \(event fired twice\): did not reach open/.test(message)), messages.join('\n'));
  assert.ok(messages.some(message => /open --press Escape--> closed: did not reach closed/.test(message)), messages.join('\n'));
  assert.equal(messages.length, 2, messages.join('\n'));
  const ok = await runBehavior([page('dialog-ok')], { statecharts: [chart('dialog-ok')] });
  assert.deepEqual(ok.findings, []);
  assert.equal(ok.behavior.statecharts['name-dialog'], 5);
});

test('lighthouse is reported as skipped, never passed, when it is not installed', { skip }, async () => {
  const report = await runBehavior([page('valid')], { lighthouse: { min_scores: { performance: 0.9 } } });
  const outcome = report.checks.find(check => check.rule === 'lighthouse');
  assert.equal(outcome.status, 'skipped');
  assert.match(outcome.reason, /not installed/);
});

// Data states need a real local server: the views fetch their data, which a
// file: page cannot do.
async function serveFixtures() {
  const { createServer } = await import('node:http');
  const { readFile } = await import('node:fs/promises');
  const server = createServer(async (request, response) => {
    if (request.url.split('?')[0] === '/api/orders') { response.writeHead(200, { 'content-type': 'application/json' }); response.end('[{"name":"Flat white"}]'); return; }
    try {
      const body = await readFile(join(repositoryPath, 'test/fixtures/frontend', request.url.slice(1)));
      response.writeHead(200, { 'content-type': 'text/html' }); response.end(body);
    } catch { response.writeHead(404); response.end(); }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(done => server.close(done)) };
}

const ordersStates = id => ({
  id: 'orders', page: id, request: '**/api/orders',
  ready: { visible: '#orders li' },
  loading: { visible: '[aria-busy="true"]' },
  error: { visible: '[role="alert"]', status: 503, recover: 'button:has-text("Try again")' },
  empty: { visible: '#empty', body: '[]' },
  timeout_ms: 1500
});

test('loading/error/empty checks need a request, a state to force and an empty response', () => {
  const base = { version: 1, viewports, pages: [page('valid')] };
  assert.ok(validateFrontendConfig({ ...base, data_states: [{ id: 'a', page: 'valid' }] }).some(v => v.includes('request')));
  assert.ok(validateFrontendConfig({ ...base, data_states: [{ id: 'a', page: 'valid', request: '**/api', ready: { visible: 'ul' } }] }).some(v => v.includes('at least one of loading, error or empty')));
  assert.ok(validateFrontendConfig({ ...base, data_states: [{ id: 'a', page: 'valid', request: '**/api', empty: { visible: 'p' } }] }).some(v => v.includes('empty.body is required')));
  assert.ok(validateFrontendConfig({ ...base, data_states: [{ id: 'a', page: 'valid', request: '**/api', error: { visible: 'p', recover: 'button' } }] }).some(v => v.includes('needs a ready state')));
  assert.ok(validateFrontendConfig({ ...base, data_states: [{ id: 'a', page: 'nope', request: '**/api', error: { visible: 'p', status: 200 } }] }).some(v => v.includes('unknown page')));
  assert.ok(validateFrontendConfig({ ...base, data_states: [{ id: 'a', page: 'valid', request: '**/api', actions: [{ tap: 'x' }], loading: { visible: 'p' } }] }).some(v => v.includes('actions[0]')));
  assert.deepEqual(validateFrontendConfig({ ...base, data_states: [{ ...ordersStates('valid') }] }), []);
});

test('loading, error and empty screens: a complete view passes; missing screens and an error with no way out are caught on a phone', { skip }, async () => {
  const server = await serveFixtures();
  try {
    const pages = ['states-ok', 'states-missing', 'states-error-no-recovery'].map(id => ({ id, url: `${server.origin}/${id}.html`, settle_ms: 300 }));
    const mobile = viewports.filter(viewport => viewport.mobile);
    const report = await runFrontendChecks({ version: 1, viewports: mobile, pages, data_states: pages.map(item => ordersStates(item.id)) }, { outputDir: await mkdtemp(join(tmpdir(), 'r8-states-')), baseDir: repositoryPath });
    const stateRules = id => report.findings.filter(finding => finding.page === id && (finding.rule.startsWith('state-') || finding.message.startsWith('orders:'))).map(finding => finding.rule).sort();
    assert.deepEqual(stateRules('states-ok'), [], JSON.stringify(report.findings));
    assert.deepEqual(report.findings.filter(finding => finding.page === 'states-ok'), []);
    assert.deepEqual(stateRules('states-missing'), ['state-empty', 'state-error', 'state-loading']);
    assert.deepEqual(stateRules('states-error-no-recovery'), ['horizontal-overflow', 'state-empty', 'state-recovery']);
    assert.ok(report.findings.some(finding => finding.page === 'states-error-no-recovery' && finding.rule === 'horizontal-overflow' && /error state/.test(finding.message)));
    assert.equal(report.behavior.data_states.orders, 12, 'four states on each of three pages');
    assert.equal(report.verdict, 'failed');
  } finally { await server.close(); }
});

test('those checks can start from typing and recover by acting, as on a search field', { skip }, async () => {
  const server = await serveFixtures();
  try {
    const pages = [{ id: 'states-search', url: `${server.origin}/states-search.html`, settle_ms: 300 }];
    const entry = {
      id: 'search', page: 'states-search', request: '**/api/orders?**',
      actions: [{ fill: '#q', text: 'flat' }],
      ready: { visible: '#orders li' },
      loading: { visible: '[aria-busy="true"]' },
      error: { visible: '[role="alert"]', recover: [{ click: '#q' }, { press: 'Enter' }] },
      empty: { visible: '#empty', body: '[]' },
      timeout_ms: 1500
    };
    const report = await runFrontendChecks({ version: 1, viewports: viewports.filter(viewport => viewport.mobile), pages, data_states: [entry] }, { outputDir: await mkdtemp(join(tmpdir(), 'r8-states-')), baseDir: repositoryPath });
    assert.deepEqual(report.findings, []);
    assert.equal(report.behavior.data_states.search, 4);
    // The same view without a way to retry: recovery must fail.
    const deadEnd = { ...entry, error: { ...entry.error, recover: [{ click: 'h1' }] } };
    const failed = await runFrontendChecks({ version: 1, viewports: viewports.filter(viewport => viewport.mobile), pages, data_states: [deadEnd] }, { outputDir: await mkdtemp(join(tmpdir(), 'r8-states-')), baseDir: repositoryPath });
    assert.deepEqual(failed.findings.map(finding => finding.rule), ['state-recovery']);
  } finally { await server.close(); }
});

const designTokens = { colors: ['#1b1b1f', '#fbfaf7', '#0b57d0', '#d7d4cc'], radii: [8], spacing: [8, 16, 24], font_sizes: [16, 24] };
const brandException = { selector: '.badge-brand', properties: ['background-color'], reason: "Partner badge uses the partner's brand color by contract." };

test('design checks need design tokens or layout rules, and every exception needs a reason', () => {
  const base = { version: 1, viewports: desktop, pages: [page('valid')] };
  assert.ok(validateFrontendConfig({ ...base, design: {} }).some(v => v.includes('design needs tokens')));
  assert.ok(validateFrontendConfig({ ...base, design: { tokens: designTokens, exceptions: [{ selector: '.x', reason: '' }] } }).some(v => v.includes('reason must explain')));
  assert.ok(validateFrontendConfig({ ...base, design: { tokens: { radii: ['round'] } } }).some(v => v.includes('radii')));
  assert.deepEqual(validateFrontendConfig({ ...base, design: { tokens: designTokens, exceptions: [brandException], composition: true } }), []);
});

test('design rules: colors and sizes outside the tokens fail, a justified exception passes, a generic-looking layout is flagged for review', { skip }, async () => {
  const pages = [page('design-ok'), page('design-generic')];
  const before = await runBehavior(pages, {});
  assert.deepEqual(before.findings, [], 'without a declared contract the base checks see nothing wrong');
  const report = await runBehavior(pages, { design: { tokens: designTokens, exceptions: [brandException], composition: true } });
  assert.deepEqual(report.findings.filter(finding => finding.page === 'design-ok'), []);
  assert.equal(report.behavior.design.exceptions_applied, 1);
  const generic = report.findings.filter(finding => finding.page === 'design-generic');
  assert.deepEqual(generic.filter(finding => finding.kind === 'deterministic').map(finding => finding.message.split(' is not')[0]).sort(), ['background-color rgb(243, 242, 238)', 'border-radius 12px', 'padding 13px']);
  assert.deepEqual(generic.filter(finding => finding.kind === 'heuristic').map(finding => `${finding.rule}:${finding.selector}`).sort(), ['decorative-gradient:header.hero', 'nested-cards:div.card inside section.card']);
  assert.equal(report.verdict, 'failed');
  const withoutException = await runBehavior([page('design-ok')], { design: { tokens: designTokens } });
  assert.match(withoutException.findings[0].message, /background-color rgb\(255, 90, 31\)/);
});

test('the markdown report lists severity, evidence, next action and artifact', async () => {
  const { renderFrontendMarkdown } = await import('../src/frontend-markdown.ts');
  const markdown = renderFrontendMarkdown({
    format: 'r8stack-frontend-report/v1', verdict: 'failed', deterministic_findings: 1, heuristic_findings: 1, created_at: '2026-12-06T00:00:00.000Z',
    findings: [
      { rule: 'design-token', kind: 'deterministic', page: 'home', viewport: 'mobile', message: 'padding 13px is not a declared token', selector: 'section.card' },
      { rule: 'nested-cards', kind: 'heuristic', page: 'home', viewport: 'mobile', message: 'a card | inside a card' }
    ],
    checks: [{ rule: 'axe', status: 'skipped', reason: 'axe-core is not installed' }],
    artifacts: ['home-mobile.png', 'home-mobile-trace.zip']
  });
  assert.match(markdown, /\| blocking \| home @ mobile \| `design-token` \| padding 13px is not a declared token \(section\.card\) \| Replace the value with a declared token/);
  assert.match(markdown, /\| review \| home @ mobile \| `nested-cards` \| a card \\\| inside a card/);
  assert.match(markdown, /\[home-mobile\.png\]\(home-mobile\.png\)/);
  assert.match(markdown, /- `axe`: axe-core is not installed/);
});

test('animation checks need one trigger and reasonable limits', () => {
  const base = { version: 1, viewports: desktop, pages: [page('motion-ok')] };
  assert.ok(validateFrontendConfig({ ...base, motion: { trigger: { click: '#a', press: 'Enter' } } }).some(v => v.includes('motion.trigger')));
  assert.ok(validateFrontendConfig({ ...base, motion: { long_frame_ms: 16 } }).some(v => v.includes('long_frame_ms')));
  assert.ok(validateFrontendConfig({ ...base, motion: { pages: ['nope'] } }).some(v => v.includes('unknown page')));
  assert.deepEqual(validateFrontendConfig({ ...base, motion: { trigger: { click: '#open' }, observe_ms: 1500, max_long_frames: 0 } }), []);
});

test('animation check: dropped frames and jumping content fail, animating layout and endless loops are flagged, frames are saved', { skip }, async () => {
  const pages = [page('motion-ok'), page('motion-janky')];
  const before = await runBehavior(pages, { layout_shift_threshold: 0 });
  assert.equal(before.deterministic_findings, 0, 'under reduced motion the base checks cannot see the costly motion');
  assert.equal(before.checks.find(check => check.rule === 'motion').status, 'skipped');
  const report = await runBehavior(pages, { layout_shift_threshold: 0, motion: { trigger: { click: '#open' }, observe_ms: 1500 } });
  assert.deepEqual(report.findings.filter(finding => finding.page === 'motion-ok'), []);
  const janky = report.findings.filter(finding => finding.page === 'motion-janky' && finding.rule.startsWith('motion:'));
  assert.deepEqual(janky.filter(finding => finding.kind === 'deterministic').map(finding => finding.rule).sort(), ['motion:frames', 'motion:layout-shift']);
  assert.ok(janky.find(finding => finding.rule === 'motion:frames').value >= 3);
  assert.deepEqual(janky.filter(finding => finding.kind === 'heuristic').map(finding => `${finding.rule}:${finding.selector}`).sort(), ['motion:infinite:div#dot', 'motion:layout-property:div#banner.open (height)']);
  for (const label of ['start', 'middle', 'end']) assert.ok(report.artifacts.includes(`motion-ok-desktop-motion-${label}.png`));
  assert.equal(report.behavior.motion.observed, 2);
});

test('a named radio group is a single Tab stop, and a label counts toward the touch target size', { skip }, async () => {
  const report = await run(['radio-group']);
  assert.equal(report.findings.filter(finding => finding.rule === 'keyboard-reachability').length, 0, JSON.stringify(report.findings));
  const targets = report.findings.filter(finding => finding.rule === 'touch-target-size');
  assert.equal(targets.length, 1, 'only the unlabeled radio is too small');
  assert.equal(targets[0].viewport, 'mobile');
});

test('a processing flow model catches a lost job on reload, Escape cancelling work and a double-click retry; the correct flow passes', { skip }, async () => {
  const chart = id => ({
    id: 'processing', page: id, initial: 'idle',
    states: {
      idle: { visible: '#start', hidden: ['#progress'] },
      processing: { visible: '#progress', hidden: ['#error', '#start'], after_reload: 'processing' },
      failed: { visible: '#error', hidden: ['#result'] },
      ready: { visible: '#result', hidden: ['#progress'] }
    },
    transitions: [
      { from: 'idle', event: { click: '#start' }, to: 'processing' },
      { from: 'processing', event: { click: '#sim-fail' }, to: 'failed' },
      { from: 'processing', event: { click: '#sim-done' }, to: 'ready' },
      { from: 'failed', event: { click: '#retry' }, to: 'processing', repeat_safe: true }
    ],
    forbidden: [{ from: 'processing', event: { press: 'Escape' }, reason: 'Escape must not cancel a running job' }]
  });
  const buggy = await runBehavior([page('processing-bugs')], { statecharts: [chart('processing-bugs')] });
  const messages = buggy.findings.filter(item => item.rule === 'statechart:processing').map(item => item.message);
  assert.ok(messages.some(message => /failed --click #retry--> processing \(event fired twice\): did not reach processing/.test(message)), messages.join('\n'));
  assert.ok(messages.some(message => /processing --reload--> processing: interrupted by a reload/.test(message)), messages.join('\n'));
  assert.ok(messages.some(message => /processing --press Escape--> \(forbidden\): left state processing/.test(message)), messages.join('\n'));
  assert.equal(messages.length, 3, messages.join('\n'));
  const ok = await runBehavior([page('processing-ok')], { statecharts: [chart('processing-ok')] });
  assert.deepEqual(ok.findings, []);
  assert.equal(ok.behavior.statecharts.processing, 6);
});

test('no browser check reaches another local port: base checks, motion and the screenshot history stay on the page origin', { skip }, async () => {
  const { createServer } = await import('node:http');
  const listen = server => new Promise(done => server.listen(0, '127.0.0.1', () => done(server.address().port)));
  let hits = 0;
  const other = createServer((request, response) => { hits += 1; response.writeHead(200, { 'access-control-allow-origin': '*' }).end('x'); });
  const otherPort = await listen(other);
  // The page also asks its own origin for /away, which redirects to the other port, and for /moved, which redirects
  // within the origin: the first must never arrive, the second must still work.
  const ownHits = [];
  const page = createServer((request, response) => {
    ownHits.push(request.url);
    if (request.url === '/away') return response.writeHead(302, { location: `http://127.0.0.1:${otherPort}/redirected` }).end();
    if (request.url === '/moved') return response.writeHead(302, { location: '/arrived' }).end();
    if (request.url === '/arrived') return response.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Origin</title></head><body><main><h1>Origin</h1><img alt="pixel" src="http://127.0.0.1:${otherPort}/pixel.png" width="1" height="1"><img alt="away" src="/away" width="1" height="1"><script>fetch('http://127.0.0.1:${otherPort}/beacon').catch(() => {}); fetch('/away').catch(() => {}); fetch('/moved').catch(() => {});</script></main></body></html>`);
  });
  const pagePort = await listen(page);
  try {
    const url = `http://127.0.0.1:${pagePort}/`;
    await runFrontendChecks({ version: 1, viewports: desktop, pages: [{ id: 'origin', url, settle_ms: 300 }], ignore_errors: ['.*'], motion: { observe_ms: 200 } }, { outputDir: await mkdtemp(join(tmpdir(), 'r8-origin-')) });
    const { captureVisualHistory } = await import('../src/visual-history.ts');
    const history = await mkdtemp(join(tmpdir(), 'r8-origin-history-'));
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '-q'], { cwd: history });
    execFileSync('git', ['-c', 'user.email=a@example.invalid', '-c', 'user.name=A', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: history });
    await captureVisualHistory({ format: 'r8stack-visual/v1', feature: 'origin', ticket: 'T-1', viewports: [{ name: 'desktop', width: 1280, height: 800 }], checkpoints: [{ id: 'home', criterion: 'AC-1', url, viewports: ['desktop'] }] }, { cwd: history, outputDir: join(history, 'out') });
    assert.equal(hits, 0, `${hits} request(s) reached the other port`);
    assert.ok(ownHits.includes('/arrived'), `a redirect within the origin still works: ${ownHits.join(', ')}`);
  } finally {
    await new Promise(done => other.close(done));
    await new Promise(done => page.close(done));
  }
});

test('a data state needs at least one screen size belonging to its page', () => {
  const pages = [{ ...page('valid'), viewports: ['desktop'] }];
  for (const screens of [[], ['mobile'], ['desktop', 'mobile']]) {
    const config = { version: 1, viewports, pages, data_states: [{ ...ordersStates('valid'), viewports: screens }] };
    assert.ok(validateFrontendConfig(config).some(message => message.includes('data_states[0].viewports')), JSON.stringify(screens));
  }
});

test('an existing heading does not prove error or empty states when the data request never ran', { skip }, async () => {
  const report = await runBehavior([page('valid')], {
    data_states: [{ id: 'orders', page: 'valid', request: '**/not-called', error: { visible: 'h1' }, empty: { visible: 'h1', body: '[]' }, timeout_ms: 250 }]
  });
  assert.equal(report.verdict, 'failed');
  assert.equal(report.behavior.data_states.orders, 0);
  assert.deepEqual(report.findings.filter(item => item.message.includes('no request matched')).map(item => item.rule), ['state-error', 'state-empty']);
});

test('a data state plan cannot be empty', () => {
  const config = { version: 1, viewports: [viewports[0]], pages: [page('valid'), page('reserved-space')] };
  assert.ok(validateFrontendConfig({ ...config, data_states: [] }).some(message => message.includes('data_states')));
});
