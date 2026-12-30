const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { axisMonth, monthLabel, monthlyDescription, rateLabel } = load('quote-monthly');

// Sent and converted by month, with a monthly conversion rate.
test('month labels carry the year on January and on the first month shown', () => {
  assert.deepEqual(
    [
      monthLabel('2026-10'),
      monthLabel('2026-10', true),
      axisMonth('2026-11', 0),
      axisMonth('2026-12', 1),
      axisMonth('2027-01', 2),
    ],
    ['Oct', 'Oct 2026', 'Nov 2026', 'Dec', 'Jan 2027'],
  );
});

test('the rate reads as a percentage, or says no quotes were sent; the description skips quiet months', () => {
  const row = (month, sentCount, convertedCount, ratePercent) => ({
    month,
    sentCount,
    sentCents: sentCount * 1000,
    convertedCount,
    convertedCents: convertedCount * 1000,
    ratePercent,
  });
  assert.equal(rateLabel(row('2026-08', 2, 1, 50)), '50% converted');
  assert.equal(rateLabel(row('2026-09', 0, 1, null)), 'No quotes sent');
  const format = (cents) => `₹${(cents / 100).toFixed(2)}`;
  const monthly = { omittedMonths: 0, months: [row('2026-08', 2, 1, 50), row('2026-09', 0, 0, null)] };
  assert.equal(monthlyDescription(monthly, format), 'Aug 2026: 2 sent (₹20.00), 1 converted (₹10.00), 50% converted');
  assert.equal(
    monthlyDescription({ omittedMonths: 0, months: [row('2026-09', 0, 0, null)] }, format),
    'No quotes were sent or converted in these months.',
  );
});
