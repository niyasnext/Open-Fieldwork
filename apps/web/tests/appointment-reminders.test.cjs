const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { timingSummary, plannedStateLabel, historyStateLabel, canConfirmVisit } = load('appointment-reminders');

test('timing reads as schedules', () => {
  assert.equal(timingSummary({ daysBefore: 1, at: 'APPOINTMENT_TIME' }), '1 day before, at the appointment time');
  assert.equal(timingSummary({ daysBefore: 0, at: '08:00' }), 'On the day at 08:00');
  assert.equal(timingSummary({ daysBefore: 3, at: '18:30' }), '3 days before at 18:30');
});

test('states and reasons are explained plainly', () => {
  assert.equal(plannedStateLabel('UPCOMING'), 'Scheduled');
  assert.equal(plannedStateLabel('NOT_BEFORE_START'), 'Not sent: due after the start');
  assert.equal(
    historyStateLabel({ state: 'CANCELED', reason: 'RESCHEDULED' }),
    'Cancelled because the appointment was rescheduled',
  );
  assert.equal(
    historyStateLabel({ state: 'SKIPPED', reason: 'OLDER_MISSED_SLOT' }),
    'Skipped because a later reminder was due',
  );
  assert.equal(historyStateLabel({ state: 'FAILED', reason: 'SMTP_DOWN' }), 'Delivery failed (SMTP_DOWN)');
  assert.equal(historyStateLabel({ state: 'DELIVERED_LOCAL', reason: null }), 'Captured in the local test mailbox');
});

test('only upcoming scheduled visits without a confirmation can be confirmed', () => {
  const now = Date.parse('2026-10-16T00:00:00.000Z');
  assert.equal(canConfirmVisit({ status: 'SCHEDULED', startAt: '2026-10-20T04:30:00.000Z' }, now), true);
  assert.equal(
    canConfirmVisit(
      { status: 'SCHEDULED', startAt: '2026-10-20T04:30:00.000Z', clientConfirmedAt: '2026-10-15T00:00:00.000Z' },
      now,
    ),
    false,
  );
  assert.equal(canConfirmVisit({ status: 'COMPLETED', startAt: '2026-10-20T04:30:00.000Z' }, now), false);
  assert.equal(canConfirmVisit({ status: 'SCHEDULED', startAt: '2026-10-10T04:30:00.000Z' }, now), false);
});
