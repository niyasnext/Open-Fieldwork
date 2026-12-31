const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const jobs = load('job-status');
const plain = (value) => JSON.parse(JSON.stringify(value));
const key = (iso) => iso.slice(0, 10);

test('Closing counts open visits that started or are due today or earlier, and later ones', () => {
  const visits = [
    { status: 'SCHEDULED', startAt: '2026-10-19T09:00:00Z' },
    { status: 'IN_PROGRESS', startAt: '2026-10-20T09:00:00Z' },
    { status: 'SCHEDULED', startAt: '2026-10-21T09:00:00Z' },
    { status: 'SCHEDULED', startAt: null },
    { status: 'COMPLETED', startAt: '2026-10-18T09:00:00Z' },
    { status: 'CANCELLED', startAt: '2026-10-25T09:00:00Z' },
    { status: 'IN_PROGRESS', startAt: '2026-10-22T09:00:00Z' },
  ];
  assert.deepEqual(plain(jobs.visitsAtClose(visits, '2026-10-20', key)), { due: 3, later: 2 });
  assert.deepEqual(plain(jobs.visitsAtClose([], '2026-10-20', key)), { due: 0, later: 0 });
});

test('the close dialog explains what happens to visits and invoicing', () => {
  assert.match(
    jobs.closeJobCopy({ due: 2, later: 1 }, 'COMPLETE'),
    /2 visits from today or earlier are still open and will be marked completed\. 1 later or unscheduled visit will be removed/,
  );
  assert.match(
    jobs.closeJobCopy({ due: 1, later: 0 }, 'CANCEL'),
    /1 visit from today or earlier is still open and will be cancelled\./,
  );
  assert.equal(
    jobs.closeJobCopy({ due: 0, later: 0 }, 'COMPLETE'),
    'Close this job. If the job still needs invoicing it shows Requires invoicing; otherwise it is archived. You can reopen it later.',
  );
});

test('the jobs summary counts late, action-required and to-invoice jobs', () => {
  const list = [
    { displayStatus: 'LATE' },
    { displayStatus: 'ACTION_REQUIRED', requiresInvoicing: true },
    { displayStatus: 'REQUIRES_INVOICING' },
    { displayStatus: 'UPCOMING' },
    { displayStatus: 'ARCHIVED' },
  ];
  assert.deepEqual(plain(jobs.jobAttention(list)), { late: 1, actionRequired: 1, requiresInvoicing: 2 });
});

test('job actions confirm with specific messages', () => {
  assert.equal(jobs.jobActionNotice('Reopen job'), 'Job reopened.');
  assert.equal(jobs.jobActionNotice('Create invoice'), 'Draft invoice created.');
  assert.equal(jobs.jobActionNotice('Mark invoice as sent'), 'Invoice marked as sent.');
  assert.equal(jobs.jobActionNotice('Archive quote'), null);
});

test('The delete dialog says what is removed and which jobs must be closed instead', () => {
  assert.equal(
    jobs.deleteJobCopy({ number: 24, visits: [{}, {}, {}] }),
    'Delete job #24 permanently. Its 3 visits, line items, notes, custom field values and open invoicing reminders are removed, and it leaves the schedule. A quote or request it came from stays converted. This cannot be undone.',
  );
  assert.match(jobs.deleteJobCopy({ number: 9, visits: [{}] }), /^Delete job #9 permanently\. Its visit, line items/);
  assert.match(jobs.deleteJobCopy({ number: 9, visits: [] }), /Its schedule, line items/);
  assert.match(
    jobs.deleteJobLimit,
    /invoices, time, expenses, started or completed visits, appointment reminders, client confirmations, files or completed checklists cannot be deleted\. Close them instead\./,
  );
});

test('By client, job number, next visit, status and total; ties keep the newest first', () => {
  const now = new Date('2026-10-17T06:00:00Z');
  const visit = (startAt, status = 'SCHEDULED') => ({
    status,
    startAt,
    endAt: startAt ? new Date(new Date(startAt).getTime() + 3600_000).toISOString() : null,
  });
  const list = [
    {
      number: 3,
      client: { name: 'birch' },
      totalCents: 5000,
      displayStatus: 'UPCOMING',
      createdAt: '2026-10-03T00:00:00Z',
      visits: [visit('2026-10-20T04:00:00Z')],
    },
    {
      number: 7,
      client: { name: 'Alder' },
      totalCents: 9000,
      displayStatus: 'LATE',
      createdAt: '2026-10-07T00:00:00Z',
      visits: [visit('2026-10-10T04:00:00Z'), visit('2026-10-18T04:00:00Z')],
    },
    {
      number: 5,
      client: { name: 'Cedar' },
      totalCents: 1000,
      displayStatus: 'ARCHIVED',
      createdAt: '2026-10-05T00:00:00Z',
      visits: [visit('2026-10-01T04:00:00Z', 'COMPLETED')],
    },
    {
      number: 9,
      client: { name: 'alder' },
      displayStatus: 'TODAY',
      createdAt: '2026-10-09T00:00:00Z',
      visits: [visit('2026-10-17T05:30:00Z', 'IN_PROGRESS'), visit(null)],
    },
  ];
  const order = (sort) => JSON.parse(JSON.stringify(jobs.sortJobs(list, sort, now).map((job) => job.number)));
  assert.deepEqual(order('newest'), [9, 7, 5, 3]);
  assert.deepEqual(order('client'), [9, 7, 3, 5], 'case-insensitive, ties newest first');
  assert.deepEqual(
    [order('number-desc'), order('number-asc')],
    [
      [9, 7, 5, 3],
      [3, 5, 7, 9],
    ],
  );
  assert.deepEqual(order('next-visit'), [9, 7, 3, 5], 'a visit under way counts; jobs with none come last');
  assert.deepEqual(order('status'), [7, 9, 3, 5], 'Late, Today, Upcoming … Archived');
  assert.deepEqual(order('total'), [7, 3, 5, 9], 'hidden totals last');
  assert.deepEqual(order('unknown'), [9, 7, 5, 3]);
  assert.equal(jobs.nextVisitAt(list[2], now), null);
  assert.deepEqual(
    JSON.parse(JSON.stringify(jobs.jobSortOptions.filter((option) => option.pricing).map((option) => option.value))),
    ['total'],
  );
});
