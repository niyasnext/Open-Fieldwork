const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { labelledWeek, weekLabel, weeklyDescription } = load('invoice-weekly');

// Issued and collected by week.
test('week labels read "Oct 12"; about eight are shown, always including the latest week', () => {
  assert.deepEqual(
    [weekLabel('2026-10-12'), weekLabel('2026-01-05'), weekLabel('2025-12-29')],
    ['Oct 12', 'Jan 5', 'Dec 29'],
  );
  assert.deepEqual(
    Array.from({ length: 5 }, (_, index) => labelledWeek(index, 5)),
    [true, true, true, true, true],
  );
  const many = Array.from({ length: 53 }, (_, index) => labelledWeek(index, 53));
  assert.equal(many[52], true);
  assert.ok(many.filter(Boolean).length <= 9, `${many.filter(Boolean).length} labels`);
  assert.equal(many.filter(Boolean).length >= 7, true);
});

test('the chart description lists weeks with invoices only', () => {
  const format = (cents) => `₹${(cents / 100).toFixed(2)}`;
  const weekly = {
    weekStartsOn: 1,
    omittedWeeks: 0,
    weeks: [
      { start: '2026-10-05', count: 0, issuedCents: 0, collectedCents: 0 },
      { start: '2026-10-12', count: 2, issuedCents: 15000, collectedCents: 12000 },
    ],
  };
  assert.equal(weeklyDescription(weekly, format), 'Week of Oct 12: ₹150.00 issued, ₹120.00 collected');
  assert.equal(
    weeklyDescription({ ...weekly, weeks: [weekly.weeks[0]] }, format),
    'No invoices were issued in these weeks.',
  );
});
