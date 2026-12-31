import assert from 'node:assert/strict';
import test from 'node:test';
import { presets } from '../common/permissions';
import { presentCommunication, recipientEmails, type CommunicationRow } from './client-communications';

test('Communication tab: recipients are read from addresses or {name, email} entries, once each', () => {
  assert.deepEqual(recipientEmails(['a@example.invalid', 'b@example.invalid', 'a@example.invalid']), [
    'a@example.invalid',
    'b@example.invalid',
  ]);
  assert.deepEqual(
    recipientEmails([
      { name: 'Main', email: 'a@example.invalid', source: 'PRIMARY' },
      { name: 'No address' },
      'c@example.invalid',
      null,
      4,
    ]),
    ['a@example.invalid', 'c@example.invalid'],
  );
  assert.deepEqual(
    [recipientEmails(null), recipientEmails({ email: 'a@example.invalid' }), recipientEmails('a@example.invalid')],
    [[], [], []],
  );
});

const admin = { role: 'ADMIN', companyId: 'c1' };

test('Emails that state amounts keep their subject and copy for people who see prices', () => {
  const row = {
    id: 'e1',
    status: 'DELIVERED',
    subject: 'Your total is 120.00',
    hasCopy: true,
    recipients: [],
  } as unknown as CommunicationRow;
  const clerk = { role: 'OFFICE', companyId: 'c1', permissions: { ...presets.MANAGER, showPricing: false } };
  const read = (actor: typeof admin, kind: string, type: string) => {
    const shown = presentCommunication(actor, { ...row, kind, type });
    return [shown.subject !== null, shown.hasCopy];
  };
  for (const [kind, type] of [
    ['QUOTE', 'quote.send_requested'],
    ['INVOICE', 'reminder.send_requested'],
    ['CLIENT_PAYMENT', 'client_payment.receipt_requested'],
    ['CLIENT', 'client.statement_requested'],
    ['CLIENT', 'deposit.receipt_requested'],
  ]) {
    assert.deepEqual(read(clerk, kind, type), [false, false], type);
    assert.deepEqual(read(admin, kind, type), [true, true], type);
  }
  assert.deepEqual(read(clerk, 'JOB', 'job.follow_up'), [true, true]);
  assert.deepEqual(read(clerk, 'CLIENT', 'client.general_email'), [true, true]);
});

test('A communication carries its record, and its last error only while it is failed or unconfigured', () => {
  const row: CommunicationRow = {
    id: 'e1',
    type: 'invoice.send_requested',
    status: 'FAILED',
    attempts: 5,
    createdAt: new Date('2026-10-17T05:00:00Z'),
    processedAt: null,
    lastError: 'SMTP_REFUSED',
    kind: 'INVOICE',
    entityId: 'i1',
    number: 12,
    title: 'Gutters',
    subject: null,
    recipients: [{ name: 'Main', email: 'a@example.invalid' }],
  };
  const failed = presentCommunication(admin, row);
  assert.deepEqual(
    [failed.error, failed.reference, failed.recipients],
    ['SMTP_REFUSED', { kind: 'INVOICE', id: 'i1', number: 12, title: 'Gutters' }, ['a@example.invalid']],
  );
  assert.equal(
    presentCommunication(admin, { ...row, status: 'NEEDS_CONFIGURATION', lastError: 'MAIL_DISABLED' }).error,
    'MAIL_DISABLED',
  );
  assert.deepEqual(
    ['PENDING', 'PROCESSING', 'DELIVERED_LOCAL', 'CANCELED'].map(
      (status) => presentCommunication(admin, { ...row, status }).error,
    ),
    [null, null, null, null],
  );
  // A cancelled email says why, apart from the delivery errors.
  assert.equal(
    presentCommunication(admin, { ...row, status: 'CANCELED', lastError: 'INVOICE_VOIDED' }).cancelReason,
    'INVOICE_VOIDED',
  );
  assert.equal(failed.cancelReason, null);
});

test('addresses the mail server refused are listed apart from the recipients', () => {
  const sent = presentCommunication(admin, {
    id: 'e2',
    type: 'reminder.send_requested',
    status: 'DELIVERED',
    attempts: 1,
    createdAt: new Date('2026-10-17T05:00:00Z'),
    processedAt: new Date('2026-10-17T05:00:02Z'),
    lastError: null,
    kind: 'INVOICE',
    entityId: 'i1',
    number: 12,
    title: null,
    subject: null,
    recipients: [{ name: 'Main', email: 'a@example.invalid' }, 'gone@example.invalid'],
    clientId: 'c1',
    clientName: 'Client',
    hasCopy: true,
    refused: ['gone@example.invalid'],
  });
  assert.deepEqual([sent.recipients, sent.refused], [['a@example.invalid'], ['gone@example.invalid']]);
});
