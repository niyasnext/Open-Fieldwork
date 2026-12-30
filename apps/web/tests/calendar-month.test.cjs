const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const month = load('calendar-month');

test("Whole weeks cover the month from the company's first weekday", () => {
  // October 2026 starts on a Thursday and ends on a Saturday.
  const monday = month.monthGrid('2026-10-17', 1);
  assert.deepEqual([monday.start, monday.end, monday.days.length], ['2026-09-28', '2026-11-02', 35]);
  assert.deepEqual(
    [monday.days[0].inMonth, monday.days[3].key, monday.days[3].inMonth, monday.days[34].key, monday.days[34].inMonth],
    [false, '2026-10-01', true, '2026-11-01', false],
  );
  const sunday = month.monthGrid('2026-10-01', 0);
  assert.deepEqual([sunday.start, sunday.end, sunday.days.length], ['2026-09-27', '2026-11-01', 35]);
  // A month that needs six rows, and one that fits four exactly (February 2026 starts on a Sunday).
  assert.equal(month.monthGrid('2026-08-31', 1).days.length, 42, 'August 2026 starts on a Saturday');
  const february = month.monthGrid('2026-02-10', 0);
  assert.deepEqual(
    [february.start, february.end, february.days.length, february.days.every((day) => day.inMonth)],
    ['2026-02-01', '2026-03-01', 28, true],
  );
  assert.equal(month.monthGrid('2028-02-15', 1).days.filter((day) => day.inMonth).length, 29, 'a leap February');
});

test('Moving by month lands on the first, and a busy day shows how many more', () => {
  assert.deepEqual(
    [
      month.shiftMonth('2026-01-31', 1),
      month.shiftMonth('2026-03-31', -1),
      month.shiftMonth('2026-12-05', 1),
      month.shiftMonth('2026-01-15', -1),
    ],
    ['2026-02-01', '2026-02-01', '2027-01-01', '2025-12-01'],
  );
  assert.deepEqual([month.moreLabel(2), month.moreLabel(3), month.moreLabel(5)], [null, null, '+2 more']);
});
