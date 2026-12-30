const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const report = load('invoices-report');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Invoices Report: date ranges as company-local dates', () => {
  const today = '2026-10-17'; // a Saturday
  const ranges = Object.fromEntries(report.rangePresets.map(([key]) => [key, plain(report.rangeFor(key, today))]));
  assert.deepEqual(ranges, {
    today: { from: '2026-10-17', to: '2026-10-17' },
    yesterday: { from: '2026-10-16', to: '2026-10-16' },
    this_week: { from: '2026-10-12', to: '2026-10-18' },
    last_week: { from: '2026-10-05', to: '2026-10-11' },
    last_30_days: { from: '2026-09-18', to: '2026-10-17' },
    this_month: { from: '2026-10-01', to: '2026-10-31' },
    last_month: { from: '2026-09-01', to: '2026-09-30' },
    this_year: { from: '2026-01-01', to: '2026-12-31' },
    last_12_months: { from: '2025-10-18', to: '2026-10-17' },
    all: {},
    custom: {},
  });
  assert.deepEqual(
    plain(report.rangeFor('this_week', today, 0)),
    { from: '2026-10-11', to: '2026-10-17' },
    'weeks starting on Sunday',
  );
  assert.deepEqual(plain(report.rangeFor('custom', today, 1, { from: '2026-01-05', to: '2026-02-01' })), {
    from: '2026-01-05',
    to: '2026-02-01',
  });
  assert.deepEqual(
    [
      report.customProblem('custom', { from: '', to: '2026-01-01' }),
      report.customProblem('custom', { from: '2026-02-01', to: '2026-01-01' }),
      report.customProblem('all', { from: '', to: '' }),
    ],
    ['Choose a start and an end date.', 'The start date must be on or before the end date.', null],
  );
});

test('The query, the CSV path and the chosen columns', () => {
  assert.equal(
    report.reportQuery({ dateField: 'PAID', clientId: 'c1' }, { from: '2026-10-01', to: '2026-10-31' }),
    '?dateField=PAID&from=2026-10-01&to=2026-10-31&clientId=c1',
  );
  assert.equal(report.reportQuery({ dateField: 'CREATED', clientId: '' }, {}), '?dateField=CREATED');
  assert.equal(
    report.csvPath('?dateField=CREATED', ['clientName', 'custom:f1']),
    'reports/invoices/csv?dateField=CREATED&columns=clientName%2Ccustom%3Af1',
  );
  assert.equal(report.csvPath('?dateField=CREATED', null), 'reports/invoices/csv?dateField=CREATED');
  const available = [
    { key: 'clientName' },
    { key: 'clientEmail' },
    { key: 'subject' },
    { key: 'status' },
    { key: 'total' },
    { key: 'custom:f1' },
  ];
  assert.deepEqual(plain(report.visibleColumns(null, available)), ['clientName', 'subject', 'status', 'total']);
  assert.deepEqual(
    plain(report.visibleColumns(['custom:f1', 'clientEmail', 'gone'], available)),
    ['clientEmail', 'custom:f1'],
    "in the report's order; removed columns are dropped",
  );
  assert.deepEqual(
    plain(report.visibleColumns(['gone'], available)),
    ['clientName', 'subject', 'status', 'total'],
    'nothing left: the defaults',
  );
});

test('The status filter and the client balance summary query', () => {
  assert.deepEqual(plain(report.statusGroups.map((group) => group.value)), [
    'DRAFT',
    'AWAITING_PAYMENT',
    'PAST_DUE',
    'PAID',
    'BAD_DEBT',
    'VOID',
  ]);
  assert.equal(
    report.reportQuery({ dateField: 'CREATED', clientId: '', status: 'BAD_DEBT' }, {}),
    '?dateField=CREATED&status=BAD_DEBT',
  );
  assert.deepEqual(plain(report.balancePresets.map(([key]) => key)), ['this_year', 'last_12_months', 'all', 'custom']);
  assert.equal(report.balanceQuery('ALL', {}), '');
  assert.equal(
    report.balanceQuery('CREDIT', { from: '2026-01-01', to: '2026-12-31' }),
    '?show=CREDIT&from=2026-01-01&to=2026-12-31',
  );
});

test('The lead source report ranges cover when leads were created', () => {
  assert.deepEqual(plain(report.leadSourcePresets.map(([key]) => key)), [
    'last_week',
    'last_30_days',
    'last_month',
    'this_year',
    'last_12_months',
    'all',
    'custom',
  ]);
  assert.deepEqual(plain(report.leadSourcePresets.map(([key]) => report.rangeFor(key, '2026-10-17'))), [
    { from: '2026-10-05', to: '2026-10-11' },
    { from: '2026-09-18', to: '2026-10-17' },
    { from: '2026-09-01', to: '2026-09-30' },
    { from: '2026-01-01', to: '2026-12-31' },
    { from: '2025-10-18', to: '2026-10-17' },
    {},
    {},
  ]);
});

test('The quotes report query, statuses, columns and conversion', () => {
  assert.equal(
    report.quotesQuery(
      { dateField: 'CONVERTED', clientId: 'c1', salespersonId: 'u1', status: 'APPROVED' },
      { from: '2026-10-01', to: '2026-10-31' },
    ),
    '?dateField=CONVERTED&from=2026-10-01&to=2026-10-31&clientId=c1&salespersonId=u1&status=APPROVED',
  );
  assert.equal(
    report.quotesQuery({ dateField: 'DRAFTED', clientId: '', salespersonId: '', status: '' }, {}),
    '?dateField=DRAFTED',
  );
  assert.deepEqual(plain(report.quoteStatuses.map((item) => item.value)), [
    'DRAFT',
    'AWAITING_RESPONSE',
    'CHANGES_REQUESTED',
    'APPROVED',
    'CONVERTED',
    'ARCHIVED',
  ]);
  const available = [
    { key: 'clientName' },
    { key: 'clientEmail' },
    { key: 'title' },
    { key: 'status' },
    { key: 'salesperson' },
    { key: 'sentDate' },
    { key: 'total' },
  ];
  assert.deepEqual(plain(report.visibleColumns(null, available, report.quoteDefaultColumns)), [
    'clientName',
    'title',
    'status',
    'salesperson',
    'sentDate',
    'total',
  ]);
  assert.deepEqual(
    [report.conversionLabel(25), report.conversionLabel(66.7), report.conversionLabel(null)],
    ['25%', '66.7%', '—'],
  );
});

test('The requests report query and statuses', () => {
  assert.equal(
    report.requestsQuery(
      { dateField: 'ASSESSMENT', clientId: 'c1', status: 'CONVERTED' },
      { from: '2040-03-01', to: '2040-03-31' },
    ),
    '?dateField=ASSESSMENT&from=2040-03-01&to=2040-03-31&clientId=c1&status=CONVERTED',
  );
  assert.equal(report.requestsQuery({ dateField: 'CREATED', clientId: '', status: '' }, {}), '?dateField=CREATED');
  assert.deepEqual(plain(report.requestStatuses.map((item) => item.label)), [
    'New',
    'Assessment scheduled',
    'Assessment completed',
    'Converted',
    'Archived',
  ]);
});

test('The visits report query and tracked time', () => {
  assert.equal(
    report.visitsQuery(
      { dateMode: 'START', clientId: 'c1', item: 'Mowing', completed: 'YES', assignedTo: 'UNASSIGNED' },
      { from: '2043-01-01', to: '2043-12-31' },
    ),
    '?dateMode=START&from=2043-01-01&to=2043-12-31&clientId=c1&item=Mowing&completed=YES&assignedTo=UNASSIGNED',
  );
  assert.equal(
    report.visitsQuery(
      { dateMode: 'UNSCHEDULED', clientId: '', item: '', completed: 'ALL', assignedTo: '' },
      { from: '2043-01-01', to: '2043-12-31' },
    ),
    '?dateMode=UNSCHEDULED',
    'unscheduled visits have no dates',
  );
  assert.deepEqual(
    [report.trackedLabel(0), report.trackedLabel(3900), report.trackedLabel(36060)],
    ['0:00', '1:05', '10:01'],
  );
});

test('The one-off and recurring jobs report queries and profit labels', () => {
  assert.equal(
    report.oneOffJobsQuery({ dateField: 'CLOSED', clientId: 'c1' }, { from: '2044-01-01', to: '2044-12-31' }),
    '?dateField=CLOSED&from=2044-01-01&to=2044-12-31&clientId=c1',
  );
  assert.equal(
    report.oneOffJobsQuery({ dateField: 'UNSCHEDULED', clientId: '' }, { from: '2044-01-01', to: '2044-12-31' }),
    '?dateField=UNSCHEDULED',
    'unscheduled visits have no dates',
  );
  assert.equal(report.oneOffJobsQuery({ dateField: 'CREATED', clientId: '' }, {}), '?dateField=CREATED', 'all time');
  assert.equal(
    report.recurringJobsQuery(
      { billing: 'PER_VISIT', active: 'CLOSED', clientId: 'c2' },
      { from: '2044-04-01', to: '2044-04-30' },
    ),
    '?billing=PER_VISIT&active=CLOSED&from=2044-04-01&to=2044-04-30&clientId=c2',
  );
  assert.equal(
    report.recurringJobsQuery({ billing: 'ALL', active: 'ALL', clientId: '' }, {}),
    '?billing=ALL&active=ALL',
  );
  assert.deepEqual(
    [report.profitPercentLabel(16.3), report.profitPercentLabel(-5), report.profitPercentLabel(null)],
    ['16.3%', '-5%', '—'],
  );
  assert.deepEqual(
    plain(
      report.visibleColumns(
        null,
        [{ key: 'createdDate' }, { key: 'title' }, { key: 'totalRevenue' }],
        report.oneOffDefaultColumns,
      ),
    ),
    ['createdDate', 'title', 'totalRevenue'],
    'profit columns drop out without Job costing',
  );
});

test('The clients report query', () => {
  assert.equal(
    report.clientsReportQuery({ status: 'LEAD', leadSource: 'WITH' }, { from: '2026-10-01', to: '2026-10-17' }),
    '?status=LEAD&leadSource=WITH&from=2026-10-01&to=2026-10-17',
  );
  assert.equal(
    report.clientsReportQuery({ status: 'ALL', leadSource: 'ALL' }, {}),
    '?status=ALL&leadSource=ALL',
    'all time',
  );
  assert.deepEqual(
    plain(
      report.visibleColumns(
        ['jobsValue', 'gone'],
        [{ key: 'status' }, { key: 'jobsValue' }],
        report.clientDefaultColumns,
      ),
    ),
    ['jobsValue'],
  );
});

test('The team productivity report paths and ranges', () => {
  assert.equal(
    report.productivityPath('reports/team-productivity', { from: '2045-01-01', to: '2045-12-31' }),
    'reports/team-productivity?from=2045-01-01&to=2045-12-31',
  );
  assert.equal(
    report.productivityPath('reports/team-productivity', {}),
    'reports/team-productivity',
    'all time has no query',
  );
  assert.equal(
    report.productivityPath('reports/team-productivity/csv', {}, ['visits', 'jobRevenue']),
    'reports/team-productivity/csv?columns=visits%2CjobRevenue',
  );
  assert.deepEqual(plain(report.productivityPresets.map(([key]) => key)), [
    'last_week',
    'last_30_days',
    'last_month',
    'this_year',
    'last_12_months',
    'all',
    'custom',
  ]);
});

test('The client communications ranges and paths', () => {
  assert.deepEqual(
    plain(report.communicationRange('last_90_days', '2026-10-18')),
    { from: '2026-07-21', to: '2026-10-18' },
    'the last 90 days include today',
  );
  assert.deepEqual(plain(report.communicationRange('this_month', '2026-10-18')), {
    from: '2026-10-01',
    to: '2026-10-31',
  });
  assert.equal(
    report.communicationsPath('reports/client-communications', { from: '2026-10-01', to: '2026-10-31' }),
    'reports/client-communications?from=2026-10-01&to=2026-10-31',
  );
  assert.equal(
    report.communicationsPath('reports/client-communications/csv', {}, ['status', 'type']),
    'reports/client-communications/csv?columns=status%2Ctype',
  );
  assert.deepEqual(plain(report.communicationPresets.map(([key]) => key)), [
    'this_week',
    'this_month',
    'last_12_months',
    'last_30_days',
    'last_90_days',
    'this_year',
    'custom',
  ]);
});
