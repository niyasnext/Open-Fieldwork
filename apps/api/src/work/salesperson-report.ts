import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { decimal } from '../finance/invoices-report';
import { accrualStatuses } from '../finance/taxation';
import { calendarDate } from '../time/time-input';
import { addDays, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * Each salesperson's quotes drafted in a range — sent, converted, drafted and archived, with counts and values — the
 * conversion rate, and the invoices issued in the range that name them.
 */
export const salespersonQuery = z.object({ from: calendarDate.optional(), to: calendarDate.optional() }).strict();
export const salespersonCsvQuery = salespersonQuery.extend({ columns: z.string().max(4000).optional() }).strict();
export const salespersonColumns = [
  { key: 'sentQuotes', label: 'Sent quotes' },
  { key: 'sentQuotesValue', label: 'Sent quotes value' },
  { key: 'convertedQuotes', label: 'Converted quotes' },
  { key: 'convertedQuotesValue', label: 'Converted quotes value' },
  { key: 'conversionRate', label: 'Conversion rate' },
  { key: 'draftedQuotes', label: 'Drafted quotes' },
  { key: 'draftedQuotesValue', label: 'Drafted quotes value' },
  { key: 'archivedQuotes', label: 'Archived quotes' },
  { key: 'archivedQuotesValue', label: 'Archived quotes value' },
  { key: 'issuedInvoices', label: 'Issued invoices' },
  { key: 'issuedInvoicesValue', label: 'Issued invoices value' },
] as const;
const MONEY: Record<string, string> = {
  sentQuotesValue: 'sentCents',
  convertedQuotesValue: 'convertedCents',
  draftedQuotesValue: 'draftedCents',
  archivedQuotesValue: 'archivedCents',
  issuedInvoicesValue: 'issuedCents',
};
const COUNT: Record<string, string> = {
  sentQuotes: 'sent',
  convertedQuotes: 'converted',
  draftedQuotes: 'drafted',
  archivedQuotes: 'archived',
  issuedInvoices: 'issued',
};

/** Converted / (sent + converted without ever being sent), as a percentage to one decimal; none without either. */
export function salesConversion(quotes: { sent: boolean; converted: boolean }[]) {
  const converted = quotes.filter((quote) => quote.converted).length;
  const base =
    quotes.filter((quote) => quote.sent).length + quotes.filter((quote) => quote.converted && !quote.sent).length;
  return base ? Math.round((converted / base) * 1000) / 10 : null;
}

export async function salespersonReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(salespersonQuery, query);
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
  // Quotes drafted in the range (their sending, conversion or archiving may fall outside it, as notes).
  const quotes = await tx.quote.findMany({
    where: { companyId, salespersonId: { not: null }, ...(window ? { createdAt: window } : {}) },
    select: { salespersonId: true, totalCents: true, sentAt: true, status: true, job: { select: { id: true } } },
  });
  // Issued invoices are the sent invoices (not drafts or voided) issued in the range that name the salesperson.
  const invoices = await tx.invoice.findMany({
    where: {
      companyId,
      salespersonId: { not: null },
      status: { in: [...accrualStatuses] },
      ...(window ? { issuedAt: window } : {}),
    },
    select: { salespersonId: true, totalCents: true },
  });
  const ids = [
    ...new Set([...quotes.map((quote) => quote.salespersonId!), ...invoices.map((invoice) => invoice.salespersonId!)]),
  ];
  const users = ids.length
    ? await tx.user.findMany({
        where: { companyId, id: { in: ids } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, active: true },
      })
    : [];
  const sum = (rows: { totalCents: number }[]) => rows.reduce((total, row) => total + row.totalCents, 0);
  const rows = users.map((user) => {
    const own = quotes
      .filter((quote) => quote.salespersonId === user.id)
      .map((quote) => ({ ...quote, isSent: !!quote.sentAt, isConverted: !!quote.job }));
    const sent = own.filter((quote) => quote.isSent),
      converted = own.filter((quote) => quote.isConverted),
      archived = own.filter((quote) => quote.status === 'ARCHIVED');
    const issued = invoices.filter((invoice) => invoice.salespersonId === user.id);
    return {
      userId: user.id,
      name: user.name,
      active: user.active,
      sent: sent.length,
      sentCents: sum(sent),
      converted: converted.length,
      convertedCents: sum(converted),
      conversionRate: salesConversion(own.map((quote) => ({ sent: quote.isSent, converted: quote.isConverted }))),
      drafted: own.length,
      draftedCents: sum(own),
      archived: archived.length,
      archivedCents: sum(archived),
      issued: issued.length,
      issuedCents: sum(issued),
    };
  });
  const total = (key: 'sentCents' | 'convertedCents' | 'draftedCents' | 'issuedCents') =>
    rows.reduce((sum, row) => sum + row[key], 0);
  return {
    from: input.from ?? null,
    to: input.to ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    columns: salespersonColumns,
    summary: {
      salespeople: rows.length,
      sentCents: total('sentCents'),
      convertedCents: total('convertedCents'),
      draftedCents: total('draftedCents'),
      issuedCents: total('issuedCents'),
      conversionRate: salesConversion(quotes.map((quote) => ({ sent: !!quote.sentAt, converted: !!quote.job }))),
    },
    rows,
  };
}

type Row = Awaited<ReturnType<typeof salespersonReport>>['rows'][number];
export function salespersonCell(row: Row, key: string): string | number | null {
  if (MONEY[key]) return decimal((row as unknown as Record<string, number>)[MONEY[key]]);
  if (COUNT[key]) return (row as unknown as Record<string, number>)[COUNT[key]];
  if (key === 'conversionRate') return row.conversionRate;
  return null;
}

export async function salespersonCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns, ...rest } = parse(salespersonCsvQuery, query);
  const report = await salespersonReport(tx, companyId, rest);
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
    'Salesperson performance report',
    `Drafted within: ${report.from ? `${report.from} to ${report.to}` : 'All time'}`,
    report.timeZone,
    report.currency,
  ];
  const lines = [
    title,
    ['Salesperson', ...keys.map((key) => known.get(key)!)],
    ...report.rows.map((row) => [row.name, ...keys.map((key) => salespersonCell(row, key))]),
  ];
  return csvFile(lines);
}
