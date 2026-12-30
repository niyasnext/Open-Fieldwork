import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { calendarDate } from '../time/time-input';
import { addDays, localDate, localMidnight } from '../time/time-policy';
import { decimal, MAX_REPORT_INVOICES } from './invoices-report';
import { accrualStatuses } from './taxation';
import { transactionChart } from './transaction-chart';

type Tx = Prisma.TransactionClient;

/**
 * Invoices issued and money received or refunded, by entry date, with an overview of paid or deposited, refunded,
 * invoiced and the balance. Only successful money movements are listed: payments, deposits (not ones voided as
 * mistakes) and refunds. It also has a Growth and Cumulative chart (transaction-chart.ts), by day or week
 * (`groupBy`); the CSV carries the list.
 */
export const transactionsQuery = z
  .object({
    type: z.enum(['ALL', 'PAID', 'REFUNDED', 'INVOICED']).default('ALL'),
    from: calendarDate.optional(),
    to: calendarDate.optional(),
    groupBy: z.enum(['day', 'week']).optional(),
  })
  .strict();
export const transactionsCsvQuery = transactionsQuery.extend({ columns: z.string().max(4000).optional() }).strict();
export const transactionColumns = [
  { key: 'date', label: 'Date' },
  { key: 'type', label: 'Type' },
  { key: 'total', label: 'Total' },
  { key: 'note', label: 'Note' },
  { key: 'reference', label: 'Reference / check #' },
  { key: 'invoiceNumbers', label: 'Invoice #' },
  { key: 'method', label: 'Method' },
  { key: 'jobNumbers', label: 'Job #' },
  { key: 'postalCode', label: 'Postal code' },
  { key: 'paidLessTax', label: 'Paid - tax' },
  { key: 'refundedOn', label: 'Refunded on' },
] as const;
export const typeLabels: Record<string, string> = {
  INVOICE: 'Invoice',
  PAYMENT: 'Payment',
  DEPOSIT: 'Deposit',
  REFUND: 'Refund',
};
type Applied = { invoiceId: string; amountCents: number }[];
/** The part of an amount applied to invoices that is not their tax (each invoice's own tax share); none when nothing is applied. */
export function lessTax(applied: Applied, invoices: Map<string, { totalCents: number; taxCents: number }>) {
  if (!applied.length) return null;
  return applied.reduce((sum, part) => {
    const invoice = invoices.get(part.invoiceId);
    return (
      sum +
      (invoice && invoice.totalCents > 0
        ? Math.round((part.amountCents * (invoice.totalCents - invoice.taxCents)) / invoice.totalCents)
        : part.amountCents)
    );
  }, 0);
}

type RawRow = {
  kind: string;
  id: string;
  clientId: string;
  clientName: string;
  at: Date;
  amountCents: number;
  method: string | null;
  reference: string | null;
  note: string | null;
  applied: Applied | null;
  refundedAt: Date | null;
};

export async function transactionsReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(transactionsQuery, query);
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates, or neither for all time');
  if (input.from && input.to && input.from > input.to)
    throw new BadRequestException('The start date must not be after the end date');
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, currency: true, timeSettings: { select: { weekStartsOn: true } } },
  });
  const window =
    input.from && input.to
      ? { gte: localMidnight(input.from, company.timeZone), lt: localMidnight(addDays(input.to, 1), company.timeZone) }
      : undefined;
  const kinds =
    input.type === 'PAID'
      ? ['PAYMENT', 'DEPOSIT']
      : input.type === 'REFUNDED'
        ? ['REFUND']
        : input.type === 'INVOICED'
          ? ['INVOICE']
          : ['PAYMENT', 'DEPOSIT', 'REFUND', 'INVOICE'];
  const all = Prisma.sql`
    WITH entries AS (
      SELECT 'PAYMENT' AS kind, p.id, i."clientId", p."createdAt" AS at, p."amountCents", p.method, p.reference, NULL::text AS note,
        jsonb_build_array(jsonb_build_object('invoiceId', i.id, 'amountCents', p."amountCents")) AS applied,
        (SELECT max(r."refundedAt") FROM "PaymentRefund" r WHERE r."paymentId" = p.id) AS "refundedAt"
      FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId"
      WHERE p."companyId" = ${companyId} AND p."clientPaymentId" IS NULL
      UNION ALL
      SELECT 'PAYMENT', cp.id, cp."clientId", cp."createdAt", cp."amountCents", cp.method, cp.reference, NULL,
        (SELECT jsonb_agg(jsonb_build_object('invoiceId', p."invoiceId", 'amountCents', p."amountCents")) FROM "Payment" p WHERE p."clientPaymentId" = cp.id),
        (SELECT max(r."refundedAt") FROM "PaymentRefund" r JOIN "Payment" p ON p.id = r."paymentId" WHERE p."clientPaymentId" = cp.id)
      FROM "ClientPayment" cp WHERE cp."companyId" = ${companyId}
      UNION ALL
      SELECT 'DEPOSIT', d.id, d."clientId", d."receivedAt", d."amountCents", d.method, d.reference, NULL,
        (SELECT jsonb_agg(jsonb_build_object('invoiceId', a."invoiceId", 'amountCents', a."amountCents")) FROM "DepositApplication" a WHERE a."depositId" = d.id AND a."releasedAt" IS NULL),
        CASE WHEN d."voidReason" = 'REFUNDED' THEN d."voidedAt" ELSE (SELECT max(dr."refundedAt") FROM "DepositRefund" dr WHERE dr."depositId" = d.id) END
      FROM "Deposit" d WHERE d."companyId" = ${companyId} AND (d."voidedAt" IS NULL OR d."voidReason" = 'REFUNDED')
      UNION ALL
      -- Part of a deposit's credit returned to the client.
      SELECT 'REFUND', dr.id, d."clientId", dr."refundedAt", dr."amountCents", dr.method, dr.reference, dr.note, NULL, NULL
      FROM "DepositRefund" dr JOIN "Deposit" d ON d.id = dr."depositId" WHERE dr."companyId" = ${companyId}
      UNION ALL
      SELECT 'REFUND', r.id, i."clientId", r."refundedAt", r."amountCents", r.method, r.reference, r.note,
        jsonb_build_array(jsonb_build_object('invoiceId', i.id, 'amountCents', r."amountCents")), NULL
      FROM "PaymentRefund" r JOIN "Invoice" i ON i.id = r."invoiceId" WHERE r."companyId" = ${companyId}
      UNION ALL
      SELECT 'REFUND', 'deposit-refund:' || d.id, d."clientId", d."voidedAt", d."amountCents", d.method, d.reference, NULL, NULL, NULL
      FROM "Deposit" d WHERE d."companyId" = ${companyId} AND d."voidReason" = 'REFUNDED' AND d."voidedAt" IS NOT NULL
      UNION ALL
      SELECT 'INVOICE', i.id, i."clientId", i."issuedAt", i."totalCents", NULL, NULL, NULL,
        jsonb_build_array(jsonb_build_object('invoiceId', i.id, 'amountCents', i."totalCents")), NULL
      FROM "Invoice" i WHERE i."companyId" = ${companyId} AND i."issuedAt" IS NOT NULL AND i.status::text IN (${Prisma.join([...accrualStatuses])})
    )
    SELECT e.*, c.name AS "clientName" FROM entries e JOIN "Client" c ON c.id = e."clientId" AND c."companyId" = ${companyId}
    WHERE TRUE ${window ? Prisma.sql`AND e.at >= ${window.gte} AND e.at < ${window.lt}` : Prisma.empty}`;
  const found = await tx.$queryRaw<RawRow[]>(Prisma.sql`${all} ORDER BY e.at DESC, e.id ASC`);
  // The overview covers every kind in the range; the type filter narrows the list only.
  const overview = {
    paid: { count: 0, cents: 0 },
    refunded: { count: 0, cents: 0 },
    invoiced: { count: 0, cents: 0 },
    balanceCents: 0,
  };
  for (const row of found) {
    const target =
      row.kind === 'INVOICE' ? overview.invoiced : row.kind === 'REFUND' ? overview.refunded : overview.paid;
    target.count += 1;
    target.cents += Number(row.amountCents);
  }
  // The balance is what was invoiced in the range less what was paid, plus what was refunded.
  overview.balanceCents = overview.invoiced.cents - overview.paid.cents + overview.refunded.cents;
  const listed = found.filter((row) => kinds.includes(row.kind));
  if (listed.length > MAX_REPORT_INVOICES)
    throw new BadRequestException(
      `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} transactions match; choose a shorter date range or a type`,
    );
  const invoiceIds = [...new Set(listed.flatMap((row) => (row.applied ?? []).map((part) => part.invoiceId)))];
  const invoices = new Map(
    (invoiceIds.length
      ? await tx.invoice.findMany({
          where: { companyId, id: { in: invoiceIds } },
          select: {
            id: true,
            number: true,
            totalCents: true,
            taxCents: true,
            jobId: true,
            job: { select: { number: true } },
            sourceJobs: { select: { job: { select: { number: true } } } },
            property: { select: { postalCode: true } },
          },
        })
      : []
    ).map((invoice) => [invoice.id, invoice]),
  );
  const rows = listed.map((row) => {
    const applied = row.applied ?? [],
      related = applied
        .map((part) => invoices.get(part.invoiceId))
        .filter((invoice): invoice is NonNullable<typeof invoice> => !!invoice);
    const jobNumbers = [
      ...new Set(
        related.flatMap((invoice) => [
          ...(invoice.job ? [invoice.job.number] : []),
          ...invoice.sourceJobs.map((link) => link.job.number),
        ]),
      ),
    ].sort((a, b) => a - b);
    return {
      id: row.id,
      kind: row.kind,
      type: typeLabels[row.kind],
      clientId: row.clientId,
      clientName: row.clientName,
      at: row.at.toISOString(),
      date: localDate(row.at, company.timeZone),
      totalCents: Number(row.amountCents),
      note: row.note,
      reference: row.reference,
      method: row.method,
      invoiceNumbers: [...new Set(related.map((invoice) => invoice.number))].sort((a, b) => a - b),
      jobNumbers,
      postalCode: related.find((invoice) => invoice.property?.postalCode)?.property?.postalCode ?? null,
      paidLessTaxCents: lessTax(
        applied.map((part) => ({ invoiceId: part.invoiceId, amountCents: Number(part.amountCents) })),
        invoices,
      ),
      refundedOn: row.refundedAt ? localDate(row.refundedAt, company.timeZone) : null,
    };
  });
  // The Growth and Cumulative views chart the overview's figures (every type in the range, whatever the list shows).
  const chart = transactionChart(
    found.map((row) => ({ date: localDate(row.at, company.timeZone), kind: row.kind, cents: Number(row.amountCents) })),
    { from: input.from ?? null, to: input.to ?? null },
    input.groupBy ?? 'day',
    company.timeSettings?.weekStartsOn ?? 1,
  );
  return {
    type: input.type,
    from: input.from ?? null,
    to: input.to ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    columns: transactionColumns,
    overview,
    chart,
    rows,
  };
}

type Row = Awaited<ReturnType<typeof transactionsReport>>['rows'][number];
export function transactionCell(row: Row, key: string): string | number | null {
  switch (key) {
    case 'total':
      return decimal(row.totalCents);
    case 'paidLessTax':
      return row.paidLessTaxCents === null ? null : decimal(row.paidLessTaxCents);
    case 'invoiceNumbers':
      return row.invoiceNumbers.map((number) => `#${number}`).join(', ');
    case 'jobNumbers':
      return row.jobNumbers.map((number) => `#${number}`).join(', ');
    default:
      return (row as unknown as Record<string, string | null>)[key] ?? null;
  }
}

export async function transactionsCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns, groupBy: _groupBy, ...rest } = parse(transactionsCsvQuery, query);
  const report = await transactionsReport(tx, companyId, rest);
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
    'Transaction list',
    `Entry date: ${report.from ? `${report.from} to ${report.to}` : 'All time'}`,
    report.timeZone,
    report.currency,
  ];
  const lines = [
    title,
    ['Client name', ...keys.map((key) => known.get(key)!)],
    ...report.rows.map((row) => [row.clientName, ...keys.map((key) => transactionCell(row, key))]),
  ];
  return csvFile(lines);
}
