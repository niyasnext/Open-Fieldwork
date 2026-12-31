const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const goals = load('revenue-goals');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Progress reads as a whole percentage, with one decimal below ten percent', () => {
  assert.deepEqual([0, -5, 13, 250, 999, 1000, 2599, 10000, 15000].map(goals.progressLabel), [
    '0%',
    '0%',
    '0.1%',
    '2.5%',
    '9.9%',
    '10%',
    '25%',
    '100%',
    '150%',
  ]);
});

test('Bars and the monthly target line share one scale', () => {
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    revenueCents: i === 1 ? 50 : i === 2 ? 200 : 0,
    cumulativeCents: 0,
  }));
  const scale = goals.chartScale(months, 100);
  assert.deepEqual(plain(scale.bars.slice(0, 4)), [0, 25, 100, 0]);
  assert.equal(scale.target, 50);
  assert.equal(goals.chartScale(months, null).target, null);
  assert.equal(
    plain(
      goals.chartScale(
        months.map((m) => ({ ...m, revenueCents: 0 })),
        null,
      ).bars,
    )[0],
    0,
    'an empty year does not divide by zero',
  );
});

test('A goal is a positive amount with at most two decimals', () => {
  assert.equal(goals.goalCents('250000'), 25000000);
  assert.equal(goals.goalCents(' 2,50,000.50 '), 25000050);
  assert.equal(goals.goalCents('250,000'), 25000000);
  assert.equal(goals.goalCents('1,234.5'), 123450);
  for (const bad of ['0', '-5', 'abc', '1.234', '', '20000001']) assert.equal(goals.goalCents(bad), null, bad);
});

test('A comma that does not separate thousands is refused, not dropped', () => {
  for (const unclear of ['1234,5', '1234,50', '1,50', '1234,500', ',500', '1,', '1,,000', '1.234,50'])
    assert.equal(goals.goalCents(unclear), null, unclear);
});
