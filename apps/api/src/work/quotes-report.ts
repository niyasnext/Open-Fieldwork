import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { id, parse } from '../common/validation';
import { recipientEmails } from '../crm/client-communications';
import { decimal, lineSummary, MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { customValueText } from '../operations/custom-fields';
import { calendarDate } from '../time/time-input';
import { addDays, localDate, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * Every quote with chosen columns, filtered by client, salesperson, status and a drafted, approved or converted date
 * range, with the status overview and the quotes sent and converted in the range. For office users with the Reports
 * permission (which needs Show pricing) and administrators.
 */
export const QUOTE_STATUSES = [
  'DRAFT',
  'AWAITING_RESPONSE',
  'CHANGES_REQUESTED',
  'APPROVED',
  'CONVERTED',
  'ARCHIVED',
] as const;
export const quoteStatusLabels: Record<string, string> = {
  DRAFT: 'Draft',
  AWAITING_RESPONSE: 'Awaiting response',
  CHANGES_REQUESTED: 'Changes requested',
  APPROVED: 'Approved',
  CONVERTED: 'Converted',
  ARCHIVED: 'Archived',
};
export const quotesReportQuery = z
  .object({
    dateField: z.enum(['DRAFTED', 'APPROVED', 'CONVERTED']).default('DRAFTED'),
    from: calendarDate.optional(),
    to: calendarDate.optional(),
    clientId: id.optional(),
    salespersonId: id.optional(),
    status: z.enum(QUOTE_STATUSES).optional(),
  })
  .strict();
export const quotesCsvQuery = quotesReportQuery.extend({ columns: z.string().max(4000).optional() }).strict();

/** The fixed Quote # column comes first; the rest can be chosen. Quote custom fields follow as `custom:<id>`. */
export const quoteReportColumns = [
  { key: 'clientName', label: 'Client name' },
  { key: 'clientEmail', label: 'Client email' },
  { key: 'clientPhone', label: 'Client phone' },
  { key: 'serviceStreet', label: 'Service street' },
  { key: 'serviceCity', label: 'Service city' },
  { key: 'servicePostalCode', label: 'Service postal code' },
  { key: 'salesperson', label: 'Salesperson' },
  { key: 'title', label: 'Title' },
  { key: 'status', label: 'Status' },
  { key: 'lineItems', label: 'Line items' },
  { key: 'subtotal', label: 'Subtotal' },
  { key: 'total', label: 'Total' },
  { key: 'discount', label: 'Discount' },
  { key: 'requiredDeposit', label: 'Required deposit' },
  { key: 'collectedDeposit', label: 'Collected deposit' },
  { key: 'jobNumbers', label: 'Job #s' },
  { key: 'sentBy', label: 'Sent by user' },
  { key: 'draftedDate', label: 'Drafted date' },
  { key: 'sentDate', label: 'Sent date' },
  { key: 'sentTo', label: 'Sent to' },
  { key: 'changesRequestedDate', label: 'Changes requested date' },
  { key: 'approvedDate', label: 'Approved date' },
  { key: 'convertedDate', label: 'Converted date' },
  { key: 'archivedDate', label: 'Archived date' },
] as const;

/** The first of several moments, or null. */
export const earliest = (times: (Date | null | undefined)[]) =>
  times.reduce<Date | null>((first, time) => (time && (!first || time < first) ? time : first), null);
/** Converted quotes over sent quotes in the range, as a percentage; more than 100% when quotes converted without being sent. */
export const conversionRate = (sent: number, converted: number) =>
  sent ? Math.round((converted / sent) * 1000) / 10 : null;

export const MAX_CHART_MONTHS = 24;
const monthOf = (day: string) => day.slice(0, 7);
const nextMonth = (month: string) => {
  const [year, value] = month.split('-').map(Number);
  return value === 12 ? `${year + 1}-01` : `${year}-${String(value + 1).padStart(2, '0')}`;
};
/**
 * The report charts: a monthly conversion rate (quotes converted in a month over quotes sent in it; conversions
 * without a send can push it over 100%) and the monthly sent and converted values. Each quote counts in the
 * company-local month of its first send, and in the month it became a job. A date range sets the months shown, empty
 * ones included; otherwise they run from the first to the last month with a send or a conversion. Only the latest
 * MAX_CHART_MONTHS are kept.
 */
export function monthlyConversion(
  sent: { day: string; cents: number }[],
  converted: { day: string; cents: number }[],
  span?: { from: string; to: string },
) {
  const sums = new Map<
    string,
    { sentCount: number; sentCents: number; convertedCount: number; convertedCents: number }
  >();
  const add = (day: string, cents: number, kind: 'sent' | 'converted') => {
    const month = monthOf(day),
      row = sums.get(month) ?? { sentCount: 0, sentCents: 0, convertedCount: 0, convertedCents: 0 };
    if (kind === 'sent') {
      row.sentCount += 1;
      row.sentCents += cents;
    } else {
      row.convertedCount += 1;
      row.convertedCents += cents;
    }
    sums.set(month, row);
  };
  for (const row of sent) add(row.day, row.cents, 'sent');
  for (const row of converted) add(row.day, row.cents, 'converted');
  const keys = [...sums.keys()].sort();
  const first = span ? monthOf(span.from) : keys[0],
    last = span ? monthOf(span.to) : keys[keys.length - 1];
  const months: {
    month: string;
    sentCount: number;
    sentCents: number;
    convertedCount: number;
    convertedCents: number;
    ratePercent: number | null;
  }[] = [];
  if (first && last)
    for (let month = first; month <= last; month = nextMonth(month)) {
      const row = sums.get(month) ?? { sentCount: 0, sentCents: 0, convertedCount: 0, convertedCents: 0 };
      months.push({ month, ...row, ratePercent: conversionRate(row.sentCount, row.convertedCount) });
    }
  const omittedMonths = Math.max(0, months.length - MAX_CHART_MONTHS);
  return { months: months.slice(omittedMonths), omittedMonths };
}

const select = {
  id: true,
  number: true,
  status: true,
  title: true,
  createdAt: true,
  sentAt: true,
  approvedAt: true,
  changesRequestedAt: true,
  subtotalCents: true,
  discountCents: true,
  totalCents: true,
  depositCents: true,
  client: { select: { id: true, name: true, email: true, phone: true } },
  property: { select: { address: true, city: true, postalCode: true } },
  salesperson: { select: { name: true } },
  job: { select: { number: true, createdAt: true } },
  lineItems: {
    where: { OR: [{ optional: false }, { selected: true }] },
    orderBy: { position: 'asc' as const },
    select: { name: true, quantity: true, totalCents: true },
  },
  // Money returned to the client from a deposit is not collected.
  deposits: { where: { voidedAt: null }, select: { amountCents: true, refunds: { select: { amountCents: true } } } },
} satisfies Prisma.QuoteSelect;

export async function quotesReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(quotesReportQuery, query);
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates, or neither for all time');
  if (input.from && input.to && input.from > input.to)
    throw new BadRequestException('The start date must not be after the end date');
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, currency: true },
  });
  if (
    input.clientId &&
    !(await tx.client.findFirst({ where: { id: input.clientId, companyId }, select: { id: true } }))
  )
    throw new NotFoundException('Client not found');
  if (
    input.salespersonId &&
    !(await tx.user.findFirst({ where: { id: input.salespersonId, companyId }, select: { id: true } }))
  )
    throw new NotFoundException('Salesperson not found');
  const window =
    input.from && input.to
      ? { gte: localMidnight(input.from, company.timeZone), lt: localMidnight(addDays(input.to, 1), company.timeZone) }
      : undefined;
  const scope: Prisma.QuoteWhereInput = {
    companyId,
    ...(input.clientId ? { clientId: input.clientId } : {}),
    ...(input.salespersonId ? { salespersonId: input.salespersonId } : {}),
  };
  const where: Prisma.QuoteWhereInput = {
    ...scope,
    ...(window && input.dateField === 'DRAFTED' ? { createdAt: window } : {}),
    ...(window && input.dateField === 'APPROVED' ? { approvedAt: window } : {}),
    ...(window && input.dateField === 'CONVERTED' ? { job: { createdAt: window } } : {}),
    ...(!window && input.dateField === 'APPROVED' ? { approvedAt: { not: null } } : {}),
    ...(!window && input.dateField === 'CONVERTED' ? { job: { isNot: null } } : {}),
  };
  if ((await tx.quote.count({ where })) > MAX_REPORT_INVOICES)
    throw new BadRequestException(
      `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} quotes match; choose a shorter date range, a client or a salesperson`,
    );
  const quotes = await tx.quote.findMany({ where, select, orderBy: { number: 'desc' } });
  const facts = await quoteFacts(
    tx,
    companyId,
    quotes.map((quote) => quote.id),
  );
  const fields = await tx.customField.findMany({
    where: { companyId, target: 'QUOTE', archivedAt: null },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, name: true, valueType: true, defaultValue: true },
  });
  const ids = quotes.map((quote) => quote.id);
  const values =
    fields.length && ids.length
      ? await tx.customFieldValue.findMany({
          where: {
            companyId,
            entityType: 'QUOTE',
            entityId: { in: ids },
            fieldId: { in: fields.map((field) => field.id) },
          },
          select: { entityId: true, fieldId: true, value: true },
        })
      : [];
  const stored = new Map(values.map((row) => [`${row.entityId}:${row.fieldId}`, row.value]));
  const day = (value: Date | null | undefined) => (value ? localDate(value, company.timeZone) : null);
  const presented = quotes.map((quote) => {
    const fact = facts.get(quote.id);
    const service = quote.property;
    return {
      id: quote.id,
      number: quote.number,
      status: quote.status,
      statusLabel: quoteStatusLabels[quote.status],
      clientId: quote.client.id,
      clientName: quote.client.name,
      clientEmail: quote.client.email,
      clientPhone: quote.client.phone,
      serviceStreet: service?.address ?? null,
      serviceCity: service?.city ?? null,
      servicePostalCode: service?.postalCode ?? null,
      salesperson: quote.salesperson?.name ?? null,
      title: quote.title,
      lineItems: lineSummary(quote.lineItems),
      subtotalCents: quote.subtotalCents,
      totalCents: quote.totalCents,
      discountCents: quote.discountCents,
      requiredDepositCents: quote.depositCents,
      collectedDepositCents: quote.deposits.reduce(
        (sum, deposit) =>
          sum + deposit.amountCents - deposit.refunds.reduce((refunded, refund) => refunded + refund.amountCents, 0),
        0,
      ),
      jobNumbers: quote.job ? [quote.job.number] : [],
      sentBy: fact?.sentBy ?? null,
      draftedDate: day(quote.createdAt),
      sentDate: day(fact?.firstSent ?? quote.sentAt),
      sentTo: fact?.sentTo ?? [],
      changesRequestedDate: day(fact?.firstChangesRequested ?? quote.changesRequestedAt),
      approvedDate: day(quote.approvedAt),
      convertedDate: day(quote.job?.createdAt),
      archivedDate: quote.status === 'ARCHIVED' ? day(fact?.archived) : null,
      custom: Object.fromEntries(
        fields.map((field) => {
          const key = `${quote.id}:${field.id}`;
          return [field.id, customValueText(field.valueType, stored.has(key) ? stored.get(key) : field.defaultValue)];
        }),
      ),
    };
  });
  const statusCounts = Object.fromEntries(
    QUOTE_STATUSES.map((status) => [status, { count: 0, totalCents: 0 }]),
  ) as Record<(typeof QUOTE_STATUSES)[number], { count: number; totalCents: number }>;
  for (const row of presented) {
    statusCounts[row.status].count += 1;
    statusCounts[row.status].totalCents += row.totalCents;
  }
  const rows = input.status ? presented.filter((row) => row.status === input.status) : presented;
  // Sent and converted in the range (not affected by the drafted, approved or converted filter).
  const conversion = await sentAndConverted(
    tx,
    companyId,
    scope,
    window,
    company.timeZone,
    input.from && input.to ? { from: input.from, to: input.to } : undefined,
  );
  return {
    dateField: input.dateField,
    from: input.from ?? null,
    to: input.to ?? null,
    clientId: input.clientId ?? null,
    salespersonId: input.salespersonId ?? null,
    status: input.status ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    columns: [...quoteReportColumns, ...fields.map((field) => ({ key: `custom:${field.id}`, label: field.name }))],
    statusCounts,
    conversion,
    summary: { count: rows.length, totalCents: rows.reduce((sum, row) => sum + row.totalCents, 0) },
    rows,
  };
}

/** From the audit log: the first send (and who sent it), the first change request and the latest archiving; from reminders, the first recipients. */
async function quoteFacts(tx: Tx, companyId: string, ids: string[]) {
  const facts = new Map<
    string,
    {
      firstSent: Date | null;
      sentBy: string | null;
      firstChangesRequested: Date | null;
      archived: Date | null;
      sentTo: string[];
    }
  >();
  if (!ids.length) return facts;
  const [audits, episodes] = await Promise.all([
    tx.auditLog.findMany({
      where: {
        companyId,
        entityType: 'quote',
        entityId: { in: ids },
        action: {
          in: [
            'quote.send',
            'quote.request_reapproval',
            'quote.request_changes',
            'quote.portal_changes_requested',
            'quote.archive',
          ],
        },
      },
      select: { entityId: true, action: true, createdAt: true, actor: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    }),
    tx.reminderEpisode.findMany({
      where: { companyId, quoteId: { in: ids } },
      select: { quoteId: true, requestedAt: true, originalRecipients: true, acceptedRecipients: true },
      orderBy: { requestedAt: 'asc' },
    }),
  ]);
  const fact = (quoteId: string) => {
    const current = facts.get(quoteId) ?? {
      firstSent: null,
      sentBy: null,
      firstChangesRequested: null,
      archived: null,
      sentTo: [],
    };
    facts.set(quoteId, current);
    return current;
  };
  for (const audit of audits) {
    const current = fact(audit.entityId);
    if ((audit.action === 'quote.send' || audit.action === 'quote.request_reapproval') && !current.firstSent) {
      current.firstSent = audit.createdAt;
      current.sentBy = audit.actor?.name ?? null;
    }
    if (
      (audit.action === 'quote.request_changes' || audit.action === 'quote.portal_changes_requested') &&
      !current.firstChangesRequested
    )
      current.firstChangesRequested = audit.createdAt;
    if (audit.action === 'quote.archive') current.archived = audit.createdAt;
  }
  for (const episode of episodes) {
    const current = fact(episode.quoteId!);
    if (!current.sentTo.length)
      current.sentTo = recipientEmails(episode.acceptedRecipients ?? episode.originalRecipients);
  }
  return facts;
}

/** Quotes first sent, and quotes converted, in the range; each with its count and value. */
async function sentAndConverted(
  tx: Tx,
  companyId: string,
  scope: Prisma.QuoteWhereInput,
  window: { gte: Date; lt: Date } | undefined,
  timeZone: string,
  span?: { from: string; to: string },
) {
  const sentCandidates = await tx.quote.findMany({
    where: { ...scope, sentAt: { not: null } },
    select: { id: true, sentAt: true, totalCents: true },
  });
  const firstSends = await quoteFacts(
    tx,
    companyId,
    sentCandidates.map((quote) => quote.id),
  );
  const firstSent = (quote: { id: string; sentAt: Date | null }) =>
    firstSends.get(quote.id)?.firstSent ?? quote.sentAt!;
  const sent = sentCandidates.filter((quote) => {
    const first = firstSent(quote);
    return !window || (first >= window.gte && first < window.lt);
  });
  const converted = await tx.quote.findMany({
    where: { ...scope, job: window ? { createdAt: window } : { isNot: null } },
    select: { totalCents: true, job: { select: { createdAt: true } } },
  });
  return {
    sentCount: sent.length,
    sentCents: sent.reduce((sum, quote) => sum + quote.totalCents, 0),
    convertedCount: converted.length,
    convertedCents: converted.reduce((sum, quote) => sum + quote.totalCents, 0),
    ratePercent: conversionRate(sent.length, converted.length),
    // The monthly charts over the same quotes.
    monthly: monthlyConversion(
      sent.map((quote) => ({ day: localDate(firstSent(quote), timeZone), cents: quote.totalCents })),
      converted.map((quote) => ({ day: localDate(quote.job!.createdAt, timeZone), cents: quote.totalCents })),
      span,
    ),
  };
}

type QuoteRow = Awaited<ReturnType<typeof quotesReport>>['rows'][number];
export function quoteCell(row: QuoteRow, key: string): string | number | null {
  if (key.startsWith('custom:')) return row.custom[key.slice(7)] ?? null;
  switch (key) {
    case 'status':
      return row.statusLabel;
    case 'subtotal':
      return decimal(row.subtotalCents);
    case 'total':
      return decimal(row.totalCents);
    case 'discount':
      return decimal(row.discountCents);
    case 'requiredDeposit':
      return decimal(row.requiredDepositCents);
    case 'collectedDeposit':
      return decimal(row.collectedDepositCents);
    case 'jobNumbers':
      return row.jobNumbers.map((number) => `#${number}`).join(', ');
    case 'sentTo':
      return row.sentTo.join('; ');
    default:
      return (row as unknown as Record<string, string | number | null>)[key] ?? null;
  }
}

export async function quotesCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns: chosen, ...rest } = parse(quotesCsvQuery, query);
  const report = await quotesReport(tx, companyId, rest);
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
    'Quotes report',
    `${{ DRAFTED: 'Drafted', APPROVED: 'Approved', CONVERTED: 'Converted' }[report.dateField]} within: ${range}`,
    ...(report.status ? [`Status: ${quoteStatusLabels[report.status]}`] : []),
    report.timeZone,
    report.currency,
  ];
  const header = ['Quote #', ...keys.map((key) => known.get(key)!)];
  const lines = report.rows.map((row) => [row.number, ...keys.map((key) => quoteCell(row, key))]);
  return csvFile([title, header, ...lines]);
}
