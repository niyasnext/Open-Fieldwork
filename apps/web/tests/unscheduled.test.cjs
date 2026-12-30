const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const drawer = load('unscheduled');
const plain = (value) => JSON.parse(JSON.stringify(value));
const visit = (id, createdAt, client, totalCents, queuePosition = null) => ({
  id,
  createdAt,
  queuePosition,
  job: { title: id, client: { name: client }, ...(totalCents === undefined ? {} : { totalCents }) },
});

test('The unscheduled drawer sorts by date added, client name, value or the manual order', () => {
  const rows = [
    visit('fence', '2026-10-03T00:00:00Z', 'Ölund', 30000, 1),
    visit('gutter', '2026-10-01T00:00:00Z', 'baker', 12000),
    visit('hedge', '2026-10-02T00:00:00Z', 'Archer', undefined, 0),
    visit('patio', '2026-10-01T00:00:00Z', 'Archer', 12000),
  ];
  const order = (sort) => plain(drawer.sortUnscheduled(rows, sort).map((row) => row.id));
  assert.deepEqual(order('added'), ['gutter', 'patio', 'hedge', 'fence'], 'oldest first; equal dates by id');
  assert.deepEqual(
    order('client'),
    ['patio', 'hedge', 'gutter', 'fence'],
    'names ignore case and accents; the same client oldest first',
  );
  assert.deepEqual(order('value'), ['fence', 'gutter', 'patio', 'hedge'], 'highest first; no visible value last');
  assert.deepEqual(
    order('manual'),
    ['hedge', 'fence', 'gutter', 'patio'],
    'placed visits first, then the rest oldest first',
  );
  assert.deepEqual(
    plain(rows.map((row) => row.id)),
    ['fence', 'gutter', 'hedge', 'patio'],
    'the list itself is not changed',
  );
  assert.deepEqual(plain(drawer.unscheduledSorts.map((sort) => sort.label)), [
    'Date added',
    'Client name',
    'Value',
    'Manual order',
  ]);
  assert.deepEqual(['added', 'manual', 'value', 'other', null].map(drawer.isUnscheduledSort), [
    true,
    true,
    true,
    false,
    false,
  ]);
});

test('Moving visits in the manual order with arrows or by dragging', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.deepEqual(plain(drawer.moveBy(ids, 'c', -1)), ['a', 'c', 'b', 'd']);
  assert.deepEqual(plain(drawer.moveBy(ids, 'b', 1)), ['a', 'c', 'b', 'd']);
  assert.equal(drawer.moveBy(ids, 'a', -1), ids, 'the first stays first (no change to save)');
  assert.equal(drawer.moveBy(ids, 'd', 1), ids, 'the last stays last');
  assert.equal(drawer.moveBy(ids, 'x', 1), ids);
  assert.deepEqual(plain(drawer.moveTo(ids, 'd', 'a')), ['d', 'a', 'b', 'c'], 'dropped on the first takes its place');
  assert.deepEqual(plain(drawer.moveTo(ids, 'a', 'c')), ['b', 'c', 'a', 'd'], 'dragged down takes the target place');
  assert.equal(drawer.moveTo(ids, 'b', 'b'), ids, 'dropped on itself changes nothing');
});
