import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { chosenColumns } from '../common/report-columns';
import { parse } from '../common/validation';
import { localDate } from '../time/time-policy';
import { daysBetween, decimal } from './invoices-report';

type Tx = Prisma.TransactionClient;

/**
 * (Projected Income Report and its Aged Receivables view): the balances of invoices awaiting payment, grouped by when
 * they are due (late first) or, for late ones, by how late they are. A category filters the rows. Days are
 * company-local whole days.
 */
export const PROJECTED_BUCKETS = [
  'LATE',
  'WITHIN_7_DAYS',
  'IN_7_TO_30_DAYS',
  'IN_31_TO_60_DAYS',
  'LATER',
  'NO_DUE_DATE',
] as const;
export const AGED_BUCKETS = ['OVERDUE_1_TO_30', 'OVERDUE_31_TO_60', 'OVERDUE_61_TO_90', 'OVERDUE_OVER_90'] as const;
export const bucketLabels: Record<string, string> = {
  LATE: 'Late',
  WITHIN_7_DAYS: 'Due within 7 days',
  IN_7_TO_30_DAYS: 'Due in 7 to 30 days',
  IN_31_TO_60_DAYS: 'Due in 31 to 60 days',
  LATER: 'Due in over 60 days',
  NO_DUE_DATE: 'No due date',
  OVERDUE_1_TO_30: '1–30 days late',
  OVERDUE_31_TO_60: '31–60 days late',
  OVERDUE_61_TO_90: '61–90 days late',
  OVERDUE_OVER_90: 'Over 90 days late',
};
/**
 * The report's columns after Invoice # (always first). The viewer can add or remove columns; the CSV takes the
 * chosen ones in this order, or every column.
 */
export function receivableColumns(view: 'PROJECTED' | 'AGED') {
  return [
    { key: 'client', label: 'Client' },
    { key: 'clientEmail', label: 'Email' },
    { key: 'clientPhone', label: 'Phone' },
    { key: 'subject', label: 'Subject' },
    { key: 'issuedDate', label: 'Issued date' },
    { key: 'dueDate', label: 'Due date' },
    { key: 'days', label: view === 'AGED' ? 'Days late' : 'Days until due' },
    { key: 'category', label: 'Category' },
    { key: 'total', label: 'Total' },
    { key: 'balance', label: 'Balance' },
  ] as const;
}
export const projectedQuery = z.object({ bucket: z.enum(PROJECTED_BUCKETS).optional() }).strict();
export const agedQuery = z.object({ bucket: z.enum(AGED_BUCKETS).optional() }).strict();

/** Days until due (negative when late), from company-local dates. */
export function projectedBucket(daysUntilDue: number | null): (typeof PROJECTED_BUCKETS)[number] {
  if (daysUntilDue === null) return 'NO_DUE_DATE';
  if (daysUntilDue < 0) return 'LATE';
  if (daysUntilDue < 7) return 'WITHIN_7_DAYS';
  if (daysUntilDue <= 30) return 'IN_7_TO_30_DAYS';
  if (daysUntilDue <= 60) return 'IN_31_TO_60_DAYS';
  return 'LATER';
}
export function agedBucket(daysLate: number): (typeof AGED_BUCKETS)[number] {
  if (daysLate <= 30) return 'OVERDUE_1_TO_30';
  if (daysLate <= 60) return 'OVERDUE_31_TO_60';
  if (daysLate <= 90) return 'OVERDUE_61_TO_90';
  return 'OVERDUE_OVER_90';
}

/**
 * The invoice aging of the business report: open balances by whole company-local days since the due date. An invoice due
 * today is still current, as in the reports above.
 */
export function invoiceAging(
  invoices: { dueAt: Date | null; totalCents: number; paidCents: number }[],
  now: Date,
  timeZone: string,
) {
  const aging = { currentCents: 0, days1to30Cents: 0, days31to60Cents: 0, days61plusCents: 0 };
  const today = localDate(now, timeZone);
  for (const invoice of invoices) {
    const daysLate = invoice.dueAt ? daysBetween(localDate(invoice.dueAt, timeZone), today) : 0;
    const group =
      daysLate <= 0
        ? 'currentCents'
        : daysLate <= 30
          ? 'days1to30Cents'
          : daysLate <= 60
            ? 'days31to60Cents'
            : 'days61plusCents';
    aging[group] += invoice.totalCents - invoice.paidCents;
  }
  return aging;
}

/** Invoices awaiting payment (issued or partly paid) with a balance; bad debt, void, paid and draft invoices owe nothing here. */
async function openInvoices(tx: Tx, companyId: string, now: Date) {
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, currency: true },
  });
  const today = localDate(now, company.timeZone);
  const invoices = await tx.invoice.findMany({
    where: { companyId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
    select: {
      id: true,
      number: true,
      title: true,
      issuedAt: true,
      dueAt: true,
      totalCents: true,
      paidCents: true,
      client: { select: { id: true, name: true, email: true, phone: true } },
    },
    orderBy: { number: 'asc' },
  });
  const rows = invoices
    .filter((invoice) => invoice.totalCents > invoice.paidCents)
    .map((invoice) => {
      const dueDate = invoice.dueAt ? localDate(invoice.dueAt, company.timeZone) : null;
      return {
        id: invoice.id,
        number: invoice.number,
        subject: invoice.title,
        clientId: invoice.client.id,
        clientName: invoice.client.name,
        clientEmail: invoice.client.email,
        clientPhone: invoice.client.phone,
        issuedDate: invoice.issuedAt ? localDate(invoice.issuedAt, company.timeZone) : null,
        dueDate,
        daysUntilDue: dueDate ? daysBetween(today, dueDate) : null,
        totalCents: invoice.totalCents,
        balanceCents: invoice.totalCents - invoice.paidCents,
      };
    });
  return { company, today, rows };
}
type OpenRow = Awaited<ReturnType<typeof openInvoices>>['rows'][number];
const categoriesOf = <B extends string>(buckets: readonly B[], rows: (OpenRow & { bucket: B })[]) =>
  buckets.map((bucket) => {
    const inBucket = rows.filter((row) => row.bucket === bucket);
    return {
      bucket,
      label: bucketLabels[bucket],
      count: inBucket.length,
      balanceCents: inBucket.reduce((sum, row) => sum + row.balanceCents, 0),
    };
  });

export async function projectedIncome(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  const input = parse(projectedQuery, query);
  const { company, today, rows } = await openInvoices(tx, companyId, now);
  // Late first, then by due date; invoices without a due date last.
  const all = rows
    .map((row) => ({ ...row, bucket: projectedBucket(row.daysUntilDue) }))
    .sort((a, b) => (a.daysUntilDue ?? Infinity) - (b.daysUntilDue ?? Infinity) || a.number - b.number);
  return {
    today,
    timeZone: company.timeZone,
    currency: company.currency,
    bucket: input.bucket ?? null,
    columns: receivableColumns('PROJECTED'),
    categories: categoriesOf(PROJECTED_BUCKETS, all),
    rows: input.bucket ? all.filter((row) => row.bucket === input.bucket) : all,
  };
}

export async function agedReceivables(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  const input = parse(agedQuery, query);
  const { company, today, rows } = await openInvoices(tx, companyId, now);
  // Only late invoices, the latest first.
  const late = rows
    .filter((row) => row.daysUntilDue !== null && row.daysUntilDue < 0)
    .map((row) => ({ ...row, daysLate: -row.daysUntilDue!, bucket: agedBucket(-row.daysUntilDue!) }))
    .sort((a, b) => b.daysLate - a.daysLate || a.number - b.number);
  return {
    today,
    timeZone: company.timeZone,
    currency: company.currency,
    bucket: input.bucket ?? null,
    columns: receivableColumns('AGED'),
    categories: categoriesOf(AGED_BUCKETS, late),
    rows: input.bucket ? late.filter((row) => row.bucket === input.bucket) : late,
  };
}

/** `view=PROJECTED|AGED` with that view's `bucket`, and `columns` (comma-separated keys) for the chosen columns. */
export const receivablesCsvQuery = z
  .object({
    view: z.enum(['PROJECTED', 'AGED']).default('PROJECTED'),
    bucket: z.string().max(40).optional(),
    columns: z.string().max(400).optional(),
  })
  .strict();
export async function receivablesCsv(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  const { view, bucket, columns } = parse(receivablesCsvQuery, query);
  const known = receivableColumns(view);
  const keys = chosenColumns(known, columns).map((column) => column.key);
  if (bucket && !(view === 'AGED' ? AGED_BUCKETS : PROJECTED_BUCKETS).includes(bucket as never))
    throw new BadRequestException('Unknown category for this view');
  const report =
    view === 'AGED'
      ? await agedReceivables(tx, companyId, bucket ? { bucket } : {}, now)
      : await projectedIncome(tx, companyId, bucket ? { bucket } : {}, now);
  const title = [
    view === 'AGED' ? 'Aged receivables' : 'Projected income',
    `As of ${report.today}`,
    ...(report.bucket ? [bucketLabels[report.bucket]] : []),
    report.timeZone,
    report.currency,
  ];
  const header = ['Invoice #', ...keys.map((key) => known.find((column) => column.key === key)!.label)];
  const cell = (row: (typeof report.rows)[number], key: string): string | number | null => {
    switch (key) {
      case 'client':
        return row.clientName;
      case 'clientEmail':
        return row.clientEmail;
      case 'clientPhone':
        return row.clientPhone;
      case 'subject':
        return row.subject;
      case 'issuedDate':
        return row.issuedDate;
      case 'dueDate':
        return row.dueDate;
      case 'days':
        return view === 'AGED' ? (row as { daysLate: number }).daysLate : row.daysUntilDue;
      case 'category':
        return bucketLabels[row.bucket];
      case 'total':
        return decimal(row.totalCents);
      default:
        return decimal(row.balanceCents);
    }
  };
  const lines: (string | number | null)[][] = report.rows.map((row) => [
    row.number,
    ...keys.map((key) => cell(row, key)),
  ]);
  // The total balance goes under Balance when it is chosen.
  lines.push([
    'Total',
    ...keys.map((key) =>
      key === 'balance' ? decimal(report.rows.reduce((sum, row) => sum + row.balanceCents, 0)) : '',
    ),
  ]);
  return csvFile([title, header, ...lines]);
}
