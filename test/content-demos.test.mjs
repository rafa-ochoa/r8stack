import assert from 'node:assert/strict';
import test from 'node:test';

import { loadPlaywright } from '../src/frontend-check.ts';
import { runContentDemos } from '../scripts/content-demos.mjs';

test('each demo runs real commands and tells the story: the agent says done, r8stack catches the gap, the fix is verified', async () => {
  const demos = Object.fromEntries((await runContentDemos()).map(demo => [demo.id, demo.steps]));
  assert.deepEqual(demos['stale-receipt'].map(step => step.exit), [0, 2, 0, 0]);
  assert.match(demos['stale-receipt'][1].output, /state: stale/);
  assert.deepEqual(demos['weak-test'].map(step => step.exit), [0, 1, 0]);
  assert.match(demos['weak-test'][1].output, /result: missed/);
  assert.match(demos['weak-test'][2].output, /result: caught/);
  if (loadPlaywright() === null) assert.match(demos['layout-shift'][0].output, /skipped all/);
  else {
    assert.deepEqual(demos['layout-shift'].map(step => step.exit), [1, 0]);
    assert.match(demos['layout-shift'][0].output, /FAIL checkout@mobile layout-shift/);
  }
  for (const steps of Object.values(demos)) for (const step of steps) assert.doesNotMatch(step.output, /\/tmp\/|r8-sample-shop-/, 'temporary paths are normalized');
});
