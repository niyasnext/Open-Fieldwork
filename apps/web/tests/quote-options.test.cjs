const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const {
  quoteLineState,
  quoteLineLabel,
  hasOptionalItems,
  selectedOptionalIds,
  withSelection,
  optionalSummary,
  quoteLinePayload,
  includedPreviewCents,
  discountLine,
  lineCents,
  discountLineNote,
} = load('quote-options');
const plain = (value) => JSON.parse(JSON.stringify(value));
const items = [
  { id: 'base', name: 'Base', quantity: 1, unitPriceCents: 10000 },
  { id: 'wash', name: 'Wash', quantity: 1, unitPriceCents: 4000, optional: true, selected: true },
  { id: 'edge', name: 'Edge', quantity: 2, unitPriceCents: 1250, optional: true, selected: false },
];

test('optional items use the client-hub labels and required items carry none', () => {
  assert.deepEqual(items.map(quoteLineState), ['required', 'optional', 'excluded']);
  assert.deepEqual(items.map(quoteLineLabel), ['', 'Optional', 'Not included']);
  assert.equal(
    quoteLineLabel({ optional: true }),
    'Optional',
    'an optional item is preselected unless it says otherwise',
  );
  assert.equal(hasOptionalItems(items), true);
  assert.equal(hasOptionalItems([items[0]]), false);
  assert.equal(hasOptionalItems(undefined), false);
});

test('a selection lists included optional items only and toggles one item at a time', () => {
  assert.deepEqual(plain(selectedOptionalIds(items)), ['wash']);
  assert.deepEqual(plain(withSelection(['wash'], 'edge', true)), ['wash', 'edge']);
  assert.deepEqual(plain(withSelection(['wash', 'edge'], 'wash', false)), ['edge']);
  assert.deepEqual(plain(withSelection(['wash'], 'wash', true)), ['wash'], 'no duplicate ids');
  assert.equal(optionalSummary(items), '1 of 2 optional items included in the total');
  assert.equal(optionalSummary([items[1]]), '1 of 1 optional item included in the total');
  assert.equal(optionalSummary([items[0]]), '');
});

test('editor payloads keep required items selected and preview only the counted value', () => {
  assert.deepEqual(plain(quoteLinePayload({ name: 'Base', selected: false })), {
    name: 'Base',
    selected: true,
    optional: false,
  });
  assert.deepEqual(plain(quoteLinePayload({ name: 'Edge', optional: true, selected: false })), {
    name: 'Edge',
    optional: true,
    selected: false,
  });
  assert.equal(includedPreviewCents(items), 14000);
});

test('A negative unit price is a discount line that always counts and rounds like the API', () => {
  assert.equal(discountLine({ unitPriceCents: -5000 }), true);
  assert.equal(discountLine({ unitPriceCents: 0 }), false);
  assert.deepEqual([lineCents(1.5, 333), lineCents(1.5, -333), lineCents(0.001, -1)], [500, -500, 0]);
  assert.deepEqual(plain(quoteLinePayload({ name: 'Less', unitPriceCents: -500, optional: true, selected: false })), {
    name: 'Less',
    unitPriceCents: -500,
    optional: false,
    selected: true,
  });
  assert.equal(
    includedPreviewCents([
      { name: 'Work', quantity: 1, unitPriceCents: 10000 },
      { name: 'Less', quantity: 1.5, unitPriceCents: -333 },
    ]),
    9500,
  );
  assert.match(discountLineNote, /tax-exempt items first/);
});
