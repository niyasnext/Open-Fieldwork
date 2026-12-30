import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { chosenColumns } from '../common/report-columns';
import { parse } from '../common/validation';
import { calendarDate } from '../time/time-input';
import { addDays, localMidnight } from '../time/time-policy';
import { decimal } from './invoices-report';
import { accrualStatuses } from './taxation';

type Tx = Prisma.TransactionClient;

/**
 * How often each product or service was used on sent quotes, scheduled jobs and sent invoices in a date range, and
 * the quoted, scheduled and invoiced amounts. Open Fieldwork's line items copy a catalog item's name rather than
 * linking to it, so items are grouped by name (ignoring case and surrounding spaces) and matched to the catalog by
 * name.
 */
export const productsReportQuery = z.object({ from: calendarDate.optional(), to: calendarDate.optional() }).strict();
export const productsCsvQuery = productsReportQuery.extend({ columns: z.string().max(400).optional() }).strict();
/** The columns after Item. */
export const productColumns = [
  { key: 'type', label: 'Type' },
  { key: 'inCatalog', label: 'In catalog' },
  { key: 'quotedCount', label: 'Quoted' },
  { key: 'quotedCents', label: 'Quoted amount' },
  { key: 'jobCount', label: 'Jobs' },
  { key: 'jobCents', label: 'Scheduled amount' },
  { key: 'invoicedCount', label: 'Invoiced' },
  { key: 'invoicedCents', label: 'Invoiced amount' },
] as const;

/** The grouping key: a name without case or surrounding and repeated spaces. */
export const itemKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
type Use = {
  quotedCount: number;
  quotedCents: number;
  jobCount: number;
  jobCents: number;
  invoicedCount: number;
  invoicedCents: number;
};
const empty = (): Use => ({
  quotedCount: 0,
  quotedCents: 0,
  jobCount: 0,
  jobCents: 0,
  invoicedCount: 0,
  invoicedCents: 0,
});
/** Adds lines to their items' totals; `name` keeps the first spelling seen. */
export function tally(
  items: Map<string, { name: string } & Use>,
  lines: { name: string; totalCents: number }[],
  count: 'quotedCount' | 'jobCount' | 'invoicedCount',
  cents: 'quotedCents' | 'jobCents' | 'invoicedCents',
) {
  for (const line of lines) {
    const key = itemKey(line.name);
    if (!key) continue;
    const item = items.get(key) ?? { name: line.name.trim().replace(/\s+/g, ' '), ...empty() };
    item[count] += 1;
    item[cents] += line.totalCents;
    items.set(key, item);
  }
}
/** Most invoiced first, then most quoted, then by name. */
export const byUse = (a: { name: string } & Use, b: { name: string } & Use) =>
  b.invoicedCents - a.invoicedCents ||
  b.quotedCents - a.quotedCents ||
  b.jobCents - a.jobCents ||
  a.name.localeCompare(b.name);

export async function productsReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(productsReportQuery, query);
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
  const line = { select: { name: true, totalCents: true } } as const;
  const [quotes, jobs, invoices, catalog] = await Promise.all([
    // Quoted: lines on quotes that were sent (an optional item left out by the client is not counted).
    tx.quote.findMany({
      where: { companyId, sentAt: window ?? { not: null } },
      select: { lineItems: { where: { OR: [{ optional: false }, { selected: true }] }, ...line } },
    }),
    // Jobs: lines on scheduled jobs, dated by their first dated visit.
    tx.job.findMany({
      where: { companyId, visits: { some: { startAt: { not: null } } } },
      select: {
        lineItems: line,
        visits: { where: { startAt: { not: null } }, orderBy: { startAt: 'asc' }, take: 1, select: { startAt: true } },
      },
    }),
    // Invoiced: lines on invoices sent (issued or marked as sent), bad debt included; drafts and voided invoices not.
    // A progress invoice's line bills its share (dueCents) of the item total.
    tx.invoice.findMany({
      where: { companyId, status: { in: [...accrualStatuses] }, issuedAt: window ?? { not: null } },
      select: { lineItems: { select: { name: true, totalCents: true, dueCents: true } } },
    }),
    tx.product.findMany({ where: { companyId }, select: { id: true, name: true, type: true, active: true } }),
  ]);
  const items = new Map<string, { name: string } & Use>();
  tally(
    items,
    quotes.flatMap((quote) => quote.lineItems),
    'quotedCount',
    'quotedCents',
  );
  tally(
    items,
    jobs
      .filter((job) => !window || (job.visits[0].startAt! >= window.gte && job.visits[0].startAt! < window.lt))
      .flatMap((job) => job.lineItems),
    'jobCount',
    'jobCents',
  );
  tally(
    items,
    invoices.flatMap((invoice) =>
      invoice.lineItems.map((item) => ({ name: item.name, totalCents: item.dueCents ?? item.totalCents })),
    ),
    'invoicedCount',
    'invoicedCents',
  );
  // An active catalog item wins over an archived one of the same name.
  const products = new Map<string, (typeof catalog)[number]>();
  for (const product of [...catalog].sort((a, b) => Number(a.active) - Number(b.active)))
    products.set(itemKey(product.name), product);
  const rows = [...items.entries()]
    .map(([key, item]) => {
      const product = products.get(key);
      return {
        key,
        ...item,
        productId: product?.id ?? null,
        type: product ? product.type : null,
        inCatalog: !!product,
      };
    })
    .sort(byUse);
  const totals = rows.reduce(
    (sum, row) => ({
      quotedCount: sum.quotedCount + row.quotedCount,
      quotedCents: sum.quotedCents + row.quotedCents,
      jobCount: sum.jobCount + row.jobCount,
      jobCents: sum.jobCents + row.jobCents,
      invoicedCount: sum.invoicedCount + row.invoicedCount,
      invoicedCents: sum.invoicedCents + row.invoicedCents,
    }),
    empty(),
  );
  return {
    from: input.from ?? null,
    to: input.to ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    columns: productColumns,
    totals,
    rows,
  };
}

export async function productsCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns, ...rest } = parse(productsCsvQuery, query);
  const chosen = chosenColumns(productColumns, columns);
  const report = await productsReport(tx, companyId, rest);
  const title = [
    'Products and services report',
    report.from ? `${report.from} to ${report.to}` : 'All time',
    report.timeZone,
    report.currency,
  ];
  const header = ['Item', ...chosen.map((column) => column.label)];
  const type = (value: string | null) =>
    value === 'SERVICE' ? 'Service' : value === 'PRODUCT' ? 'Product' : (value ?? '');
  const value = (row: Record<string, unknown>, key: string) =>
    key === 'type'
      ? type(row.type as string | null)
      : key === 'inCatalog'
        ? row.inCatalog
          ? 'Yes'
          : 'No'
        : key.endsWith('Cents')
          ? decimal(row[key] as number)
          : (row[key] as number);
  const lines: (string | number)[][] = report.rows.map((row) => [
    row.name,
    ...chosen.map((column) => value(row, column.key)),
  ]);
  lines.push([
    'Total',
    ...chosen.map((column) =>
      column.key === 'type' || column.key === 'inCatalog' ? '' : value(report.totals, column.key),
    ),
  ]);
  return csvFile([title, header, ...lines]);
}
