import test from 'node:test';
import assert from 'node:assert/strict';
import {
  restrictionOf, chainOf, firstConflict, normaliseMode,
} from '../src/utils/storageRules.js';
import { fineWeight, sumWeights, roundMoney } from '../src/utils/decimal.js';

const node = (id, parent_id, storage_mode = 'UNIVERSAL', category_id = null) => ({ id, parent_id, storage_mode, category_id });
const index = (...nodes) => new Map(nodes.map((n) => [n.id, n]));

test('universal nodes impose no restriction; category-specific nodes restrict to their category', () => {
  assert.equal(restrictionOf(node(1, null)), null);
  assert.equal(restrictionOf(node(1, null, 'CATEGORY_SPECIFIC', 5)), 5);
  assert.equal(restrictionOf(node(1, null, 'UNIVERSAL', 5)), null); // stale category on a universal node is ignored
});

test('Ring Design -> Ring Tray -> Ring Box is valid', () => {
  const byId = index(node(1, null, 'CATEGORY_SPECIFIC', 10), node(2, 1, 'CATEGORY_SPECIFIC', 10));
  assert.equal(firstConflict([10], chainOf(2, byId)), null);
});

test('Ring Design -> Universal Tray -> Universal Box is valid', () => {
  const byId = index(node(1, null), node(2, 1));
  assert.equal(firstConflict([10], chainOf(2, byId)), null);
});

test('Necklace Design -> Universal Tray -> Ring Box is INVALID (parent restriction always applies)', () => {
  const byId = index(node(1, null, 'CATEGORY_SPECIFIC', 10), node(2, 1));
  const c = firstConflict([20], chainOf(2, byId));
  assert.equal(c.node.id, 1);
  assert.equal(c.required, 10);
  assert.equal(c.categoryId, 20);
});

test('Chain Design -> Ring Tray -> Universal Box is INVALID (the tray itself restricts)', () => {
  const byId = index(node(1, null), node(2, 1, 'CATEGORY_SPECIFIC', 10));
  assert.equal(firstConflict([30], chainOf(2, byId)).node.id, 2);
});

test('universal box may hold trays of different categories', () => {
  const byId = index(node(1, null), node(2, 1, 'CATEGORY_SPECIFIC', 10), node(3, 1, 'CATEGORY_SPECIFIC', 20));
  assert.equal(firstConflict([10], chainOf(2, byId)), null);
  assert.equal(firstConflict([20], chainOf(3, byId)), null);
});

test('chainOf is cycle-safe', () => {
  const byId = index(node(1, 2), node(2, 1));
  assert.equal(chainOf(1, byId).length, 2);
});

test('normaliseMode: explicit mode, implicit from category, and validation', () => {
  assert.deepEqual(normaliseMode({}), { storage_mode: 'UNIVERSAL', category_id: null });
  assert.deepEqual(normaliseMode({ category_id: 4 }), { storage_mode: 'CATEGORY_SPECIFIC', category_id: 4 });
  assert.deepEqual(normaliseMode({ storage_mode: 'UNIVERSAL', category_id: 4 }), { storage_mode: 'UNIVERSAL', category_id: null });
  assert.deepEqual(normaliseMode({ storage_mode: 'UNIVERSAL', category_id: 4 }, { keepCategoryWhenUniversal: true }), { storage_mode: 'UNIVERSAL', category_id: 4 });
  assert.throws(() => normaliseMode({ storage_mode: 'CATEGORY_SPECIFIC' }), /category/i);
  assert.throws(() => normaliseMode({ storage_mode: 'ALL_CATEGORIES' }), /storage_mode/);
});

test('fine weight: 100 g of 999 gold is 99.900 g, exactly', () => {
  assert.equal(fineWeight(100, 99.9), 99.9);
  assert.equal(fineWeight('100.000', '99.90'), 99.9);
});

test('fine weight rounds to 3 dp: 10.005 g x 91.6% = 9.16458 -> 9.165', () => {
  assert.equal(fineWeight(10.005, 91.6), 9.165);
});

test('fine weight rounding cases', () => {
  assert.equal(fineWeight(1, 91.6), 0.916);
  assert.equal(fineWeight(0.001, 50), 0.001); // 0.0005 g rounds half-up to 0.001
  assert.equal(fineWeight(33.333, 91.6), 30.533); // 30.5330 (30.53303 -> 30.533)
});

test('sumWeights does not accumulate float error', () => {
  assert.equal(sumWeights([0.1, 0.2]), 0.3);
  assert.equal(sumWeights(new Array(10).fill(0.1)), 1);
});

test('roundMoney rounds half-up without binary surprises', () => {
  assert.equal(roundMoney(1.005), 1.01);
  assert.equal(roundMoney(2.675), 2.68);
});
