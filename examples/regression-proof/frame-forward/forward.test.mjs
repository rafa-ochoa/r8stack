import assert from 'node:assert/strict';
import test from 'node:test';
import { installForwarder } from './forward.mjs';

test('a page opened on its own does not forward events to itself', () => {
  const win = {};
  win.parent = win;
  assert.equal(installForwarder(win)('click'), false);
});

test('an embedded page forwards events to its parent', () => {
  const seen = [];
  const parent = { track: (...event) => { seen.push(event); return true; } };
  parent.parent = parent;
  const child = { parent };
  assert.equal(installForwarder(child)('click', 'buy'), true);
  assert.deepEqual(seen, [['click', 'buy']]);
});
