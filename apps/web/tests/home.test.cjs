const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { visitDays } = load('home');
const { dateRangeProblem } = load('date-range');

const day = (instant) => instant.slice(0, 10);
const plain = (value) => JSON.parse(JSON.stringify(value));
const summary = (visits, today) =>
  plain(visitDays(visits, today, day)).map((item) => [item.name ?? item.key, item.visits.map((visit) => visit.id)]);

test('Home groups visits by day: late, today, tomorrow and later', () => {
  const visits = [
    { id: 'a', startAt: '2030-02-20T09:00:00Z' },
    { id: 'b', startAt: '2030-02-26T09:00:00Z' },
    { id: 'c', startAt: '2030-02-28T09:00:00Z' },
    { id: 'd', startAt: '2030-03-01T09:00:00Z' },
    { id: 'e', startAt: '2030-03-01T11:00:00Z' },
    { id: 'f', startAt: '2030-03-04T09:00:00Z' },
    { id: 'g', startAt: null },
  ];
  assert.deepEqual(summary(visits, '2030-02-28'), [
    ['Late', ['a', 'b']],
    ['Today', ['c']],
    ['Tomorrow', ['d', 'e']],
    ['2030-03-04', ['f']],
  ]);
});

test('a full day is shown in full, and the days after it only in part', () => {
  const visits = ['2030-03-01', '2030-03-02', '2030-03-03'].flatMap((date) =>
    [1, 2, 3, 4, 5, 6].map((hour) => ({ id: `${date}-${hour}`, startAt: `${date}T0${hour}:00:00Z` })),
  );
  assert.deepEqual(
    summary(visits, '2030-03-01').map(([name, ids]) => [name, ids.length]),
    [
      ['Today', 6],
      ['Tomorrow', 5],
    ],
  );
});

test('today is shown also when it is free', () => {
  assert.deepEqual(summary([], '2030-02-28'), [['Today', []]]);
  assert.deepEqual(summary([{ id: 'a', startAt: '2030-02-27T09:00:00Z' }], '2030-02-28'), [
    ['Late', ['a']],
    ['Today', []],
  ]);
});

test('a period needs two sensible dates, or none', () => {
  assert.equal(dateRangeProblem({ from: '', to: '' }), '');
  assert.equal(dateRangeProblem({ from: '2030-01-01', to: '2030-01-01' }), '');
  assert.equal(dateRangeProblem({ from: '2030-01-01', to: '' }), 'Choose both dates.');
  assert.equal(
    dateRangeProblem({ from: '2030-01-02', to: '2030-01-01' }),
    'The last date must be on or after the first.',
  );
  assert.equal(dateRangeProblem({ from: '0002-01-01', to: '2030-01-01' }), 'Choose a year from 1900 to 2200.');
});
