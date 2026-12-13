import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { validateFeatureMap } from '../scripts/validate-feature-map.mjs';

const repositoryPath = join(import.meta.dirname, '..');

async function exampleMap() {
  return JSON.parse(await readFile(join(repositoryPath, 'examples', 'feature-map.json'), 'utf8'));
}

test('the example feature map with a behavior model is valid', async () => {
  assert.deepEqual(validateFeatureMap(await exampleMap()), []);
});

test('a feature map without a behavior model stays valid', async () => {
  const map = await exampleMap();
  delete map.behavior;
  assert.deepEqual(validateFeatureMap(map), []);
});

test('rejects transitions that name undeclared states, events or flows', async () => {
  const map = await exampleMap();
  map.behavior.transitions.push({ from: 'confirmation-shown', event: 'retry', to: 'gone', flow: 'missing-flow' });
  assert.deepEqual(validateFeatureMap(map), [
    'behavior.transitions[2].to must name a declared state',
    'behavior.transitions[2].event must name a declared event',
    'behavior.transitions[2].flow must name a flow id'
  ]);
});

test('rejects unreachable states and unused events', async () => {
  const map = await exampleMap();
  map.behavior.states.push('locked-out');
  map.behavior.events.push('too-many-attempts');
  assert.deepEqual(validateFeatureMap(map), [
    'behavior.states "locked-out" is unreachable from the initial state',
    'behavior.events "too-many-attempts" is not used by any transition'
  ]);
});

test('rejects an invariant without verification evidence', async () => {
  const map = await exampleMap();
  map.behavior.invariants[0].verification = [];
  assert.deepEqual(validateFeatureMap(map), [
    'behavior.invariants[0].verification must include at least one evidence item'
  ]);
});

test('rejects a high-criticality flow that no transition or invariant covers', async () => {
  const map = await exampleMap();
  map.flows.push({
    id: 'reset-password',
    outcome: 'The owner of a valid recovery link can set a new password.',
    criticality: 'high',
    verification: [{ kind: 'test', command: 'pnpm test -- reset-password', status: 'passed' }]
  });
  assert.deepEqual(validateFeatureMap(map), [
    'flow "reset-password" is high criticality but no transition or invariant covers it'
  ]);
});
