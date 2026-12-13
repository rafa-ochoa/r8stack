import assert from 'node:assert/strict';
import test from 'node:test';
import { total } from './price.mjs';

test('total adds up the cart', () => {
  assert.equal(total([{ price: 3, quantity: 1 }, { price: 4, quantity: 1 }]), 7);
});

test('total multiplies price by quantity', () => {
  assert.equal(total([{ price: 3, quantity: 2 }]), 6);
});
