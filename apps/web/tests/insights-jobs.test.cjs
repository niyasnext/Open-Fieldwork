const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const jobs = load('insights-jobs');

test('Scheduled buckets read as days, weeks or months', () => {
  assert.equal(jobs.scheduledLabel({ start: '2026-10-19', end: '2026-10-19' }, 'DAY'), 'Oct 19');
  assert.equal(jobs.scheduledLabel({ start: '2026-10-19', end: '2026-10-25' }, 'WEEK'), 'Oct 19–25');
  assert.equal(jobs.scheduledLabel({ start: '2026-10-26', end: '2026-11-01' }, 'WEEK'), 'Oct 26 – Nov 1');
  assert.equal(jobs.scheduledLabel({ start: '2026-11-01', end: '2026-11-30' }, 'MONTH'), 'Nov');
  assert.equal(jobs.monthLabel('2026-09-01'), 'Sep 2026');
});

test('Completed jobs show their profit percentage; active ones show none', () => {
  const row = { profitPercent: 32.5 };
  assert.equal(jobs.profitText(row), '32.5%');
  assert.equal(jobs.profitText({ profitPercent: null }), '');
  assert.deepEqual(JSON.parse(JSON.stringify(jobs.scheduledRanges.map(([key]) => key))), [
    'NEXT_14_DAYS',
    'NEXT_4_WEEKS',
    'NEXT_4_MONTHS',
  ]);
});
