const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { bubbleWeight, heatPoints, shareText } = load('insights-heatmap');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Revenue heatmap: circles sized by value, only for placed areas', () => {
  assert.equal(bubbleWeight(40000, 40000), 1);
  assert.equal(bubbleWeight(10000, 40000), 0.5, 'a quarter of the value is half the radius');
  assert.equal(bubbleWeight(0, 40000), 0);
  assert.equal(bubbleWeight(100, 0), 0);
  const points = plain(
    heatPoints({
      areas: [
        { area: '682001', invoices: 2, totalCents: 40000, latitude: 10, longitude: 76.3, pins: 2 },
        { area: '682002', invoices: 1, totalCents: 90000, latitude: null, longitude: null, pins: 0 },
        { area: '682003', invoices: 1, totalCents: 10000, latitude: 9.9, longitude: 76.2, pins: 1 },
        { area: '682004', invoices: 1, totalCents: -500, latitude: 9.8, longitude: 76.1, pins: 1 },
      ],
      unplaced: { invoices: 0, totalCents: 0 },
    }),
  );
  assert.deepEqual(
    points.map((point) => [point.id, point.weight]),
    [
      ['682001', 1],
      ['682003', 0.5],
    ],
    'an area without a pin, or with no value, is listed but not drawn',
  );
  assert.equal(shareText(25000, 100000), '25%');
  assert.equal(shareText(300, 100000), '<1%');
  assert.equal(shareText(0, 0), '—');
});
