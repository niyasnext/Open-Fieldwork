const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const alerts = load('profit-alerts');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('The alert is typed as a percentage with up to two decimals', () => {
  assert.deepEqual(
    ['50', '42.5', ' 12.25% ', '100', '0.01', '1%'].map(alerts.alertInputBps),
    [5000, 4250, 1225, 10000, 1, 100],
  );
  assert.deepEqual(['0', '100.01', '101', '-5', '12.345', 'abc', '', '1e2', '.5'].map(alerts.alertInputBps), [
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
  ]);
  assert.deepEqual([5000, 4250, 1225, 1].map(alerts.alertPercent), ['50%', '42.5%', '12.25%', '0.01%']);
});

test('Automatic notices read as the activity feed describes them', () => {
  assert.deepEqual(
    plain(
      alerts.profitAlertActivity({
        action: 'job.profit_alert',
        metadata: { jobNumber: 12, clientName: 'Asha', marginBps: 4000, thresholdBps: 5000 },
      }),
    ),
    { title: 'A job dropped below your minimum profit threshold', detail: 'Job #12 · Asha · 40% against a 50% alert' },
  );
  assert.deepEqual(
    plain(alerts.profitAlertActivity({ action: 'job.profit_alert' })),
    { title: 'A job dropped below your minimum profit threshold', detail: '' },
    'missing details are left out',
  );
  assert.equal(alerts.profitAlertActivity({ action: 'job.created', metadata: {} }), null);
});

test('The filter keeps jobs below the alert', () => {
  const jobs = [
    { id: 'a', profitAlert: { label: '30% – 20pts below your 50% alert' } },
    { id: 'b', profitAlert: null },
    { id: 'c' },
  ];
  assert.deepEqual(
    plain(alerts.alertRows(jobs, true)).map((job) => job.id),
    ['a'],
  );
  assert.deepEqual(
    plain(alerts.alertRows(jobs, false)).map((job) => job.id),
    ['a', 'b', 'c'],
  );
});

test('The report column shows the margin and the shortfall', () => {
  assert.equal(alerts.reportAlertText({ marginBps: 7258, thresholdBps: 7500 }), '72.58% · 2.42pts below');
  assert.equal(alerts.reportAlertText({ marginBps: -12000, thresholdBps: 5000 }), '-120% · 170pts below');
});
