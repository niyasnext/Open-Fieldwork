import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { decimal, MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { accrualStatuses } from '../finance/taxation';
import { conversionRate } from '../work/quotes-report';
import { calendarDate } from '../time/time-input';
import { addDays, localDate, localMidnight } from '../time/time-policy';
import { clientWhere, isLead, leadCounts, leadWhere } from './client-lifecycle';

type Tx = Prisma.TransactionClient;

/**
 * Clients and leads with what they were sent and booked — sent quotes, jobs and sent invoices with their values, and
 * how many sent quotes became jobs — filtered by lead or active status, with or without a lead source, and when they
 * were added. Archived clients are left out.
 */
export const clientsReportQuery = z
  .object({
    status: z.enum(['ALL', 'ACTIVE', 'LEAD']).default('ALL'),
    leadSource: z.enum(['ALL', 'WITH', 'WITHOUT']).default('ALL'),
    from: calendarDate.optional(),
    to: calendarDate.optional(),
  })
  .strict();
export const clientsCsvQuery = clientsReportQuery.extend({ columns: z.string().max(4000).optional() }).strict();

export const clientReportColumns = [
  { key: 'status', label: 'Status' },
  { key: 'createdDate', label: 'Created date' },
  { key: 'leadSource', label: 'Lead source' },
  // The UTM tags of the link that created the client (optional columns; term is kept but not listed).
  { key: 'utmSource', label: 'UTM source' },
  { key: 'utmMedium', label: 'UTM medium' },
  { key: 'utmCampaign', label: 'UTM campaign' },
  { key: 'utmContent', label: 'UTM content' },
  { key: 'sentQuotes', label: 'Sent quotes' },
  { key: 'sentQuotesValue', label: 'Sent quotes value' },
  { key: 'jobs', label: 'Jobs' },
  { key: 'jobsValue', label: 'Jobs value' },
  { key: 'sentInvoices', label: 'Sent invoices' },
  { key: 'sentInvoicesValue', label: 'Sent invoices value' },
  { key: 'conversionRate', label: 'Conversion rate' },
] as const;

export async function clientsReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(clientsReportQuery, query);
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates, or neither for all time');
  if (input.from && input.to && input.from > input.to)
    throw new BadRequestException('The start date must not be after the end date');
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, currency: true },
  });
  const window =
    input.from && input.to
      ? { gte: localMidnight(input.from, company.timeZone), lt: localMidnight(addDays(input.to, 1), company.timeZone) }
      : undefined;
  // A lead becomes a client when a job is created, an invoice is sent or a quote is approved (client-lifecycle.ts).
  const where: Prisma.ClientWhereInput = {
    companyId,
    archived: false,
    ...(input.status === 'LEAD' ? leadWhere : input.status === 'ACTIVE' ? clientWhere : {}),
    ...(input.leadSource === 'WITH'
      ? { leadSourceId: { not: null } }
      : input.leadSource === 'WITHOUT'
        ? { leadSourceId: null }
        : {}),
    ...(window ? { createdAt: window } : {}),
  };
  if ((await tx.client.count({ where })) > MAX_REPORT_INVOICES)
    throw new BadRequestException(
      `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} clients match; choose a shorter date range or more filters`,
    );
  const clients = await tx.client.findMany({
    where,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      createdAt: true,
      leadSource: { select: { name: true } },
      utmSource: true,
      utmMedium: true,
      utmCampaign: true,
      utmContent: true,
      ...leadCounts,
      quotes: { where: { sentAt: { not: null } }, select: { totalCents: true, job: { select: { id: true } } } },
      jobs: { select: { totalCents: true } },
      // Sent invoices: issued or marked as sent; bad debt included, drafts and voided invoices not (as the lead source report).
      invoices: { where: { status: { in: [...accrualStatuses] } }, select: { totalCents: true } },
    },
  });
  const sum = (rows: { totalCents: number }[]) => rows.reduce((total, row) => total + row.totalCents, 0);
  const rows = clients.map((client) => ({
    id: client.id,
    clientName: client.name,
    status: isLead(client._count) ? 'Lead' : 'Active',
    createdDate: localDate(client.createdAt, company.timeZone),
    leadSource: client.leadSource?.name ?? null,
    utmSource: client.utmSource,
    utmMedium: client.utmMedium,
    utmCampaign: client.utmCampaign,
    utmContent: client.utmContent,
    sentQuotes: client.quotes.length,
    sentQuotesCents: sum(client.quotes),
    jobs: client.jobs.length,
    jobsCents: sum(client.jobs),
    sentInvoices: client.invoices.length,
    sentInvoicesCents: sum(client.invoices),
    // The share of the client's sent quotes that became jobs.
    conversionRate: conversionRate(client.quotes.length, client.quotes.filter((quote) => quote.job).length),
  }));
  const total = (key: 'sentQuotesCents' | 'jobsCents' | 'sentInvoicesCents') =>
    rows.reduce((sum, row) => sum + row[key], 0);
  return {
    status: input.status,
    leadSource: input.leadSource,
    from: input.from ?? null,
    to: input.to ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    columns: clientReportColumns,
    summary: {
      clients: rows.length,
      leads: rows.filter((row) => row.status === 'Lead').length,
      sentQuotesCents: total('sentQuotesCents'),
      jobsCents: total('jobsCents'),
      sentInvoicesCents: total('sentInvoicesCents'),
    },
    rows,
  };
}

type ClientRow = Awaited<ReturnType<typeof clientsReport>>['rows'][number];
export function clientCell(row: ClientRow, key: string): string | number | null {
  switch (key) {
    case 'sentQuotesValue':
      return decimal(row.sentQuotesCents);
    case 'jobsValue':
      return decimal(row.jobsCents);
    case 'sentInvoicesValue':
      return decimal(row.sentInvoicesCents);
    case 'conversionRate':
      return row.conversionRate;
    default:
      return (row as unknown as Record<string, string | number | null>)[key] ?? null;
  }
}

export async function clientsCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns, ...rest } = parse(clientsCsvQuery, query);
  const report = await clientsReport(tx, companyId, rest);
  const known = new Map<string, string>(report.columns.map((column) => [column.key, column.label]));
  const keys =
    columns === undefined
      ? report.columns.map((column) => column.key as string)
      : [
          ...new Set(
            columns
              .split(',')
              .map((key) => key.trim())
              .filter(Boolean),
          ),
        ];
  const unknown = keys.filter((key) => !known.has(key));
  if (unknown.length) throw new BadRequestException(`Unknown report column: ${unknown.slice(0, 3).join(', ')}`);
  const title = [
    'Clients report',
    `Created: ${report.from ? `${report.from} to ${report.to}` : 'All time'}`,
    report.timeZone,
    report.currency,
  ];
  const lines = [
    title,
    ['Client', ...keys.map((key) => known.get(key)!)],
    ...report.rows.map((row) => [row.clientName, ...keys.map((key) => clientCell(row, key))]),
  ];
  return csvFile(lines);
}
