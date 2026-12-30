const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const feed = load('activity-feed');
const plain = (value) => JSON.parse(JSON.stringify(value));
const manager = {
  clients: 'DELETE',
  requests: 'DELETE',
  quotes: 'DELETE',
  jobs: 'DELETE',
  invoices: 'DELETE',
  schedule: 'DELETE_ALL',
  timesheets: 'ALL',
  expenses: 'ALL',
  notes: 'DELETE_ALL',
  menu: { clients: true, requests: true, quotes: true, jobs: true, invoices: true },
  showPricing: true,
  payments: true,
  jobCosting: true,
  reports: true,
  clientCommunications: true,
  filesAndMedia: true,
};

test('People who may view clients with clients on their menu get the feed; everyone keeps mentions', () => {
  assert.equal(feed.seesActivityFeed({ role: 'ADMIN' }), true);
  assert.equal(feed.seesActivityFeed({ role: 'FIELD' }), false);
  assert.equal(feed.seesActivityFeed({ role: 'OFFICE', permissions: manager }), true);
  assert.equal(
    feed.seesActivityFeed({ role: 'OFFICE', permissions: { ...manager, menu: { ...manager.menu, clients: false } } }),
    false,
  );
  assert.equal(feed.seesActivityFeed(null), false);
});

test('An entry reads "who did what", then client, amount and a confirmed visit date', () => {
  const item = {
    id: 'a',
    at: '2026-10-18T07:00:00.000Z',
    type: 'QUOTES',
    action: 'quote.send',
    who: 'Asha Rao',
    summary: 'sent quote #12',
    client: 'Rowan Fields',
    amountCents: 4000,
    visitAt: null,
    href: '/quotes/q',
    isNew: true,
  };
  assert.equal(feed.feedLine(item), 'Asha Rao sent quote #12');
  assert.equal(
    feed.feedLine({ who: null, summary: 'Job #9 dropped below your minimum profit threshold' }),
    'Job #9 dropped below your minimum profit threshold',
  );
  const money = (cents) => `₹${(cents / 100).toFixed(2)}`,
    day = (iso) => iso.slice(0, 10);
  assert.equal(feed.feedDetails(item, money, day), 'Rowan Fields · ₹40.00');
  assert.equal(
    feed.feedDetails({ ...item, amountCents: undefined, visitAt: '2027-03-02T04:30:00.000Z' }, money, day),
    'Rowan Fields · visit 2027-03-02',
    'no amount without Show pricing (the field is left out)',
  );
  assert.equal(feed.feedDetails({ ...item, client: null, amountCents: null }, money, day), '');
});

test('Customize Feed: switching a type keeps the feed order; the bell names what is new', () => {
  const types = ['CLIENTS', 'QUOTES', 'NOTES', 'TIMESHEETS'];
  assert.deepEqual(plain(feed.toggledHidden(types, ['NOTES'], 'CLIENTS', false)), ['CLIENTS', 'NOTES']);
  assert.deepEqual(plain(feed.toggledHidden(types, ['CLIENTS', 'NOTES'], 'CLIENTS', true)), ['NOTES']);
  assert.deepEqual(
    plain(feed.toggledHidden(types, ['NOTES'], 'NOTES', false)),
    ['NOTES'],
    'hiding twice changes nothing',
  );
  assert.equal(feed.bellLabel(0, 0, false), 'Mentions');
  assert.equal(feed.bellLabel(2, 0, false), 'Mentions, 2 unread', 'without the feed the bell reads as before');
  assert.equal(feed.bellLabel(0, 3, true), 'Notifications: new activity');
  assert.equal(feed.bellLabel(1, 3, true), 'Notifications: new activity, 1 unread mention');
  assert.equal(feed.bellLabel(0, 0, true), 'Notifications');
  assert.deepEqual(
    Object.keys(feed.feedTypeLabels),
    ['CLIENTS', 'REQUESTS', 'QUOTES', 'JOBS', 'VISITS', 'INVOICES', 'PAYMENTS', 'NOTES', 'JOB_COSTS', 'TIMESHEETS'],
    'the API order',
  );
});
