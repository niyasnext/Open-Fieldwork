const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { reportGroups, reportTopic, findReports } = load('report-list');
const { pageTitle } = load('page-title');

const admin = { role: 'ADMIN' };
const office = (levels) => ({
  role: 'OFFICE',
  permissions: {
    clients: 'VIEW',
    requests: 'VIEW',
    quotes: 'VIEW',
    jobs: 'VIEW',
    invoices: 'VIEW',
    reports: true,
    ...levels,
  },
});
const keys = (user, search) => [
  ...findReports(user, search).flatMap((group) => [...group.reports].map((item) => item.key)),
];

test('every report has its own address, a name and a short description', () => {
  const reports = reportGroups.flatMap((group) => [...group.reports]);
  assert.equal(reports.length, 23);
  assert.equal(new Set(reports.map((report) => report.key)).size, reports.length);
  for (const report of reports) {
    assert.match(report.key, /^[a-z-]+$/);
    assert.ok(report.description && report.description.length <= 62, report.key);
  }
  assert.equal(reportTopic('nothing-here'), undefined);
  assert.equal(pageTitle('/reports/taxation'), 'Taxation · Open Fieldwork');
  assert.equal(pageTitle('/reports'), 'Reports · Open Fieldwork');
  assert.equal(pageTitle('/reports/nothing-here'), 'Reports · Open Fieldwork');
});

test('reports are found by the words people use', () => {
  assert.ok(keys(admin, 'overdue').includes('receivables'));
  assert.deepEqual(keys(admin, 'vat'), ['taxation']);
  assert.deepEqual(keys(admin, 'payroll'), ['timesheets']);
  assert.deepEqual(keys(admin, 'no such report'), []);
});

test('an office user sees the reports of the areas they may view', () => {
  assert.equal(keys(office({})).length, 23);
  const noInvoices = keys(office({ invoices: 'NONE' }));
  for (const key of ['invoices', 'receivables', 'taxation', 'job-profitability', 'clients'])
    assert.ok(!noInvoices.includes(key), key);
  for (const key of ['visits', 'quotes', 'timesheets']) assert.ok(noInvoices.includes(key), key);
  assert.deepEqual(keys(office({ clients: 'NAME_ADDRESS' })), []);
});
