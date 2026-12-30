const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const insights = load('insights');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('A period is sent by name; custom dates only once both are chosen', () => {
  assert.equal(insights.periodQuery('LAST_MONTH'), 'period=LAST_MONTH');
  assert.equal(insights.periodQuery('CUSTOM', '2026-01-01'), null);
  assert.equal(insights.periodQuery('CUSTOM', '2026-01-01', '2026-01-31'), 'from=2026-01-01&to=2026-01-31');
});

test('Trends read up or down, and a fall is good news for times', () => {
  assert.deepEqual(plain(insights.trend(1250)), { text: '▲ 13%', tone: 'good' });
  assert.deepEqual(plain(insights.trend(-250)), { text: '▼ 2.5%', tone: 'bad' });
  assert.deepEqual(plain(insights.trend(-250, true)), { text: '▼ 2.5%', tone: 'good' });
  assert.deepEqual(plain(insights.trend(0)), { text: 'No change', tone: 'flat' });
  assert.deepEqual(plain(insights.trend(null)), { text: 'No earlier data', tone: 'none' });
  assert.deepEqual([0, 40, 999, 1000, 10000].map(insights.percentText), ['0%', '0.4%', '10%', '10%', '100%']);
  assert.equal(insights.averageTrendBps({ averageDays: 6, previousAverageDays: 8 }), -2500);
  assert.equal(insights.averageTrendBps({ averageDays: 6, previousAverageDays: null }), null);
  assert.equal(insights.averageTrendBps({ averageDays: 3, previousAverageDays: 0 }), null);
  assert.deepEqual([null, 1, 4].map(insights.daysText), ['—', '1 day', '4 days']);
});

test('Both revenue series share a scale, axis labels fit the range, and the funnel shares its leads', () => {
  assert.deepEqual(plain(insights.barHeights([50, 0, 1], [200])), { bars: [25, 0, 2], others: [100] });
  assert.deepEqual(plain(insights.barHeights([0, 0])), { bars: [0, 0], others: [] });
  assert.deepEqual([12, 22, 46].map(insights.labelStep), [1, 2, 4]);
  assert.deepEqual(plain([0, 1, 2, 3].map((index) => insights.labelKind(index, 12, 'LAST_12_WEEKS'))), [
    'major',
    'minor',
    'major',
    'minor',
  ]);
  assert.deepEqual(plain([0, 1, 2, 4].map((index) => insights.labelKind(index, 22, 'LAST_YEAR_TO_DATE'))), [
    'major',
    'none',
    'minor',
    'major',
  ]);
  assert.deepEqual(plain([0, 1].map((index) => insights.labelKind(index, 12, 'THIS_YEAR'))), ['major', 'major']);
  assert.equal(insights.axisLabel('2026-10-05', 'LAST_12_WEEKS'), 'Oct 5');
  assert.equal(insights.axisLabel('2026-10-01', 'THIS_YEAR'), 'Oct');
  assert.equal(insights.axisLabel('2025-01-01', 'LAST_YEAR_TO_DATE'), 'Jan ’25');
  assert.deepEqual(
    plain(
      insights
        .funnelSteps({ from: '', to: '', leads: 8, withSentQuote: 4, withJob: 1 })
        .map((step) => [step.count, step.shareBps]),
    ),
    [
      [8, 10000],
      [4, 5000],
      [1, 1250],
    ],
  );
  assert.deepEqual(
    plain(
      insights.funnelSteps({ from: '', to: '', leads: 0, withSentQuote: 0, withJob: 0 }).map((step) => step.shareBps),
    ),
    [0, 0, 0],
  );
});
