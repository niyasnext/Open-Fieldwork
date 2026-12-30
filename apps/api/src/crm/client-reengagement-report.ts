import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { localDate, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * Clients whose last closed job closed more than 12 months ago, to win them back. A client with an active job (such
 * as an ongoing recurring one) can still appear.
 */
export const reengagementQuery = z.object({}).strict();
export const reengagementCsvQuery = z.object({ columns: z.string().max(4000).optional() }).strict();
export const reengagementColumns = [
  { key: 'phone', label: 'Phone #' },
  { key: 'email', label: 'Email' },
  { key: 'billingAddress', label: 'Billing address' },
  { key: 'lastJobClosedDate', label: 'Last job closed' },
] as const;

/** The same calendar date a year earlier (29 February becomes 28 February). */
export function yearBefore(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  const last = new Date(Date.UTC(year - 1, month, 0)).getUTCDate();
  return `${year - 1}-${String(month).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

export async function reengagementReport(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  parse(reengagementQuery, query);
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, currency: true },
  });
  // A job closed on or after the same date last year counts as closed in the last 12 months.
  const since = yearBefore(localDate(now, company.timeZone)),
    cutoff = localMidnight(since, company.timeZone);
  const closed = await tx.job.groupBy({
    by: ['clientId'],
    where: { companyId, status: { not: 'ACTIVE' }, completedAt: { not: null } },
    _max: { completedAt: true },
  });
  const stale = new Map(
    closed
      .filter((row) => row._max.completedAt && row._max.completedAt < cutoff)
      .map((row) => [row.clientId, row._max.completedAt!]),
  );
  if (stale.size > MAX_REPORT_INVOICES)
    throw new BadRequestException(`More than ${MAX_REPORT_INVOICES.toLocaleString('en')} clients match`);
  const clients = stale.size
    ? await tx.client.findMany({
        where: { companyId, archived: false, id: { in: [...stale.keys()] } },
        select: { id: true, name: true, phone: true, email: true, billingAddress: true },
      })
    : [];
  const rows = clients
    .map((client) => ({
      id: client.id,
      name: client.name,
      phone: client.phone,
      email: client.email,
      billingAddress: client.billingAddress,
      lastJobClosedAt: stale.get(client.id)!,
    }))
    // Most recently closed first, then by name.
    .sort((a, b) => b.lastJobClosedAt.getTime() - a.lastJobClosedAt.getTime() || a.name.localeCompare(b.name))
    .map(({ lastJobClosedAt, ...row }) => ({
      ...row,
      lastJobClosedDate: localDate(lastJobClosedAt, company.timeZone),
    }));
  return { since, timeZone: company.timeZone, currency: company.currency, columns: reengagementColumns, rows };
}

export async function reengagementCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns } = parse(reengagementCsvQuery, query);
  const report = await reengagementReport(tx, companyId, {});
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
  const title = ['Client re-engagement report', `No job closed since ${report.since}`, report.timeZone];
  const lines = [
    title,
    ['Name', ...keys.map((key) => known.get(key)!)],
    ...report.rows.map((row) => [
      row.name,
      ...keys.map((key) => (row as unknown as Record<string, string | null>)[key] ?? null),
    ]),
  ];
  return csvFile(lines);
}
