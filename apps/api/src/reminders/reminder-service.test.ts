import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { Actor } from '../common/access';
import { PrismaService } from '../common/prisma';
import { captureReminderEpisode, Tx } from './reminder-hooks';
import { defaultReminderRules } from './reminder-policy';
import { RemindersService } from './reminders.service';

const actor: Actor = {
  id: 'staff',
  companyId: 'company',
  role: 'ADMIN',
  name: 'Staff',
  email: 'staff@example.invalid',
  hourlyCostCents: 0,
};
const document = () => ({
  id: 'quote',
  number: 42,
  clientId: 'client',
  propertyId: null,
  status: 'AWAITING_RESPONSE',
  totalCents: 12345,
  dueAt: null,
  client: {
    name: 'Test Client',
    email: 'client@example.invalid',
    companyId: 'company',
    quoteFollowupsEnabled: true,
    invoiceRemindersEnabled: true,
    contacts: [],
  },
  company: { name: 'Open Fieldwork', currency: 'INR', timeZone: 'UTC' },
});

test('preview renders strict template fields from full rules and retains episode gates', async () => {
  const db = {
    quote: { findFirst: async () => document() },
    reminderEpisode: {
      findFirst: async () => ({
        requestedAt: new Date('2026-10-15T11:22:33Z'),
        paused: true,
        originalOutbox: { status: 'PENDING' },
        acceptedRecipients: null,
        capturedAt: null,
      }),
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  const rules = defaultReminderRules();
  rules.quoteRules[0] = {
    slot: 1,
    enabled: true,
    daysAfter: 2,
    subject: 'Quote {{document_number}}',
    body: 'Hello {{client_name}}',
  };
  const result = await new RemindersService(db as unknown as PrismaService).preview(
    actor,
    { ...rules, kind: 'QUOTE', documentId: 'quote' },
    new Date('2026-10-15T11:23:00Z'),
  );
  assert.equal(result.subjectPreview[0]!.subject, 'Quote 42');
  assert.equal(result.subjectPreview[0]!.body, 'Hello Test Client');
  assert.equal(result.subjectPreview[0]!.dueAt?.toISOString(), '2026-10-17T11:22:00.000Z');
  assert.ok(result.subjectPreview[0]!.reasons.includes('EPISODE_PAUSED'));
  assert.ok(result.subjectPreview[0]!.reasons.includes('ORIGINAL_NOT_DELIVERED'));
});

test('configuration cursor preserves a new episode already planned at its current revision', async () => {
  const updates: unknown[] = [];
  const db = {
    reminderSettings: {
      findFirst: async () => ({ id: 'settings', companyId: 'company', version: 2, reconcileCursor: null }),
      update: async (args: unknown) => {
        updates.push(args);
      },
    },
    reminderEpisode: { findMany: async () => [{ id: 'new-zero-day-episode' }] },
    reminderOccurrence: { findFirst: async () => null },
    serial: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  assert.equal(
    await new RemindersService(db as unknown as PrismaService).reconcileOnce(
      new Date('2026-10-15T11:22:33Z'),
      'company',
    ),
    true,
  );
  assert.deepEqual(updates, [
    {
      where: { id: 'settings' },
      data: { reconcileCursor: 'new-zero-day-episode', reconcilePending: false, reconcileVersion: 2 },
    },
  ]);
  // No document query or occurrence writer exists in this fixture: touching either
  // would replan the initial due minute as past and fail this regression.
});

test('a reminder that cannot be queued waits a minute instead of holding up those behind it', async () => {
  const updates: unknown[] = [];
  const db = {
    reminderOccurrence: {
      findFirst: async () => ({ id: 'broken', episodeId: 'episode' }),
      findMany: async () => {
        throw new Error('unreadable');
      },
      updateMany: async (args: unknown) => {
        updates.push(args);
      },
    },
    serial: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  const now = new Date('2026-10-15T11:22:33Z');
  assert.equal(await new RemindersService(db as unknown as PrismaService).dispatchOnce(now), true);
  assert.deepEqual(updates, [
    { where: { id: 'broken', state: 'SCHEDULED' }, data: { checkAfter: new Date('2026-10-15T11:23:33Z') } },
  ]);
});

test('too many original recipients reject before an immutable episode is written', async () => {
  const source = document();
  const contacts = Array.from({ length: 100 }, (_, index) => ({
    id: `contact-${index}`,
    name: `Contact ${index}`,
    email: `contact${index}@example.invalid`,
    active: true,
    isBillingContact: true,
    properties: [],
    quoteFollowupsEnabled: true,
    invoiceRemindersEnabled: true,
  }));
  const tx = { quote: { findFirst: async () => ({ ...source, client: { ...source.client, contacts } }) } };
  await assert.rejects(
    captureReminderEpisode(tx as unknown as Tx, 'company', 'QUOTE', 'quote', 'outbox', new Date()),
    (error: unknown) => error instanceof BadRequestException && error.message.includes('100'),
  );
});

test('offline empty-recipient episode stays readable and cannot advertise a transport retry', async () => {
  const db = {
    quote: { findFirst: async () => document() },
    reminderEpisode: {
      findFirst: async () => ({
        id: 'offline-episode',
        originalRecipients: [],
        acceptedRecipients: null,
        capturedAt: null,
        originalOutbox: { status: 'NEEDS_CONFIGURATION' },
      }),
    },
    reminderOccurrence: { findMany: async () => [] },
    reminderAttempt: { findMany: async () => [] },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  const result = await new RemindersService(db as unknown as PrismaService).detail(actor, 'QUOTE', 'quote');
  assert.equal(result.capabilities.canRetryOriginal, false);
  assert.ok(result.reasons.includes('ORIGINAL_RECIPIENTS_EMPTY'));
  assert.deepEqual(result.eligibleRecipients, []);
});
