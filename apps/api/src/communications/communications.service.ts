import { noticeRecipients, replyToAddress } from './email-reply-to';
import { deliveryPrintFile, MAX_PRINT_EMAIL_BYTES } from '../finance/delivery-print';
import { copyAddresses } from './email-copy';
import { sendAddresses } from './recipient-choice';
import { keepSentCopy } from './sent-copies';
import { closedDocument, closedDocumentMessages } from './closed-documents';
import { followUpAudience } from '../work/job-follow-ups';
import { followUpLink, surveyLines } from '../work/job-follow-up-policy';
import { treatmentRecordLines, treatmentRecordSelect } from '../chemicals/chemical-policy';
import { UnprocessableEntityException } from '@nestjs/common';
import { signedJobPdf } from '../documents/job-signatures';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { OutboxEvent, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Actor, office } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import {
  LocalMailAdapter,
  LocalMailMessage,
  MailProviderConfigurationError,
  MailRecipientNotAllowedError,
  MailRecipientSuppressedError,
} from './local-mail.adapter';
import { isProviderMode } from './mail-config';
import { suppressedAmong } from './email-feedback';
import { addressOf } from './email-feedback-policy';
import type { DeliveredStatus } from './delivery-status';
import { BillingClient, billingRecipientsForProperties, PropertyScope } from '../crm/contact-policy';
import { invoicePropertyScope, invoiceScopeSelect } from '../finance/billing-ledger';
import { ChecklistsService } from '../checklists/checklists.service';
import { checklistRenderContextSchema } from '../checklists/checklist-render-context';
import { RemindersService, ReminderConfigurationError } from '../reminders/reminders.service';
import { DocumentsService } from '../documents/documents.service';
import { EmailAttachmentsService } from '../documents/email-attachments';
import { emailValues, renderEmailFor, renderTemplateWith } from './email-templates';
import { emailMessageInput, emailTemplateInput, renderEmailTemplate } from './email-template-policy';
import { AppointmentRemindersService } from '../reminders/appointment-reminders.service';
import { ProfitAlertsService } from '../operations/profit-alerts.module';
import { AutomationsService } from '../automations/automations.module';
import { dueMessageAudience } from '../automations/due-message';
import { answerText, type Answer } from '../intake/request-form-policy';
import { bookingLabel } from '../intake/booking-policy';
import { teamNoticePayload } from '../scheduling/team-notice';
import { queueDueTeamReminders, TEAM_REMINDER_GRACE_MS, teamReminderPayload } from '../scheduling/team-reminder';
import { UnsupportedDocumentTextError } from '../documents/pdf-renderer';
import { AddressDoesNotFitError } from '../documents/print-outputs';
import { clientStatement, statementFilename } from '../finance/statements';
import { renderStatementPdf } from '../documents/statement-pdf';
import { quoteWords } from '../operations/document-settings';
import { localDate } from '../time/time-policy';
import { rotatePortalLink } from '../portal/portal-links';
import { newResetToken, resetEmailText, resetLink } from '../auth/password-reset-policy';
import { deleteExpiredSessions } from '../auth/expired-sessions';
import { generalEmailPayload, loginEmailPayload } from '../crm/client-emails';

// A staff password reset email; the token is made when the email is composed.
const passwordResetPayload = z.object({ resetId: z.string().min(1).max(100) }).strict();
// The notice that an administrator removed someone's two-step sign-in.
const mfaRemovedPayload = z
  .object({ userId: z.string().min(1).max(100), removedById: z.string().min(1).max(100) })
  .strict();

export const MAX_DELIVERY_ATTEMPTS = 5;
export const DELIVERY_LEASE_MS = 60_000;
const SESSION_SWEEP_MS = 60_000;
export const retryDelayMs = (attempt: number) => Math.min(15 * 60_000, 5_000 * 2 ** Math.max(0, attempt - 1));
export const safeDeliveryError = (error: unknown) => {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  return /^[A-Z0-9_]{1,40}$/.test(code) ? code : 'LOCAL_DELIVERY_FAILED';
};
class ConfigurationError extends Error {}
/** When a team email's appointment is: the booking label, or the day for anytime work. */
const teamWhen = (startAt: Date, anytime: boolean, timeZone: string) =>
  anytime
    ? `${new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(startAt)}, any time that day (${timeZone})`
    : bookingLabel(startAt, timeZone);
// The PDF (off by default) and files chosen from the item's notes.
const noteFileIds = z.array(z.string().min(1).max(100)).max(10).optional();
// A message the sender changed for this email; without one the company's template is filled at send time.
const quotePayload = z.object({
  quoteId: z.string().min(1).max(100),
  attachPdf: z.boolean().optional(),
  attachmentIds: noteFileIds,
  message: emailMessageInput.optional(),
});
// messageTemplate, a batch delivery's edited invoice template, filled for this invoice when the email is composed.
const invoicePayload = z.object({
  invoiceId: z.string().min(1).max(100),
  attachPdf: z.boolean().optional(),
  attachmentIds: noteFileIds,
  message: emailMessageInput.optional(),
  messageTemplate: emailTemplateInput('INVOICE').optional(),
});
/** The line telling the client what is attached. */
/** "Cash", "Bank transfer": how a payment method reads in a receipt's {{payment_method}}. */
const methodLabel = (method: string) => method.charAt(0) + method.slice(1).toLowerCase().replace(/_/g, ' ');
const attachedNote = (count: number, pdf: boolean | undefined, kind: 'quote' | 'invoice' | 'job') =>
  !count
    ? ''
    : pdf && count === 1
      ? `\nThe ${kind} PDF is attached.`
      : pdf
        ? `\nThe ${kind} PDF and ${count - 1} other file${count === 2 ? ' is' : 's are'} attached.`
        : `\n${count} file${count === 1 ? ' is' : 's are'} attached.`;
const receiptPayload = z.object({ paymentId: z.string().min(1).max(100), invoiceId: z.string().min(1).max(100) });
// The deposit the receipt is for.
const depositReceiptPayload = z.object({ depositId: z.string().min(1).max(100) });
const clientReceiptPayload = z.object({ clientPaymentId: z.string().min(1).max(100) });
const statementPayload = z.object({
  clientId: z.string().min(1).max(100),
  range: z.enum(['LIFETIME', 'SINCE_ZERO', 'FROM']),
  from: z.string().max(10).optional(),
});
const signaturePayload = z.object({ signatureId: z.string().min(1).max(100) });
const quoteReplyPayload = z.object({
  quoteId: z.string().min(1).max(100),
  kind: z.enum(['APPROVED', 'CHANGES_REQUESTED']),
});
const formRequestPayload = z.object({ requestId: z.string().min(1).max(100) });
/** Money in emails, as other notices show it: "INR 120.00". */
const amountText = (cents: number, currency: string) => `${currency} ${(cents / 100).toFixed(2)}`;
const bookingPayload = z.object({
  requestId: z.string().min(1).max(100),
  message: z.string().min(1).max(2000).optional(),
});
// The job and the message changed for this email, if any; the follow-up row keeps the rest.
const followUpPayload = z.object({
  jobId: z.string().min(1).max(100),
  message: emailMessageInput.optional(),
  attachmentIds: noteFileIds,
});
// The treatment, the address and the message changed for this email, if any.
const treatmentPayload = z.object({
  treatmentId: z.string().min(1).max(100),
  recipient: z.string().email().max(254),
  message: emailMessageInput.optional(),
});
// The note, the files on it when the export was asked for, and who asked.
const noteExportPayload = z.object({
  noteId: z.string().min(1).max(100),
  attachmentIds: z.array(z.string().min(1).max(100)).min(1).max(10),
  userId: z.string().min(1).max(100),
});
// A checklist report made when asked, emailed as a CSV to the person who asked.
const checklistReportPayload = z.object({
  userId: z.string().min(1).max(100),
  templateId: z.string().min(1).max(100),
  templateName: z.string().min(1).max(200),
  from: z.string(),
  to: z.string(),
  fromDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  throughDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rows: z.number().int().min(0),
  fileName: z.string().regex(/^[a-z0-9-]{1,80}\.csv$/),
  csv: z.string().max(10 * 1024 * 1024),
});
const automationPayload = z.object({
  runId: z.string().min(1).max(100),
  entity: z.enum(['QUOTE', 'INVOICE']),
  entityId: z.string().min(1).max(100),
  subject: z
    .string()
    .min(1)
    .max(200)
    .refine((value) => !/[\r\n]/.test(value)),
  message: z.string().min(1).max(5000),
});
// senderId, the person who asked, for the Reply-To.
const checklistPayload = z
  .object({
    instanceId: z.string().min(1).max(100),
    submissionId: z.string().min(1).max(100),
    senderId: z.string().min(1).max(100).optional(),
    recipient: z.string().email().max(254),
    subject: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => !/[\r\n]/.test(value)),
    message: z.string().max(5000),
    renderContext: checklistRenderContextSchema.optional(),
  })
  .strict();
const billingClientSelect = (companyId: string) =>
  ({
    name: true,
    email: true,
    companyId: true,
    contacts: {
      where: { companyId },
      select: {
        id: true,
        name: true,
        email: true,
        active: true,
        isBillingContact: true,
        properties: { select: { propertyId: true } },
      },
      orderBy: { createdAt: 'asc' as const },
    },
  }) as const;

@Injectable()
export class CommunicationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CommunicationsService.name);
  private timer?: NodeJS.Timeout;
  private activeRun?: Promise<void>;
  private stopped = false;
  private lastSessionSweep = 0;
  constructor(
    private readonly db: PrismaService,
    private readonly mail: LocalMailAdapter,
    @Optional() private readonly checklists?: ChecklistsService,
    @Optional() private readonly reminders?: RemindersService,
    @Optional() private readonly documents?: DocumentsService,
    @Optional() private readonly appointments?: AppointmentRemindersService,
    @Optional() private readonly profitAlerts?: ProfitAlertsService,
    @Optional() private readonly automations?: AutomationsService,
    @Optional() private readonly emailFiles?: EmailAttachmentsService,
  ) {}

  /** A delivery's edited invoice template, with this invoice's values (null when the invoice is gone). */
  private async filledTemplate(companyId: string, invoiceId: string, template: { subject: string; body: string }) {
    const values = await emailValues(this.db, companyId, 'INVOICE', invoiceId);
    return values ? renderEmailTemplate(template, values) : null;
  }

  /** The company logo for the email's HTML part. A logo that cannot be read leaves the email as text; it never stops it. */
  private async emailBranding(companyId: string) {
    try {
      return (await this.documents?.emailBrand(companyId)) ?? null;
    } catch (error) {
      this.logger.warn(`Email sent without the logo: ${safeDeliveryError(error)}`);
      return null;
    }
  }

  onModuleInit() {
    if (!this.mail.config.enabled && !this.reminders && !this.appointments) return;
    this.timer = setInterval(() => {
      if (this.activeRun || this.stopped) return;
      this.activeRun = this.drainBatch()
        .catch(() => {
          this.logger.warn('Local outbox worker cycle failed; durable records remain available for retry');
        })
        .finally(() => {
          this.activeRun = undefined;
        });
    }, 2_000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.activeRun;
  }

  /** Each step runs on its own: one that fails is logged and tried again next cycle, and the queued emails still go out. */
  private async drainBatch() {
    const step = async (name: string, run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (error) {
        this.logger.warn(`Worker step failed: ${name} (${error instanceof Error ? error.name : 'unknown error'})`);
      }
    };
    const enabled = this.mail.config.enabled,
      { reminders, appointments, profitAlerts, automations } = this;
    if (reminders) {
      await step('reminder settings', () => reminders.reconcileOnce());
      if (enabled)
        await step('quote and invoice reminders', async () => {
          for (let count = 0; count < 10; count++) if (!(await reminders.dispatchOnce())) break;
        });
    }
    // Queue assessment and visit reminders that are due now.
    if (appointments && enabled) await step('appointment reminders', () => appointments.dispatchOnce());
    // Team reminders that are due now.
    if (enabled) await step('team reminders', () => queueDueTeamReminders(this.db));
    // The automatic profit alert check and the daily digest (each company is checked every few minutes).
    if (profitAlerts) await step('profit alerts', () => profitAlerts.sweepOnce());
    // Custom automation rules whose trigger time has come.
    if (automations) await step('automations', () => automations.sweepOnce());
    await step('queued emails', async () => {
      for (let count = 0; count < 10; count++) if (!(await this.runOnce())) break;
    });
    if (Date.now() - this.lastSessionSweep >= SESSION_SWEEP_MS) {
      this.lastSessionSweep = Date.now();
      await step('expired sessions', () => deleteExpiredSessions(this.db));
    }
  }

  async list(actor: Actor) {
    office(actor);
    const items = await this.db.outboxEvent.findMany({
      where: { companyId: actor.companyId },
      select: {
        id: true,
        type: true,
        status: true,
        attempts: true,
        availableAt: true,
        processedAt: true,
        lastError: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    // Which way email leaves; a provider's wording (the SMTP relay or the SES API) replaces the local sandbox's.
    const relay = this.mail.config.enabled && isProviderMode(this.mail.config.mode);
    const mode = !this.mail.config.enabled ? 'DISABLED' : this.mail.config.mode;
    const via =
      this.mail.config.mode === 'SES_API'
        ? `the Amazon SES API (${this.mail.config.region}, the server's AWS role); acceptance by SES`
        : 'the SMTP relay; acceptance by the relay';
    const detail =
      this.mail.config.reason ??
      (relay
        ? `Emails are sent through ${via} is recorded as delivered.${this.mail.config.allowedDomains ? ` Only ${this.mail.config.allowedDomains.join(', ')} recipients are written to.` : ''}`
        : 'SMTP acceptance is local capture only; customers are not contacted.');
    return {
      adapter: {
        mode,
        configured: this.mail.config.enabled,
        detail,
        ...(relay && this.mail.config.sendFrom ? { heldBefore: this.mail.config.sendFrom.toISOString() } : {}),
      },
      retryPolicy: {
        maxAttempts: MAX_DELIVERY_ATTEMPTS,
        leaseSeconds: DELIVERY_LEASE_MS / 1000,
        deliveryGuarantee: relay ? 'AT_LEAST_ONCE' : 'AT_LEAST_ONCE_LOCAL',
        note: relay
          ? 'A crash after the provider accepts an email can send it again. Stable Message-ID identifies retries.'
          : 'A crash after SMTP acceptance can cause a duplicate local message. Stable Message-ID identifies retries.',
      },
      items,
    };
  }

  async retry(actor: Actor, eventId: string) {
    office(actor);
    const retried = await this.db.serial(async (tx) => {
      const event = await tx.outboxEvent.findFirst({ where: { id: eventId, companyId: actor.companyId } });
      if (!event) throw new NotFoundException('Communication not found');
      if (!['FAILED', 'NEEDS_CONFIGURATION'].includes(event.status))
        throw new ConflictException('Only failed or unconfigured communications can be retried');
      const closed = await closedDocument(tx, event);
      if (closed) {
        await tx.outboxEvent.update({
          where: { id: eventId },
          data: { status: 'CANCELED', lastError: closed, processedAt: new Date() },
        });
        await record(tx, actor, 'communication.canceled', 'outbox', eventId, { reason: closed });
        return { closed };
      }
      if (event.type === 'reminder.send_requested') {
        if (!this.reminders) throw new ConflictException('Reminder service unavailable');
        await this.reminders.validateRetry(tx, event);
      }
      if (event.type === 'appointment.reminder') {
        if (!this.appointments) throw new ConflictException('Appointment reminder service unavailable');
        await this.appointments.validateRetry(tx, event);
      }
      const result = await tx.outboxEvent.update({
        where: { id: eventId },
        data: {
          status: 'PENDING',
          attempts: 0,
          availableAt: new Date(),
          leaseUntil: null,
          leaseToken: null,
          lastError: null,
        },
        select: { id: true, status: true, attempts: true, availableAt: true },
      });
      await record(tx, actor, 'communication.retry_requested', 'outbox', eventId);
      return { result };
    });
    // The email stays cancelled; the person who asked is told why.
    if (retried.closed) throw new ConflictException(closedDocumentMessages[retried.closed]);
    return retried.result;
  }

  /** One event per cycle, with a database lease shared by every API/worker process. */
  async runOnce(now = new Date(), eventId?: string) {
    if (!this.mail.config.enabled || this.stopped) return false;
    const leaseToken = randomUUID();
    const leaseUntil = new Date(now.getTime() + DELIVERY_LEASE_MS);
    // With the SMTP relay, emails queued before MAIL_SEND_FROM stay held for review.
    const heldBefore = isProviderMode(this.mail.config.mode) ? (this.mail.config.sendFrom ?? null) : null;
    const events = await this.db.$transaction(async (tx) => {
      const expired = await tx.outboxEvent.updateMany({
        where: { status: 'PROCESSING', leaseUntil: { lte: now }, attempts: { gte: MAX_DELIVERY_ATTEMPTS } },
        data: { status: 'FAILED', leaseToken: null, leaseUntil: null, lastError: 'LEASE_EXPIRED_AFTER_MAX_ATTEMPTS' },
      });
      if (this.reminders) {
        await tx.reminderOccurrence.updateMany({
          where: { state: 'QUEUED', outbox: { status: 'FAILED', lastError: 'LEASE_EXPIRED_AFTER_MAX_ATTEMPTS' } },
          data: { state: 'FAILED', reason: 'LEASE_EXPIRED_AFTER_MAX_ATTEMPTS', version: { increment: 1 } },
        });
        await tx.reminderAttempt.updateMany({
          where: { result: 'AUTHORIZED', outbox: { status: 'FAILED', lastError: 'LEASE_EXPIRED_AFTER_MAX_ATTEMPTS' } },
          data: { result: 'FAILED', error: 'LEASE_EXPIRED_AFTER_MAX_ATTEMPTS', finishedAt: now },
        });
      }
      if (expired.count && this.appointments) await this.appointments.expired(tx, 'LEASE_EXPIRED_AFTER_MAX_ATTEMPTS');
      return tx.$queryRaw<OutboxEvent[]>`
        WITH candidate AS (
          SELECT id FROM "OutboxEvent"
          WHERE ((status = 'PENDING' AND "availableAt" <= ${now})
            OR (status = 'PROCESSING' AND "leaseUntil" <= ${now}))
            AND attempts < ${MAX_DELIVERY_ATTEMPTS}
            ${heldBefore ? Prisma.sql`AND "createdAt" >= ${heldBefore}` : Prisma.empty}
            ${eventId ? Prisma.sql`AND id = ${eventId}` : Prisma.empty}
          ORDER BY "availableAt", "createdAt"
          FOR UPDATE SKIP LOCKED LIMIT 1
        )
        UPDATE "OutboxEvent" AS event
        SET status = 'PROCESSING', attempts = attempts + 1,
          "leaseToken" = ${leaseToken}, "leaseUntil" = ${leaseUntil}, "lastError" = NULL
        FROM candidate WHERE event.id = candidate.id
        RETURNING event.*
      `;
    });
    const event = events[0];
    if (!event) return false;
    try {
      // A quote or invoice closed since its email was queued is not sent any more.
      const closed = await closedDocument(this.db, event);
      if (closed) {
        await this.db.outboxEvent.updateMany({
          where: { id: event.id, status: 'PROCESSING', leaseToken },
          data: { status: 'CANCELED', leaseToken: null, leaseUntil: null, lastError: closed, processedAt: now },
        });
        return true;
      }
      const message =
        event.type === 'reminder.send_requested' && this.reminders
          ? await this.reminders.authorize(event, leaseToken, now)
          : event.type === 'appointment.reminder' && this.appointments
            ? await this.appointments.authorize(event, leaseToken, now)
            : event.type === 'job.profit_digest' && this.profitAlerts
              ? await this.profitAlerts.authorize(event, leaseToken, now)
              : event.type === 'team.reminder'
                ? await this.teamReminder(event, leaseToken, now)
                : event.type === 'staff.password_reset'
                  ? await this.passwordResetMessage(event, leaseToken, now)
                  : event.type === 'staff.mfa_removed'
                    ? await this.mfaRemovedMessage(event)
                    : event.type === 'automation.notify'
                      ? await this.automationMessage(event, leaseToken, now)
                      : await this.message(event);
      if (!message) return true;
      // Where the client's replies go, worked out when the email is sent; the
      // sender's blind copy when they asked for one.
      // Account-security email goes to the person alone, without the company's Reply-To or copies.
      const system = 'system' in message && message.system === true;
      const copies = system ? [] : await copyAddresses(this.db, event, message.to);
      // Addresses that bounced permanently or complained are left out; with nobody left the
      // email needs attention (an administrator can lift a suppression, then retry it).
      const suppressed = await suppressedAmong(this.db, event.companyId, [...message.to, ...copies]);
      const kept = (address: string) => !suppressed.has(addressOf(address) ?? '');
      const sending = suppressed.size ? { ...message, to: message.to.filter(kept) } : message,
        bcc = copies.filter(kept);
      if (!sending.to.length) throw new MailRecipientSuppressedError();
      const branding = await this.emailBranding(event.companyId);
      const delivery = await this.mail.deliver({
        eventId: event.id,
        ...sending,
        replyTo: system ? null : await replyToAddress(this.db, event),
        ...(bcc.length ? { bcc } : {}),
        ...(branding ? { branding } : {}),
      });
      // Addresses the mail server refused while it took the email for the others: only the others count as reached.
      const refused = delivery?.refused ?? [],
        reached = (addresses: string[]) => addresses.filter((address) => !refused.includes(address));
      const completedAt = new Date(Math.max(now.getTime(), Date.now()));
      // Accepted by the SMTP relay or the SES API is DELIVERED; captured by the local sandbox stays DELIVERED_LOCAL.
      const delivered =
        delivery?.destination === 'SMTP_RELAY' || delivery?.destination === 'SES_API' ? 'DELIVERED' : 'DELIVERED_LOCAL';
      try {
        await this.transportResult(
          event,
          leaseToken,
          delivered,
          null,
          completedAt,
          {
            status: delivered,
            processedAt: completedAt,
            leaseUntil: null,
            leaseToken: null,
            lastError: null,
            ...(refused.length
              ? { payload: { ...(event.payload as Prisma.JsonObject), refusedRecipients: refused } }
              : {}),
          },
          reached(sending.to),
        );
      } catch (error) {
        // The email is out: an error recording it must never send it again (the catch below would reschedule it). Hold it
        // for a person instead; if even that write fails, the expired lease makes it a retry (at least once).
        this.logger.error(
          `Outbox event ${event.id} was sent but its result could not be recorded: ${safeDeliveryError(error)}`,
        );
        await this.db.outboxEvent
          .updateMany({
            where: { id: event.id, status: 'PROCESSING', leaseToken },
            data: {
              status: 'NEEDS_CONFIGURATION',
              lastError: 'DELIVERED_NOT_RECORDED',
              processedAt: completedAt,
              leaseUntil: null,
              leaseToken: null,
            },
          })
          .catch((holdError) =>
            this.logger.error(`Outbox event ${event.id} could not be held either: ${safeDeliveryError(holdError)}`),
          );
        return true;
      }
      // A copy of the client email as sent. The email is already out, so a copy that
      // cannot be kept is only logged; it never sends the email again.
      try {
        await keepSentCopy(this.db, event, { ...sending, to: reached(sending.to) }, reached(bcc));
      } catch (error) {
        this.logger.warn(`No copy kept of outbox event ${event.id}: ${safeDeliveryError(error)}`);
      }
      this.logger.log(
        delivered === 'DELIVERED'
          ? `${delivery?.destination === 'SES_API' ? 'Amazon SES' : 'SMTP relay'} accepted outbox event ${event.id}`
          : `Local sandbox captured outbox event ${event.id} (${delivery?.destination})`,
      );
    } catch (error) {
      const unconfigured =
        error instanceof ConfigurationError ||
        error instanceof ReminderConfigurationError ||
        error instanceof MailRecipientNotAllowedError ||
        error instanceof MailRecipientSuppressedError ||
        error instanceof MailProviderConfigurationError;
      const status = unconfigured
        ? 'NEEDS_CONFIGURATION'
        : event.attempts >= MAX_DELIVERY_ATTEMPTS
          ? 'FAILED'
          : 'PENDING';
      const lastError = unconfigured ? error.message : safeDeliveryError(error);
      const failedAt = new Date(Math.max(now.getTime(), Date.now()));
      await this.transportResult(event, leaseToken, status, lastError, failedAt, {
        status,
        availableAt: new Date(failedAt.getTime() + retryDelayMs(event.attempts)),
        leaseUntil: null,
        leaseToken: null,
        lastError,
      });
    }
    return true;
  }

  /**
   * When and with whom a booked request's appointment is: its scheduled assessment, or the first scheduled visit of
   * the active job it was booked into (with that job's number, services and total). Null when it no longer stands.
   */
  private async bookedAppointment(
    companyId: string,
    request: {
      convertedJobId: string | null;
      assessment: { status: string; startAt: Date | null; assignments: { user: { name: string } }[] } | null;
    },
  ) {
    if (request.convertedJobId) {
      const job = await this.db.job.findFirst({
        where: { id: request.convertedJobId, companyId, bookedAt: { not: null }, status: 'ACTIVE' },
        select: {
          number: true,
          totalCents: true,
          company: { select: { currency: true } },
          lineItems: { orderBy: { position: 'asc' }, select: { name: true, quantity: true } },
          visits: {
            where: { status: 'SCHEDULED', anytime: false, startAt: { not: null } },
            orderBy: { startAt: 'asc' },
            take: 1,
            select: { startAt: true, assignments: { select: { user: { select: { name: true } } } } },
          },
        },
      });
      const visit = job?.visits[0];
      if (!job || !visit?.startAt) return null;
      const services = job.lineItems
        .map((line) => (Number(line.quantity) === 1 ? line.name : `${line.name} × ${Number(line.quantity)}`))
        .join(', ');
      return {
        startAt: visit.startAt,
        who: visit.assignments.map((row) => row.user.name).join(', '),
        job: { number: job.number, totalCents: job.totalCents, currency: job.company.currency, services },
      };
    }
    const assessment = request.assessment;
    if (!assessment?.startAt || assessment.status !== 'SCHEDULED') return null;
    return {
      startAt: assessment.startAt,
      who: assessment.assignments.map((row) => row.user.name).join(', '),
      job: null,
    };
  }

  /** A visit or assessment as its team emails describe it, with who is assigned now. */
  private async teamAppointment(companyId: string, kind: 'VISIT' | 'ASSESSMENT' | 'TASK', id: string) {
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { name: true, timeZone: true },
    });
    const base = (process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',')[0].replace(/\/$/, '');
    const place = (property: { address: string; city: string | null; postalCode: string | null } | null) =>
      [property?.address, property?.city, property?.postalCode].filter(Boolean).join(', ');
    const propertySelect = { select: { address: true, city: true, postalCode: true } };
    const visit =
      kind === 'VISIT'
        ? await this.db.visit.findFirst({
            where: { id, companyId },
            select: {
              startAt: true,
              endAt: true,
              anytime: true,
              status: true,
              teamReminderMinutes: true,
              assignments: { select: { userId: true } },
              job: {
                select: {
                  id: true,
                  number: true,
                  title: true,
                  client: { select: { name: true } },
                  property: propertySelect,
                },
              },
            },
          })
        : null;
    const assessment =
      kind === 'ASSESSMENT'
        ? await this.db.requestAssessment.findFirst({
            where: { id, companyId },
            select: {
              startAt: true,
              endAt: true,
              anytime: true,
              status: true,
              teamReminderMinutes: true,
              instructions: true,
              assignments: { select: { userId: true } },
              request: {
                select: { id: true, title: true, client: { select: { name: true } }, property: propertySelect },
              },
            },
          })
        : null;
    // A schedule task, optionally for a client; open until an assignee completes it.
    if (kind === 'TASK') {
      const task = await this.db.scheduleTask.findFirst({
        where: { id, companyId },
        select: {
          title: true,
          instructions: true,
          startAt: true,
          anytime: true,
          completedAt: true,
          teamReminderMinutes: true,
          assignments: { select: { userId: true } },
          client: { select: { name: true } },
        },
      });
      if (!task) return null;
      return {
        company,
        status: task.completedAt ? 'COMPLETED' : 'SCHEDULED',
        startAt: task.startAt,
        anytime: task.anytime,
        teamReminderMinutes: task.teamReminderMinutes,
        assigned: task.assignments.map((row) => row.userId),
        noun: 'task',
        clientName: task.client?.name ?? 'your team',
        title: task.title,
        lines: (when: string) => [
          `When: ${when}`,
          ...(task.client ? [`Client: ${task.client.name}`] : []),
          ...(task.instructions ? [`Instructions: ${task.instructions}`] : []),
          '',
          `Open the schedule in Open Fieldwork: ${base}/schedule`,
          '',
          `— ${company.name}`,
        ],
      };
    }
    const appointment = visit ?? assessment;
    if (!appointment) return null;
    const address = place(visit?.job.property ?? assessment?.request.property ?? null);
    const link = visit ? `${base}/jobs/${visit.job.id}` : `${base}/requests/${assessment!.request.id}`;
    return {
      company,
      status: appointment.status,
      startAt: appointment.startAt,
      anytime: appointment.anytime,
      teamReminderMinutes: appointment.teamReminderMinutes,
      assigned: appointment.assignments.map((row) => row.userId),
      noun: kind === 'VISIT' ? 'visit' : 'assessment',
      clientName: visit?.job.client.name ?? assessment?.request.client.name ?? 'the client',
      title: visit ? `Job #${visit.job.number} ${visit.job.title}` : assessment!.request.title,
      lines: (when: string) => [
        `When: ${when}`,
        `Where: ${address || 'No address on file'}`,
        ...(assessment?.instructions ? [`Instructions: ${assessment.instructions}`] : []),
        '',
        `Open it in Open Fieldwork: ${link}`,
        '',
        `— ${company.name}`,
      ],
    };
  }
  /** Active users' addresses, in a stable order. */
  private async teamAddresses(companyId: string, userIds: string[]) {
    return (
      await this.db.user.findMany({
        where: { companyId, active: true, id: { in: userIds } },
        select: { email: true },
        orderBy: { email: 'asc' },
      })
    ).map((user) => user.email);
  }
  /**
   * The assigned team's reminder, checked again when it goes. A reminder that no longer applies (the appointment was
   * removed, closed, moved to another time or made anytime or unscheduled, the reminder was turned off, the start
   * passed more than 15 minutes ago, or nobody active is assigned) is cancelled with the reason.
   */
  /**
   * The password reset email. The link's token is made here and only its hash is stored, so the database never holds
   * a working link; a retried email gets a new link. A request that was used, replaced or expired, or a person who
   * was made inactive, cancels the email with the reason.
   */
  private async passwordResetMessage(event: OutboxEvent, leaseToken: string, now: Date) {
    const payload = passwordResetPayload.safeParse(event.payload);
    if (!payload.success) throw new ConfigurationError('INVALID_PASSWORD_RESET_EVENT');
    const reset = await this.db.passwordReset.findFirst({
      where: { id: payload.data.resetId, companyId: event.companyId },
      include: {
        user: { select: { name: true, email: true, active: true } },
        requestedBy: { select: { name: true } },
        company: { select: { name: true } },
      },
    });
    const cancel = async (reason: string) => {
      await this.db.outboxEvent.updateMany({
        where: { id: event.id, status: 'PROCESSING', leaseToken },
        data: { status: 'CANCELED', leaseToken: null, leaseUntil: null, lastError: reason, processedAt: now },
      });
      return null;
    };
    const reason = !reset
      ? 'RESET_REMOVED'
      : reset.usedAt
        ? 'RESET_USED'
        : reset.revokedAt
          ? 'RESET_REPLACED'
          : reset.expiresAt <= now
            ? 'RESET_EXPIRED'
            : !reset.user.active
              ? 'USER_INACTIVE'
              : null;
    if (reason || !reset) return cancel(reason ?? 'RESET_REMOVED');
    const { token, hash } = newResetToken();
    const issued = await this.db.passwordReset.updateMany({
      where: { id: reset.id, usedAt: null, revokedAt: null },
      data: { tokenHash: hash, tokenIssuedAt: now },
    });
    if (!issued.count) return cancel('RESET_REPLACED');
    const link = resetLink((process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',')[0], token);
    return {
      to: [reset.user.email],
      subject: 'Reset your Open Fieldwork password',
      text: resetEmailText({
        name: reset.user.name,
        companyName: reset.company.name,
        link,
        expiresAt: reset.expiresAt,
        sentBy: reset.requestedBy?.name ?? null,
      }),
      system: true,
    };
  }

  /**
   * Notify, checked again when sent: a due-date message about an invoice that was settled or closed after the rule
   * ran, or to people who turned invoice reminders off since, is cancelled with the reason.
   */
  private async automationMessage(event: OutboxEvent, leaseToken: string, now: Date) {
    const payload = automationPayload.safeParse(event.payload);
    if (payload.success && payload.data.entity === 'INVOICE') {
      const run = await this.db.automationRun.findFirst({
        where: { id: payload.data.runId, companyId: event.companyId },
        select: { rule: { select: { event: true } } },
      });
      const due =
        run?.rule.event === 'DUE'
          ? await dueMessageAudience(this.db, event.companyId, payload.data.entityId)
          : { to: [], stopped: null };
      if (due.stopped) {
        await this.db.outboxEvent.updateMany({
          where: { id: event.id, status: 'PROCESSING', leaseToken },
          data: {
            status: 'CANCELED',
            leaseToken: null,
            leaseUntil: null,
            lastError: due.stopped,
            processedAt: now,
          },
        });
        return null;
      }
      const message = await this.message(event);
      return due.to.length ? { ...message, to: due.to } : message;
    }
    return this.message(event);
  }

  /** Tells a person that an administrator removed their two-step sign-in (exceptional recovery). */
  private async mfaRemovedMessage(event: OutboxEvent) {
    const payload = mfaRemovedPayload.safeParse(event.payload);
    if (!payload.success) throw new ConfigurationError('INVALID_MFA_NOTICE_EVENT');
    const [person, by] = await Promise.all([
      this.db.user.findFirst({
        where: { id: payload.data.userId, companyId: event.companyId },
        select: { name: true, email: true, company: { select: { name: true } } },
      }),
      this.db.user.findFirst({
        where: { id: payload.data.removedById, companyId: event.companyId },
        select: { name: true },
      }),
    ]);
    if (!person) throw new ConfigurationError('MFA_NOTICE_PERSON_MISSING');
    const text = [
      `Hi ${person.name},`,
      '',
      `${by?.name ?? 'An administrator'}, an administrator of ${person.company.name}, turned off two-step sign-in (the authenticator app) on your Open Fieldwork account and signed you out everywhere.`,
      '',
      'You can sign in with your password and turn two-step sign-in on again under Account security.',
      '',
      'If you did not ask for this, tell your administrator at once.',
    ].join('\n');
    return {
      to: [person.email],
      subject: 'Two-step sign-in was turned off on your Open Fieldwork account',
      text,
      system: true,
    };
  }

  private async teamReminder(event: OutboxEvent, leaseToken: string, now: Date) {
    const payload = teamReminderPayload.safeParse(event.payload);
    if (!payload.success) throw new ConfigurationError('INVALID_TEAM_REMINDER');
    const { kind, id, startAt } = payload.data;
    const appointment = await this.teamAppointment(event.companyId, kind, id);
    const to = appointment ? await this.teamAddresses(event.companyId, appointment.assigned) : [];
    const reason = !appointment
      ? 'APPOINTMENT_REMOVED'
      : appointment.status !== 'SCHEDULED'
        ? 'APPOINTMENT_CLOSED'
        : !appointment.startAt || appointment.anytime || appointment.startAt.toISOString() !== startAt
          ? 'RESCHEDULED'
          : appointment.teamReminderMinutes === null
            ? 'REMINDER_TURNED_OFF'
            : now.getTime() >= appointment.startAt.getTime() + TEAM_REMINDER_GRACE_MS
              ? 'TOO_LATE'
              : !to.length
                ? 'NO_TEAM'
                : null;
    if (reason || !appointment?.startAt) {
      await this.db.outboxEvent.updateMany({
        where: { id: event.id, status: 'PROCESSING', leaseToken },
        data: { status: 'CANCELED', leaseToken: null, leaseUntil: null, lastError: reason, processedAt: now },
      });
      return null;
    }
    const when = teamWhen(appointment.startAt, false, appointment.company.timeZone);
    return {
      to,
      subject: `Reminder: ${appointment.title} (${appointment.noun}), ${when}`.slice(0, 200),
      text: [
        `A reminder that you are assigned to the ${appointment.noun} for ${appointment.clientName}.`,
        '',
        ...appointment.lines(when),
      ].join('\n'),
    };
  }

  private async quotePdf(companyId: string, quoteId: string) {
    if (!this.documents) throw new ConfigurationError('QUOTE_PDF_UNAVAILABLE');
    try {
      const pdf = await this.documents.quotePdf(companyId, quoteId);
      return { filename: pdf.filename, content: pdf.buffer, contentType: 'application/pdf' as const };
    } catch (error) {
      if (error instanceof UnprocessableEntityException || error instanceof UnsupportedDocumentTextError)
        throw new ConfigurationError('QUOTE_PDF_TEXT_UNSUPPORTED');
      throw error;
    }
  }
  /** Files chosen from notes, read now; files removed from their note since are left out. */
  private async noteFiles(companyId: string, ids: string[] | undefined) {
    if (!ids?.length) return [];
    if (!this.emailFiles) throw new ConfigurationError('EMAIL_ATTACHMENTS_UNAVAILABLE');
    return this.emailFiles.read(companyId, ids);
  }
  private async invoicePdf(companyId: string, invoiceId: string) {
    if (!this.documents) throw new ConfigurationError('INVOICE_PDF_UNAVAILABLE');
    try {
      const pdf = await this.documents.invoicePdf(companyId, invoiceId);
      return { filename: pdf.filename, content: pdf.buffer, contentType: 'application/pdf' as const };
    } catch (error) {
      if (error instanceof UnsupportedDocumentTextError) throw new ConfigurationError('INVOICE_PDF_TEXT_UNSUPPORTED');
      throw error;
    }
  }
  private recipients(client: BillingClient, scope: string | null | PropertyScope) {
    const addresses = billingRecipientsForProperties(client, scope).map((recipient) => recipient.email);
    if (!addresses.length) throw new ConfigurationError('CLIENT_EMAIL_MISSING_OR_INVALID');
    return addresses;
  }
  private async transportResult(
    event: OutboxEvent,
    leaseToken: string,
    status: DeliveredStatus | 'FAILED' | 'PENDING' | 'NEEDS_CONFIGURATION',
    error: string | null,
    now: Date,
    data: Prisma.OutboxEventUpdateManyMutationInput,
    deliveredTo: string[] = [],
  ) {
    const where = { id: event.id, status: 'PROCESSING', leaseToken };
    if (event.type === 'appointment.reminder' && this.appointments)
      await this.appointments.finished(event, status, error);
    if (!this.reminders) {
      await this.db.outboxEvent.updateMany({ where, data });
      return;
    }
    await this.db.serial(async (tx) => {
      await this.reminders!.finished(tx, event, leaseToken, status, error, now, deliveredTo);
      await tx.outboxEvent.updateMany({ where, data });
    });
  }
  private async message(event: OutboxEvent): Promise<Omit<LocalMailMessage, 'eventId'>> {
    if (event.type === 'checklist.email_requested') {
      const payload = checklistPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_CHECKLIST_EVENT');
      if (!this.checklists) throw new ConfigurationError('CHECKLIST_EXPORT_UNAVAILABLE');
      const { instanceId, submissionId, recipient, subject, message, renderContext } = payload.data;
      const pdf = await this.checklists.pdfForDelivery(event.companyId, instanceId, submissionId, renderContext);
      return {
        to: [recipient],
        subject,
        text: message,
        attachments: [{ filename: pdf.filename, content: pdf.buffer, contentType: 'application/pdf' }],
      };
    }
    if (event.type === 'quote.send_requested') {
      const payload = quotePayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_QUOTE_EVENT');
      const quote = await this.db.quote.findFirst({
        where: { id: payload.data.quoteId, companyId: event.companyId },
        select: {
          number: true,
          propertyId: true,
          totalCents: true,
          depositCents: true,
          showTotals: true,
          clientMessage: true,
          lineItems: { where: { optional: true }, select: { id: true } },
          client: { select: billingClientSelect(event.companyId) },
          company: { select: { name: true, currency: true, quoteAsEstimate: true, quoteDepositText: true } },
        },
      });
      if (!quote || quote.client.companyId !== event.companyId) throw new ConfigurationError('QUOTE_NOT_FOUND');
      // "Estimate" wording and the deposit language when the company uses them.
      const word = quoteWords(quote.company.quoteAsEstimate);
      const options = quote.lineItems.length
        ? `\nThis ${word.one} has ${quote.lineItems.length} optional item${quote.lineItems.length === 1 ? '' : 's'} you can include or leave out before approving; the total covers the items currently selected.`
        : '';
      const attached = [
        ...(payload.data.attachPdf ? [await this.quotePdf(event.companyId, payload.data.quoteId)] : []),
        ...(await this.noteFiles(event.companyId, payload.data.attachmentIds)),
      ];
      // The message as the sender left it, else the company's template; the quote's facts follow it unchanged.
      const message =
        payload.data.message ?? (await renderEmailFor(this.db, event.companyId, 'QUOTE', payload.data.quoteId));
      if (!message) throw new ConfigurationError('QUOTE_NOT_FOUND');
      // The pinned people (or, unpinned, the current ones without those left out), then added addresses.
      const pinned = await this.reminders?.originalRecipients(event);
      const to = sendAddresses(pinned ?? this.recipients(quote.client, quote.propertyId), event.payload, !pinned);
      return {
        ...(attached.length ? { attachments: attached } : {}),
        to,
        subject: message.subject,
        text: `${message.body}\n\n${word.One}: #${quote.number}${quote.showTotals !== false ? `\nTotal: ${quote.company.currency} ${(quote.totalCents / 100).toFixed(2)}` : ''}${quote.depositCents ? `\nRequired deposit: ${quote.company.currency} ${(quote.depositCents / 100).toFixed(2)}${quote.company.quoteDepositText ? `\n${quote.company.quoteDepositText}` : ''}` : ''}${options}${quote.clientMessage ? `\n\n${quote.clientMessage}` : ''}${attachedNote(attached.length, payload.data.attachPdf, 'quote')}\nContact the company for your secure customer portal link.`,
      };
    }
    if (event.type === 'invoice.send_requested') {
      const payload = invoicePayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_INVOICE_EVENT');
      const invoice = await this.db.invoice.findFirst({
        where: { id: payload.data.invoiceId, companyId: event.companyId },
        select: {
          number: true,
          ...invoiceScopeSelect,
          totalCents: true,
          paidCents: true,
          client: { select: billingClientSelect(event.companyId) },
          company: { select: { name: true, currency: true } },
        },
      });
      if (!invoice || invoice.client.companyId !== event.companyId) throw new ConfigurationError('INVOICE_NOT_FOUND');
      // The pinned people (or, unpinned, the current ones without those left out), then added addresses.
      const pinned = await this.reminders?.originalRecipients(event);
      const to = sendAddresses(
        pinned ?? this.recipients(invoice.client, invoicePropertyScope(invoice)),
        event.payload,
        !pinned,
      );
      // Batch delivery may ask for the current invoice PDF; like checklist exports it is rendered at send time.
      const files = await this.noteFiles(event.companyId, payload.data.attachmentIds);
      const attachments =
        payload.data.attachPdf || files.length
          ? [
              ...(payload.data.attachPdf ? [await this.invoicePdf(event.companyId, payload.data.invoiceId)] : []),
              ...files,
            ]
          : undefined;
      // Message: the sender's message or the template, then the balance lines.
      const message =
        payload.data.message ??
        (payload.data.messageTemplate
          ? await this.filledTemplate(event.companyId, payload.data.invoiceId, payload.data.messageTemplate)
          : await renderEmailFor(this.db, event.companyId, 'INVOICE', payload.data.invoiceId));
      if (!message) throw new ConfigurationError('INVOICE_NOT_FOUND');
      return {
        to,
        subject: message.subject,
        text: `${message.body}\n\nInvoice #${invoice.number} from ${invoice.company.name}.\nBalance: ${invoice.company.currency} ${((invoice.totalCents - invoice.paidCents) / 100).toFixed(2)}${attachedNote(attachments?.length ?? 0, payload.data.attachPdf, 'invoice')}\nContact the company for payment instructions.`,
        ...(attachments ? { attachments } : {}),
      };
    }
    if (event.type === 'invoice.print_files') {
      // To the staff member who
      // asked, with the files rendered now; runs over the local mail limit are downloaded instead.
      const payload = z
        .object({ deliveryId: z.string().min(1).max(100), userId: z.string().min(1).max(100) })
        .strict()
        .safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_PRINT_FILES_EVENT');
      if (!this.documents) throw new ConfigurationError('PRINT_FILES_UNAVAILABLE');
      const user = await this.db.user.findFirst({
        where: { id: payload.data.userId, companyId: event.companyId, active: true },
        select: { email: true, name: true },
      });
      if (!user?.email) throw new ConfigurationError('PRINT_FILES_RECIPIENT_MISSING');
      const render = async (kind: 'invoices' | 'labels') => {
        try {
          return await deliveryPrintFile(this.db, this.documents!, event.companyId, payload.data.deliveryId, kind);
        } catch (error) {
          if (kind === 'labels' && error instanceof ConflictException) return null;
          if (error instanceof NotFoundException) throw new ConfigurationError('PRINT_DELIVERY_NOT_FOUND');
          if (error instanceof UnsupportedDocumentTextError || error instanceof AddressDoesNotFitError)
            throw new ConfigurationError('PRINT_FILES_UNRENDERABLE');
          throw error;
        }
      };
      const invoices = (await render('invoices'))!,
        labels = await render('labels');
      const files = [invoices, ...(labels ? [labels] : [])];
      if (files.reduce((sum, file) => sum + file.buffer.length, 0) > MAX_PRINT_EMAIL_BYTES)
        throw new ConfigurationError('PRINT_FILES_TOO_LARGE');
      const company = await this.db.company.findUniqueOrThrow({
        where: { id: event.companyId },
        select: { name: true },
      });
      return {
        to: [user.email],
        subject: `Printable invoices and mailing labels: ${invoices.count} ${invoices.count === 1 ? 'invoice' : 'invoices'}`,
        text: [
          `Hi ${user.name},`,
          '',
          `Here are the print files from your ${company.name} invoice delivery: ${invoices.count} ${invoices.count === 1 ? 'invoice' : 'invoices'} in one PDF${labels ? ` and ${labels.count} mailing ${labels.count === 1 ? 'label' : 'labels'}` : ', and no mailing labels (no client in the run has a billing address)'}.`,
          '',
          'Print them and mail each invoice to its client. Open Fieldwork records them as printed; payments are recorded when they arrive.',
        ].join('\n'),
        attachments: files.map((file) => ({
          filename: file.filename,
          content: file.buffer,
          contentType: 'application/pdf' as const,
        })),
      };
    }
    if (event.type === 'invoice.void_notice') {
      // Open Fieldwork sends the client a local notice when an issued invoice is voided.
      const payload = invoicePayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_INVOICE_EVENT');
      const invoice = await this.db.invoice.findFirst({
        where: { id: payload.data.invoiceId, companyId: event.companyId, status: 'VOID' },
        select: {
          number: true,
          ...invoiceScopeSelect,
          client: { select: billingClientSelect(event.companyId) },
          company: { select: { name: true } },
        },
      });
      if (!invoice || invoice.client.companyId !== event.companyId) throw new ConfigurationError('INVOICE_NOT_FOUND');
      return {
        to: this.recipients(invoice.client, invoicePropertyScope(invoice)),
        subject: `Invoice #${invoice.number} from ${invoice.company.name} has been voided`,
        text: `${invoice.company.name} has voided invoice #${invoice.number}.\nNo payment is due for this invoice. Contact the company if you have questions.`,
      };
    }
    if (event.type === 'deposit.receipt_requested') {
      // The receipt template, then the deposit as recorded and what it is
      // for. A deposit voided before the receipt goes out is not receipted.
      const payload = depositReceiptPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_RECEIPT_EVENT');
      const deposit = await this.db.deposit.findFirst({
        where: { id: payload.data.depositId, companyId: event.companyId },
        select: {
          amountCents: true,
          method: true,
          reference: true,
          receivedAt: true,
          voidedAt: true,
          quote: { select: { number: true, propertyId: true } },
          client: { select: billingClientSelect(event.companyId) },
          company: { select: { name: true, currency: true, timeZone: true, quoteAsEstimate: true } },
        },
      });
      if (!deposit || deposit.client.companyId !== event.companyId) throw new ConfigurationError('DEPOSIT_NOT_FOUND');
      if (deposit.voidedAt) throw new ConfigurationError('DEPOSIT_VOIDED');
      const paid = amountText(deposit.amountCents, deposit.company.currency);
      const day = localDate(deposit.receivedAt, deposit.company.timeZone);
      const opening = await renderTemplateWith(this.db, event.companyId, 'RECEIPT', {
        client_name: deposit.client.name,
        company_name: deposit.company.name,
        amount: paid,
        payment_method: methodLabel(deposit.method),
        payment_date: day,
      });
      const forWhat = deposit.quote
        ? `It is a deposit for ${quoteWords(deposit.company.quoteAsEstimate).one} #${deposit.quote.number} and will count toward its invoice.`
        : 'It is held as credit on your account for future invoices.';
      return {
        to: this.recipients(deposit.client, deposit.quote?.propertyId ?? null),
        subject: opening.subject,
        text: [
          opening.body,
          '',
          `${deposit.company.name} recorded a deposit of ${paid} by ${methodLabel(deposit.method)} on ${day}.`,
          forWhat,
          ...(deposit.reference ? [`Reference: ${deposit.reference}`] : []),
          'This records an offline payment; this application did not charge a payment method.',
        ].join('\n'),
      };
    }
    if (event.type === 'payment.receipt_requested') {
      const payload = receiptPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_RECEIPT_EVENT');
      const payment = await this.db.payment.findFirst({
        where: {
          id: payload.data.paymentId,
          invoiceId: payload.data.invoiceId,
          companyId: event.companyId,
          invoice: { companyId: event.companyId },
        },
        select: {
          amountCents: true,
          method: true,
          createdAt: true,
          onlinePayment: { select: { provider: true } },
          invoice: {
            select: { number: true, ...invoiceScopeSelect, client: { select: billingClientSelect(event.companyId) } },
          },
          company: { select: { name: true, currency: true, timeZone: true } },
        },
      });
      if (!payment || payment.invoice.client.companyId !== event.companyId)
        throw new ConfigurationError('PAYMENT_NOT_FOUND');
      const paid = `${payment.company.currency} ${(payment.amountCents / 100).toFixed(2)}`,
        day = localDate(payment.createdAt, payment.company.timeZone);
      // The company's template opens the receipt; the payment record follows.
      const opening = await renderTemplateWith(this.db, event.companyId, 'RECEIPT', {
        client_name: payment.invoice.client.name,
        company_name: payment.company.name,
        amount: paid,
        payment_method: methodLabel(payment.method),
        payment_date: day,
      });
      // An online payment says it was paid online, and a test-gateway payment that no money moved.
      const how = payment.onlinePayment
        ? `${payment.company.name} received ${paid}, paid online by card on ${day}.\nInvoice #${payment.invoice.number}.${payment.onlinePayment.provider === 'simulated' ? '\nThis was a test payment through a test gateway; no money moved.' : ''}`
        : `${payment.company.name} recorded ${paid} by ${methodLabel(payment.method)} on ${day}.\nInvoice #${payment.invoice.number}.\nThis records an offline payment; this application did not charge a payment method.`;
      return {
        to: this.recipients(payment.invoice.client, invoicePropertyScope(payment.invoice)),
        subject: opening.subject,
        text: `${opening.body}\n\n${how}`,
      };
    }
    if (event.type === 'client_payment.receipt_requested') {
      // One receipt for a payment received for several invoices, listing each allocation.
      const payload = clientReceiptPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_RECEIPT_EVENT');
      const received = await this.db.clientPayment.findFirst({
        where: { id: payload.data.clientPaymentId, companyId: event.companyId },
        select: {
          amountCents: true,
          method: true,
          reference: true,
          createdAt: true,
          client: { select: billingClientSelect(event.companyId) },
          company: { select: { name: true, currency: true, timeZone: true } },
          payments: {
            select: { amountCents: true, invoice: { select: { number: true, ...invoiceScopeSelect } } },
            orderBy: { invoice: { number: 'asc' } },
          },
        },
      });
      if (!received || received.client.companyId !== event.companyId) throw new ConfigurationError('PAYMENT_NOT_FOUND');
      const amount = (cents: number) => `${received.company.currency} ${(cents / 100).toFixed(2)}`,
        day = localDate(received.createdAt, received.company.timeZone);
      const scope = [...new Set(received.payments.flatMap((row) => invoicePropertyScope(row.invoice)))];
      const lines = received.payments
        .map((row) => `Invoice #${row.invoice.number}: ${amount(row.amountCents)}`)
        .join('\n');
      const opening = await renderTemplateWith(this.db, event.companyId, 'RECEIPT', {
        client_name: received.client.name,
        company_name: received.company.name,
        amount: amount(received.amountCents),
        payment_method: methodLabel(received.method),
        payment_date: day,
      });
      return {
        to: this.recipients(received.client, scope),
        subject: opening.subject,
        text: `${opening.body}\n\n${received.company.name} recorded ${amount(received.amountCents)} by ${methodLabel(received.method)}${received.reference ? ` (reference ${received.reference})` : ''} on ${day}, applied to:\n${lines}\nThis records an offline payment; this application did not charge a payment method.`,
      };
    }
    if (event.type === 'quote.approval_confirmation') {
      // The client's confirmation after approving in the portal.
      const payload = quotePayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_QUOTE_EVENT');
      const quote = await this.db.quote.findFirst({
        where: { id: payload.data.quoteId, companyId: event.companyId },
        select: {
          number: true,
          propertyId: true,
          totalCents: true,
          depositCents: true,
          approvedAt: true,
          showTotals: true,
          client: { select: billingClientSelect(event.companyId) },
          company: { select: { name: true, currency: true, timeZone: true, quoteAsEstimate: true } },
        },
      });
      if (!quote || quote.client.companyId !== event.companyId) throw new ConfigurationError('QUOTE_NOT_FOUND');
      const amount = (cents: number) => `${quote.company.currency} ${(cents / 100).toFixed(2)}`;
      const word = quoteWords(quote.company.quoteAsEstimate);
      // Quote approval: the template thanks the client; the approved figures and the next step follow.
      const opening = await renderTemplateWith(this.db, event.companyId, 'QUOTE_APPROVED', {
        client_name: quote.client.name,
        company_name: quote.company.name,
        document_word: word.one,
        document_title: word.One,
        document_number: String(quote.number),
        document_total: quote.showTotals !== false ? amount(quote.totalCents) : '',
      });
      return {
        to: this.recipients(quote.client, quote.propertyId),
        subject: opening.subject,
        text: `${opening.body}${quote.approvedAt ? `\nApproved on ${localDate(quote.approvedAt, quote.company.timeZone)}.` : ''}${quote.showTotals !== false ? `\nApproved total: ${amount(quote.totalCents)}` : ''}${quote.depositCents ? `\nRequired deposit: ${amount(quote.depositCents)}` : ''}\nNext step: ${quote.company.name} will contact you to schedule the work.`,
      };
    }
    if (event.type === 'quote.reply_notification') {
      // Approvals and change requests go to the quote-reply recipient, or to active administrators.
      const payload = quoteReplyPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_QUOTE_EVENT');
      const quote = await this.db.quote.findFirst({
        where: { id: payload.data.quoteId, companyId: event.companyId },
        select: {
          id: true,
          number: true,
          title: true,
          totalCents: true,
          changeRequest: true,
          client: { select: { name: true } },
          company: { select: { name: true, currency: true, quoteReplyUserId: true } },
        },
      });
      if (!quote) throw new ConfigurationError('QUOTE_NOT_FOUND');
      // The Quotes reply-to person (the earlier "Quote replies go to"), else every active administrator.
      const to = await noticeRecipients(this.db, event.companyId, 'QUOTES');
      if (!to.length) throw new ConfigurationError('QUOTE_REPLY_RECIPIENT_MISSING');
      const link = `${(process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',')[0].replace(/\/$/, '')}/quotes/${quote.id}`;
      const approved = payload.data.kind === 'APPROVED';
      return {
        to,
        subject: approved
          ? `Quote #${quote.number} approved by ${quote.client.name}`
          : `Changes requested on quote #${quote.number} by ${quote.client.name}`,
        text: approved
          ? `${quote.client.name} approved quote #${quote.number} (${quote.title}) in the client portal.\nApproved total: ${quote.company.currency} ${(quote.totalCents / 100).toFixed(2)}\nOpen the quote: ${link}`
          : `${quote.client.name} asked for changes to quote #${quote.number} (${quote.title}) in the client portal:\n\n${quote.changeRequest ?? '(no message)'}\n\nThe quote is hidden from the portal until you send it again.\nOpen the quote: ${link}`,
      };
    }
    if (event.type === 'client.statement_requested') {
      // The statement is rendered at delivery from current records and attached as a PDF.
      const payload = statementPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_STATEMENT_EVENT');
      const client = await this.db.client.findFirst({
        where: { id: payload.data.clientId, companyId: event.companyId },
        select: billingClientSelect(event.companyId),
      });
      if (!client) throw new ConfigurationError('CLIENT_NOT_FOUND');
      const statement = await clientStatement(this.db, event.companyId, payload.data.clientId, {
        range: payload.data.range,
        ...(payload.data.from ? { from: payload.data.from } : {}),
      });
      const buffer = await renderStatementPdf(statement, await this.documents?.brand(event.companyId));
      const amount = `${statement.company.currency} ${(Math.abs(statement.closingCents) / 100).toFixed(2)}`;
      // Statements: the template opens the email; the closing figure and the reference note follow.
      const opening = await renderTemplateWith(this.db, event.companyId, 'STATEMENT', {
        client_name: client.name,
        company_name: statement.company.name,
        statement_balance: amount,
      });
      return {
        to: this.recipients(client, null),
        subject: opening.subject,
        text: `${opening.body}\n\n${statement.closingLabel}: ${amount}\nThis statement is for reference only; payments are made against individual invoices.`,
        attachments: [{ filename: statementFilename(statement), content: buffer, contentType: 'application/pdf' }],
      };
    }
    if (event.type === 'job.signature_copy') {
      // Send your client a copy: the signed job PDF, rendered from what the client signed.
      const payload = signaturePayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_SIGNATURE_EVENT');
      if (!this.documents) throw new ConfigurationError('JOB_PDF_UNAVAILABLE');
      const signature = await this.db.jobSignature.findFirst({
        where: { id: payload.data.signatureId, companyId: event.companyId },
        select: {
          id: true,
          job: {
            select: {
              number: true,
              propertyId: true,
              client: { select: billingClientSelect(event.companyId) },
              company: { select: { name: true } },
            },
          },
        },
      });
      if (!signature || signature.job.client.companyId !== event.companyId)
        throw new ConfigurationError('SIGNATURE_NOT_FOUND');
      let pdf;
      try {
        pdf = await signedJobPdf(this.db, this.documents, event.companyId, signature.id);
      } catch (error) {
        if (error instanceof UnprocessableEntityException) throw new ConfigurationError('JOB_PDF_TEXT_UNSUPPORTED');
        throw error;
      }
      // Signed documents: the template opens the email; the attachment line follows.
      const opening = await renderTemplateWith(this.db, event.companyId, 'SIGNED_DOCUMENT', {
        client_name: signature.job.client.name,
        company_name: signature.job.company.name,
        document_number: String(signature.job.number),
      });
      return {
        to: this.recipients(signature.job.client, signature.job.propertyId),
        subject: opening.subject,
        text: `${opening.body}\nA copy of the signed job is attached.`,
        attachments: [{ filename: pdf.filename, content: pdf.buffer, contentType: 'application/pdf' }],
      };
    }
    if (event.type === 'portal.login_email') {
      // A fixed email with a fresh client hub link. The link is created now, so the raw
      // token never sits in the outbox; earlier links stop working (one active link per client).
      const payload = loginEmailPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_LOGIN_EMAIL_EVENT');
      const client = await this.db.client.findFirst({
        where: { id: payload.data.clientId, companyId: event.companyId },
        select: { name: true, email: true, company: { select: { name: true, timeZone: true } } },
      });
      if (!client) throw new ConfigurationError('CLIENT_NOT_FOUND');
      if (!client.email) throw new ConfigurationError('CLIENT_EMAIL_MISSING_OR_INVALID');
      if (payload.data.email && payload.data.email.toLowerCase() !== client.email.toLowerCase())
        throw new ConfigurationError('CLIENT_EMAIL_CHANGED');
      const link = await this.db.serial((tx) => rotatePortalLink(tx, event.companyId, payload.data.clientId));
      const until = new Intl.DateTimeFormat('en-GB', {
        timeZone: client.company.timeZone,
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(link.expiresAt);
      // A link the client asked for on the company's sign-in page says so, and what to do if they did not.
      if (payload.data.requestedBy === 'CLIENT')
        return {
          to: [client.email],
          subject: `Sign in to your client hub with ${client.company.name}`,
          text: [
            `Hi ${client.name},`,
            '',
            `Here is the link you asked for to sign in to your client hub with ${client.company.name}.`,
            '',
            `Open your client hub: ${link.url}`,
            '',
            `This link works until ${until}, and earlier links to your client hub no longer work. If it does not open, copy it into your browser's address bar.`,
            '',
            'If you did not ask for this link, you can ignore this email.',
          ].join('\n'),
        };
      return {
        to: [client.email],
        subject: `Your client hub with ${client.company.name}`,
        text: [
          `Hi ${client.name},`,
          '',
          `${client.company.name} invited you to your client hub, where you can see your quotes, invoices and appointments and request new work.`,
          '',
          `Open your client hub: ${link.url}`,
          '',
          `This link works until ${until}. If it does not open, copy it into your browser's address bar.`,
        ].join('\n'),
      };
    }
    if (event.type === 'client.general_email') {
      // The staff member's subject and message to the client.
      const payload = generalEmailPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_CLIENT_EMAIL_EVENT');
      const client = await this.db.client.findFirst({
        where: { id: payload.data.clientId, companyId: event.companyId },
        select: { company: { select: { name: true } } },
      });
      if (!client) throw new ConfigurationError('CLIENT_NOT_FOUND');
      return {
        to: payload.data.recipients,
        subject: payload.data.subject,
        text: `${payload.data.message}\n\n${client.company.name}`,
      };
    }
    if (event.type === 'request.form_submitted') {
      // A new online request goes to the quote-reply recipient, or to the active administrators.
      // A booking names its time and member (and the job it created), and says when it needs approval.
      const payload = formRequestPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_REQUEST_EVENT');
      const request = await this.db.serviceRequest.findFirst({
        where: { id: payload.data.requestId, companyId: event.companyId },
        select: {
          id: true,
          title: true,
          answers: true,
          consentGiven: true,
          bookedAt: true,
          approvalPending: true,
          convertedJobId: true,
          client: { select: { name: true, email: true, phone: true } },
          property: { select: { address: true, city: true, postalCode: true } },
          form: { select: { title: true } },
          assessment: {
            select: { status: true, startAt: true, assignments: { select: { user: { select: { name: true } } } } },
          },
          company: { select: { name: true, timeZone: true, quoteReplyUserId: true } },
        },
      });
      if (!request) throw new ConfigurationError('REQUEST_NOT_FOUND');
      // The Requests reply-to person.
      const to = await noticeRecipients(this.db, event.companyId, 'REQUESTS');
      if (!to.length) throw new ConfigurationError('REQUEST_RECIPIENT_MISSING');
      const link = `${(process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',')[0].replace(/\/$/, '')}/requests/${request.id}`;
      const answers = ((request.answers ?? []) as unknown as Answer[]).map(
        (answer) => `${answer.label}: ${answerText(answer)}`,
      );
      const address = [request.property?.address, request.property?.city, request.property?.postalCode]
        .filter(Boolean)
        .join(', ');
      const appointment = request.bookedAt ? await this.bookedAppointment(event.companyId, request) : null;
      const when = appointment ? bookingLabel(appointment.startAt, request.company.timeZone) : null;
      const who = appointment?.who ? ` with ${appointment.who}` : '';
      const subject = when
        ? request.approvalPending
          ? `Booking needs approval: ${request.client.name}, ${when}`
          : `New booking from ${request.client.name}: ${when}`
        : `New request from ${request.client.name}: ${request.title}`;
      const booking =
        !appointment || !when
          ? []
          : appointment.job
            ? [
                '',
                `Job #${appointment.job.number} booked for ${when}${who}: ${appointment.job.services}.`,
                `Total ${amountText(appointment.job.totalCents, appointment.job.currency)}. The booking is confirmed and the client was sent a confirmation.`,
              ]
            : [
                '',
                `Assessment booked for ${when}${who}.`,
                request.approvalPending
                  ? 'The time is held until you accept or decline the booking on the request.'
                  : 'The booking is confirmed and the client was sent a confirmation.',
              ];
      return {
        to,
        subject,
        text: [
          `${request.client.name} ${when ? 'booked' : 'sent a request'} through "${request.form?.title ?? request.title}".`,
          ...booking,
          '',
          ...[
            request.client.email && `Email: ${request.client.email}`,
            request.client.phone && `Phone: ${request.client.phone}`,
            address && `Address: ${address}`,
          ].filter(Boolean),
          `Agreed to emails and texts: ${request.consentGiven ? 'yes' : 'no'}`,
          ...(answers.length ? ['', ...answers] : []),
          '',
          `Open the request: ${link}`,
        ].join('\n'),
      };
    }
    if (event.type === 'job.follow_up_answered') {
      // The Jobs reply-to person, else every active administrator, is notified that feedback has been left.
      const payload = z.object({ followUpId: z.string().min(1).max(100) }).safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_FOLLOW_UP_EVENT');
      const followUp = await this.db.jobFollowUp.findFirst({
        where: { id: payload.data.followUpId, companyId: event.companyId },
        select: {
          question: true,
          score: true,
          comment: true,
          job: { select: { id: true, number: true, title: true, client: { select: { name: true } } } },
        },
      });
      if (!followUp || followUp.score === null) throw new ConfigurationError('FOLLOW_UP_NOT_FOUND');
      const to = await noticeRecipients(this.db, event.companyId, 'JOBS');
      if (!to.length) throw new ConfigurationError('FOLLOW_UP_RECIPIENT_MISSING');
      const link = `${(process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',')[0].replace(/\/$/, '')}/jobs/${followUp.job.id}`;
      return {
        to,
        subject: `Feedback on job #${followUp.job.number} from ${followUp.job.client.name}: ${followUp.score}/10`,
        text: [
          `${followUp.job.client.name} answered the follow-up for job #${followUp.job.number} (${followUp.job.title}).`,
          '',
          `${followUp.question}`,
          `Score: ${followUp.score}/10`,
          ...(followUp.comment ? [`Comment: ${followUp.comment}`] : []),
          '',
          `Open the job: ${link}`,
        ].join('\n'),
      };
    }
    if (event.type === 'job.follow_up') {
      // The message (the template unless changed), then the survey question and the page that takes the answer.
      const payload = followUpPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_FOLLOW_UP_EVENT');
      const followUp = await this.db.jobFollowUp.findFirst({
        where: { outboxId: event.id, companyId: event.companyId },
        select: { id: true, jobId: true, survey: true, question: true, respondedAt: true },
      });
      if (!followUp || followUp.jobId !== payload.data.jobId) throw new ConfigurationError('FOLLOW_UP_NOT_FOUND');
      // Addresses and opt-outs as they are when it goes out.
      const audience = await followUpAudience(this.db, event.companyId, followUp.jobId);
      if (!audience?.recipients.length) throw new ConfigurationError('FOLLOW_UP_NO_RECIPIENT');
      const opening =
        payload.data.message ?? (await renderEmailFor(this.db, event.companyId, 'JOB_FOLLOW_UP', followUp.jobId));
      if (!opening) throw new ConfigurationError('FOLLOW_UP_NOT_FOUND');
      let survey: string[] = [];
      if (followUp.survey && followUp.question && !followUp.respondedAt) {
        // A new link each time it is sent (a retry replaces one that never arrived); the token is in this email only.
        const link = followUpLink(new Date());
        await this.db.jobFollowUp.update({
          where: { id: followUp.id },
          data: { tokenHash: link.tokenHash, tokenExpiresAt: link.expiresAt },
        });
        survey = [
          '',
          ...surveyLines(
            followUp.question,
            `${(process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',')[0].replace(/\/$/, '')}/feedback/${link.token}`,
          ),
        ];
      }
      // Without those the sender left out, plus the addresses they added.
      const to = sendAddresses(audience.recipients, event.payload, true);
      if (!to.length) throw new ConfigurationError('FOLLOW_UP_NO_RECIPIENT');
      // The files chosen from the job's notes, read now; one removed since is left out.
      const files = await this.noteFiles(event.companyId, payload.data.attachmentIds);
      return {
        to,
        subject: opening.subject,
        text: [opening.body, ...survey].join('\n') + attachedNote(files.length, false, 'job'),
        ...(files.length ? { attachments: files } : {}),
      };
    }
    if (event.type === 'chemical_treatment.email_requested') {
      // The record as it stands when sent; a treatment removed meanwhile is not sent.
      const payload = treatmentPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_TREATMENT_EVENT');
      const treatment = await this.db.chemicalTreatment.findFirst({
        where: { id: payload.data.treatmentId, companyId: event.companyId, deletedAt: null },
        select: treatmentRecordSelect,
      });
      if (!treatment) throw new ConfigurationError('TREATMENT_NOT_FOUND');
      const opening =
        payload.data.message ??
        (await renderEmailFor(this.db, event.companyId, 'CHEMICAL_TREATMENT', payload.data.treatmentId));
      if (!opening) throw new ConfigurationError('TREATMENT_NOT_FOUND');
      return {
        to: [payload.data.recipient],
        subject: opening.subject,
        text: [opening.body, '', ...treatmentRecordLines(treatment)].join('\n'),
      };
    }
    if (event.type === 'request.received_confirmation') {
      // The company's template, then what was asked for.
      // Transactional, so it goes to the client's email whatever the marketing consent.
      const payload = formRequestPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_REQUEST_EVENT');
      const request = await this.db.serviceRequest.findFirst({
        where: { id: payload.data.requestId, companyId: event.companyId },
        select: {
          title: true,
          createdAt: true,
          client: { select: { name: true, email: true } },
          company: { select: { name: true, timeZone: true } },
        },
      });
      if (!request) throw new ConfigurationError('REQUEST_NOT_FOUND');
      if (!request.client.email) throw new ConfigurationError('CLIENT_EMAIL_MISSING_OR_INVALID');
      const opening = await renderTemplateWith(this.db, event.companyId, 'REQUEST_RECEIVED', {
        client_name: request.client.name,
        company_name: request.company.name,
        request_title: request.title,
      });
      const sent = new Intl.DateTimeFormat('en-GB', {
        timeZone: request.company.timeZone,
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(request.createdAt);
      return {
        to: [request.client.email],
        subject: opening.subject,
        text: [opening.body, '', `Request: ${request.title}`, `Received: ${sent}`].join('\n'),
      };
    }
    if (event.type === 'request.booking_confirmed' || event.type === 'request.booking_declined') {
      // The client's booking confirmation, or the note staff wrote when declining. Both are
      // transactional and go to the client's email whatever the marketing consent.
      const payload = bookingPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_BOOKING_EVENT');
      const request = await this.db.serviceRequest.findFirst({
        where: { id: payload.data.requestId, companyId: event.companyId },
        select: {
          status: true,
          bookedAt: true,
          approvalPending: true,
          convertedJobId: true,
          client: { select: { name: true, email: true } },
          property: { select: { address: true, city: true } },
          assessment: {
            select: { status: true, startAt: true, assignments: { select: { user: { select: { name: true } } } } },
          },
          company: { select: { name: true, timeZone: true } },
        },
      });
      if (!request?.bookedAt) throw new ConfigurationError('REQUEST_NOT_FOUND');
      if (!request.client.email) throw new ConfigurationError('CLIENT_EMAIL_MISSING_OR_INVALID');
      const company = request.company.name;
      if (event.type === 'request.booking_declined') {
        if (!payload.data.message) throw new ConfigurationError('INVALID_BOOKING_EVENT');
        return { to: [request.client.email], subject: `Your booking with ${company}`, text: payload.data.message };
      }
      // A confirmation queued before the booking was declined, cancelled, closed or moved off its time is not sent.
      const appointment = await this.bookedAppointment(event.companyId, request);
      const open = appointment?.job
        ? request.status === 'CONVERTED'
        : request.status === 'ASSESSMENT' && !request.approvalPending;
      if (!appointment || !open) throw new ConfigurationError('BOOKING_NOT_CONFIRMED');
      const when = bookingLabel(appointment.startAt, request.company.timeZone);
      const where = [request.property?.address, request.property?.city].filter(Boolean).join(', ');
      const what = appointment.job ? appointment.job.services : 'your on-site assessment';
      // Booking confirmation: the template names what was booked, when and where; the visit, total and how to change it follow.
      const opening = await renderTemplateWith(this.db, event.companyId, 'BOOKING_CONFIRMED', {
        client_name: request.client.name,
        company_name: company,
        appointment: `${what} for ${when}${where ? ` at ${where}` : ''}`,
      });
      return {
        to: [request.client.email],
        subject: opening.subject,
        text: [
          `${opening.body}${appointment.who ? ` ${appointment.who} will visit.` : ''}`,
          ...(appointment.job
            ? ['', `Estimated total: ${amountText(appointment.job.totalCents, appointment.job.currency)}.`]
            : []),
          '',
          `If you need to change it, reply to this email or contact ${company}.`,
        ].join('\n'),
      };
    }
    if (event.type === 'team.assignment_notice') {
      // The newly assigned members who are still assigned and active.
      const payload = teamNoticePayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_TEAM_NOTICE');
      const { kind, id, userIds } = payload.data;
      const appointment = await this.teamAppointment(event.companyId, kind, id);
      // The appointment is checked again when the email goes: still scheduled, still dated.
      if (!appointment || appointment.status !== 'SCHEDULED' || !appointment.startAt)
        throw new ConfigurationError('APPOINTMENT_NOT_SCHEDULED');
      const to = await this.teamAddresses(
        event.companyId,
        userIds.filter((userId) => appointment.assigned.includes(userId)),
      );
      if (!to.length) throw new ConfigurationError('TEAM_NOTICE_RECIPIENT_MISSING');
      const when = teamWhen(appointment.startAt, appointment.anytime, appointment.company.timeZone);
      return {
        to,
        subject: `New ${appointment.noun}: ${appointment.title}, ${when}`.slice(0, 200),
        text: [
          `You have been assigned to the ${appointment.noun} for ${appointment.clientName}.`,
          '',
          ...appointment.lines(when),
        ].join('\n'),
      };
    }
    if (event.type === 'automation.notify') {
      // Notify: the rule's message to the quote's or invoice's billing recipients.
      const payload = automationPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_AUTOMATION_EVENT');
      const { entity, entityId, subject, message } = payload.data;
      if (entity === 'QUOTE') {
        const quote = await this.db.quote.findFirst({
          where: { id: entityId, companyId: event.companyId },
          select: {
            number: true,
            propertyId: true,
            client: { select: billingClientSelect(event.companyId) },
            company: { select: { name: true, quoteAsEstimate: true } },
          },
        });
        if (!quote || quote.client.companyId !== event.companyId) throw new ConfigurationError('QUOTE_NOT_FOUND');
        return {
          to: this.recipients(quote.client, quote.propertyId),
          subject,
          text: `${message}\n\nAbout ${quoteWords(quote.company.quoteAsEstimate).one} #${quote.number} from ${quote.company.name}.`,
        };
      }
      const invoice = await this.db.invoice.findFirst({
        where: { id: entityId, companyId: event.companyId },
        select: {
          number: true,
          ...invoiceScopeSelect,
          client: { select: billingClientSelect(event.companyId) },
          company: { select: { name: true } },
        },
      });
      if (!invoice || invoice.client.companyId !== event.companyId) throw new ConfigurationError('INVOICE_NOT_FOUND');
      return {
        to: this.recipients(invoice.client, invoicePropertyScope(invoice)),
        subject,
        text: `${message}\n\nAbout invoice #${invoice.number} from ${invoice.company.name}.`,
      };
    }
    if (event.type === 'note.files_export_requested') {
      const payload = noteExportPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_NOTE_EXPORT_EVENT');
      if (!this.emailFiles) throw new ConfigurationError('EMAIL_ATTACHMENTS_UNAVAILABLE');
      // Only to the person who asked, at their sign-in address now, while they still have access.
      const user = await this.db.user.findFirst({
        where: { id: payload.data.userId, companyId: event.companyId },
        select: { email: true, active: true },
      });
      if (!user?.active) throw new ConfigurationError('USER_INACTIVE');
      const archive = await this.emailFiles.exportArchive(
        event.companyId,
        payload.data.noteId,
        payload.data.attachmentIds,
      );
      if (!archive) throw new ConfigurationError('NOTE_FILES_UNAVAILABLE');
      const leftOut = archive.leftOut
        ? `\n${archive.leftOut === 1 ? '1 file was' : `${archive.leftOut} files were`} removed from the note since you asked and ${archive.leftOut === 1 ? 'is' : 'are'} left out.`
        : '';
      return {
        to: [user.email],
        subject: `Files from a note on ${archive.place}`,
        text: `${archive.count} files from your note on ${archive.place} are attached as a ZIP.${leftOut}\nYou asked for this export in Open Fieldwork; it was sent only to you.`,
        attachments: [archive.attachment],
      };
    }
    if (event.type === 'checklist.report_email_requested') {
      const payload = checklistReportPayload.safeParse(event.payload);
      if (!payload.success) throw new ConfigurationError('INVALID_CHECKLIST_REPORT_EVENT');
      // Only to the person who asked, at their sign-in address now, while they are still active.
      const user = await this.db.user.findFirst({
        where: { id: payload.data.userId, companyId: event.companyId },
        select: { email: true, active: true },
      });
      if (!user?.active) throw new ConfigurationError('USER_INACTIVE');
      const { templateName, rows, fromDay, throughDay, fileName, csv } = payload.data;
      const range = fromDay === throughDay ? `on ${fromDay}` : `from ${fromDay} through ${throughDay}`;
      return {
        to: [user.email],
        subject: `Checklist report: ${templateName}`,
        text: `The ${templateName} checklist report (${rows} saved ${rows === 1 ? 'response' : 'responses'}, appointments ${range}) is attached as a CSV.\nYou asked for this export in Open Fieldwork; it was sent only to you.`,
        attachments: [
          { filename: fileName, content: Buffer.from(csv, 'utf8'), contentType: 'text/csv', stored: true as const },
        ],
      };
    }
    throw new ConfigurationError('UNSUPPORTED_EVENT_TYPE');
  }
}
