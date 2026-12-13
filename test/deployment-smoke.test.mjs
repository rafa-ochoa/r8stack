import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { extractRevision, runSmokeChecks, validateSmokeConfig } from '../src/deployment-smoke.ts';
import { validateDeployment } from '../src/evidence.ts';

const approved = 'a'.repeat(40);
const other = 'b'.repeat(40);

async function withServer(routes, fn) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, headers: request.headers });
    const route = routes[request.url];
    if (route === undefined) { response.writeHead(404); response.end('missing'); return; }
    if (route.delay) { setTimeout(() => { response.writeHead(200); response.end('late'); }, route.delay); return; }
    response.writeHead(route.status ?? 200, { 'content-type': route.type ?? 'text/plain' });
    response.end(route.body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await fn(base, requests); } finally { server.close(); }
}

function config(base, overrides = {}) {
  return {
    version: 1,
    environment: 'preview',
    provider: 'fixture',
    deployment_id: 'dpl_1',
    revision: { url: `${base}/version.json`, json_field: 'build.commit' },
    checks: [{ id: 'home', url: `${base}/`, expect_status: 200, contains: 'Welcome' }],
    timeout_ms: 2000,
    ...overrides
  };
}

test('the config refuses custom headers, non-GET methods, credentials and plain http to remote sites', () => {
  const violations = validateSmokeConfig({
    version: 1, environment: 'production', provider: 'x', headers: { authorization: 'Bearer x' },
    revision: { url: 'http://example.com/version' },
    checks: [{ id: 'a', url: 'https://user:pass@example.com/', method: 'POST' }]
  });
  assert.ok(violations.some(line => /unknown key "headers"/.test(line)));
  assert.ok(violations.some(line => /unknown key "checks\[0\]\.method"/.test(line)));
  assert.ok(violations.some(line => /must use https/.test(line)));
  assert.ok(violations.some(line => /must not embed credentials/.test(line)));
  assert.deepEqual(validateSmokeConfig(config('http://localhost:1')), []);
});

test('the deployed commit id can be read from plain text or a JSON field, and only a full id is accepted', () => {
  assert.equal(extractRevision(`${approved}\n`), approved);
  assert.equal(extractRevision(JSON.stringify({ build: { commit: approved } }), 'build.commit'), approved);
  assert.equal(extractRevision('abc123'), null);
  assert.equal(extractRevision('not json', 'commit'), null);
});

test('when the site serves the approved commit and its pages load, the deployment receipt says succeeded (read-only requests)', async () => {
  await withServer({ '/version.json': { body: JSON.stringify({ build: { commit: approved } }), type: 'application/json' }, '/': { body: '<h1>Welcome</h1>' } }, async (base, requests) => {
    const out = await mkdtemp(join(tmpdir(), 'r8-smoke-'));
    const { deployment, path } = await runSmokeChecks(config(base), { approvedRevision: approved, outputDir: out });
    assert.equal(deployment.status, 'succeeded');
    assert.equal(deployment.deployed_revision, approved);
    assert.deepEqual(validateDeployment(deployment), []);
    assert.ok(requests.every(request => request.method === 'GET'));
    assert.ok(requests.every(request => request.headers.authorization === undefined && request.headers.cookie === undefined));
    const record = JSON.parse(await readFile(path, 'utf8'));
    assert.match(record.reasons.join(' '), /No rollback or remediation was attempted/);
    assert.equal(deployment.smoke_checks[0].artifacts[0].path, 'smoke/home.txt');
  });
});

test('a site serving a different commit fails, and the receipt records what it saw', async () => {
  await withServer({ '/version.json': { body: JSON.stringify({ build: { commit: other } }) }, '/': { body: 'Welcome' } }, async base => {
    const out = await mkdtemp(join(tmpdir(), 'r8-smoke-'));
    const { deployment, path } = await runSmokeChecks(config(base), { approvedRevision: approved, outputDir: out });
    assert.equal(deployment.status, 'failed');
    assert.equal(deployment.deployed_revision, null);
    assert.deepEqual(validateDeployment(deployment), []);
    const record = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(record.observed_revision, other);
    assert.match(record.reasons.join(' '), /does not match approved revision/);
  });
});

test('a failing page fails the deployment; an unreadable revision or missing deployment id is inconclusive, never succeeded', async () => {
  await withServer({ '/version.json': { body: approved }, '/': { status: 500, body: 'boom' } }, async base => {
    const { deployment } = await runSmokeChecks(config(base, { revision: { url: `${base}/version.json` } }), { approvedRevision: approved, outputDir: await mkdtemp(join(tmpdir(), 'r8-smoke-')) });
    assert.equal(deployment.status, 'failed');
    assert.match(deployment.smoke_checks[0].reason, /expected HTTP 200, got 500/);
  });
  await withServer({ '/': { body: 'Welcome' } }, async base => {
    const { deployment } = await runSmokeChecks(config(base), { approvedRevision: approved, outputDir: await mkdtemp(join(tmpdir(), 'r8-smoke-')) });
    assert.equal(deployment.status, 'inconclusive');
  });
  await withServer({ '/version.json': { body: approved }, '/': { body: 'Welcome' } }, async base => {
    const { deployment } = await runSmokeChecks(config(base, { revision: { url: `${base}/version.json` }, deployment_id: null }), { approvedRevision: approved, outputDir: await mkdtemp(join(tmpdir(), 'r8-smoke-')) });
    assert.equal(deployment.status, 'inconclusive');
  });
});

test('a slow page times out instead of hanging', async () => {
  await withServer({ '/version.json': { body: approved }, '/': { delay: 1500 } }, async base => {
    const { deployment } = await runSmokeChecks(config(base, { revision: { url: `${base}/version.json` }, timeout_ms: 200 }), { approvedRevision: approved, outputDir: await mkdtemp(join(tmpdir(), 'r8-smoke-')) });
    assert.equal(deployment.smoke_checks[0].status, 'timed-out');
    assert.equal(deployment.status, 'inconclusive');
  });
});
