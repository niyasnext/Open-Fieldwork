const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const toast = load('toast');

test('a notice carried across navigation shows only within its lifetime', () => {
  const raw = toast.toastRecord('Quote #13 created from quote #12.', 1000);
  assert.equal(toast.storedToast(raw, 1000), 'Quote #13 created from quote #12.');
  assert.equal(toast.storedToast(raw, 1000 + toast.toastLifetimeMs - 1), 'Quote #13 created from quote #12.');
  assert.equal(toast.storedToast(raw, 1000 + toast.toastLifetimeMs), null, 'expired');
  assert.equal(toast.storedToast(raw, 999), null, 'from the future (clock change)');
  for (const bad of [null, '', 'not json', '{"message":5,"at":1}', '{"message":"x"}'])
    assert.equal(toast.storedToast(bad, 1000), null, String(bad));
});
