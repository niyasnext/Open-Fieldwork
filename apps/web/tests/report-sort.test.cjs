const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const sorting = load('report-sort');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Header clicks, order and empty values', () => {
  const first = sorting.nextSort(null, 'balance');
  assert.deepEqual(
    [plain(first), plain(sorting.nextSort(first, 'balance')), plain(sorting.nextSort(first, 'client'))],
    [
      { key: 'balance', direction: 'asc' },
      { key: 'balance', direction: 'desc' },
      { key: 'client', direction: 'asc' },
    ],
  );
  assert.deepEqual(
    [
      sorting.ariaSort(first, 'balance'),
      sorting.ariaSort(sorting.nextSort(first, 'balance'), 'balance'),
      sorting.ariaSort(first, 'client'),
    ],
    ['ascending', 'descending', 'none'],
  );
  const rows = [
    { id: 'a', name: 'invoice 10', due: null, cents: 500 },
    { id: 'b', name: 'Invoice 9', due: '2026-10-02', cents: 1500 },
    { id: 'c', name: 'invoice 9', due: '2026-10-01', cents: 500 },
    { id: 'd', name: '', due: '2026-10-03', cents: 100 },
  ];
  const ids = (key, direction) =>
    sorting
      .sortRows(rows, { key, direction }, (row, column) => row[column])
      .map((row) => row.id)
      .join('');
  assert.deepEqual(
    [ids('cents', 'asc'), ids('cents', 'desc')],
    ['dacb', 'bacd'],
    'numbers by value; ties keep their order',
  );
  assert.deepEqual(
    [ids('name', 'asc'), ids('name', 'desc')],
    ['bcad', 'abcd'],
    'natural order ignoring case; empty last both ways',
  );
  assert.deepEqual([ids('due', 'asc'), ids('due', 'desc')], ['cbda', 'dbca'], 'a missing due date stays last');
  assert.equal(
    sorting.sortRows(rows, null, () => 0),
    rows,
    'no sort keeps the report order',
  );
});
