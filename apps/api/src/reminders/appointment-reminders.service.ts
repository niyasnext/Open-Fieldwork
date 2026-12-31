import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OutboxEvent, Prisma } from '@prisma/client';
import { Actor, office } from '../common/access';
import { enqueue, PrismaService, record } from '../common/prisma';
import { cutText } from '../common/text';
import { parse } from '../common/validation';
import {
  APPOINTMENT_HORIZON_DAYS,
  AppointmentKind,
  AppointmentRule,
  AppointmentRules,
  appointmentRecipients,
  appointmentRulesInput,
  appointmentSettingsInput,
  appointmentTokens,
  appointmentValues,
  chooseDueSlots,
  defaultAppointmentRules,
  localParts,
  manualReminderInput,
  reminderDueAt,
  renderAppointmentTemplate,
} from './appointment-policy';
import { dated, upcoming } from '../scheduling/visit-schedule';
import { isDelivered, type DeliveredStatus } from '../communications/delivery-status';

type Tx = Prisma.TransactionClient;
const contactSelect = {
  id: true,
  email: true,
  active: true,
  appointmentRemindersEnabled: true,
  properties: { select: { propertyId: true } },
} as const;
const clientSelect = (companyId: string) =>
  ({
    name: true,
    email: true,
    appointmentRemindersEnabled: true,
    contacts: { where: { companyId }, select: contactSelect, orderBy: { createdAt: 'asc' as const } },
  }) as const;
const propertySelect = { address: true, city: true } as const;
const sentSlots = {
  appointmentReminders: { where: { manual: false }, select: { slot: true, appointmentStartAt: true } },
} as const;
const visitInclude = (companyId: string) =>
  ({
    job: {
      select: {
        title: true,
        propertyId: true,
        property: { select: propertySelect },
        client: { select: clientSelect(companyId) },
      },
    },
    ...sentSlots,
  }) as const;
const assessmentInclude = (companyId: string) =>
  ({
    request: {
      select: {
        title: true,
        approvalPending: true,
        propertyId: true,
        property: { select: propertySelect },
        client: { select: clientSelect(companyId) },
      },
    },
    ...sentSlots,
  }) as const;
const historySelect = {
  id: true,
  slot: true,
  manual: true,
  appointmentStartAt: true,
  dueAt: true,
  state: true,
  reason: true,
  recipients: true,
  subject: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** One appointment in the shape the reminder rules need, whatever its kind. */
/** An anytime visit spans its day; unscheduled visits have no reminders. */
type Appointment = {
  kind: AppointmentKind;
  id: string;
  status: string;
  startAt: Date;
  endAt: Date;
  anytime: boolean;
  propertyId: string | null;
  address: string | null;
  jobTitle: string | null;
  client: Prisma.ClientGetPayload<{ select: ReturnType<typeof clientSelect> }>;
  sent: { slot: number; appointmentStartAt: Date }[];
  /** An online booking the company has not accepted yet. */
  approvalPending?: boolean;
};
const address = (property: { address: string; city: string | null } | null) =>
  property ? [property.address, property.city].filter(Boolean).join(', ') : null;

const rulesFor = (rules: AppointmentRules, kind: AppointmentKind) =>
  kind === 'VISIT' ? rules.visit : rules.assessment;
/** The reminder slots of an appointment to send and to skip now; those already used for this start are left out. */
function dueSlots(
  appointment: Pick<Appointment, 'startAt' | 'endAt' | 'anytime' | 'sent'>,
  rules: AppointmentRule[],
  timeZone: string,
  now: Date,
) {
  const candidates = rules
    .filter(
      (rule) =>
        rule.enabled &&
        !appointment.sent.some(
          (sent) => sent.slot === rule.slot && sent.appointmentStartAt.getTime() === appointment.startAt.getTime(),
        ),
    )
    .flatMap((rule) => {
      const dueAt = reminderDueAt(
        appointment.startAt,
        rule,
        timeZone,
        appointment.anytime ? appointment.endAt : undefined,
      );
      return dueAt ? [{ slot: rule.slot, dueAt }] : [];
    });
  return chooseDueSlots(candidates, now);
}

@Injectable()
export class AppointmentRemindersService {
  private readonly logger = new Logger(AppointmentRemindersService.name);
  constructor(private readonly db: PrismaService) {}

  private async settingsRow(tx: Tx, companyId: string) {
    return (
      (await tx.appointmentReminderSettings.findUnique({ where: { companyId } })) ??
      tx.appointmentReminderSettings.create({
        data: { companyId, rules: defaultAppointmentRules() as unknown as Prisma.InputJsonValue },
      })
    );
  }
  private rules(row: { rules: Prisma.JsonValue }) {
    const parsed = appointmentRulesInput.safeParse(row.rules);
    return parsed.success ? parsed.data : defaultAppointmentRules();
  }

  async settings(actor: Actor) {
    office(actor);
    return this.db.serial(async (tx) => {
      const [row, company] = await Promise.all([
        this.settingsRow(tx, actor.companyId),
        tx.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: { timeZone: true } }),
      ]);
      return {
        version: row.version,
        timeZone: company.timeZone,
        ...this.rules(row),
        tokens: appointmentTokens,
        channel: 'EMAIL',
        capabilities: { canEdit: actor.role === 'ADMIN' },
      };
    });
  }

  async editSettings(actor: Actor, body: unknown) {
    office(actor);
    if (actor.role !== 'ADMIN') throw new ForbiddenException('Only administrators change appointment reminders');
    const { version, ...rules } = parse(appointmentSettingsInput, body);
    return this.db
      .serial(async (tx) => {
        const row = await this.settingsRow(tx, actor.companyId);
        if (row.version !== version)
          throw new ConflictException('Appointment reminder settings changed; reload and try again');
        await tx.appointmentReminderSettings.update({
          where: { id: row.id },
          data: { version: row.version + 1, rules: rules as unknown as Prisma.InputJsonValue },
        });
        await record(tx, actor, 'appointment_reminders.settings_updated', 'company', actor.companyId, {
          version: row.version + 1,
        });
        return null;
      })
      .then(() => this.settings(actor));
  }

  private async appointment(
    tx: Tx,
    companyId: string,
    kind: AppointmentKind,
    id: string,
  ): Promise<Appointment | null | 'UNSCHEDULED'> {
    if (kind === 'VISIT') {
      const visit = await tx.visit.findFirst({ where: { id, companyId }, include: visitInclude(companyId) });
      if (visit && !dated(visit)) return 'UNSCHEDULED';
      return (
        visit && {
          kind,
          id: visit.id,
          status: visit.status,
          startAt: visit.startAt!,
          endAt: visit.endAt!,
          anytime: visit.anytime,
          propertyId: visit.job.propertyId,
          address: address(visit.job.property),
          jobTitle: visit.job.title,
          client: visit.job.client,
          sent: visit.appointmentReminders,
        }
      );
    }
    const assessment = await tx.requestAssessment.findFirst({
      where: { id, companyId },
      include: assessmentInclude(companyId),
    });
    // An unscheduled assessment ("Schedule later") has nothing to remind about yet.
    if (assessment && !dated(assessment)) return 'UNSCHEDULED';
    return (
      assessment && {
        kind,
        id: assessment.id,
        status: assessment.status,
        startAt: assessment.startAt!,
        endAt: assessment.endAt!,
        anytime: assessment.anytime,
        propertyId: assessment.request.propertyId,
        address: address(assessment.request.property),
        jobTitle: assessment.request.title,
        client: assessment.request.client,
        sent: assessment.appointmentReminders,
        approvalPending: assessment.request.approvalPending,
      }
    );
  }

  private message(
    rule: Pick<AppointmentRule, 'subject' | 'body'>,
    appointment: Appointment,
    companyName: string,
    timeZone: string,
    formats: { dateFormat?: string | null; timeFormat?: string | null } = {},
  ) {
    const values = appointmentValues({
      companyName,
      clientName: appointment.client.name,
      kind: appointment.kind,
      startAt: appointment.startAt,
      endAt: appointment.endAt,
      anytime: appointment.anytime,
      timeZone,
      ...formats,
      address: appointment.address,
      jobTitle: appointment.jobTitle,
    });
    // A template can come out empty (only {{property_address}}, and no address): the built-in text takes its place.
    const standard = defaultAppointmentRules()[appointment.kind === 'VISIT' ? 'visit' : 'assessment'][0];
    const fill = (field: 'subject' | 'body', max: number) => {
      const text = renderAppointmentTemplate(rule[field], values);
      return cutText(text.trim() ? text : renderAppointmentTemplate(standard[field], values), max);
    };
    return { subject: fill('subject', 200), body: fill('body', 5000) };
  }

  /** Planned and past reminders for one appointment; the plan is derived from the current settings and start time. */
  async detail(actor: Actor, kind: AppointmentKind, id: string, now = new Date()) {
    office(actor);
    return this.db.serial(async (tx) => {
      const appointment = await this.appointment(tx, actor.companyId, kind, id);
      if (!appointment) throw new NotFoundException('Appointment not found');
      if (appointment === 'UNSCHEDULED')
        throw new ConflictException(`Schedule this ${kind === 'VISIT' ? 'visit' : 'assessment'} to plan its reminders`);
      const [row, company, history, confirmation] = await Promise.all([
        this.settingsRow(tx, actor.companyId),
        tx.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: { timeZone: true } }),
        tx.appointmentReminder.findMany({
          where: { companyId: actor.companyId, ...(kind === 'VISIT' ? { visitId: id } : { assessmentId: id }) },
          select: historySelect,
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
        kind === 'VISIT'
          ? tx.visit.findUniqueOrThrow({ where: { id }, select: { clientConfirmedAt: true } })
          : tx.requestAssessment.findUniqueOrThrow({ where: { id }, select: { clientConfirmedAt: true } }),
      ]);
      const rules = this.rules(row)[kind === 'VISIT' ? 'visit' : 'assessment'];
      const scheduled = appointment.status === 'SCHEDULED' && upcoming(appointment, now);
      const planned = rules.map((rule) => {
        const dueAt = reminderDueAt(
          appointment.startAt,
          rule,
          company.timeZone,
          appointment.anytime ? appointment.endAt : undefined,
        );
        const existing = history.find(
          (item) =>
            !item.manual &&
            item.slot === rule.slot &&
            item.appointmentStartAt.getTime() === appointment.startAt.getTime(),
        );
        const state = existing
          ? existing.state
          : !rule.enabled
            ? 'DISABLED'
            : !dueAt
              ? 'NOT_BEFORE_START'
              : !scheduled
                ? 'NOT_SCHEDULED'
                : 'UPCOMING';
        return {
          slot: rule.slot,
          enabled: rule.enabled,
          dueAt,
          dueLocal: dueAt
            ? `${localParts(dueAt, company.timeZone).date} ${localParts(dueAt, company.timeZone).time}`
            : null,
          state,
        };
      });
      return {
        kind,
        id,
        status: appointment.status,
        startAt: appointment.startAt,
        anytime: appointment.anytime,
        timeZone: company.timeZone,
        recipients: appointmentRecipients(appointment.client, appointment.propertyId),
        planned,
        history,
        clientConfirmedAt: confirmation.clientConfirmedAt,
        capabilities: { canSendManual: actor.role === 'ADMIN' && scheduled },
      };
    });
  }

  /** Administrators can send a reminder from an incomplete appointment, in addition to automatic ones. */
  async sendManual(actor: Actor, kind: AppointmentKind, id: string, body: unknown, now = new Date()) {
    office(actor);
    if (actor.role !== 'ADMIN') throw new ForbiddenException('Only administrators send manual reminders');
    const input = parse(manualReminderInput, body ?? {});
    return this.db.serial(async (tx) => {
      const appointment = await this.appointment(tx, actor.companyId, kind, id);
      if (!appointment) throw new NotFoundException('Appointment not found');
      if (appointment === 'UNSCHEDULED' || appointment.status !== 'SCHEDULED' || !upcoming(appointment, now))
        throw new ConflictException('Reminders are sent only for upcoming scheduled appointments');
      const recipients = appointmentRecipients(appointment.client, appointment.propertyId);
      if (!recipients.length) throw new ConflictException('No client or contact address accepts appointment reminders');
      const [row, company] = await Promise.all([
        this.settingsRow(tx, actor.companyId),
        tx.company.findUniqueOrThrow({
          where: { id: actor.companyId },
          select: { name: true, timeZone: true, dateFormat: true, timeFormat: true },
        }),
      ]);
      const template = this.rules(row)[kind === 'VISIT' ? 'visit' : 'assessment'][0];
      const message = this.message(
        { subject: input.subject ?? template.subject, body: input.body ?? template.body },
        appointment,
        company.name,
        company.timeZone,
        company,
      );
      const event = await enqueue(tx, actor.companyId, 'appointment.reminder', {});
      const reminder = await tx.appointmentReminder.create({
        data: {
          companyId: actor.companyId,
          kind,
          ...(kind === 'VISIT' ? { visitId: id } : { assessmentId: id }),
          slot: 0,
          manual: true,
          appointmentStartAt: appointment.startAt,
          timeZone: company.timeZone,
          state: 'QUEUED',
          recipients,
          ...message,
          outboxId: event.id,
          sentById: actor.id,
        },
        select: historySelect,
      });
      await tx.outboxEvent.update({ where: { id: event.id }, data: { payload: { reminderId: reminder.id } } });
      await record(tx, actor, 'appointment.reminder_sent', kind === 'VISIT' ? 'visit' : 'assessment', id, {
        reminderId: reminder.id,
        manual: true,
        recipients: recipients.length,
      });
      return reminder;
    });
  }

  /**
   * Queue the automatic reminders that are due now for upcoming scheduled appointments. Each slot sends at most once per
   * appointment start; the unique key also protects against concurrent workers. Every appointment has its own
   * transaction, so one that fails is logged and the others are still reminded.
   */
  async dispatchOnce(now = new Date(), companyId?: string) {
    const settings = await this.db.appointmentReminderSettings.findMany({
      where: companyId ? { companyId } : {},
      select: { companyId: true, rules: true, company: { select: { timeZone: true } } },
    });
    let created = 0;
    for (const row of settings)
      for (const { kind, id } of await this.dueAppointments(row, now))
        try {
          created += await this.db.serial((tx) => this.dispatchAppointment(tx, row.companyId, kind, id, now));
        } catch (error) {
          this.logger.warn(
            `No reminder queued for ${kind.toLowerCase()} ${id}: ${error instanceof Error ? error.name : 'unknown error'}`,
          );
        }
    return created;
  }

  /** The upcoming appointments of one company with a reminder that is due and not sent yet. */
  private async dueAppointments(
    settings: { companyId: string; rules: Prisma.JsonValue; company: { timeZone: string } },
    now: Date,
  ) {
    const rules = this.rules(settings);
    // This runs every few seconds, so it reads no further ahead than the earliest enabled reminder can be due.
    const lead = Math.max(
      0,
      ...[...rules.visit, ...rules.assessment].map((rule) => (rule.enabled ? rule.daysBefore : 0)),
    );
    const horizon = new Date(now.getTime() + Math.min(lead + 2, APPOINTMENT_HORIZON_DAYS) * 86_400_000);
    // An anytime visit or assessment stays upcoming until its day ends; unscheduled ones never match.
    const where = {
      companyId: settings.companyId,
      status: 'SCHEDULED' as const,
      OR: [
        { anytime: false, startAt: { gt: now, lte: horizon } },
        { anytime: true, endAt: { gt: now }, startAt: { lte: horizon } },
      ],
    };
    const select = { id: true, startAt: true, endAt: true, anytime: true, ...sentSlots } as const;
    const orderBy = { startAt: 'asc' as const };
    const due = (kind: AppointmentKind, rows: Prisma.VisitGetPayload<{ select: typeof select }>[]) =>
      rows
        .filter(dated)
        .filter(
          (row) =>
            dueSlots({ ...row, sent: row.appointmentReminders }, rulesFor(rules, kind), settings.company.timeZone, now)
              .send,
        )
        .map((row) => ({ kind, id: row.id }));
    return [
      ...(rules.visit.some((rule) => rule.enabled)
        ? due('VISIT', await this.db.visit.findMany({ where, select, orderBy }))
        : []),
      // A booking awaiting approval is not confirmed, so its client gets no reminders until it is accepted.
      ...(rules.assessment.some((rule) => rule.enabled)
        ? due(
            'ASSESSMENT',
            await this.db.requestAssessment.findMany({
              where: { ...where, request: { approvalPending: false } },
              select,
              orderBy,
            }),
          )
        : []),
    ];
  }

  /** Read again inside the transaction: the appointment or the settings may have changed since it was listed. */
  private async dispatchAppointment(tx: Tx, companyId: string, kind: AppointmentKind, id: string, now: Date) {
    const [row, company, appointment] = await Promise.all([
      this.settingsRow(tx, companyId),
      tx.company.findUniqueOrThrow({
        where: { id: companyId },
        select: { name: true, timeZone: true, dateFormat: true, timeFormat: true },
      }),
      this.appointment(tx, companyId, kind, id),
    ]);
    if (
      !appointment ||
      appointment === 'UNSCHEDULED' ||
      appointment.status !== 'SCHEDULED' ||
      appointment.approvalPending ||
      !upcoming(appointment, now)
    )
      return 0;
    const kindRules = rulesFor(this.rules(row), kind);
    const { send, skip } = dueSlots(appointment, kindRules, company.timeZone, now);
    if (!send) return 0;
    const target = appointment.kind === 'VISIT' ? { visitId: appointment.id } : { assessmentId: appointment.id };
    const base = {
      companyId,
      kind: appointment.kind,
      ...target,
      manual: false,
      appointmentStartAt: appointment.startAt,
      timeZone: company.timeZone,
      configVersion: row.version,
    };
    for (const older of skip) {
      const rule = kindRules.find((item) => item.slot === older.slot)!;
      await tx.appointmentReminder.create({
        data: {
          ...base,
          slot: older.slot,
          dueAt: older.dueAt,
          state: 'SKIPPED',
          reason: 'OLDER_MISSED_SLOT',
          recipients: [],
          ...this.message(rule, appointment, company.name, company.timeZone, company),
        },
      });
    }
    const rule = kindRules.find((item) => item.slot === send.slot)!;
    const message = this.message(rule, appointment, company.name, company.timeZone, company);
    const recipients = appointmentRecipients(appointment.client, appointment.propertyId);
    if (!recipients.length) {
      await tx.appointmentReminder.create({
        data: {
          ...base,
          slot: send.slot,
          dueAt: send.dueAt,
          state: 'SKIPPED',
          reason: 'NO_ELIGIBLE_RECIPIENTS',
          recipients: [],
          ...message,
        },
      });
    } else {
      const event = await enqueue(tx, companyId, 'appointment.reminder', {});
      const reminder = await tx.appointmentReminder.create({
        data: {
          ...base,
          slot: send.slot,
          dueAt: send.dueAt,
          state: 'QUEUED',
          recipients,
          ...message,
          outboxId: event.id,
        },
      });
      await tx.outboxEvent.update({ where: { id: event.id }, data: { payload: { reminderId: reminder.id } } });
    }
    return skip.length + 1;
  }

  /**
   * Called by the outbox worker before delivery. The appointment must still be scheduled, upcoming and at the start
   * the reminder was written for (cancels reminders tied to an old time); recipients who opted out since are dropped.
   */
  async authorize(event: OutboxEvent, leaseToken: string, now = new Date()) {
    return this.db.serial(async (tx) => {
      const reminder = await tx.appointmentReminder.findFirst({
        where: { outboxId: event.id, companyId: event.companyId },
      });
      if (!reminder) throw new Error('APPOINTMENT_REMINDER_NOT_FOUND');
      const appointment = await this.appointment(
        tx,
        event.companyId,
        reminder.kind as AppointmentKind,
        (reminder.visitId ?? reminder.assessmentId)!,
      );
      const current =
        appointment && appointment !== 'UNSCHEDULED'
          ? appointmentRecipients(appointment.client, appointment.propertyId).map((email) => email.toLowerCase())
          : [];
      const recipients = (reminder.recipients as string[]).filter((email) => current.includes(email.toLowerCase()));
      const reason =
        reminder.state !== 'QUEUED'
          ? 'NOT_QUEUED'
          : appointment === 'UNSCHEDULED'
            ? 'RESCHEDULED'
            : !appointment || appointment.status !== 'SCHEDULED'
              ? 'APPOINTMENT_CLOSED'
              : appointment.startAt.getTime() !== reminder.appointmentStartAt.getTime()
                ? 'RESCHEDULED'
                : !upcoming(appointment, now)
                  ? 'APPOINTMENT_STARTED'
                  : !recipients.length
                    ? 'NO_ELIGIBLE_RECIPIENTS'
                    : null;
      if (reason) {
        if (reminder.state === 'QUEUED')
          await tx.appointmentReminder.update({ where: { id: reminder.id }, data: { state: 'CANCELED', reason } });
        await tx.outboxEvent.updateMany({
          where: { id: event.id, leaseToken },
          data: { status: 'CANCELED', leaseToken: null, leaseUntil: null, lastError: reason, processedAt: now },
        });
        return null;
      }
      return { to: recipients, subject: reminder.subject, text: reminder.body };
    });
  }

  /** Record the transport outcome on the reminder (a pending retry stays queued). */
  async finished(
    event: OutboxEvent,
    status: DeliveredStatus | 'FAILED' | 'PENDING' | 'NEEDS_CONFIGURATION',
    error: string | null,
  ) {
    if (status === 'PENDING') return;
    await this.db.appointmentReminder.updateMany({
      where: { outboxId: event.id, state: 'QUEUED' },
      data: {
        state: isDelivered(status) ? status : 'FAILED',
        reason: isDelivered(status) ? null : (error ?? status).slice(0, 60),
      },
    });
  }

  /** Reminders whose email ran out of attempts while a worker held it have failed too, so staff see it. */
  async expired(tx: Tx, reason: string) {
    await tx.$executeRaw`UPDATE "AppointmentReminder" r SET state = 'FAILED', reason = ${reason}, "updatedAt" = ${new Date()}
      FROM "OutboxEvent" e
      WHERE e.id = r."outboxId" AND r.state = 'QUEUED' AND e.status = 'FAILED' AND e."lastError" = ${reason}`;
  }

  /** A failed reminder may be retried by staff while its appointment still qualifies. */
  async validateRetry(tx: Tx, event: OutboxEvent) {
    const reminder = await tx.appointmentReminder.findFirst({
      where: { outboxId: event.id, companyId: event.companyId },
    });
    // Only a stopped email is retried, so a reminder still marked as queued has failed as well.
    if (!reminder || !['FAILED', 'QUEUED'].includes(reminder.state))
      throw new ConflictException('This reminder no longer permits retry');
    await tx.appointmentReminder.update({ where: { id: reminder.id }, data: { state: 'QUEUED', reason: null } });
  }
}
