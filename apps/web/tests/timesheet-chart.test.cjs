const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { niceMax, chartLines, labelIndexes, chartDescription } = load('timesheet-chart');
const plain = (value) => JSON.parse(JSON.stringify(value));
const points = [
  { start: '2026-10-05', createdHours: 1.5, approvedHours: 1, cumulativeCreatedHours: 1.5, cumulativeApprovedHours: 1 },
  { start: '2026-10-06', createdHours: 0, approvedHours: 0, cumulativeCreatedHours: 1.5, cumulativeApprovedHours: 1 },
  { start: '2026-10-07', createdHours: 2, approvedHours: 0, cumulativeCreatedHours: 3.5, cumulativeApprovedHours: 1 },
];

test('A round axis top, and the two lines laid out in the box', () => {
  assert.deepEqual([0, 0.4, 1, 1.5, 3.5, 7, 12, 450].map(niceMax), [1, 0.5, 1, 2, 5, 10, 20, 500]);
  const growth = plain(chartLines(points, 'growth', 200, 100));
  assert.equal(growth.top, 2);
  assert.equal(growth.created, '0,25 100,100 200,0');
  assert.equal(growth.approved, '0,50 100,100 200,100');
  const cumulative = plain(chartLines(points, 'cumulative', 200, 100));
  assert.equal(cumulative.top, 5);
  assert.equal(cumulative.created, '0,70 100,70 200,30');
  assert.equal(
    plain(chartLines(points.slice(0, 1), 'growth', 200, 100)).created,
    '100,25',
    'one point sits in the middle',
  );
});

test('Spaced axis labels and a description for screen readers', () => {
  assert.deepEqual(plain(labelIndexes(3)), [0, 1, 2]);
  assert.deepEqual(plain(labelIndexes(7)), [0, 1, 2, 3, 4, 5, 6], 'a week by day: every day');
  assert.deepEqual(plain(labelIndexes(31)), [0, 5, 10, 15, 20, 25, 30]);
  const chart = { groupBy: 'day', regrouped: false, omitted: 0, points };
  assert.equal(
    chartDescription(chart, 'growth'),
    '3.50 hours created and 1.00 approved over 3 days; the busiest day began 2026-10-07 with 2.00 hours.',
  );
  assert.equal(
    chartDescription(chart, 'cumulative'),
    'Running totals: 3.50 hours created and 1.00 approved over 3 days.',
  );
  assert.equal(chartDescription({ ...chart, points: [] }, 'growth'), 'No finished time in this period.');
});
