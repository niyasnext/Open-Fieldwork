import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { calendarDate } from '../time/time-input';
import { addDays, localMidnight } from '../time/time-policy';
import { decimal } from './invoices-report';
import { accrualStatuses } from './taxation';

type Tx = Prisma.TransactionClient;

/**
 * Which clients owe and which have credit, from the invoices, write-offs and money of a date range (or all time).
 * Over all time a client's balance here equals the account balance on their billing card: open invoice balances less
 * unapplied credit.
 */
export const clientBalanceQuery = z
  .object({
    from: calendarDate.optional(),
    to: calendarDate.optional(),
    show: z.enum(['ALL', 'OWING', 'CREDIT']).default('ALL'),
  })
  .strict();

type Amounts = { invoicedCents: number; writtenOffCents: number; paidCents: number; initialCents?: number };
/** Balance = invoiced + initial balances − written off − paid (payments less refunds, plus deposits). */
export const balanceFrom = (amounts: Amounts) =>
  amounts.invoicedCents + (amounts.initialCents ?? 0) - amounts.writtenOffCents - amounts.paidCents;
/** Largest owing first, then by name. */
export const byBalance = (a: { balanceCents: number; name: string }, b: { balanceCents: number; name: string }) =>
  b.balanceCents - a.balanceCents || a.name.localeCompare(b.name);

export async function clientBalanceReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(clientBalanceQuery, query);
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
  const [invoiced, writtenOff, payments, refunds, deposits, held, initial, depositRefunds] = await Promise.all([
    // Sent invoices (issued or marked as sent), bad debt included; drafts and voided invoices are not owed.
    tx.invoice.groupBy({
      by: ['clientId'],
      where: { companyId, status: { in: [...accrualStatuses] }, issuedAt: window ?? { not: null } },
      _sum: { totalCents: true },
    }),
    tx.invoice.groupBy({
      by: ['clientId'],
      where: { companyId, status: 'BAD_DEBT', ...(window ? { badDebtAt: window } : {}) },
      _sum: { badDebtCents: true },
    }),
    tx.payment.findMany({
      where: { companyId, ...(window ? { createdAt: window } : {}) },
      select: { amountCents: true, invoice: { select: { clientId: true } } },
    }),
    tx.paymentRefund.findMany({
      where: { companyId, ...(window ? { refundedAt: window } : {}) },
      select: { amountCents: true, invoice: { select: { clientId: true } } },
    }),
    tx.deposit.groupBy({
      by: ['clientId'],
      where: { companyId, voidedAt: null, ...(window ? { receivedAt: window } : {}) },
      _sum: { amountCents: true },
    }),
    // The share of those deposits held for a draft invoice counts once the invoice is sent, as on statements.
    tx.depositApplication.groupBy({
      by: ['clientId'],
      where: {
        companyId,
        releasedAt: null,
        invoice: { status: 'DRAFT' },
        ...(window ? { deposit: { receivedAt: window } } : {}),
      },
      _sum: { amountCents: true },
    }),
    // Standing initial balances, set within the range.
    tx.clientInitialBalance.groupBy({
      by: ['clientId'],
      where: { companyId, removedAt: null, ...(window ? { createdAt: window } : {}) },
      _sum: { amountCents: true },
    }),
    // Deposit credit returned to the client, within the range.
    tx.depositRefund.findMany({
      where: { companyId, ...(window ? { refundedAt: window } : {}) },
      select: { amountCents: true, deposit: { select: { clientId: true } } },
    }),
  ]);
  const totals = new Map<string, Amounts>();
  const add = (clientId: string, key: keyof Amounts, cents: number) => {
    const row = totals.get(clientId) ?? { invoicedCents: 0, initialCents: 0, writtenOffCents: 0, paidCents: 0 };
    row[key] += cents;
    totals.set(clientId, row);
  };
  for (const row of invoiced) add(row.clientId, 'invoicedCents', row._sum.totalCents ?? 0);
  for (const row of writtenOff) add(row.clientId, 'writtenOffCents', row._sum.badDebtCents ?? 0);
  for (const row of payments) add(row.invoice.clientId, 'paidCents', row.amountCents);
  for (const row of refunds) add(row.invoice.clientId, 'paidCents', -row.amountCents);
  for (const row of deposits) add(row.clientId, 'paidCents', row._sum.amountCents ?? 0);
  for (const row of held) add(row.clientId, 'paidCents', -(row._sum.amountCents ?? 0));
  for (const row of depositRefunds) add(row.deposit.clientId, 'paidCents', -row.amountCents);
  for (const row of initial) add(row.clientId, 'initialCents', row._sum.amountCents ?? 0);
  const clients = await tx.client.findMany({
    where: { companyId, id: { in: [...totals.keys()] } },
    select: { id: true, name: true, phone: true, email: true },
  });
  const all = clients
    .map((client) => {
      const amounts = totals.get(client.id)!;
      return {
        clientId: client.id,
        name: client.name,
        phone: client.phone,
        email: client.email,
        ...amounts,
        balanceCents: balanceFrom(amounts),
      };
    })
    .sort(byBalance);
  const owing = all.filter((row) => row.balanceCents > 0),
    credit = all.filter((row) => row.balanceCents < 0);
  return {
    from: input.from ?? null,
    to: input.to ?? null,
    show: input.show,
    timeZone: company.timeZone,
    currency: company.currency,
    overview: {
      owing: { count: owing.length, totalCents: owing.reduce((sum, row) => sum + row.balanceCents, 0) },
      credit: { count: credit.length, totalCents: -credit.reduce((sum, row) => sum + row.balanceCents, 0) },
    },
    rows: input.show === 'OWING' ? owing : input.show === 'CREDIT' ? credit : all,
  };
}

export async function clientBalanceCsv(tx: Tx, companyId: string, query: unknown) {
  const report = await clientBalanceReport(tx, companyId, query);
  const title = [
    'Client balance summary',
    report.from ? `${report.from} to ${report.to}` : 'All time',
    report.timeZone,
    report.currency,
  ];
  const header = ['Client', 'Balance', 'Paid to date', 'Invoiced', 'Initial balance', 'Written off', 'Phone', 'Email'];
  const lines = report.rows.map((row) => [
    row.name,
    decimal(row.balanceCents),
    decimal(row.paidCents),
    decimal(row.invoicedCents),
    decimal(row.initialCents ?? 0),
    decimal(row.writtenOffCents),
    row.phone,
    row.email,
  ]);
  return csvFile([title, header, ...lines]);
}
