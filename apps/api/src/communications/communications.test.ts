import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PrismaService } from '../common/prisma';
import {
  CommunicationsService,
  MAX_DELIVERY_ATTEMPTS,
  retryDelayMs,
  safeDeliveryError,
} from './communications.service';
import { LocalMailAdapter, localMailConfig } from './local-mail.adapter';
import { BillingContact } from '../crm/contact-policy';
import { RemindersService } from '../reminders/reminders.service';

test('mail delivery is opt-in and rejects nonlocal SMTP hosts', () => {
  assert.equal(localMailConfig({}).enabled, false);
  assert.equal(localMailConfig({ MAIL_MODE: 'production', SMTP_HOST: 'localhost' }).enabled, false);
  assert.equal(localMailConfig({ MAIL_MODE: 'local', SMTP_HOST: 'smtp.example.com' }).enabled, false);
  assert.equal(localMailConfig({ MAIL_MODE: 'local', SMTP_PORT: '25' }).enabled, false);
  assert.deepEqual(localMailConfig({ MAIL_MODE: 'local' }), { enabled: true, host: '127.0.0.1', port: 51025 });
  assert.equal(localMailConfig({ MAIL_MODE: 'sandbox', SMTP_HOST: 'mailpit', SMTP_PORT: '1025' }).enabled, true);
});

test('delivery error reporting never includes provider error bodies or recipients', () => {
  assert.equal(
    safeDeliveryError(Object.assign(new Error('recipient@example.com secret content'), { code: 'ECONNREFUSED' })),
    'ECONNREFUSED',
  );
  assert.equal(safeDeliveryError(new Error('secret')), 'LOCAL_DELIVERY_FAILED');
  assert.equal(safeDeliveryError({ code: 'recipient@example.com' }), 'LOCAL_DELIVERY_FAILED');
  assert.equal(retryDelayMs(1), 5000);
  assert.equal(retryDelayMs(5), 80000);
  assert.equal(retryDelayMs(20), 900000);
});

function workerFixture(
  options: {
    fail?: boolean;
    attempts?: number;
    type?: string;
    email?: string;
    stealLease?: boolean;
    refused?: string[];
    reminders?: unknown;
    contacts?: BillingContact[];
    propertyId?: string | null;
    quote?: Record<string, unknown>;
  } = {},
) {
  const event = {
    id: 'event-a',
    companyId: 'company-a',
    type: options.type ?? 'quote.send_requested',
    payload: { quoteId: 'quote-a' },
    status: 'PROCESSING',
    attempts: options.attempts ?? 1,
    leaseToken: '',
  };
  let claimed = 0;
  let deliveryCount = 0;
  let recipients: string[] = [];
  let text = '';
  let settled: Record<string, unknown> | undefined;
  const db = {
    // No suppressed addresses.
    emailSuppression: { findMany: async () => [] },
    outboxEvent: {
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (!where.id) return { count: 0 };
        if (options.stealLease) return { count: 0 };
        settled = data;
        return { count: 1 };
      },
    },
    reminderOccurrence: { updateMany: async () => ({ count: 0 }) },
    reminderAttempt: { updateMany: async () => ({ count: 0 }) },
    quote: {
      findFirst: async () => ({
        number: 1,
        propertyId: options.propertyId ?? null,
        totalCents: 10000,
        lineItems: [],
        client: {
          name: 'Client',
          email: options.email ?? 'client@example.com',
          companyId: 'company-a',
          contacts: options.contacts ?? [],
        },
        company: { name: 'Service Company', currency: 'INR' },
        ...options.quote,
      }),
    },
    // No saved template, so the built-in one fills the message.
    emailTemplate: { findUnique: async () => null },
    // No reply-to choice and no recorded sender, so replies go to the company email.
    emailReplyTo: { findUnique: async () => null },
    company: { findUniqueOrThrow: async () => ({ email: 'office@example.com' }) },
    user: { findFirst: async () => null },
    // One queued email, claimed once; no team reminders are due.
    $queryRaw: async (sql: readonly string[]) =>
      sql.join('').includes('UPDATE "OutboxEvent"') && !claimed++ ? [event] : [],
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
    serial: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  let replyTo: string | null | undefined;
  const mail = {
    config: { enabled: true },
    deliver: async (input: { to: string[]; text?: string; replyTo?: string | null }) => {
      deliveryCount++;
      recipients = input.to;
      text = input.text ?? '';
      replyTo = input.replyTo;
      if (options.fail) throw Object.assign(new Error('local SMTP unavailable'), { code: 'ECONNREFUSED' });
      return {
        destination: 'LOCAL_MAILPIT',
        messageId: 'event-a',
        ...(options.refused ? { refused: options.refused } : {}),
      };
    },
  };
  return {
    worker: new CommunicationsService(
      db as unknown as PrismaService,
      mail as unknown as LocalMailAdapter,
      undefined,
      options.reminders as RemindersService | undefined,
    ),
    get settled() {
      return settled;
    },
    get deliveryCount() {
      return deliveryCount;
    },
    get recipients() {
      return recipients;
    },
    get text() {
      return text;
    },
    get replyTo() {
      return replyTo;
    },
  };
}

test('outbox success is labeled local only after adapter acceptance', async () => {
  const f = workerFixture();
  assert.equal(f.settled, undefined);
  await f.worker.runOnce();
  assert.equal(f.deliveryCount, 1);
  assert.equal(f.replyTo, 'office@example.com', 'a client email carries a Reply-To');
  assert.equal(f.settled?.status, 'DELIVERED_LOCAL');
  assert.ok(f.settled?.processedAt instanceof Date);
  assert.equal(f.settled?.leaseToken, null);
});

test('SMTP failure schedules retry and never records delivery', async () => {
  const f = workerFixture({ fail: true });
  await f.worker.runOnce();
  assert.equal(f.settled?.status, 'PENDING');
  assert.equal(f.settled?.processedAt, undefined);
  assert.equal(f.settled?.lastError, 'ECONNREFUSED');
  assert.ok((f.settled?.availableAt as Date).getTime() > Date.now());
  const exhausted = workerFixture({ fail: true, attempts: MAX_DELIVERY_ATTEMPTS });
  await exhausted.worker.runOnce();
  assert.equal(exhausted.settled?.status, 'FAILED');
});

test('queued email still goes out when a reminder step fails', async () => {
  const f = workerFixture({
    reminders: {
      reconcileOnce: async () => {
        throw new Error('settings');
      },
      dispatchOnce: async () => {
        throw new Error('a reminder');
      },
      originalRecipients: async () => null,
      finished: async () => undefined,
    },
  });
  await (f.worker as unknown as { drainBatch(): Promise<void> }).drainBatch();
  assert.equal(f.deliveryCount, 1);
  assert.equal(f.settled?.status, 'DELIVERED_LOCAL');
});

test('refused addresses are kept with the email, which counts as sent to the others', async () => {
  const f = workerFixture({ refused: ['gone@example.com'] });
  await f.worker.runOnce();
  assert.equal(f.settled?.status, 'DELIVERED_LOCAL');
  assert.deepEqual(f.settled?.payload, { quoteId: 'quote-a', refusedRecipients: ['gone@example.com'] });
});

test('the email of a quote archived after it was queued is cancelled with the reason', async () => {
  const f = workerFixture({ quote: { status: 'ARCHIVED' } });
  await f.worker.runOnce();
  assert.equal(f.deliveryCount, 0);
  assert.deepEqual([f.settled?.status, f.settled?.lastError], ['CANCELED', 'QUOTE_ARCHIVED']);
});

test('unsupported event and missing recipient await configuration without sending', async () => {
  for (const options of [{ type: 'unsupported' }, { email: '' }]) {
    const f = workerFixture(options);
    await f.worker.runOnce();
    assert.equal(f.deliveryCount, 0);
    assert.equal(f.settled?.status, 'NEEDS_CONFIGURATION');
    assert.equal(f.settled?.processedAt, undefined);
  }
});

test('worker cannot overwrite an event reclaimed by another lease owner', async () => {
  const f = workerFixture({ stealLease: true });
  await f.worker.runOnce();
  assert.equal(f.settled, undefined);
});

test('worker resolves current billing recipients and excludes inactive, unrelated and duplicate contact addresses', async () => {
  const contact = (id: string, email: string, propertyIds: string[] = []): BillingContact => ({
    id,
    name: id,
    email,
    active: true,
    isBillingContact: true,
    properties: propertyIds.map((propertyId) => ({ propertyId })),
  });
  const contacts = [
    contact('general', 'billing@example.com'),
    contact('matching', 'property@example.com', ['property-a']),
    contact('unrelated', 'other@example.com', ['property-b']),
    contact('duplicate', 'CLIENT@example.com'),
    { ...contact('inactive', 'inactive@example.com'), active: false },
    { ...contact('nonbilling', 'field@example.com'), isBillingContact: false },
  ];
  const scoped = workerFixture({ contacts, propertyId: 'property-a' });
  await scoped.worker.runOnce();
  assert.deepEqual(scoped.recipients, ['client@example.com', 'billing@example.com', 'property@example.com']);
  assert.equal(scoped.settled?.status, 'DELIVERED_LOCAL');
  const propertyless = workerFixture({ contacts, email: '' });
  await propertyless.worker.runOnce();
  assert.deepEqual(propertyless.recipients, ['billing@example.com', 'CLIENT@example.com']);
});

test('quote emails leave the total out when the client view hides totals and carry the client message', async () => {
  const shown = workerFixture();
  await shown.worker.runOnce();
  assert.match(shown.text, /Total: INR 100.00/);
  const hidden = workerFixture({
    quote: { showTotals: false, clientMessage: 'Thank you for the opportunity.', depositCents: 2000 },
  });
  await hidden.worker.runOnce();
  assert.doesNotMatch(hidden.text, /Total:/);
  assert.match(hidden.text, /Required deposit: INR 20.00/);
  assert.match(hidden.text, /Thank you for the opportunity./);
  const approved = workerFixture({
    type: 'quote.approval_confirmation',
    quote: { title: 'Spring clean-up', approvedAt: null, showTotals: false },
  });
  await approved.worker.runOnce();
  assert.match(approved.text, /Thank you for approving quote #1 from Service Company/);
  assert.doesNotMatch(approved.text, /Spring clean-up/, 'the quote title is internal');
  assert.doesNotMatch(approved.text, /Approved total/);
});
