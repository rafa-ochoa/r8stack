import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { buildReport, loadSnapshot } from '../scripts/content-report.mjs';

const root = join(import.meta.dirname, '..');
const fixtures = join(root, 'test/fixtures/content-report');
const current = await loadSnapshot(join(fixtures, 'week-2'));
const previous = await loadSnapshot(join(fixtures, 'week-1'));

test('the weekly report keeps views, clones, stars and installs as separate measures', () => {
  const report = buildReport(current, previous);
  assert.match(report, /week ending 2026-12-06/);
  assert.match(report, /\| Repository views \| 47 over 7 day\(s\) \|/);
  assert.match(report, /\| Clones \| 9 over 7 day\(s\) \|/);
  assert.match(report, /\| Stars \(total\) \| 13 \(\+3 since the previous snapshot\) \|/);
  assert.match(report, /\| Installs \| \*\*not observable\*\* \|/);
  assert.doesNotMatch(report, /conversion rate|\d+(\.\d+)?% conver/i, 'no merged funnel number');
});

test('posts are attributed only by their own landing path, and missing ones are not shown as zero', () => {
  const report = buildReport(current, previous);
  assert.match(report, /\| A test that protects nothing \| linkedin \| `[^`]*weak-test\.txt` \| 8 \| 5 \|/);
  assert.match(report, /\| Stale receipt \| linkedin \| `[^`]*stale-receipt\.txt` \| not in top 10 \| — \|/);
  assert.match(report, /## Limitations[\s\S]*Query strings[\s\S]*Clones are not installs/);
});

test('installs are reported only with a named source', () => {
  const report = buildReport({ ...current, installs: { count: 4, source: 'skills directory listing', as_of: '2026-12-06' } });
  assert.match(report, /\| Installs \| 4 \(source: skills directory listing, as of 2026-12-06\) \|/);
});

// The allowed exceptions: `r8stack smoke` sends plain GET requests to the
// deployment URLs the user lists in their own smoke config, and nowhere else;
// browser checks forward a request the page under test made, only after it
// passed the exact-origin check, so a redirect can be checked before it is followed.
const userTargetedRequests = new Set(['src/deployment-smoke.ts', 'src/local-requests.ts']);

test('r8stack itself makes no network calls that could report on users', async () => {
  for (const dir of ['bin', 'src', 'scripts']) {
    for (const name of await readdir(join(root, dir))) {
      if (userTargetedRequests.has(`${dir}/${name}`)) continue;
      const source = await readFile(join(root, dir, name), 'utf8');
      assert.doesNotMatch(source, /\bfetch\(|node:https?['"]|sendBeacon|XMLHttpRequest/, `${dir}/${name} must not send data anywhere`);
    }
  }
});
