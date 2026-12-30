const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const costing = load('job-costing');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Margins read to one decimal', () => {
  assert.deepEqual([3909, 7500, -20000, 0].map(costing.marginText), ['39.1%', '75%', '-200%', '0%']);
});

test('The bar splits the larger of price or costs', () => {
  assert.deepEqual(
    plain(
      costing.costingSegments({
        revenueCents: 10000,
        lineItemCostCents: 2000,
        laborCostCents: 3000,
        expenseCents: 1000,
        profitCents: 4000,
      }),
    ),
    { lineItems: 20, labor: 30, expenses: 10, profit: 40 },
  );
  assert.deepEqual(
    plain(
      costing.costingSegments({
        revenueCents: 1000,
        lineItemCostCents: 3000,
        laborCostCents: 1000,
        expenseCents: 0,
        profitCents: -3000,
      }),
    ),
    { lineItems: 75, labor: 25, expenses: 0, profit: 0 },
    'a loss fills the bar with costs',
  );
  assert.deepEqual(
    plain(
      costing.costingSegments({
        revenueCents: 0,
        lineItemCostCents: 0,
        laborCostCents: 0,
        expenseCents: -500,
        profitCents: 500,
      }),
    ),
    { lineItems: 0, labor: 0, expenses: 0, profit: 100 },
    'credits do not draw a negative segment',
  );
});

test('A finished job shows its margin; an active one its costs so far; recurring figures name the window', () => {
  assert.deepEqual(plain(costing.headline({ complete: true, marginBps: 3909 })), {
    label: 'Profit margin',
    value: '39.1%',
  });
  assert.deepEqual(plain(costing.headline({ complete: false, marginBps: 3909 })), {
    label: 'Costs so far',
    value: null,
  });
  assert.equal(costing.windowNote({ window: 'ALL_TIME' }, ''), 'The whole job.');
  assert.equal(
    costing.windowNote({ window: 'LAST_30_DAYS', visits: 3 }, 'Sep 17 – Oct 16'),
    'The last 30 days, including today (Sep 17 – Oct 16) · 3 visits.',
  );
  assert.equal(
    costing.windowNote({ window: 'LAST_30_DAYS', visits: 1, invoiceReminders: 2 }, 'Sep 17 – Oct 16'),
    'The last 30 days, including today (Sep 17 – Oct 16) · 1 visit · 2 invoice reminders.',
  );
});
