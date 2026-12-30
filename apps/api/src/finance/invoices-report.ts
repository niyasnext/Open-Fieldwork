import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { id, parse } from '../common/validation';
import { recipientEmails } from '../crm/client-communications';
import { customValueText } from '../operations/custom-fields';
import { invoiceOverdue } from '../operations/document-settings';
import { calendarDate } from '../time/time-input';
import { addDays, localDate, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * Every invoice with its client, addresses, dates, team, jobs, status, lines and amounts, filtered by client and by a
 * created, issued, due or paid date range, with chosen columns and a CSV. For office users with the Reports
 * permission (which needs Show pricing) who view invoices, and administrators.
 */
export const DATE_FIELDS = ['CREATED', 'ISSUED', 'DUE', 'PAID'] as const;
export const MAX_REPORT_INVOICES = 5000;
/** The overview's invoice types ("Invoice and Payment Reports": click a type to filter; Bad debt is the Bad debt report). */
export const STATUS_GROUPS = ['DRAFT', 'AWAITING_PAYMENT', 'PAST_DUE', 'PAID', 'BAD_DEBT', 'VOID'] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number];
export const invoicesReportQuery = z
  .object({
    dateField: z.enum(DATE_FIELDS).default('CREATED'),
    // Both dates, or neither for all time.
    from: calendarDate.optional(),
    to: calendarDate.optional(),
    clientId: id.optional(),
    status: z.enum(STATUS_GROUPS).optional(),
  })
  .strict();
export const invoicesCsvQuery = invoicesReportQuery.extend({ columns: z.string().max(4000).optional() }).strict();

/** The fixed Invoice # column comes first; the rest can be chosen. Invoice custom fields follow as `custom:<id>`. */
export const invoiceReportColumns = [
  { key: 'clientName', label: 'Client name' },
  { key: 'clientEmail', label: 'Client email' },
  { key: 'sentTo', label: 'Sent to' },
  { key: 'billingAddress', label: 'Billing address' },
  { key: 'serviceStreet', label: 'Service street' },
  { key: 'serviceCity', label: 'Service city' },
  { key: 'servicePostalCode', label: 'Service postal code' },
  { key: 'subject', label: 'Subject' },
  { key: 'createdDate', label: 'Created date' },
  { key: 'issuedDate', label: 'Issued date' },
  { key: 'dueDate', label: 'Due date' },
  { key: 'paidDate', label: 'Marked paid date' },
  { key: 'daysToPaid', label: 'Days to paid' },
  { key: 'visitsAssignedTo', label: 'Visits assigned to' },
  { key: 'jobNumbers', label: 'Job #s' },
  { key: 'status', label: 'Status' },
  { key: 'lineItems', label: 'Line items' },
  { key: 'total', label: 'Total' },
  { key: 'balance', label: 'Balance' },
  { key: 'taxPercent', label: 'Tax (%)' },
  { key: 'deposit', label: 'Deposit' },
  { key: 'discount', label: 'Discount' },
  { key: 'taxAmount', label: 'Tax amount' },
] as const;
export type InvoiceReportColumn = (typeof invoiceReportColumns)[number]['key'];

export const statusLabels: Record<string, string> = {
  DRAFT: 'Draft',
  ISSUED: 'Awaiting payment',
  PARTIALLY_PAID: 'Partially paid',
  PAID: 'Paid',
  VOID: 'Void',
  BAD_DEBT: 'Bad debt',
};
/** Awaiting payment or partially paid past the due date reads "Past due". */
export function statusLabel(
  invoice: { status: string; dueAt: Date | null; totalCents: number; paidCents: number },
  now: Date,
  timeZone: string,
) {
  return invoiceOverdue(invoice, now, timeZone) ? 'Past due' : (statusLabels[invoice.status] ?? invoice.status);
}
/** The overview type: awaiting payment includes partly paid invoices until they are past due. */
export function statusGroup(
  invoice: { status: string; dueAt: Date | null; totalCents: number; paidCents: number },
  now: Date,
  timeZone: string,
): StatusGroup {
  if (invoice.status === 'ISSUED' || invoice.status === 'PARTIALLY_PAID')
    return invoiceOverdue(invoice, now, timeZone) ? 'PAST_DUE' : 'AWAITING_PAYMENT';
  return invoice.status as StatusGroup;
}
/** What is still owed: nothing on drafts' behalf is collected, and void or bad-debt invoices owe nothing. */
export const balanceOf = (invoice: { status: string; totalCents: number; paidCents: number }) =>
  ['VOID', 'BAD_DEBT'].includes(invoice.status) ? 0 : Math.max(0, invoice.totalCents - invoice.paidCents);
/** Whole days between two company-local dates. */
export const daysBetween = (from: string, to: string) =>
  Math.round(
    (Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10)) -
      Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))) /
      86_400_000,
  );
/** "Hedge trim (2, 90.00)": each line with its quantity and total. */
export const lineSummary = (
  lines: { name: string; quantity: Prisma.Decimal | string | number; totalCents: number }[],
) => lines.map((line) => `${line.name} (${Number(line.quantity)}, ${decimal(line.totalCents)})`).join('; ');
export const decimal = (cents: number) =>
  `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;
const percent = (bps: number) => (bps / 100).toFixed(4).replace(/\.?0+$/, '');

const select = {
  id: true,
  number: true,
  status: true,
  title: true,
  createdAt: true,
  issuedAt: true,
  dueAt: true,
  totalCents: true,
  paidCents: true,
  depositCents: true,
  discountCents: true,
  taxBps: true,
  taxName: true,
  taxCents: true,
  client: { select: { id: true, name: true, email: true, billingAddress: true } },
  property: { select: { address: true, city: true, postalCode: true } },
  job: {
    select: {
      number: true,
      property: { select: { address: true, city: true, postalCode: true } },
      visits: { select: { assignments: { select: { user: { select: { name: true } } } } } },
    },
  },
  sourceJobs: {
    orderBy: { createdAt: 'asc' as const },
    select: {
      jobNumber: true,
      job: {
        select: {
          number: true,
          createdAt: true,
          property: { select: { address: true, city: true, postalCode: true } },
          visits: { select: { assignments: { select: { user: { select: { name: true } } } } } },
        },
      },
    },
  },
  billedVisits: { select: { visit: { select: { assignments: { select: { user: { select: { name: true } } } } } } } },
  lineItems: { orderBy: { position: 'asc' as const }, select: { name: true, quantity: true, totalCents: true } },
  payments: { select: { createdAt: true } },
  depositApplications: { where: { releasedAt: null }, select: { appliedAt: true } },
} satisfies Prisma.InvoiceSelect;
type Row = Prisma.InvoiceGetPayload<{ select: typeof select }>;

/** The first day of the company week that contains a local date (TimeSettings.weekStartsOn: 0 Sunday … 6 Saturday). */
export function weekStartOf(day: string, weekStartsOn: number) {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday - weekStartsOn + 7) % 7));
}
export const MAX_CHART_WEEKS = 53;
/**
 * Invoices Report chart: the value of invoices issued and the payments collected on them, by week, with each payment
 * counted in its invoice's issued week. Drafts (never issued) and void invoices are left out; bad debt keeps its
 * issued value. Weeks without invoices show as empty, and only the latest MAX_CHART_WEEKS weeks are charted.
 */
export function weeklyIssued(
  rows: { status: string; issuedDate: string | null; totalCents: number; paidCents: number }[],
  weekStartsOn: number,
  span?: { from: string; to: string },
) {
  const sums = new Map<string, { count: number; issuedCents: number; collectedCents: number }>();
  for (const row of rows) {
    if (!row.issuedDate || row.status === 'DRAFT' || row.status === 'VOID') continue;
    const start = weekStartOf(row.issuedDate, weekStartsOn);
    const week = sums.get(start) ?? { count: 0, issuedCents: 0, collectedCents: 0 };
    sums.set(start, {
      count: week.count + 1,
      issuedCents: week.issuedCents + row.totalCents,
      collectedCents: week.collectedCents + row.paidCents,
    });
  }
  const starts = [...sums.keys()].sort();
  const first = span ? weekStartOf(span.from, weekStartsOn) : starts[0];
  const last = span ? weekStartOf(span.to, weekStartsOn) : starts[starts.length - 1];
  const weeks: { start: string; count: number; issuedCents: number; collectedCents: number }[] = [];
  if (first && last)
    for (let start = first; start <= last; start = addDays(start, 7))
      weeks.push({ start, ...(sums.get(start) ?? { count: 0, issuedCents: 0, collectedCents: 0 }) });
  const omittedWeeks = Math.max(0, weeks.length - MAX_CHART_WEEKS);
  return { weekStartsOn, weeks: weeks.slice(omittedWeeks), omittedWeeks };
}

/** When a paid invoice was paid in full: its latest payment or applied deposit. */
export function paidDate(invoice: {
  status: string;
  payments: { createdAt: Date }[];
  depositApplications: { appliedAt: Date }[];
}) {
  if (invoice.status !== 'PAID') return null;
  const times = [
    ...invoice.payments.map((payment) => payment.createdAt.getTime()),
    ...invoice.depositApplications.map((application) => application.appliedAt.getTime()),
  ];
  return times.length ? new Date(Math.max(...times)) : null;
}

export async function invoicesReport(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  const input = parse(invoicesReportQuery, query);
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates, or neither for all time');
  if (input.from && input.to && input.from > input.to)
    throw new BadRequestException('The start date must not be after the end date');
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, currency: true },
  });
  const weekStartsOn =
    (await tx.timeSettings.findUnique({ where: { companyId }, select: { weekStartsOn: true } }))?.weekStartsOn ?? 1;
  if (
    input.clientId &&
    !(await tx.client.findFirst({ where: { id: input.clientId, companyId }, select: { id: true } }))
  )
    throw new NotFoundException('Client not found');
  const window =
    input.from && input.to
      ? { gte: localMidnight(input.from, company.timeZone), lt: localMidnight(addDays(input.to, 1), company.timeZone) }
      : undefined;
  const where: Prisma.InvoiceWhereInput = {
    companyId,
    ...(input.clientId ? { clientId: input.clientId } : {}),
    ...(window && input.dateField === 'CREATED' ? { createdAt: window } : {}),
    ...(window && input.dateField === 'ISSUED' ? { issuedAt: window } : {}),
    ...(window && input.dateField === 'DUE' ? { dueAt: window } : {}),
    ...(input.dateField === 'PAID' ? { status: 'PAID' } : {}),
  };
  if ((await tx.invoice.count({ where })) > MAX_REPORT_INVOICES && input.dateField !== 'PAID')
    throw new BadRequestException(
      `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} invoices match; choose a shorter date range or a client`,
    );
  let invoices = await tx.invoice.findMany({ where, select, orderBy: { number: 'desc' } });
  if (input.dateField === 'PAID') {
    invoices = invoices.filter((invoice) => {
      const paid = paidDate(invoice);
      return !!paid && (!window || (paid >= window.gte && paid < window.lt));
    });
    if (invoices.length > MAX_REPORT_INVOICES)
      throw new BadRequestException(
        `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} invoices match; choose a shorter date range or a client`,
      );
  }
  const ids = invoices.map((invoice) => invoice.id);
  // "Sent to": the addresses of the invoice's first emailed send (accepted ones once delivered).
  const sends = ids.length
    ? await tx.$queryRaw<{ invoiceId: string; recipients: unknown }[]>`
    SELECT DISTINCT ON (ep."invoiceId") ep."invoiceId", COALESCE(ep."acceptedRecipients", ep."originalRecipients") AS recipients
    FROM "ReminderEpisode" ep JOIN "OutboxEvent" e ON e.id = ep."originalOutboxId"
    WHERE ep."companyId" = ${companyId} AND ep."invoiceId" IN (${Prisma.join(ids)}) AND e.status IN ('DELIVERED_LOCAL', 'DELIVERED')
    ORDER BY ep."invoiceId", ep."requestedAt" ASC`
    : [];
  const sentTo = new Map(sends.map((row) => [row.invoiceId, recipientEmails(row.recipients)]));
  const fields = await tx.customField.findMany({
    where: { companyId, target: 'INVOICE', archivedAt: null },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, name: true, valueType: true, defaultValue: true },
  });
  const values =
    fields.length && ids.length
      ? await tx.customFieldValue.findMany({
          where: {
            companyId,
            entityType: 'INVOICE',
            entityId: { in: ids },
            fieldId: { in: fields.map((field) => field.id) },
          },
          select: { entityId: true, fieldId: true, value: true },
        })
      : [];
  const stored = new Map(values.map((row) => [`${row.entityId}:${row.fieldId}`, row.value]));
  const day = (value: Date | null) => (value ? localDate(value, company.timeZone) : null);
  const presented = invoices.map((invoice) =>
    present(invoice, {
      sentTo: sentTo.get(invoice.id) ?? [],
      custom: Object.fromEntries(
        fields.map((field) => {
          const key = `${invoice.id}:${field.id}`;
          return [field.id, customValueText(field.valueType, stored.has(key) ? stored.get(key) : field.defaultValue)];
        }),
      ),
      day,
      label: statusLabel(invoice, now, company.timeZone),
      group: statusGroup(invoice, now, company.timeZone),
    }),
  );
  // The overview counts every type the other filters match; the status filter then narrows the rows.
  const statusCounts = Object.fromEntries(STATUS_GROUPS.map((group) => [group, { count: 0, totalCents: 0 }])) as Record<
    StatusGroup,
    { count: number; totalCents: number }
  >;
  for (const row of presented) {
    statusCounts[row.statusGroup].count += 1;
    statusCounts[row.statusGroup].totalCents += row.totalCents;
  }
  const rows = input.status ? presented.filter((row) => row.statusGroup === input.status) : presented;
  // The chart, like the overview counts, covers every invoice the other filters match; an issued-date range sets its weeks.
  const weekly = weeklyIssued(
    presented,
    weekStartsOn,
    input.dateField === 'ISSUED' && input.from && input.to ? { from: input.from, to: input.to } : undefined,
  );
  const summary = rows.reduce(
    (sum, row) => ({
      count: sum.count + 1,
      totalCents: sum.totalCents + row.totalCents,
      collectedCents: sum.collectedCents + row.paidCents,
      balanceCents: sum.balanceCents + row.balanceCents,
      taxCents: sum.taxCents + row.taxCents,
    }),
    { count: 0, totalCents: 0, collectedCents: 0, balanceCents: 0, taxCents: 0 },
  );
  return {
    dateField: input.dateField,
    from: input.from ?? null,
    to: input.to ?? null,
    clientId: input.clientId ?? null,
    status: input.status ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    columns: [...invoiceReportColumns, ...fields.map((field) => ({ key: `custom:${field.id}`, label: field.name }))],
    statusCounts,
    summary,
    weekly,
    rows,
  };
}

function present(
  invoice: Row,
  context: {
    sentTo: string[];
    custom: Record<string, string | null>;
    day: (value: Date | null) => string | null;
    label: string;
    group: StatusGroup;
  },
) {
  // The service address: the invoice's property, else its job's or first source job's.
  const service = invoice.property ?? invoice.job?.property ?? invoice.sourceJobs[0]?.job.property ?? null;
  const billed = invoice.billedVisits.map((row) => row.visit);
  const visits = billed.length
    ? billed
    : [...(invoice.job?.visits ?? []), ...invoice.sourceJobs.flatMap((row) => row.job.visits)];
  const team = [
    ...new Set(visits.flatMap((visit) => visit.assignments.map((assignment) => assignment.user.name))),
  ].sort((a, b) => a.localeCompare(b));
  const jobs = [
    ...new Set(
      [invoice.job?.number, ...invoice.sourceJobs.map((row) => row.job.number ?? row.jobNumber)].filter(
        (value): value is number => typeof value === 'number',
      ),
    ),
  ].sort((a, b) => a - b);
  const paid = paidDate(invoice);
  const issued = context.day(invoice.issuedAt),
    paidDay = context.day(paid);
  return {
    id: invoice.id,
    number: invoice.number,
    status: invoice.status,
    statusLabel: context.label,
    statusGroup: context.group,
    clientId: invoice.client.id,
    clientName: invoice.client.name,
    clientEmail: invoice.client.email,
    sentTo: context.sentTo,
    billingAddress: invoice.client.billingAddress,
    serviceStreet: service?.address ?? null,
    serviceCity: service?.city ?? null,
    servicePostalCode: service?.postalCode ?? null,
    subject: invoice.title,
    createdDate: context.day(invoice.createdAt),
    issuedDate: issued,
    dueDate: context.day(invoice.dueAt),
    paidDate: paidDay,
    daysToPaid: issued && paidDay ? Math.max(0, daysBetween(issued, paidDay)) : null,
    visitsAssignedTo: team,
    jobNumbers: jobs,
    lineItems: lineSummary(invoice.lineItems),
    totalCents: invoice.totalCents,
    paidCents: invoice.paidCents,
    balanceCents: balanceOf(invoice),
    taxBps: invoice.taxBps,
    taxName: invoice.taxName,
    depositCents: invoice.depositCents,
    discountCents: invoice.discountCents,
    taxCents: invoice.taxCents,
    custom: context.custom,
  };
}
type PresentRow = ReturnType<typeof present>;

/** One CSV cell for a column. */
export function cellFor(row: PresentRow, key: string): string | number | null {
  if (key.startsWith('custom:')) return row.custom[key.slice(7)] ?? null;
  switch (key as InvoiceReportColumn) {
    case 'sentTo':
      return row.sentTo.join('; ');
    case 'visitsAssignedTo':
      return row.visitsAssignedTo.join(', ');
    case 'jobNumbers':
      return row.jobNumbers.map((number) => `#${number}`).join(', ');
    case 'status':
      return row.statusLabel;
    case 'total':
      return decimal(row.totalCents);
    case 'balance':
      return decimal(row.balanceCents);
    case 'taxPercent':
      return percent(row.taxBps);
    case 'deposit':
      return decimal(row.depositCents);
    case 'discount':
      return decimal(row.discountCents);
    case 'taxAmount':
      return decimal(row.taxCents);
    default:
      return (row as unknown as Record<string, string | number | null>)[key] ?? null;
  }
}

/** `columns` (comma-separated keys) chooses the columns after Invoice #; without it every column is exported. */
export async function invoicesCsv(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  const { columns: chosen, ...rest } = parse(invoicesCsvQuery, query);
  const report = await invoicesReport(tx, companyId, rest, now);
  const known = new Map(report.columns.map((column) => [column.key, column.label]));
  const keys =
    chosen === undefined
      ? report.columns.map((column) => column.key)
      : [
          ...new Set(
            chosen
              .split(',')
              .map((key) => key.trim())
              .filter(Boolean),
          ),
        ];
  const unknown = keys.filter((key) => !known.has(key));
  if (unknown.length) throw new BadRequestException(`Unknown report column: ${unknown.slice(0, 3).join(', ')}`);
  const range = report.from ? `${report.from} to ${report.to}` : 'All time';
  const title = [
    'Invoices report',
    `${{ CREATED: 'Created', ISSUED: 'Issued', DUE: 'Due', PAID: 'Paid' }[report.dateField]} date: ${range}`,
    ...(report.status
      ? [
          `Status: ${{ DRAFT: 'Draft', AWAITING_PAYMENT: 'Awaiting payment', PAST_DUE: 'Past due', PAID: 'Paid', BAD_DEBT: 'Bad debt', VOID: 'Void' }[report.status]}`,
        ]
      : []),
    report.timeZone,
    report.currency,
  ];
  const header = ['Invoice #', ...keys.map((key) => known.get(key)!)];
  const lines = report.rows.map((row) => [row.number, ...keys.map((key) => cellFor(row, key))]);
  return csvFile([title, header, ...lines]);
}
