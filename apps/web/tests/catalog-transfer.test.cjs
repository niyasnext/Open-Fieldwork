const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const transfer = load('catalog-transfer');

test('The import button says what it will do', () => {
  const summary = (values) => ({ rows: 0, invalid: 0, new: 0, update: 0, unchanged: 0, skipped: 0, ...values });
  assert.equal(transfer.importAction(summary({ new: 1 })), 'Import 1 new item');
  assert.equal(transfer.importAction(summary({ new: 3, update: 1 })), 'Import 3 new items and 1 update');
  assert.equal(transfer.importAction(summary({ update: 2 })), 'Import 2 updates');
  assert.equal(transfer.importAction(summary({ unchanged: 4, skipped: 1 })), null);
  assert.equal(transfer.changeList(['unitPriceCents', 'taxable', 'type']), 'unit price, taxable, category');
  assert.equal(
    transfer.changeList(['bookable', 'bookingMinutes', 'allowQuantity', 'maxQuantity']),
    'bookable, duration, quantity enabled, maximum quantity',
  );
  assert.equal(transfer.catalogStatusLabels.SKIPPED, 'Exists; not updated');
});

test('The sample file has the import headings and a service and a product', () => {
  const lines = transfer.catalogSampleCsv.trim().split('\r\n');
  // The sample carries the online booking columns too.
  assert.equal(
    lines[0],
    'Name,Description,Unit Price,Unit Cost,Taxable,Category,Active,Bookable,Duration mins,Quantity enabled,Minimum quantity,Maximum quantity',
  );
  assert.deepEqual(
    lines.slice(1).map((line) => line.split(',').length),
    [12, 12],
  );
  assert.deepEqual(
    lines.slice(1).map((line) => line.split(',')[5]),
    ['Service', 'Product'],
  );
});
