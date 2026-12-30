const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const communications = load('client-communications');
const item = (type, reference, extra = {}) => ({
  id: 'e1',
  type,
  status: 'DELIVERED_LOCAL',
  attempts: 1,
  createdAt: '2026-10-16T01:00:00.000Z',
  processedAt: '2026-10-16T01:00:02.000Z',
  error: null,
  reference: { id: 'r1', number: null, title: null, ...reference },
  subject: null,
  recipients: [],
  ...extra,
});

test('Communication tab: each message is named by what it was and the record it is about', () => {
  const quote = { kind: 'QUOTE', number: 7 },
    invoice = { kind: 'INVOICE', number: 12 },
    job = { kind: 'JOB', number: 3 },
    request = { kind: 'REQUEST', title: 'Gutter check' };
  const titles = [
    item('quote.send_requested', quote),
    item('quote.approval_confirmation', quote),
    item('invoice.send_requested', invoice),
    item('invoice.void_notice', invoice),
    item('payment.receipt_requested', invoice),
    item('client_payment.receipt_requested', { kind: 'CLIENT_PAYMENT' }),
    item('client.statement_requested', { kind: 'CLIENT', id: null }),
    item('job.signature_copy', job),
    item('request.booking_confirmed', request),
    item('request.booking_declined', request),
    item('reminder.send_requested', invoice),
    item('reminder.send_requested', quote),
    item('appointment.reminder', job),
    item('appointment.reminder', request),
    item('automation.notify', quote),
    item('checklist.email_requested', request),
  ].map(communications.communicationTitle);
  assert.deepEqual(titles, [
    'Quote #7 sent',
    'Quote #7 approval confirmation',
    'Invoice #12 sent',
    'Invoice #12 void notice',
    'Payment receipt for invoice #12',
    'Payment receipt',
    'Account statement',
    'Signed copy of job #3',
    'Booking confirmation',
    'Booking declined',
    'Invoice #12 follow-up',
    'Quote #7 follow-up',
    'Visit reminder for job #3',
    'Assessment reminder',
    'Automated message about quote #7',
    'Form report for request “Gutter check”',
  ]);
});

test('Messages link to their record and are dated when captured, or when queued otherwise', () => {
  assert.deepEqual(
    [
      item('quote.send_requested', { kind: 'QUOTE', number: 7 }),
      item('invoice.send_requested', { kind: 'INVOICE', number: 1 }),
      item('job.signature_copy', { kind: 'JOB', number: 2 }),
      item('request.booking_confirmed', { kind: 'REQUEST' }),
      item('client.statement_requested', { kind: 'CLIENT', id: null }),
      item('client_payment.receipt_requested', { kind: 'CLIENT_PAYMENT' }),
    ].map(communications.communicationHref),
    ['/quotes/r1', '/invoices/r1', '/jobs/r1', '/requests/r1', null, null],
  );
  assert.equal(
    communications.communicationDate(item('quote.send_requested', { kind: 'QUOTE' })),
    '2026-10-16T01:00:02.000Z',
  );
  assert.equal(
    communications.communicationDate(item('quote.send_requested', { kind: 'QUOTE' }, { status: 'FAILED' })),
    '2026-10-16T01:00:00.000Z',
  );
  assert.equal(
    communications.communicationDate(
      item('quote.send_requested', { kind: 'QUOTE' }, { status: 'PENDING', processedAt: null }),
    ),
    '2026-10-16T01:00:00.000Z',
  );
});
