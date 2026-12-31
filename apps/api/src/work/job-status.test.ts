import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  jobDeletionBlockers,
  jobDeletionRefusal,
  jobDisplayStatus,
  jobFilterWhere,
  jobFilters,
  openVisitsAtClose,
} from './job-status';
import { resolveVisitTimes } from '../scheduling/visit-schedule';

const kolkata = 'Asia/Kolkata';
// 2026-10-20 10:00 in Kolkata.
const now = new Date('2026-10-20T04:30:00Z');
const visit = (input: Parameters<typeof resolveVisitTimes>[0], status = 'SCHEDULED') => ({
  status,
  ...resolveVisitTimes(input, kolkata),
});
const shown = (status: string, visits: ReturnType<typeof visit>[], requiresInvoicing = false) =>
  jobDisplayStatus({ status, visits }, requiresInvoicing, now, kolkata);

test('Closed jobs show Requires invoicing until invoiced, then Archived', () => {
  assert.equal(shown('COMPLETED', [], true), 'REQUIRES_INVOICING');
  assert.equal(shown('COMPLETED', []), 'ARCHIVED');
  assert.equal(
    shown('ARCHIVED', [visit({ date: '2026-10-25' })]),
    'ARCHIVED',
    'the legacy archived status is closed too',
  );
});

test('active jobs show their most pressing visit state', () => {
  const late = visit({ date: '2026-10-19' }),
    today = visit({ startAt: '2026-10-20T02:30:00Z', endAt: '2026-10-20T03:30:00Z' });
  const upcoming = visit({ date: '2026-10-22' }),
    later = visit({ schedule: 'UNSCHEDULED' });
  assert.equal(shown('ACTIVE', [upcoming, today, late]), 'LATE');
  assert.equal(
    shown('ACTIVE', [upcoming, today, later]),
    'TODAY',
    'a visit that ended earlier today is today, not late',
  );
  assert.equal(shown('ACTIVE', [later, upcoming]), 'UPCOMING');
  assert.equal(shown('ACTIVE', [later]), 'UNSCHEDULED');
  assert.equal(
    shown('ACTIVE', [visit({ date: '2026-10-18' }, 'COMPLETED'), visit({ date: '2026-10-25' }, 'CANCELLED')]),
    'ACTION_REQUIRED',
    'no open visits: schedule more or close',
  );
  assert.equal(
    shown('ACTIVE', [], true),
    'ACTION_REQUIRED',
    'an active job keeps its work status; requiresInvoicing is a separate flag',
  );
  assert.equal(
    shown('ACTIVE', [visit({ startAt: '2026-10-19T04:30:00Z', endAt: '2026-10-19T05:30:00Z' }, 'IN_PROGRESS')]),
    'LATE',
  );
});

test('closing splits open visits into due (started, today or earlier) and later (future or unscheduled)', () => {
  const visits = [
    visit({ date: '2026-10-19' }),
    visit({ startAt: '2026-10-20T12:00:00Z', endAt: '2026-10-20T13:00:00Z' }),
    visit({ date: '2026-10-21' }),
    visit({ schedule: 'UNSCHEDULED' }),
    visit({ date: '2026-10-18' }, 'COMPLETED'),
    visit({ date: '2026-10-22' }, 'IN_PROGRESS'),
  ];
  const { due, later } = openVisitsAtClose(visits, now, kolkata);
  assert.deepEqual(due, [visits[0], visits[1], visits[5]], 'later today and started ahead of its day count as due');
  assert.deepEqual(later, [visits[2], visits[3]]);
});

test('list filters use the same day boundaries', () => {
  const todayStart = new Date('2026-10-19T18:30:00Z'),
    tomorrowStart = new Date('2026-10-20T18:30:00Z');
  const open = { in: ['SCHEDULED', 'IN_PROGRESS'] };
  assert.deepEqual(jobFilterWhere('ACTIVE', now, kolkata), { status: 'ACTIVE' });
  assert.deepEqual(jobFilterWhere('LATE', now, kolkata), {
    status: 'ACTIVE',
    visits: { some: { status: open, endAt: { lte: todayStart } } },
  });
  assert.deepEqual(jobFilterWhere('TODAY', now, kolkata), {
    status: 'ACTIVE',
    visits: { some: { status: open, startAt: { lt: tomorrowStart }, endAt: { gt: todayStart } } },
  });
  assert.deepEqual(jobFilterWhere('UPCOMING', now, kolkata), {
    status: 'ACTIVE',
    visits: { some: { status: open, startAt: { gte: tomorrowStart } } },
  });
  assert.deepEqual(jobFilterWhere('ACTION_REQUIRED', now, kolkata), {
    status: 'ACTIVE',
    visits: { none: { status: open, OR: [{ startAt: null }, { endAt: { gt: todayStart } }] } },
  });
  assert.deepEqual(jobFilterWhere('REQUIRES_INVOICING', now, kolkata), {
    invoicingReminders: { some: { state: 'OPEN', dueDate: { lte: '2026-10-20' } } },
  });
  assert.deepEqual(jobFilterWhere('ARCHIVED', now, kolkata), {
    status: { in: ['COMPLETED', 'ARCHIVED'] },
    invoicingReminders: { none: { state: 'OPEN', dueDate: { lte: '2026-10-20' } } },
  });
  for (const filter of jobFilters) assert.ok(jobFilterWhere(filter, now, kolkata));
});

test('Only a job with nothing recorded can be deleted; the refusal names what is recorded', () => {
  const none = {
    invoices: 0,
    timeEntries: 0,
    expenses: 0,
    startedVisits: 0,
    reminders: 0,
    confirmations: 0,
    attachments: 0,
    checklists: 0,
  };
  assert.deepEqual(jobDeletionBlockers(none), []);
  assert.deepEqual(jobDeletionBlockers({ ...none, invoices: 1, timeEntries: 2, checklists: 1 }), [
    '1 invoice',
    '2 time entries',
    '1 completed checklist',
  ]);
  assert.deepEqual(
    jobDeletionBlockers({ ...none, startedVisits: 3, reminders: 1, confirmations: 2, attachments: 1, expenses: 1 }),
    ['1 expense', '3 started or completed visits', '1 appointment reminder', '2 client-confirmed visits', '1 file'],
  );
  assert.equal(
    jobDeletionRefusal(['1 invoice']),
    'This job has 1 invoice, so it cannot be deleted. Close it instead to keep its records.',
  );
  assert.equal(
    jobDeletionRefusal(['1 invoice', '2 time entries', '1 file']),
    'This job has 1 invoice, 2 time entries and 1 file, so it cannot be deleted. Close it instead to keep its records.',
  );
});
