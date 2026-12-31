import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { calendarDate } from '../time/time-input';
import { addDays, localMidnight } from '../time/time-policy';
import { accrualStatuses, invoiceAmounts, shareOf, TaxRows, type Amounts, type TaxRow } from './taxation';

type Tx = Prisma.TransactionClient;

/** company-local inclusive dates, at most 366 days (a tax year). */
export const taxationQuery = z.object({ from: calendarDate, to: calendarDate }).strict();
export const taxationCsvQuery = z
  .object({ from: calendarDate, to: calendarDate, basis: z.enum(['ACCRUAL', 'CASH']) })
  .strict();
export const MAX_TAXATION_DAYS = 366;
const dayNumber = (value: string) =>
  Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10))) / 86_400_000;

const invoiceSelect = {
  id: true,
  status: true,
  pricingMode: true,
  taxBps: true,
  taxName: true,
  taxComponents: true,
  subtotalCents: true,
  discountCents: true,
  taxCents: true,
  totalCents: true,
  badDebtCents: true,
  lineItems: { select: { totalCents: true, dueCents: true, taxable: true, chargeId: true } },
  charges: { select: { id: true, discountCents: true } },
} as const;

const presentRow = (row: TaxRow) => ({
  key: row.key,
  label: row.label,
  taxName: row.taxName,
  taxBps: row.taxBps,
  count: row.count,
  taxableCents: row.taxableCents,
  nonTaxableCents: row.nonTaxableCents,
  taxCents: row.taxCents,
  totalCents: row.totalCents,
  components: row.componentTax,
});

/**
 * Accrual (invoices sent in the range, bad debt apart) and cash (money received in the range,
 * split by the invoices it paid; deposit credit not applied to an invoice is unallocated). Read in one snapshot.
 */
export async function taxationReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(taxationQuery, query);
  if (input.from > input.to) throw new BadRequestException('The start date must not be after the end date');
  if (dayNumber(input.to) - dayNumber(input.from) + 1 > MAX_TAXATION_DAYS)
    throw new BadRequestException(`A taxation report covers at most ${MAX_TAXATION_DAYS} days`);
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, currency: true },
  });
  const window = {
    gte: localMidnight(input.from, company.timeZone),
    lt: localMidnight(addDays(input.to, 1), company.timeZone),
  };

  // Accrual: sent (issued or marked as sent) in the range; voided and draft invoices are not income.
  const sent = await tx.invoice.findMany({
    where: { companyId, issuedAt: window, status: { in: [...accrualStatuses] } },
    select: invoiceSelect,
    orderBy: { number: 'asc' },
  });
  const accrual = new TaxRows(),
    badDebt = new TaxRows();
  let writtenOffCents = 0;
  for (const invoice of sent) {
    if (invoice.status === 'BAD_DEBT') {
      badDebt.add(invoice, invoiceAmounts(invoice));
      writtenOffCents += invoice.badDebtCents ?? 0;
    } else accrual.add(invoice, invoiceAmounts(invoice));
  }

  // Cash: payments by when they were recorded, refunds by their date, deposits by when they were received (voided
  // deposits were never income), as the payments ledger and the business report count money received.
  const [payments, refunds, deposits, depositRefunds] = await Promise.all([
    tx.payment.findMany({ where: { companyId, createdAt: window }, select: { invoiceId: true, amountCents: true } }),
    tx.paymentRefund.findMany({
      where: { companyId, refundedAt: window },
      select: { invoiceId: true, amountCents: true },
    }),
    tx.deposit.findMany({
      where: { companyId, voidedAt: null, receivedAt: window },
      select: {
        amountCents: true,
        applications: { where: { releasedAt: null }, select: { invoiceId: true, amountCents: true } },
      },
    }),
    tx.depositRefund.findMany({ where: { companyId, refundedAt: window }, select: { amountCents: true } }),
  ]);
  const ids = new Set(
    [...payments, ...refunds, ...deposits.flatMap((deposit) => deposit.applications)].map((row) => row.invoiceId),
  );
  const paid = new Map(
    (await tx.invoice.findMany({ where: { companyId, id: { in: [...ids] } }, select: invoiceSelect })).map(
      (invoice) => [invoice.id, { invoice, amounts: invoiceAmounts(invoice) }],
    ),
  );
  const cash = new TaxRows();
  const take = (invoiceId: string, amountCents: number) => {
    const entry = paid.get(invoiceId)!;
    cash.add(entry.invoice, shareOf(amountCents, entry.amounts));
  };
  let paymentsCents = 0,
    refundsCents = 0,
    depositsCents = 0,
    unallocatedCents = 0;
  for (const payment of payments) {
    take(payment.invoiceId, payment.amountCents);
    paymentsCents += payment.amountCents;
  }
  for (const refund of refunds) {
    take(refund.invoiceId, -refund.amountCents);
    refundsCents += refund.amountCents;
  }
  for (const deposit of deposits) {
    depositsCents += deposit.amountCents;
    let applied = 0;
    for (const application of deposit.applications) {
      take(application.invoiceId, application.amountCents);
      applied += application.amountCents;
    }
    unallocatedCents += deposit.amountCents - applied;
  }
  // Credit returned to the client was never applied to an invoice, so it lowers the unallocated money.
  for (const refund of depositRefunds) {
    unallocatedCents -= refund.amountCents;
    refundsCents += refund.amountCents;
  }
  const cashTotals = cash.totals();
  const totals = (rows: TaxRows) => {
    const { count, ...amounts } = rows.totals();
    return { count, ...amounts };
  };
  return {
    from: input.from,
    to: input.to,
    timeZone: company.timeZone,
    currency: company.currency,
    accrual: {
      rows: accrual.list().map(presentRow),
      totals: totals(accrual),
      badDebt: { rows: badDebt.list().map(presentRow), totals: totals(badDebt), writtenOffCents },
    },
    cash: {
      rows: cash.list().map(presentRow),
      totals: totals(cash),
      unallocatedCents,
      collectedCents: cashTotals.totalCents + unallocatedCents,
      received: {
        paymentsCents,
        refundsCents,
        depositsCents,
        entries: payments.length + refunds.length + deposits.length + depositRefunds.length,
      },
    },
  };
}

const decimal = (cents: number) =>
  `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;
const rate = (bps: number) => (bps / 100).toFixed(4).replace(/\.?0+$/, '');

/** The report as CSV for one basis: each tax row, its component taxes, the totals and (cash) the unallocated money. */
export async function taxationCsv(tx: Tx, companyId: string, query: unknown) {
  const input = parse(taxationCsvQuery, query);
  const report = await taxationReport(tx, companyId, { from: input.from, to: input.to });
  const header = [
    'Section',
    'Tax',
    'Rate %',
    input.basis === 'ACCRUAL' ? 'Invoices' : 'Entries',
    'Taxable',
    'Non-taxable',
    'Tax',
    'Total',
    'Currency',
  ];
  const lines: unknown[][] = [];
  const section = (
    name: string,
    rows: ReturnType<typeof presentRow>[],
    total: Amounts & { count: number },
    count: boolean,
  ) => {
    for (const row of rows) {
      lines.push([
        name,
        row.label,
        rate(row.taxBps),
        count ? row.count : '',
        decimal(row.taxableCents),
        decimal(row.nonTaxableCents),
        decimal(row.taxCents),
        decimal(row.totalCents),
        report.currency,
      ]);
      if (row.components.length > 1)
        for (const component of row.components)
          lines.push([
            name,
            `${row.label}: ${component.name}`,
            rate(component.rateBps),
            '',
            '',
            '',
            decimal(component.cents),
            '',
            report.currency,
          ]);
    }
    lines.push([
      name,
      'Total',
      '',
      count ? total.count : '',
      decimal(total.taxableCents),
      decimal(total.nonTaxableCents),
      decimal(total.taxCents),
      decimal(total.totalCents),
      report.currency,
    ]);
  };
  if (input.basis === 'ACCRUAL') {
    section('Sent invoices', report.accrual.rows, report.accrual.totals, true);
    section('Bad debt', report.accrual.badDebt.rows, report.accrual.badDebt.totals, true);
    lines.push([
      'Bad debt',
      'Written off',
      '',
      '',
      '',
      '',
      '',
      decimal(report.accrual.badDebt.writtenOffCents),
      report.currency,
    ]);
  } else {
    section('Collected', report.cash.rows, report.cash.totals, false);
    lines.push([
      'Collected',
      'Unallocated (deposit credit not applied to an invoice)',
      '',
      '',
      '',
      '',
      '',
      decimal(report.cash.unallocatedCents),
      report.currency,
    ]);
    lines.push([
      'Collected',
      'Total collected',
      '',
      '',
      '',
      '',
      '',
      decimal(report.cash.collectedCents),
      report.currency,
    ]);
  }
  const title = [
    `Taxation report (${input.basis === 'ACCRUAL' ? 'accrual' : 'cash'})`,
    `${report.from} to ${report.to}`,
    report.timeZone,
  ];
  return csvFile([title, header, ...lines]);
}
