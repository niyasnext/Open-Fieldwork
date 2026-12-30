import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { chosenColumns } from '../common/report-columns';
import { parse } from '../common/validation';
import { decimal } from '../finance/invoices-report';
import { accrualStatuses } from '../finance/taxation';
import { calendarDate } from '../time/time-input';
import { addDays, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * Which lead sources bring the most valuable leads. Leads are the clients created in the date range (every client
 * starts as a lead); for each source, how many have a request, quote, job or invoice, and the value of each lead's
 * first invoice (later invoices do not count).
 */
export const leadSourceQuery = z.object({ from: calendarDate.optional(), to: calendarDate.optional() }).strict();
export const leadSourceCsvQuery = leadSourceQuery.extend({ columns: z.string().max(400).optional() }).strict();
/** The columns after Lead source. */
export const leadSourceColumns = [
  { key: 'leads', label: 'Leads' },
  { key: 'withRequest', label: 'Leads with request' },
  { key: 'withQuote', label: 'Leads with quote' },
  { key: 'withJob', label: 'Leads with job' },
  { key: 'withInvoice', label: 'Leads with invoice' },
  { key: 'invoiceValueCents', label: 'Invoice value' },
] as const;

type SourceRow = {
  leadSourceId: string | null;
  name: string;
  active: boolean;
  leads: number;
  withRequest: number;
  withQuote: number;
  withJob: number;
  withInvoice: number;
  invoiceValueCents: number;
};
/** Most invoice value first, then most leads, then by name; clients without a source come last. */
export const bySource = (a: SourceRow, b: SourceRow) =>
  Number(a.leadSourceId === null) - Number(b.leadSourceId === null) ||
  b.invoiceValueCents - a.invoiceValueCents ||
  b.leads - a.leads ||
  a.name.localeCompare(b.name);
/** Each client's first sent invoice (by when it was sent, then number). */
export function firstInvoices(
  invoices: { clientId: string; issuedAt: Date | null; number: number; totalCents: number }[],
) {
  const first = new Map<string, { issuedAt: Date | null; number: number; totalCents: number }>();
  for (const invoice of invoices) {
    const current = first.get(invoice.clientId);
    const earlier =
      !current ||
      (invoice.issuedAt?.getTime() ?? Infinity) < (current.issuedAt?.getTime() ?? Infinity) ||
      ((invoice.issuedAt?.getTime() ?? Infinity) === (current.issuedAt?.getTime() ?? Infinity) &&
        invoice.number < current.number);
    if (earlier) first.set(invoice.clientId, invoice);
  }
  return first;
}

export async function leadSourceReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(leadSourceQuery, query);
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
  const leads = await tx.client.findMany({
    where: { companyId, ...(window ? { createdAt: window } : {}) },
    select: { id: true, leadSourceId: true },
  });
  const ids = leads.map((lead) => lead.id);
  const inLeads = { companyId, clientId: { in: ids } };
  const [requests, quotes, jobs, invoices, sources] = ids.length
    ? await Promise.all([
        tx.serviceRequest.groupBy({ by: ['clientId'], where: inLeads }),
        tx.quote.groupBy({ by: ['clientId'], where: inLeads }),
        tx.job.groupBy({ by: ['clientId'], where: inLeads }),
        // Sent invoices (issued or marked as sent; bad debt included, drafts and voided invoices not).
        tx.invoice.findMany({
          where: { ...inLeads, status: { in: [...accrualStatuses] } },
          select: { clientId: true, issuedAt: true, number: true, totalCents: true },
        }),
        tx.leadSource.findMany({ where: { companyId }, select: { id: true, name: true, active: true } }),
      ])
    : [
        [],
        [],
        [],
        [],
        await tx.leadSource.findMany({ where: { companyId }, select: { id: true, name: true, active: true } }),
      ];
  const has = (rows: { clientId: string }[]) => new Set(rows.map((row) => row.clientId));
  const withRequest = has(requests),
    withQuote = has(quotes),
    withJob = has(jobs),
    first = firstInvoices(invoices);
  const named = new Map(sources.map((source) => [source.id, source]));
  const rows = new Map<string, SourceRow>();
  for (const lead of leads) {
    const key = lead.leadSourceId ?? '';
    const source = lead.leadSourceId ? named.get(lead.leadSourceId) : undefined;
    const row = rows.get(key) ?? {
      leadSourceId: lead.leadSourceId,
      name: source?.name ?? 'No lead source',
      active: source?.active ?? true,
      leads: 0,
      withRequest: 0,
      withQuote: 0,
      withJob: 0,
      withInvoice: 0,
      invoiceValueCents: 0,
    };
    row.leads += 1;
    if (withRequest.has(lead.id)) row.withRequest += 1;
    if (withQuote.has(lead.id)) row.withQuote += 1;
    if (withJob.has(lead.id)) row.withJob += 1;
    const invoice = first.get(lead.id);
    if (invoice) {
      row.withInvoice += 1;
      row.invoiceValueCents += invoice.totalCents;
    }
    rows.set(key, row);
  }
  const list = [...rows.values()].sort(bySource);
  const totals = list.reduce(
    (sum, row) => ({
      leads: sum.leads + row.leads,
      withRequest: sum.withRequest + row.withRequest,
      withQuote: sum.withQuote + row.withQuote,
      withJob: sum.withJob + row.withJob,
      withInvoice: sum.withInvoice + row.withInvoice,
      invoiceValueCents: sum.invoiceValueCents + row.invoiceValueCents,
    }),
    { leads: 0, withRequest: 0, withQuote: 0, withJob: 0, withInvoice: 0, invoiceValueCents: 0 },
  );
  return {
    from: input.from ?? null,
    to: input.to ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    columns: leadSourceColumns,
    totals,
    rows: list,
  };
}

export async function leadSourceCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns, ...rest } = parse(leadSourceCsvQuery, query);
  const chosen = chosenColumns(leadSourceColumns, columns);
  const report = await leadSourceReport(tx, companyId, rest);
  const title = [
    'Lead source report',
    report.from ? `Leads created ${report.from} to ${report.to}` : 'Leads created: all time',
    report.timeZone,
    report.currency,
  ];
  const header = ['Lead source', ...chosen.map((column) => column.label)];
  const value = (row: Record<string, unknown>, key: string) =>
    key === 'invoiceValueCents' ? decimal(row[key] as number) : (row[key] as number);
  const lines: (string | number)[][] = report.rows.map((row) => [
    row.name,
    ...chosen.map((column) => value(row, column.key)),
  ]);
  lines.push(['Total', ...chosen.map((column) => value(report.totals, column.key))]);
  return csvFile([title, header, ...lines]);
}
