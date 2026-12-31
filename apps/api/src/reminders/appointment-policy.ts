import { z } from 'zod';
import { contactCoversProperties } from '../crm/contact-policy';
import { resolveReminderLocalTime } from './reminder-policy';
import { dateLocale, hourCycle } from '../operations/company-settings';

/**
 * Assessment and visit reminders. Up to two scheduled email reminders per appointment kind, timed
 * relative to the appointment or at a time of day, in the company time zone. Reminders are created when due and keyed
 * to the appointment start they were planned for, so a rescheduled appointment only gets reminders for its new time.
 * Delivery is by email; there are no text messages.
 */
export const appointmentKinds = ['VISIT', 'ASSESSMENT'] as const;
export type AppointmentKind = (typeof appointmentKinds)[number];
export const appointmentTokens = [
  'company_name',
  'client_name',
  'appointment_type',
  'appointment_date',
  'appointment_time',
  'end_time',
  'property_address',
  'job_title',
] as const;
export type AppointmentToken = (typeof appointmentTokens)[number];
export const APPOINTMENT_HORIZON_DAYS = 15;

const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
const variable = /\{\{\s*([a-z_]+)\s*\}\}/g;
const unknownTokens = (value: string) =>
  [...new Set([...value.matchAll(variable)].map((match) => match[1]))].filter(
    (token) => !(appointmentTokens as readonly string[]).includes(token),
  );
/** Braces left beside the variables ({{Client_Name}}, {client_name}) would reach the client as they are. */
const strayBrace = (value: string) => /[{}]/.test(value.replace(variable, ''));
const strayMessage = (label: string) => `${label}: write variables as {{client_name}}, in lower case`;
const unknownMessage = (label: string, unknown: string[]) =>
  `${label} uses an unknown variable: ${unknown.map((token) => `{{${token}}}`).join(', ')}`;
// Messages name the field and the variable, because validation errors are reported per settings group.
const template = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .superRefine((value, ctx) => {
      const unknown = unknownTokens(value);
      if (unknown.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: unknownMessage(label, unknown) });
      else if (strayBrace(value)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: strayMessage(label) });
    });
const slotRule = z
  .object({
    slot: z.union([z.literal(1), z.literal(2)]),
    enabled: z.boolean(),
    daysBefore: z.number().int().min(0).max(14),
    at: z.union([z.literal('APPOINTMENT_TIME'), z.string().regex(clock, 'Use HH:mm')]),
    subject: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => !/[\r\n]/.test(value), 'One line only'),
    body: z.string().trim().min(1).max(5000),
  })
  .strict()
  .superRefine((rule, ctx) => {
    for (const [field, label] of [
      ['subject', 'subject'],
      ['body', 'message'],
    ] as const) {
      const unknown = unknownTokens(rule[field]);
      if (unknown.length)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: unknownMessage(`Reminder ${rule.slot} ${label}`, unknown),
        });
    }
  });
export type AppointmentRule = z.infer<typeof slotRule>;
const slots = z
  .array(slotRule)
  .length(2)
  .refine((rules) => rules[0].slot === 1 && rules[1].slot === 2, 'Slots 1 and 2 in order');
export const appointmentRulesInput = z.object({ visit: slots, assessment: slots }).strict();
export type AppointmentRules = z.infer<typeof appointmentRulesInput>;
/** What an administrator saves. Settings saved before stray braces were refused still read as appointmentRulesInput. */
export const appointmentSettingsInput = appointmentRulesInput
  .extend({ version: z.number().int().min(1) })
  .strict()
  .superRefine((input, ctx) => {
    for (const kind of ['visit', 'assessment'] as const)
      input[kind].forEach((rule, index) => {
        for (const [field, label] of [
          ['subject', 'subject'],
          ['body', 'message'],
        ] as const)
          if (strayBrace(rule[field]))
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [kind, index, field],
              message: strayMessage(`Reminder ${rule.slot} ${label}`),
            });
      });
  });
export const manualReminderInput = z
  .object({
    subject: template(200, 'Subject')
      .refine((value) => !/[\r\n]/.test(value), 'One line only')
      .optional(),
    body: template(5000, 'Message').optional(),
  })
  .strict();

const rule = (slot: 1 | 2, kind: 'visit' | 'assessment', daysBefore: number, at: string): AppointmentRule => ({
  slot,
  enabled: false,
  daysBefore,
  at,
  subject: `Reminder: your ${kind} on {{appointment_date}}`,
  body: `Hi {{client_name}},\n\nThis is a reminder that {{company_name}} has your ${kind} scheduled for {{appointment_date}} at {{appointment_time}}{{property_address}}.\n\nIf you need to make a change, please contact us.`,
});
/** Disabled by default; slot 1 the day before at the appointment time, slot 2 on the day at 08:00. */
export const defaultAppointmentRules = (): AppointmentRules => ({
  visit: [rule(1, 'visit', 1, 'APPOINTMENT_TIME'), rule(2, 'visit', 0, '08:00')],
  assessment: [rule(1, 'assessment', 1, 'APPOINTMENT_TIME'), rule(2, 'assessment', 0, '08:00')],
});

/** Local calendar date (YYYY-MM-DD) and wall-clock time (HH:mm) of an instant in a time zone. */
export function localParts(instant: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}
const minusDays = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() - days);
  return value.toISOString().slice(0, 10);
};

/** When a rule sends for an appointment: N local days before, at the appointment's clock time or a set time. Null when that is not before the start. */
/** An anytime visit has no clock time; "at the appointment time" means this time of its day. */
export const ANYTIME_REMINDER_TIME = '08:00';
/**
 * For an anytime visit pass its day end: reminders use ANYTIME_REMINDER_TIME for "at the appointment time" and may
 * send until the day ends.
 */
export function reminderDueAt(
  startAt: Date,
  rule: Pick<AppointmentRule, 'daysBefore' | 'at'>,
  timeZone: string,
  anytimeEnd?: Date,
) {
  const local = localParts(startAt, timeZone);
  const at = rule.at === 'APPOINTMENT_TIME' ? (anytimeEnd ? ANYTIME_REMINDER_TIME : local.time) : rule.at;
  const dueAt = resolveReminderLocalTime(minusDays(local.date, rule.daysBefore), at, timeZone);
  return dueAt.getTime() < (anytimeEnd ?? startAt).getTime() ? dueAt : null;
}

/**
 * Which due slots to act on now. A reminder that should already have gone out is sent right away (late bookings or
 * new schedules); when several are overdue, only the latest is sent and the older ones are skipped.
 */
export function chooseDueSlots(candidates: { slot: number; dueAt: Date }[], now: Date) {
  const due = candidates
    .filter((candidate) => candidate.dueAt.getTime() <= now.getTime())
    .sort((a, b) => b.dueAt.getTime() - a.dueAt.getTime() || b.slot - a.slot);
  return { send: due[0] ?? null, skip: due.slice(1) };
}

type Contact = {
  id: string;
  email: string | null;
  active: boolean;
  appointmentRemindersEnabled: boolean;
  properties: { propertyId: string }[];
};
/** The client's primary address and active contacts covering the appointment's property, each unless opted out. */
export function appointmentRecipients(
  client: { email: string | null; appointmentRemindersEnabled: boolean; contacts: Contact[] },
  propertyId: string | null,
) {
  const valid = (email: string | null): email is string => !!email && z.string().email().safeParse(email).success;
  const emails = [
    ...(client.appointmentRemindersEnabled && valid(client.email) ? [client.email] : []),
    ...client.contacts
      .filter(
        (contact) =>
          contact.active &&
          contact.appointmentRemindersEnabled &&
          valid(contact.email) &&
          contactCoversProperties(contact, propertyId),
      )
      .map((contact) => contact.email as string),
  ];
  const unique = new Map<string, string>();
  for (const email of emails)
    if (!unique.has(email.trim().toLowerCase())) unique.set(email.trim().toLowerCase(), email.trim());
  return [...unique.values()];
}

/** Plain-text rendering; unknown variables are refused when templates are saved. */
export function renderAppointmentTemplate(text: string, values: Record<AppointmentToken, string>) {
  return text.replace(variable, (match, token: string) =>
    token in values ? values[token as AppointmentToken] : match,
  );
}
/** dateFormat/timeFormat follow the company regional settings (US month-first and the locale clock by default). */
export function appointmentValues(input: {
  companyName: string;
  clientName: string;
  kind: AppointmentKind;
  startAt: Date;
  endAt: Date;
  anytime?: boolean;
  timeZone: string;
  dateFormat?: string | null;
  timeFormat?: string | null;
  address: string | null;
  jobTitle: string | null;
}): Record<AppointmentToken, string> {
  const date = new Intl.DateTimeFormat(dateLocale(input.dateFormat, 'en-US'), {
    timeZone: input.timeZone,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(input.startAt);
  const time = (value: Date) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: input.timeZone,
      hour: 'numeric',
      minute: '2-digit',
      hourCycle: hourCycle(input.timeFormat),
    }).format(value);
  return {
    company_name: input.companyName,
    client_name: input.clientName,
    appointment_type: input.kind === 'VISIT' ? 'visit' : 'assessment',
    // An anytime visit has a date but no time.
    appointment_date: date,
    appointment_time: input.anytime ? 'any time' : time(input.startAt),
    end_time: input.anytime ? 'the end of the day' : time(input.endAt),
    property_address: input.address ? ` at ${input.address}` : '',
    job_title: input.jobTitle ?? '',
  };
}
