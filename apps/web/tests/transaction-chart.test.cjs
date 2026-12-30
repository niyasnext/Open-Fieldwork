const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { seriesCents, transactionDescription, transactionLines, transactionSeries } = load('transaction-chart');
const plain = (value) => JSON.parse(JSON.stringify(value));
const point = (start, paid, refunded, invoiced, cumulative) => ({
  start,
  paidCents: paid,
  refundedCents: refunded,
  invoicedCents: invoiced,
  cumulativePaidCents: cumulative[0],
  cumulativeRefundedCents: cumulative[1],
  cumulativeInvoicedCents: cumulative[2],
});
const points = [
  point('2026-10-01', 0, 0, 12000, [0, 0, 12000]),
  point('2026-10-02', 6500, 0, 0, [6500, 0, 12000]),
  point('2026-10-03', 0, 700, 0, [6500, 700, 12000]),
];
const rupees = (cents) => `₹${(cents / 100).toFixed(2)}`;

test('Three series named as the overview, values per view', () => {
  assert.deepEqual(plain(transactionSeries), [
    ['paid', 'Paid or deposited'],
    ['refunded', 'Refunded'],
    ['invoiced', 'Invoiced'],
  ]);
  assert.equal(seriesCents(points[2], 'paid', 'growth'), 0);
  assert.equal(seriesCents(points[2], 'paid', 'cumulative'), 6500);
  assert.equal(seriesCents(points[2], 'invoiced', 'cumulative'), 12000);
});

test('Polylines scale to a round top in cents; one point sits in the middle', () => {
  const growth = transactionLines(points, 'growth', 100, 50);
  assert.equal(growth.top, 20000);
  assert.equal(growth.lines.invoiced, '0,20 50,50 100,50');
  assert.equal(growth.lines.paid, '0,50 50,33.8 100,50');
  assert.deepEqual(plain(growth.values.refunded), [0, 0, 700]);
  const cumulative = transactionLines(points, 'cumulative', 100, 50);
  assert.equal(cumulative.lines.paid, '0,50 50,33.8 100,33.8');
  assert.equal(transactionLines([points[0]], 'growth', 100, 50).lines.invoiced, '50,20');
  assert.equal(
    transactionLines([point('2026-10-01', 0, 0, 0, [0, 0, 0])], 'growth', 100, 50).top,
    1,
    'all zero keeps a top of 1',
  );
});

test('The chart in words', () => {
  assert.equal(
    transactionDescription({ groupBy: 'day', regrouped: false, omitted: 0, points: [] }, 'growth', rupees),
    'Nothing was invoiced, paid or refunded in this period.',
  );
  const chart = { groupBy: 'day', regrouped: false, omitted: 0, points };
  assert.equal(
    transactionDescription(chart, 'growth', rupees),
    '₹65.00 paid or deposited, ₹7.00 refunded and ₹120.00 invoiced over 3 days; the most paid in was the day beginning 2026-10-02, ₹65.00.',
  );
  assert.equal(
    transactionDescription({ ...chart, groupBy: 'week' }, 'cumulative', rupees),
    'Running totals: ₹65.00 paid or deposited, ₹7.00 refunded and ₹120.00 invoiced over 3 weeks.',
  );
});
