const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { menuFor, entryOf, phoneBar, createLinks, mayOpen, inMenu } = load('navigation');
const plain = (value) => JSON.parse(JSON.stringify(value));

const full = {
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
const admin = { role: 'ADMIN', company: { chemicalTrackingEnabled: false } };
const field = { role: 'FIELD' };
const office = (changes = {}) => ({ role: 'OFFICE', permissions: { ...full, ...changes } });
const names = (user) =>
  plain(
    menuFor(user)
      .flat()
      .map((entry) => entry.name),
  );

test('the menu of an administrator has one entry for each kind of work, and no page twice', () => {
  assert.deepEqual(names(admin), [
    'Home',
    'Schedule',
    'Clients',
    'Requests',
    'Quotes',
    'Jobs',
    'Invoices',
    'Time tracking',
    'Expenses',
    'Products & services',
    'Checklists & forms',
    'Reports',
  ]);
  const pages = menuFor(admin)
    .flat()
    .flatMap((entry) => entry.pages.map((page) => page.key));
  assert.equal(new Set(pages).size, pages.length);
  for (const key of ['settings', 'team', 'audit', 'account']) assert.ok(!pages.includes(key), key);
});

test('pages of the same work are tabs of one entry', () => {
  const menu = menuFor(admin);
  const tabs = (key) => plain(entryOf(menu, key).pages.map((page) => page.key));
  assert.deepEqual(tabs('payments'), ['invoices', 'invoicing', 'payments']);
  assert.deepEqual(tabs('pipeline'), ['requests', 'pipeline']);
  assert.deepEqual(tabs('reports'), ['insights', 'reports']);
  assert.equal(entryOf(menu, 'properties').name, 'Clients');
  assert.equal(entryOf(menu, 'account'), undefined);
});

test('chemicals are in the menu only while tracking is on', () => {
  assert.equal(inMenu(admin, 'chemicals'), false);
  assert.equal(inMenu({ ...admin, company: { chemicalTrackingEnabled: true } }, 'chemicals'), true);
});

test('field workers and people limited to names and addresses see their own work only', () => {
  assert.deepEqual(names(field), ['Home', 'Schedule', 'Jobs', 'Time tracking', 'Expenses']);
  assert.deepEqual(names(office({ clients: 'NAME_ADDRESS' })), ['Home', 'Schedule', 'Time tracking', 'Expenses']);
  assert.deepEqual(names(office({ clients: 'NAME_ADDRESS', expenses: 'NONE' })), ['Home', 'Schedule', 'Time tracking']);
});

test('office users see what their permissions allow', () => {
  assert.deepEqual(names(office()), names(admin));
  const limited = names(office({ reports: false, expenses: 'NONE', quotes: 'NONE' }));
  for (const name of ['Reports', 'Expenses', 'Quotes']) assert.ok(!limited.includes(name), name);
  // Requests left off the menu: the entry carries the name of the page that is left.
  const pipeline = menuFor(office({ menu: { ...full.menu, requests: false } }))
    .flat()
    .find((entry) => entry.key === 'pipeline');
  assert.equal(pipeline.name, 'Pipeline');
  const unpriced = entryOf(menuFor(office({ showPricing: false, reports: false })), 'invoices');
  assert.deepEqual(plain(unpriced.pages.map((page) => page.key)), ['invoices', 'invoicing']);
});

test('the phone bar shows a short menu completely and a long one with More', () => {
  const crew = phoneBar(menuFor(field));
  assert.equal(crew.more, false);
  assert.equal(crew.entries.length, 5);
  const boss = phoneBar(menuFor(admin));
  assert.equal(boss.more, true);
  assert.deepEqual(plain(boss.entries.map((entry) => entry.key)), ['', 'schedule', 'clients', 'jobs']);
  const noClients = phoneBar(menuFor(office({ menu: { ...full.menu, clients: false, jobs: false } })));
  assert.deepEqual(plain(noClients.entries.map((entry) => entry.key)), ['', 'schedule', 'quotes', 'invoices']);
});

test('New offers only what a person may create', () => {
  const offered = (user) => plain(createLinks(user).map((link) => link.name));
  assert.deepEqual(offered(admin), ['Client', 'Request', 'Quote', 'Job', 'Invoice', 'Expense']);
  assert.deepEqual(offered(field), []);
  assert.deepEqual(offered(office({ clients: 'VIEW', quotes: 'VIEW', invoices: 'NONE', expenses: 'NONE' })), [
    'Request',
    'Job',
  ]);
  // Quotes, jobs and invoices carry prices.
  assert.deepEqual(offered(office({ showPricing: false })), ['Client', 'Request', 'Expense']);
});

test('a page that a person cannot use is refused; one that is only off the menu is not', () => {
  for (const key of ['settings', 'team', 'audit']) {
    assert.equal(mayOpen(admin, key), true, key);
    assert.equal(mayOpen(office(), key), false, key);
    assert.equal(mayOpen(field, key), false, key);
  }
  for (const key of ['clients', 'quotes', 'invoices', 'payments', 'products', 'reports', 'insights', 'pipeline'])
    assert.equal(mayOpen(field, key), false, key);
  for (const key of ['', 'schedule', 'jobs', 'time', 'expenses', 'account'])
    assert.equal(mayOpen(field, key), true, key);
  assert.equal(mayOpen(office({ menu: { ...full.menu, quotes: false } }), 'quotes'), true);
  assert.equal(mayOpen(office({ quotes: 'NONE' }), 'quotes'), false);
  assert.equal(mayOpen(office({ invoices: 'NONE' }), 'invoicing'), false);
  // Properties and chemical treatments are part of the clients.
  for (const key of ['clients', 'properties', 'chemicals']) {
    assert.equal(mayOpen(office({ clients: 'NAME_ADDRESS' }), key), false, key);
    assert.equal(mayOpen(office({ clients: 'VIEW' }), key), true, key);
  }
  // Every page of a person's menu can be opened.
  for (const user of [admin, field, office(), office({ clients: 'NAME_ADDRESS' }), office({ reports: false })])
    for (const page of menuFor(user)
      .flat()
      .flatMap((entry) => entry.pages))
      assert.equal(mayOpen(user, page.key), true, `${user.role} ${page.key}`);
});
