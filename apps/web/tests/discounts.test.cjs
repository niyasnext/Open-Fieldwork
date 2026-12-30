const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const discounts = load('discounts');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('editors start from the stored percentage or the fixed amount', () => {
  assert.deepEqual(plain(discounts.discountState({ discountCents: 4500, discountBps: 1500 })), {
    kind: 'PERCENT',
    value: 15,
  });
  assert.deepEqual(plain(discounts.discountState({ discountCents: 2550, discountBps: null })), {
    kind: 'AMOUNT',
    value: 25.5,
  });
  assert.deepEqual(plain(discounts.discountState(undefined)), { kind: 'AMOUNT', value: 0 });
});

test('a percentage becomes basis points, an amount becomes cents, and zero clears the discount', () => {
  assert.deepEqual(plain(discounts.discountBody('PERCENT', 12.5)), { discountCents: 0, discountBps: 1250 });
  assert.deepEqual(plain(discounts.discountBody('PERCENT', 0)), { discountCents: 0, discountBps: null });
  assert.deepEqual(plain(discounts.discountBody('AMOUNT', 19.99)), { discountCents: 1999, discountBps: null });
  assert.throws(() => discounts.discountBody('PERCENT', 100.5), /at most 100%/);
  assert.throws(() => discounts.discountBody('AMOUNT', -1), /zero or more/);
});

test('the preview rounds like the API and labels show the percentage', () => {
  assert.equal(discounts.previewDiscountCents(30000, 'PERCENT', 15), 4500);
  assert.equal(discounts.previewDiscountCents(1005, 'PERCENT', 50), 503);
  assert.equal(discounts.previewDiscountCents(1005, 'AMOUNT', 2.5), 250);
  assert.equal(discounts.discountLabel({ discountBps: 1250 }), 'Discount (12.5%)');
  assert.equal(discounts.discountLabel({ discountBps: null }), 'Discount');
});
