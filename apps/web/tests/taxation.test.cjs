const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const taxation = load('taxation');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Taxation report: preset periods are whole calendar months, quarters and years', () => {
  assert.deepEqual(
    plain(taxation.taxationPeriods('2026-10-17').map((period) => [period.key, period.from, period.to])),
    [
      ['thisMonth', '2026-10-01', '2026-10-31'],
      ['lastMonth', '2026-09-01', '2026-09-30'],
      ['thisQuarter', '2026-10-01', '2026-12-31'],
      ['lastQuarter', '2026-07-01', '2026-09-30'],
      ['thisYear', '2026-01-01', '2026-12-31'],
      ['lastYear', '2025-01-01', '2025-12-31'],
    ],
  );
  // Year and leap-day edges.
  assert.deepEqual(
    plain(
      taxation
        .taxationPeriods('2028-01-05')
        .filter((period) => ['lastMonth', 'lastQuarter'].includes(period.key))
        .map((period) => [period.from, period.to]),
    ),
    [
      ['2027-12-01', '2027-12-31'],
      ['2027-10-01', '2027-12-31'],
    ],
  );
  assert.deepEqual(
    plain(
      taxation
        .taxationPeriods('2028-03-31')
        .slice(1, 2)
        .map((period) => [period.from, period.to]),
    ),
    [['2028-02-01', '2028-02-29']],
  );
});

test('A custom range is checked before asking; rates, components and file names read plainly', () => {
  assert.deepEqual(
    [
      taxation.rangeProblem('2026-10-01', '2026-10-31'),
      taxation.rangeProblem('2026-10-31', '2026-10-01'),
      taxation.rangeProblem('', '2026-10-01'),
      taxation.rangeProblem('2025-01-01', '2026-01-01'),
      taxation.rangeProblem('2025-01-01', '2026-01-02'),
    ],
    [
      null,
      'The start date must be on or before the end date.',
      'Choose a start and an end date.',
      null,
      'Choose at most 366 days.',
    ],
  );
  assert.deepEqual(
    [taxation.ratePercent(1800), taxation.ratePercent(825), taxation.ratePercent(5), taxation.ratePercent(0)],
    ['18%', '8.25%', '0.05%', '0%'],
  );
  const group = {
      components: [
        { name: 'CGST', rateBps: 900, cents: 1 },
        { name: 'SGST', rateBps: 900, cents: 1 },
      ],
    },
    single = { components: [{ name: 'Tax', rateBps: 825, cents: 2 }] };
  assert.deepEqual([taxation.componentRows(group).length, taxation.componentRows(single).length], [2, 0]);
  assert.equal(taxation.csvName('CASH', '2026-10-01', '2026-10-31'), 'taxation-cash-2026-10-01-to-2026-10-31.csv');
});
