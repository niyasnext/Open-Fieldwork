const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const clients = load('client-lifecycle');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Metric trends compare with the previous 30 days', () => {
  assert.equal(clients.trend(5, 3), '+2 vs previous 30 days');
  assert.equal(clients.trend(1, 4), '−3 vs previous 30 days');
  assert.equal(clients.trend(2, 2), 'Same as the previous 30 days');
});

test('sort choices map to the API sort and order', () => {
  assert.deepEqual(plain(clients.sortQuery('activity-desc')), { sort: 'lastActivity', order: 'desc' });
  assert.deepEqual(plain(clients.sortQuery('name-desc')), { sort: 'name', order: 'desc' });
  assert.deepEqual(plain(clients.sortQuery('unknown')), { sort: 'name', order: 'asc' });
  assert.deepEqual(plain(clients.clientSorts.map((option) => option.label)), [
    'Name A–Z',
    'Name Z–A',
    'Recent activity',
    'Oldest activity',
  ]);
});

test('leads are "added", clients are clients "since"', () => {
  assert.equal(clients.sinceLabel({ lead: true }), 'Lead added');
  assert.equal(clients.sinceLabel({ lead: false }), 'Client since');
  assert.equal(clients.sinceLabel({ lead: true, archived: true }), 'Client since');
});
