import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OutboxEvent, Prisma, ReminderOccurrence } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Actor, admin, office } from '../common/access';
import { seesPricing, viewsArea } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { date, id, parse } from '../common/validation';
import { key, version } from '../time/time-input';
import { localDate } from '../time/time-policy';
import { LocalMailMessage } from '../communications/local-mail.adapter';
import { mailConfig, mailDeliveryMode } from '../communications/mail-config';
import { isDelivered, type DeliveredStatus } from '../communications/delivery-status';

/** How reminder emails leave (the settings card names it). */
// SMTP_RELAY means "an email provider" (the SMTP relay or the SES API), as for the session's mailDelivery.
const reminderAdapter = () => mailDeliveryMode(mailConfig());
import { otherAddresses } from '../communications/recipient-choice';
import {
  cancelReminderOccurrence,
  ensureReminderSettings,
  reconcileReminderEpisode,
  reminderDocument,
  reminderInFlight,
  reminderJson,
  Tx,
} from './reminder-hooks';
import {
  dueForRule,
  eligibleReminderRecipients,
  newestDueOccurrence,
  recipientSnapshotInput,
  ReminderKind,
  ReminderRules,
  reminderRulesInput,
  renderReminder,
  templateTokens,
  quoteTokens,
  invoiceTokens,
  daysSince,
} from './reminder-policy';

const include = { episode: { include: { originalOutbox: { select: { status: true } } } } } as const;
type Row = Prisma.ReminderOccurrenceGetPayload<{ include: typeof include }>;
const kindInput = z.enum(['QUOTE', 'INVOICE']);
export class ReminderConfigurationError extends Error {}
@Injectable()
export class RemindersService {
  private readonly logger = new Logger(RemindersService.name);
  constructor(private readonly db: PrismaService) {}
  private async current(tx: Tx, companyId: string, kind: ReminderKind, documentId: string) {
    const document = await reminderDocument(tx, companyId, kind, documentId);
    if (!document) throw new NotFoundException('Document not found');
    const episode = await tx.reminderEpisode.findFirst({
      where: {
        companyId,
        ...(kind === 'QUOTE' ? { quoteId: documentId } : { invoiceId: documentId }),
        supersededAt: null,
      },
      include: { originalOutbox: { select: { status: true } } },
    });
    return { document, episode };
  }
  private presentSettings(
    settings: {
      version: number;
      timeZone: string;
      rules: Prisma.JsonValue;
      reconcilePending: boolean;
      reconcileVersion: number;
      reconcileCursor: string | null;
    },
    actor: Actor,
  ) {
    return {
      ...(settings.rules as unknown as ReminderRules),
      version: settings.version,
      timeZone: settings.timeZone,
      adapter: reminderAdapter(),
      tokens: templateTokens,
      tokensByKind: { QUOTE: quoteTokens, INVOICE: invoiceTokens },
      reconciliation: {
        pending: settings.reconcilePending,
        version: settings.reconcileVersion,
        cursor: settings.reconcileCursor,
      },
      capabilities: { canEdit: actor.role === 'ADMIN' },
    };
  }
  async settings(actor: Actor) {
    office(actor);
    return this.db.serial(async (tx) => this.presentSettings(await ensureReminderSettings(tx, actor.companyId), actor));
  }
  async editSettings(actor: Actor, body: unknown) {
    admin(actor);
    const input = parse(reminderRulesInput.extend({ version }), body);
    return this.db.serial(async (tx) => {
      const before = await ensureReminderSettings(tx, actor.companyId);
      if (before.version !== input.version) throw new ConflictException('Reminder settings changed; refresh first');
      const { version: _, ...rules } = input;
      const result = await tx.reminderSettings.update({
        where: { companyId: actor.companyId },
        data: {
          rules: reminderJson(rules),
          version: { increment: 1 },
          reconcileVersion: before.version + 1,
          reconcilePending: true,
          reconcileCursor: null,
        },
      });
      await record(tx, actor, 'reminder.settings_updated', 'company', actor.companyId, {
        before: reminderJson(before),
        after: reminderJson(result),
      });
      return this.presentSettings(result, actor);
    });
  }
  private values(document: NonNullable<Awaited<ReturnType<typeof reminderDocument>>>, now: Date) {
    const money = (value: number) =>
      new Intl.NumberFormat('en', { style: 'currency', currency: document.company.currency }).format(value / 100);
    const zone = document.company.timeZone,
      today = localDate(now, zone);
    const day = (value: Date | null | undefined) => (value ? localDate(value, zone) : null);
    // The quote's sent date or the invoice's issued date, and whole local days since a date (never negative).
    const sent = day('sentAt' in document ? document.sentAt : 'issuedAt' in document ? document.issuedAt : null);
    const due = day(document.dueAt);
    return {
      company_name: document.company.name,
      client_name: document.client.name,
      document_number: String(document.number),
      document_total: money(document.totalCents),
      balance: money(document.totalCents - document.paidCents),
      due_date: due ?? 'Not set',
      client_first_name: document.client.firstName?.trim() || document.client.name,
      document_title: document.title ?? '',
      company_phone: document.company.phone ?? '',
      current_date: today,
      days_since_sent: String(sent ? daysSince(sent, today) : 0),
      days_overdue: String(due ? daysSince(due, today) : 0),
      sent_date: sent ?? 'Not sent',
    };
  }
  private documentReasons(document: NonNullable<Awaited<ReturnType<typeof reminderDocument>>>, now: Date) {
    if (document.kind === 'QUOTE') return document.status === 'AWAITING_RESPONSE' ? [] : ['DOCUMENT_INELIGIBLE'];
    const result: string[] = [];
    if (!['ISSUED', 'PARTIALLY_PAID'].includes(document.status) || document.totalCents <= document.paidCents)
      result.push('DOCUMENT_INELIGIBLE');
    // Collection follow-up closed by staff; reopening resumes future reminders.
    if (document.followUpClosed) result.push('FOLLOW_UP_CLOSED');
    if (!document.dueAt) result.push('DUE_DATE_MISSING');
    else if (localDate(now, document.company.timeZone) < localDate(document.dueAt, document.company.timeZone))
      result.push('INVOICE_NOT_DUE');
    return result;
  }
  async preview(actor: Actor, body: unknown, now = new Date()) {
    office(actor);
    const input = parse(reminderRulesInput.extend({ kind: kindInput, documentId: id }), body);
    return this.db.$transaction(
      async (tx) => {
        const { document, episode } = await this.current(tx, actor.companyId, input.kind, input.documentId);
        const recipients = episode?.acceptedRecipients
          ? eligibleReminderRecipients(
              recipientSnapshotInput.parse(episode.acceptedRecipients),
              document.client,
              input.kind,
              document.propertyScope,
            )
          : [];
        const rules = input.kind === 'QUOTE' ? input.quoteRules : input.invoiceRules;
        return {
          kind: input.kind,
          documentId: input.documentId,
          timeZone: document.company.timeZone,
          legacy: !episode,
          recipients,
          subjectPreview: rules.map((rule) => {
            const due = episode
              ? dueForRule({
                  kind: input.kind,
                  anchorAt: episode.requestedAt,
                  dueAt: document.dueAt,
                  timeZone: document.company.timeZone,
                  rule,
                })
              : null;
            return {
              slot: rule.slot,
              ...renderReminder({ subject: rule.subject, body: rule.body }, this.values(document, now), input.kind),
              dueAt: due?.dueAt ?? null,
              dueLocal: due?.dueLocal ?? null,
              reasons: [
                ...(!episode ? ['NO_SEND_EPISODE'] : []),
                ...(episode?.paused ? ['EPISODE_PAUSED'] : []),
                ...(episode && Array.isArray(episode.originalRecipients) && !episode.originalRecipients.length
                  ? ['ORIGINAL_RECIPIENTS_EMPTY']
                  : []),
                ...(episode &&
                (!isDelivered(episode.originalOutbox.status) || !episode.acceptedRecipients || !episode.capturedAt)
                  ? ['ORIGINAL_NOT_DELIVERED']
                  : []),
                ...(!rule.enabled ? ['AUTOMATION_DISABLED'] : []),
                ...(!recipients.length ? ['NO_ELIGIBLE_RECIPIENTS'] : []),
                ...this.documentReasons(document, now),
                ...(due && due.dueAt <= now ? ['PAST_CONFIGURATION'] : []),
              ],
            };
          }),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  private async evaluation(tx: Tx, row: Row, now: Date) {
    const kind = row.episode.kind as ReminderKind,
      documentId = row.episode.quoteId ?? row.episode.invoiceId!;
    const document = await reminderDocument(tx, row.companyId, kind, documentId);
    const settings = await tx.reminderSettings.findUniqueOrThrow({ where: { companyId: row.companyId } });
    const currentRules = settings.rules as unknown as ReminderRules;
    const rule = (kind === 'QUOTE' ? currentRules.quoteRules : currentRules.invoiceRules).find(
      (item) => item.slot === row.slot,
    )!;
    const recipients =
      document && row.episode.acceptedRecipients
        ? eligibleReminderRecipients(
            recipientSnapshotInput.parse(row.episode.acceptedRecipients),
            document.client,
            kind,
            document.propertyScope,
          )
        : [];
    const reasons: string[] = [];
    if (!document) reasons.push('DOCUMENT_INELIGIBLE');
    else reasons.push(...this.documentReasons(document, now));
    if (row.episode.supersededAt) reasons.push('EPISODE_SUPERSEDED');
    if (row.episode.paused) reasons.push('EPISODE_PAUSED');
    if (Array.isArray(row.episode.originalRecipients) && !row.episode.originalRecipients.length)
      reasons.push('ORIGINAL_RECIPIENTS_EMPTY');
    if (row.userCanceled) reasons.push('USER_CANCELED');
    if (!rule?.enabled) reasons.push('AUTOMATION_DISABLED');
    if (settings.reconcilePending || row.configVersion !== settings.version) reasons.push('CONFIG_RECONCILING');
    if (!isDelivered(row.episode.originalOutbox.status) || !row.episode.acceptedRecipients || !row.episode.capturedAt)
      reasons.push('ORIGINAL_NOT_DELIVERED');
    if (!recipients.length) reasons.push('NO_ELIGIBLE_RECIPIENTS');
    if (row.deliveredAt) reasons.push('ALREADY_CAPTURED');
    return { kind, documentId, document, settings, rule, recipients, reasons: [...new Set(reasons)] };
  }
  private async present(tx: Tx, row: Row, now: Date) {
    const evaluation = await this.evaluation(tx, row, now);
    const active = await reminderInFlight(tx, row, now);
    return {
      id: row.id,
      version: row.version,
      kind: evaluation.kind,
      documentId: evaluation.documentId,
      documentNumber: evaluation.document?.number ?? 0,
      episodeId: row.episodeId,
      slot: row.slot,
      configVersion: row.configVersion,
      dueAt: row.dueAt,
      dueLocal: row.dueLocal,
      timeZone: row.timeZone,
      state: row.state,
      reason: row.reason,
      userCanceled: row.userCanceled,
      outboxId: row.outboxId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deliveredAt: row.deliveredAt,
      rule: row.rule,
      capabilities: {
        canCancel: !row.userCanceled && !row.deliveredAt && !active,
        canSendNow: row.state === 'SCHEDULED' && !evaluation.reasons.length && !active,
        canRetry: ['FAILED', 'NEEDS_CONFIGURATION'].includes(row.state) && !evaluation.reasons.length && !active,
      },
      reasons: evaluation.reasons,
    };
  }
  async detail(actor: Actor, kind: ReminderKind, documentId: string, now = new Date()) {
    office(actor);
    return this.db.$transaction(
      async (tx) => {
        const { document, episode } = await this.current(tx, actor.companyId, kind, documentId);
        const rows = await tx.reminderOccurrence.findMany({
          where: {
            companyId: actor.companyId,
            episode: { ...(kind === 'QUOTE' ? { quoteId: documentId } : { invoiceId: documentId }) },
          },
          include,
          orderBy: [{ createdAt: 'desc' }, { slot: 'asc' }],
        });
        const attempts = await tx.reminderAttempt.findMany({
          where: { companyId: actor.companyId, occurrenceId: { in: rows.map((row) => row.id) } },
          orderBy: { authorizedAt: 'desc' },
          select: {
            id: true,
            occurrenceId: true,
            outboxId: true,
            authorizedAt: true,
            finishedAt: true,
            recipients: true,
            subject: true,
            body: true,
            documentStatus: true,
            balanceCents: true,
            result: true,
            error: true,
          },
        });
        const eligibleRecipients = episode?.acceptedRecipients
          ? eligibleReminderRecipients(
              recipientSnapshotInput.parse(episode.acceptedRecipients),
              document.client,
              kind,
              document.propertyScope,
            )
          : [];
        const emptyOriginal =
          !!episode && Array.isArray(episode.originalRecipients) && !episode.originalRecipients.length;
        return {
          kind,
          documentId,
          legacy: !episode,
          episode: episode
            ? {
                id: episode.id,
                version: episode.version,
                kind,
                documentId,
                requestedAt: episode.requestedAt,
                timeZone: episode.timeZone,
                originalRecipients: episode.originalRecipients,
                acceptedRecipients: episode.acceptedRecipients,
                capturedAt: episode.capturedAt,
                originalOutboxId: episode.originalOutboxId,
                originalDeliveryStatus: episode.originalOutbox.status,
                paused: episode.paused,
                supersededAt: episode.supersededAt,
              }
            : null,
          eligibleRecipients,
          occurrences: await Promise.all(rows.map((row) => this.present(tx, row, now))),
          // The message states the total and the balance.
          attempts: seesPricing(actor) ? attempts : attempts.map((item) => ({ ...item, subject: null, body: null })),
          capabilities: {
            canPause: !!episode,
            canRetryOriginal:
              !!episode && !emptyOriginal && ['FAILED', 'NEEDS_CONFIGURATION'].includes(episode.originalOutbox.status),
          },
          reasons: episode
            ? [...this.documentReasons(document, now), ...(emptyOriginal ? ['ORIGINAL_RECIPIENTS_EMPTY'] : [])]
            : ['NO_SEND_EPISODE'],
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async list(actor: Actor, query: unknown, now = new Date()) {
    office(actor);
    const input = parse(
      z
        .object({
          kind: kindInput.optional(),
          documentId: id.optional(),
          state: z
            .enum([
              'SCHEDULED',
              'QUEUED',
              'DELIVERED_LOCAL',
              'DELIVERED',
              'FAILED',
              'NEEDS_CONFIGURATION',
              'CANCELED',
              'SKIPPED',
            ])
            .optional(),
          from: date.optional(),
          to: date.optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
          offset: z.coerce.number().int().min(0).max(1000000).default(0),
        })
        .strict()
        .superRefine((value, ctx) => {
          if (value.documentId && !value.kind) ctx.addIssue({ code: 'custom', message: 'documentId requires kind' });
          if (
            !!value.from !== !!value.to ||
            (value.from &&
              value.to &&
              (Date.parse(value.to) < Date.parse(value.from) ||
                Date.parse(value.to) - Date.parse(value.from) > 366 * 86400000))
          )
            ctx.addIssue({ code: 'custom', message: 'Supply both UTC bounds within 366 days' });
        }),
      query,
    );
    return this.db.$transaction(
      async (tx) => {
        const where: Prisma.ReminderOccurrenceWhereInput = {
          companyId: actor.companyId,
          // Follow-ups of quotes or invoices the person may not view are left out.
          AND: [
            ...(viewsArea(actor, 'quotes') ? [] : [{ episode: { kind: { not: 'QUOTE' } } }]),
            ...(viewsArea(actor, 'invoices') ? [] : [{ episode: { kind: { not: 'INVOICE' } } }]),
          ],
          ...(input.state ? { state: input.state } : {}),
          ...(input.from && input.to ? { dueAt: { gte: new Date(input.from), lte: new Date(input.to) } } : {}),
          ...(input.kind
            ? {
                episode: {
                  kind: input.kind,
                  ...(input.documentId
                    ? input.kind === 'QUOTE'
                      ? { quoteId: input.documentId }
                      : { invoiceId: input.documentId }
                    : {}),
                },
              }
            : {}),
        };
        const [rows, total] = await Promise.all([
          tx.reminderOccurrence.findMany({
            where,
            include,
            orderBy: [{ dueAt: 'desc' }, { id: 'asc' }],
            take: input.limit,
            skip: input.offset,
          }),
          tx.reminderOccurrence.count({ where }),
        ]);
        return {
          items: await Promise.all(rows.map((row) => this.present(tx, row, now))),
          total,
          limit: input.limit,
          offset: input.offset,
          hasMore: input.offset + rows.length < total,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async pause(actor: Actor, kind: ReminderKind, documentId: string, body: unknown, now = new Date()) {
    office(actor);
    const input = parse(z.object({ version, paused: z.boolean() }).strict(), body);
    await this.db.serial(async (tx) => {
      const { episode } = await this.current(tx, actor.companyId, kind, documentId);
      if (!episode) throw new ConflictException('No verified send episode');
      if (episode.version !== input.version) throw new ConflictException('Episode changed; refresh first');
      const result = await tx.reminderEpisode.update({
        where: { id: episode.id },
        data: { paused: input.paused, version: { increment: 1 } },
      });
      await reconcileReminderEpisode(tx, result, await ensureReminderSettings(tx, actor.companyId), now);
      await record(
        tx,
        actor,
        input.paused ? 'reminder.episode_paused' : 'reminder.episode_resumed',
        'reminderEpisode',
        episode.id,
        { version: result.version },
      );
    });
    return this.detail(actor, kind, documentId, now);
  }
  async cancel(actor: Actor, occurrenceId: string, body: unknown, now = new Date()) {
    office(actor);
    const input = parse(z.object({ version, reason: z.string().trim().min(1).max(1000) }).strict(), body);
    return this.db.serial(async (tx) => {
      const row = await tx.reminderOccurrence.findFirst({
        where: { id: occurrenceId, companyId: actor.companyId },
        include,
      });
      if (!row) throw new NotFoundException('Reminder not found');
      if (row.version !== input.version || row.userCanceled)
        throw new ConflictException('Reminder changed or already cancelled');
      if (!(await cancelReminderOccurrence(tx, row, 'USER_CANCELED', now, true)))
        throw new ConflictException('Authorized in-flight or captured message cannot be recalled');
      await record(tx, actor, 'reminder.canceled', 'reminderOccurrence', row.id, { reason: input.reason });
      return this.present(tx, await tx.reminderOccurrence.findUniqueOrThrow({ where: { id: row.id }, include }), now);
    });
  }
  private async queue(tx: Tx, row: ReminderOccurrence, now: Date) {
    const event = await tx.outboxEvent.create({
      data: {
        companyId: row.companyId,
        type: 'reminder.send_requested',
        payload: { occurrenceId: row.id },
        availableAt: now,
      },
    });
    return tx.reminderOccurrence.update({
      where: { id: row.id },
      data: { state: 'QUEUED', reason: null, outboxId: event.id, version: { increment: 1 } },
      include,
    });
  }
  async sendNow(actor: Actor, occurrenceId: string, body: unknown, now = new Date()) {
    office(actor);
    const input = parse(z.object({ version, idempotencyKey: key }).strict(), body);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ actorId: actor.id, occurrenceId, input }))
      .digest('hex');
    return this.db.serial(async (tx) => {
      const old = await tx.reminderMutation.findUnique({
        where: { companyId_key: { companyId: actor.companyId, key: input.idempotencyKey } },
      });
      if (old) {
        if (old.fingerprint !== fingerprint)
          throw new ConflictException('Retry key already used for different reminder');
        return old.result;
      }
      const row = await tx.reminderOccurrence.findFirst({
        where: { id: occurrenceId, companyId: actor.companyId },
        include,
      });
      if (!row) throw new NotFoundException('Reminder not found');
      const eligibility = await this.evaluation(tx, row, now);
      if (row.version !== input.version || row.state !== 'SCHEDULED' || eligibility.reasons.length)
        throw new ConflictException(
          `Reminder cannot send now: ${eligibility.reasons.join(', ') || 'stale version or non-scheduled slot'}`,
        );
      const updated = await this.queue(tx, row, now),
        result = { occurrence: await this.present(tx, updated, now), outboxId: updated.outboxId! };
      await tx.reminderMutation.create({
        data: { companyId: actor.companyId, key: input.idempotencyKey, fingerprint, result: reminderJson(result) },
      });
      await record(tx, actor, 'reminder.send_now_requested', 'reminderOccurrence', row.id, {
        outboxId: updated.outboxId,
      });
      return result;
    });
  }
  async reconcileOnce(now = new Date(), companyId?: string) {
    return this.db.serial(async (tx) => {
      const settings = await tx.reminderSettings.findFirst({
        where: { reconcilePending: true, ...(companyId ? { companyId } : {}) },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      });
      if (!settings) return false;
      const episodes = await tx.reminderEpisode.findMany({
        where: {
          companyId: settings.companyId,
          supersededAt: null,
          ...(settings.reconcileCursor ? { id: { gt: settings.reconcileCursor } } : {}),
        },
        orderBy: { id: 'asc' },
        take: 50,
      });
      for (const episode of episodes) {
        // A new send already planned under this revision must retain its initial
        // zero-day occurrence even if the settings cursor reaches it afterward.
        const stale = await tx.reminderOccurrence.findFirst({
          where: { episodeId: episode.id, configVersion: { not: settings.version } },
          select: { id: true },
        });
        if (stale) await reconcileReminderEpisode(tx, episode, settings, now);
      }
      await tx.reminderSettings.update({
        where: { id: settings.id },
        data: {
          reconcileCursor: episodes.at(-1)?.id ?? settings.reconcileCursor,
          reconcilePending: episodes.length === 50,
          reconcileVersion: settings.version,
        },
      });
      return true;
    });
  }
  async dispatchOnce(now = new Date(), companyId?: string) {
    let picked: string | undefined;
    const dispatched = this.db.serial(async (tx) => {
      const candidate = await tx.reminderOccurrence.findFirst({
        where: {
          ...(companyId ? { companyId } : {}),
          state: 'SCHEDULED',
          dueAt: { lte: now },
          checkAfter: { lte: now },
        },
        include,
        orderBy: [{ checkAfter: 'asc' }, { dueAt: 'asc' }, { id: 'asc' }],
      });
      if (!candidate) return false;
      picked = candidate.id;
      const due = await tx.reminderOccurrence.findMany({
        where: {
          episodeId: candidate.episodeId,
          state: { in: ['SCHEDULED', 'QUEUED', 'DELIVERED_LOCAL', 'DELIVERED', 'FAILED', 'NEEDS_CONFIGURATION'] },
          dueAt: { lte: now },
        },
        include,
      });
      const { selectedId, skippedIds } = newestDueOccurrence(due, now);
      for (const skipped of due.filter((row) => row.state === 'SCHEDULED' && skippedIds.includes(row.id)))
        await tx.reminderOccurrence.update({
          where: { id: skipped.id },
          data: { state: 'SKIPPED', reason: 'OLDER_MISSED_SLOT', version: { increment: 1 } },
        });
      const row = due.find((item) => item.id === selectedId)!;
      if (row.state !== 'SCHEDULED') return true;
      const eligibility = await this.evaluation(tx, row, now);
      if (eligibility.reasons.length) {
        const retryLater = eligibility.reasons.every(
          (reason) =>
            ['ORIGINAL_NOT_DELIVERED', 'CONFIG_RECONCILING', 'INVOICE_NOT_DUE'].includes(reason) ||
            (reason === 'NO_ELIGIBLE_RECIPIENTS' && eligibility.reasons.includes('ORIGINAL_NOT_DELIVERED')),
        );
        if (retryLater)
          await tx.reminderOccurrence.update({
            where: { id: row.id },
            data: { checkAfter: new Date(now.getTime() + 60000), reason: eligibility.reasons[0] },
          });
        else await cancelReminderOccurrence(tx, row, eligibility.reasons[0], now);
        return true;
      }
      await this.queue(tx, row, now);
      return true;
    });
    return dispatched.catch(async (error) => {
      if (!picked) throw error;
      // Looked at again in a minute, so that one reminder never holds up those behind it.
      this.logger.warn(`Reminder ${picked} was not queued: ${error instanceof Error ? error.name : 'unknown error'}`);
      await this.db.reminderOccurrence.updateMany({
        where: { id: picked, state: 'SCHEDULED' },
        data: { checkAfter: new Date(now.getTime() + 60000) },
      });
      return true;
    });
  }
  /** Runs inside the same transaction as manual transport retry. */
  async validateRetry(tx: Tx, event: OutboxEvent, now = new Date()) {
    const row = await tx.reminderOccurrence.findFirst({
      where: { outboxId: event.id, companyId: event.companyId },
      include,
    });
    if (!row || !['FAILED', 'NEEDS_CONFIGURATION'].includes(row.state))
      throw new ConflictException('Reminder slot no longer permits retry');
    const eligibility = await this.evaluation(tx, row, now);
    if (eligibility.reasons.length)
      throw new ConflictException(`Reminder no longer eligible: ${eligibility.reasons.join(', ')}`);
    await tx.reminderOccurrence.update({
      where: { id: row.id },
      data: { state: 'QUEUED', reason: null, version: { increment: 1 } },
    });
  }
  async originalRecipients(event: OutboxEvent) {
    const payload = event.payload as Prisma.JsonObject;
    if (typeof payload.episodeId !== 'string') return null; // Legacy original messages retain their existing behavior.
    return this.db.$transaction(
      async (tx) => {
        const episode = await tx.reminderEpisode.findFirst({
          where: { id: payload.episodeId as string, companyId: event.companyId, originalOutboxId: event.id },
        });
        if (!episode) throw new ReminderConfigurationError('ORIGINAL_EPISODE_NOT_FOUND');
        // An email the sender sent only to other addresses pins nobody, and still goes to those addresses.
        const others = otherAddresses(event.payload).length > 0;
        if (Array.isArray(episode.originalRecipients) && !episode.originalRecipients.length) {
          if (others) return [];
          throw new ReminderConfigurationError('ORIGINAL_RECIPIENTS_EMPTY');
        }
        const document = await reminderDocument(
          tx,
          event.companyId,
          episode.kind as ReminderKind,
          episode.quoteId ?? episode.invoiceId!,
        );
        if (!document) throw new ReminderConfigurationError('ORIGINAL_DOCUMENT_NOT_FOUND');
        // Follow-up opt-outs do not revoke an explicitly requested original document.
        const client = {
          ...document.client,
          quoteFollowupsEnabled: true,
          invoiceRemindersEnabled: true,
          contacts: document.client.contacts.map((contact) => ({
            ...contact,
            quoteFollowupsEnabled: true,
            invoiceRemindersEnabled: true,
          })),
        };
        const recipients = eligibleReminderRecipients(
          recipientSnapshotInput.parse(episode.originalRecipients),
          client,
          episode.kind as ReminderKind,
          document.propertyScope,
        );
        if (!recipients.length) {
          if (others) return [];
          throw new ReminderConfigurationError('ORIGINAL_RECIPIENTS_NO_LONGER_ELIGIBLE');
        }
        return recipients.map((recipient) => recipient.email);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async authorize(
    event: OutboxEvent,
    leaseToken: string,
    now = new Date(),
  ): Promise<Omit<LocalMailMessage, 'eventId'> | null> {
    return this.db.serial(async (tx) => {
      const current = await tx.outboxEvent.findFirst({
        where: { id: event.id, companyId: event.companyId, status: 'PROCESSING', leaseToken, leaseUntil: { gt: now } },
      });
      if (!current) return null;
      const row = await tx.reminderOccurrence.findFirst({
        where: { outboxId: event.id, companyId: event.companyId },
        include,
      });
      if (!row) {
        await tx.outboxEvent.update({
          where: { id: event.id },
          data: {
            status: 'CANCELED',
            lastError: 'OCCURRENCE_SUPERSEDED',
            leaseToken: null,
            leaseUntil: null,
            processedAt: now,
          },
        });
        return null;
      }
      // Fence concurrent company/settings/document/recipient edits at the final
      // authorization boundary. SMTP starts only after this transaction commits.
      await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${event.companyId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "ReminderSettings" WHERE "companyId" = ${event.companyId} FOR UPDATE`;
      if (row.episode.kind === 'QUOTE')
        await tx.$queryRaw`SELECT q.id FROM "Quote" q JOIN "Client" c ON c.id = q."clientId" WHERE q.id = ${row.episode.quoteId} AND q."companyId" = ${event.companyId} FOR UPDATE OF q, c`;
      else
        await tx.$queryRaw`SELECT i.id FROM "Invoice" i JOIN "Client" c ON c.id = i."clientId" WHERE i.id = ${row.episode.invoiceId} AND i."companyId" = ${event.companyId} FOR UPDATE OF i, c`;
      await tx.$queryRaw`SELECT id FROM "ReminderEpisode" WHERE id = ${row.episodeId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "ReminderOccurrence" WHERE id = ${row.id} FOR UPDATE`;
      const original = recipientSnapshotInput.parse(row.episode.acceptedRecipients ?? []);
      const contactIds = original
        .filter((recipient) => recipient.source === 'CONTACT' && recipient.contactId)
        .map((recipient) => recipient.contactId!);
      if (contactIds.length)
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM "ClientContact" WHERE "companyId" = ${event.companyId} AND id IN (${Prisma.join(contactIds)}) ORDER BY id FOR UPDATE`,
        );
      const eligibility = await this.evaluation(tx, row, now);
      if (row.state !== 'QUEUED' || eligibility.reasons.length) {
        await cancelReminderOccurrence(tx, row, eligibility.reasons[0] ?? 'OCCURRENCE_NOT_QUEUED', now);
        return null;
      }
      const document = eligibility.document!;
      const message = renderReminder(
        { subject: eligibility.rule.subject, body: eligibility.rule.body },
        this.values(document, now),
        document.kind,
      );
      await tx.reminderAttempt.updateMany({
        where: { occurrenceId: row.id, result: 'AUTHORIZED' },
        data: { result: 'FAILED', finishedAt: now, error: 'PREVIOUS_LEASE_EXPIRED' },
      });
      await tx.reminderAttempt.create({
        data: {
          companyId: event.companyId,
          occurrenceId: row.id,
          outboxId: event.id,
          leaseToken,
          authorizedAt: now,
          recipients: reminderJson(eligibility.recipients),
          subject: message.subject,
          body: message.body,
          documentStatus: document.status,
          balanceCents: document.totalCents - document.paidCents,
        },
      });
      return {
        to: eligibility.recipients.map((recipient) => recipient.email),
        subject: message.subject,
        text: message.body,
      };
    });
  }
  async finished(
    tx: Tx,
    event: OutboxEvent,
    leaseToken: string,
    status: DeliveredStatus | 'FAILED' | 'PENDING' | 'NEEDS_CONFIGURATION',
    error: string | null,
    now: Date,
    deliveredTo: string[] = [],
  ) {
    const current = await tx.outboxEvent.findFirst({ where: { id: event.id, status: 'PROCESSING', leaseToken } });
    if (!current) return;
    if (isDelivered(status) && ['quote.send_requested', 'invoice.send_requested'].includes(event.type)) {
      const episode = await tx.reminderEpisode.findFirst({
        where: { originalOutboxId: event.id, companyId: event.companyId },
      });
      if (episode) {
        const addresses = new Set(deliveredTo.map((email) => email.toLowerCase()));
        const accepted = recipientSnapshotInput
          .parse(episode.originalRecipients)
          .filter((recipient) => addresses.has(recipient.email.toLowerCase()));
        if (!accepted.length && !otherAddresses(event.payload).length)
          throw new Error('Original delivery has no verified accepted recipient');
        // An email that reached only added addresses captures nobody, so no reminder follows it.
        if (accepted.length) {
          await tx.reminderEpisode.update({
            where: { id: episode.id },
            data: { acceptedRecipients: reminderJson(accepted), capturedAt: now },
          });
          await tx.reminderOccurrence.updateMany({
            where: { episodeId: episode.id, state: 'SCHEDULED', reason: 'ORIGINAL_NOT_DELIVERED' },
            data: { checkAfter: now, reason: null },
          });
        }
      }
    }
    await tx.reminderAttempt.updateMany({
      where: { outboxId: event.id, leaseToken, result: 'AUTHORIZED' },
      data: { result: isDelivered(status) ? status : 'FAILED', finishedAt: now, error },
    });
    await tx.reminderOccurrence.updateMany({
      where: { outboxId: event.id, companyId: event.companyId },
      data: {
        state: status === 'PENDING' ? 'QUEUED' : status,
        reason: error,
        ...(isDelivered(status) ? { deliveredAt: now } : {}),
        version: { increment: 1 },
      },
    });
  }
}
