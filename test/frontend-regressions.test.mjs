import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadPlaywright, runFrontendChecks } from '../src/frontend-check.ts';
import { describeStatechart, validateBehaviorConfig } from '../src/frontend-explore.ts';

// Behavioral regressions: a processing flow (retry, recovery, interruption,
// race) and the two defects the pilot confirmed on real products, rebuilt as
// sanitized fixtures. Each broken fixture must be caught and each fixed one
// must pass, so either direction regressing fails here.

const repositoryPath = join(import.meta.dirname, '..');
const fixtures = join(repositoryPath, 'test/fixtures/frontend');
const skip = loadPlaywright() === null ? 'Playwright is not installed' : false;
const desktop = [{ name: 'desktop', width: 1280, height: 800 }];

// Each fresh browser gets its own job slot. Count completed polls so a busy
// machine cannot skip the processing state while the browser is paused.
async function serveFixtures() {
  const active = new Map();
  let nextSession = 0;
  const jobs = new Map();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const json = (status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
    if (url.pathname === '/api/jobs' && request.method === 'POST') {
      await new Promise(resolve => setTimeout(resolve, 300));
      const session = request.headers.cookie;
      if (!session) return json(400, { error: 'missing session' });
      if (jobs.get(active.get(session)) > 0) return json(409, { error: 'a job is already running' });
      const id = String(jobs.size + 1);
      active.set(session, id);
      jobs.set(id, 8);
      return json(201, { id });
    }
    const job = url.pathname.match(/^\/api\/jobs\/(\w+)$/);
    if (job !== null) {
      const remaining = jobs.get(job[1]);
      if (remaining === undefined) return json(404, { error: 'unknown job' });
      if (remaining > 0) jobs.set(job[1], remaining - 1);
      return json(200, { status: remaining > 0 ? 'processing' : 'ready' });
    }
    if (!request.headers.cookie) response.setHeader('Set-Cookie', `session=${++nextSession}; Path=/`);
    try {
      const body = await readFile(join(fixtures, url.pathname.replace(/^\//, '').replace(/\.\./g, '')));
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://localhost:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

export const processingChart = {
  id: 'processing',
  page: 'recording',
  initial: 'idle',
  states: {
    idle: { visible: '#start', hidden: ['#progress', '#error', '#result'], description: 'nothing has been sent yet' },
    processing: { visible: '#progress', hidden: ['#start', '#error'], after_reload: ['processing', 'ready'], description: 'the server is working; a reload must not lose the job' },
    ready: { visible: '#result', hidden: ['#progress', '#error'], description: 'the transcript is ready' },
    failed: { visible: '#error', hidden: ['#progress', '#result'], description: 'the request failed and the person can retry' }
  },
  transitions: [
    { from: 'idle', event: { click: '#start' }, to: 'processing', repeat_safe: true, label: 'Process recording' },
    { from: 'processing', event: { wait_ms: 1500 }, to: 'ready', label: 'the job finishes' },
    { from: 'idle', event: { click: '#start' }, to: 'failed', fail_requests: '/api/jobs', label: 'Process recording' },
    { from: 'failed', event: { click: '#retry' }, to: 'processing', label: 'Retry' }
  ],
  forbidden: [{ from: 'processing', event: { press: 'Escape' }, reason: 'there is no cancel; Escape must not drop the job' }]
};

async function runChart(fixture, chart = processingChart) {
  const server = await serveFixtures();
  try {
    const config = { version: 1, viewports: desktop, pages: [{ id: 'recording', url: `${server.origin}/${fixture}`, settle_ms: 300 }], layout_shift_threshold: 0, statecharts: [chart] };
    assert.deepEqual(validateBehaviorConfig(config, ['recording']), []);
    return await runFrontendChecks(config, { outputDir: await mkdtemp(join(tmpdir(), 'r8-processing-')), baseDir: repositoryPath });
  } finally {
    await server.close();
  }
}

test('a processing chart reads as a diagram and plain sentences', () => {
  const text = describeStatechart(processingChart);
  assert.match(text, /stateDiagram-v2/);
  assert.match(text, /idle --> failed: Process recording \(request fails\)/);
  assert.match(text, /From \*\*processing\*\*, press Escape must change nothing: there is no cancel/);
  assert.match(text, /Reloading in \*\*processing\*\* lands in \*\*processing\*\* or \*\*ready\*\*/);
});

test('processing flow: the correct page passes retry, recovery, interruption and race checks', { skip }, async () => {
  const report = await runChart('processing-poll-ok.html');
  assert.deepEqual(report.findings, []);
  assert.equal(report.behavior.statecharts.processing, 6);
  assert.ok(report.artifacts.includes('statechart-processing.md'));
});

test('processing flow: a double start, a reload that loses the job and a dead Retry are each caught', { skip }, async () => {
  const report = await runChart('processing-poll-bugs.html');
  const messages = report.findings.filter(finding => finding.rule === 'statechart:processing').map(finding => finding.message);
  assert.ok(messages.some(message => /idle --click #start--> processing \(event fired twice\): did not reach processing/.test(message)), messages.join('\n'));
  assert.ok(messages.some(message => /processing --reload--> processing or ready: interrupted by a reload/.test(message)), messages.join('\n'));
  assert.ok(messages.some(message => /failed --click #retry--> processing: did not reach processing/.test(message)), messages.join('\n'));
  assert.equal(messages.length, 3, messages.join('\n'));
  assert.equal(report.verdict, 'failed');
});

async function check(fixture, extra) {
  const config = { version: 1, viewports: desktop, pages: [{ id: fixture, url: `file:test/fixtures/frontend/${fixture}.html`, settle_ms: 1200 }], layout_shift_threshold: 0, ...extra };
  return runFrontendChecks(config, { outputDir: await mkdtemp(join(tmpdir(), 'r8-regression-')), baseDir: repositoryPath });
}

test('regression: a frame demo opened on its own recurses on its first tracked click, and exploration finds it', { skip }, async () => {
  const report = await check('frame-forward', { explore: { seed: 3, runs: 2, steps: 12 } });
  const crash = report.findings.find(finding => finding.rule === 'explore');
  assert.ok(crash !== undefined, JSON.stringify(report.findings));
  assert.match(crash.message, /Maximum call stack size exceeded/);
  assert.match(crash.message, /^seed [34], step \d+: .*Reproduce: /);
});

test('regression: the guarded frame demo survives the same exploration', { skip }, async () => {
  const report = await check('frame-forward-fixed', { explore: { seed: 3, runs: 2, steps: 12 } });
  assert.deepEqual(report.findings, []);
});

test('regression: a map credit control that collapses after load under reduced motion is a layout shift', { skip }, async () => {
  const report = await check('reduced-motion-collapse', {});
  assert.deepEqual(report.findings.filter(finding => finding.kind === 'deterministic').map(finding => finding.rule), ['layout-shift']);
});

test('regression: a credit control that is compact from the first paint does not shift', { skip }, async () => {
  const report = await check('reduced-motion-collapse-fixed', {});
  assert.deepEqual(report.findings, []);
});

test('a chart rejects a wait or timeout that is not a positive number, and fail_requests on a forbidden input', () => {
  const chart = structuredClone(processingChart);
  chart.transitions[1].event = { wait_ms: '1500' };
  chart.transitions[0].timeout_ms = -1;
  chart.forbidden[0].fail_requests = 'api/jobs';
  const violations = validateBehaviorConfig({ version: 1, viewports: [{ name: 'desktop', width: 1280, height: 800 }], pages: [{ id: 'recording', url: 'http://localhost:1/' }], statecharts: [chart] }, ['recording']);
  assert.ok(violations.some(item => item.includes('wait_ms must be a positive number')), violations.join('\n'));
  assert.ok(violations.some(item => item.includes('timeout_ms must be a positive number')), violations.join('\n'));
  assert.ok(violations.some(item => item.includes('fail_requests is only used on transitions')), violations.join('\n'));
});

test('a chart rejects reload: false and a transition that ends where it starts', () => {
  const chart = structuredClone(processingChart);
  chart.transitions.push({ from: 'failed', event: { reload: false }, to: 'idle' });
  chart.transitions.push({ from: 'failed', event: { click: '#retry' }, to: 'failed', fail_requests: '/api/jobs' });
  const violations = validateBehaviorConfig({ version: 1, viewports: desktop, pages: [{ id: 'recording', url: 'http://localhost:1/' }], statecharts: [chart] }, ['recording']);
  assert.ok(violations.some(item => item.includes('transitions[4].event.reload must be true')), violations.join('\n'));
  assert.ok(violations.some(item => item.includes('transitions[5] ends where it starts')), violations.join('\n'));
});

test('a failure that no request matched was never injected, so the transition is not counted as checked', { skip }, async () => {
  const chart = { ...structuredClone(processingChart), forbidden: [], transitions: [{ from: 'idle', event: { click: '#start' }, to: 'processing', fail_requests: '/api/not-called', label: 'Process recording' }] };
  for (const state of Object.values(chart.states)) delete state.after_reload;
  const report = await runChart('processing-poll-ok.html', chart);
  const messages = report.findings.map(finding => finding.message);
  assert.ok(messages.some(message => /no request matched \/api\/not-called/.test(message)), messages.join('\n'));
  assert.equal(report.behavior.statecharts.processing, 0);
});
