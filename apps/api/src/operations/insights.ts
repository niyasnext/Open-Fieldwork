import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { parse } from '../common/validation';
import { leadSourceReport } from '../crm/lead-source-report';
import { clientBalanceReport } from '../finance/client-balance-report';
import { daysBetween, paidDate } from '../finance/invoices-report';
import { projectedIncome } from '../finance/receivables-report';
import { calendarDate } from '../time/time-input';
import { addDays, localDate, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * The business at a glance, from the same rules as the reports each widget opens. Revenue is the value of sent
 * invoices (not drafts or voided ones) after discounts and before tax, by the company-local day each was sent, as for
 * revenue goals. Days are company-local; "the last 30 days" include today.
 */
const DAY = 86_400_000;

/** The same day a year earlier (29 February becomes 28 February). */
export function yearEarlier(day: string) {
  const [year, month, date] = day.split('-').map(Number);
  const last = new Date(Date.UTC(year - 1, month, 0)).getUTCDate();
  return `${year - 1}-${String(month).padStart(2, '0')}-${String(Math.min(date, last)).padStart(2, '0')}`;
}
/** A change in basis points (1250 = up 12.5%), or null when there is nothing to compare with. */
export const trendBps = (current: number, previous: number) =>
  previous === 0 ? null : Math.round(((current - previous) * 10_000) / previous);
/** The average of spans in milliseconds, rounded to whole days, or null for none. */
export const averageDays = (spans: number[]) =>
  spans.length ? Math.round(spans.reduce((sum, span) => sum + span, 0) / spans.length / DAY) : null;
const shareBps = (part: number, whole: number) => (whole ? Math.round((part * 10_000) / whole) : 0);

export async function companyClock(tx: Tx, companyId: string, now: Date) {
  const [company, settings] = await Promise.all([
    tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true, currency: true } }),
    tx.timeSettings.findUnique({ where: { companyId }, select: { weekStartsOn: true } }),
  ]);
  return { ...company, weekStartsOn: settings?.weekStartsOn ?? 1, today: localDate(now, company.timeZone) };
}
const between = (from: string, to: string, timeZone: string) => ({
  gte: localMidnight(from, timeZone),
  lt: localMidnight(addDays(to, 1), timeZone),
});
/** The first day of the month `offset` months after the month of `day` (negative goes back). */
export const monthFrom = (day: string, offset: number) =>
  new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + offset, 1)).toISOString().slice(0, 10);

/** Named periods, resolved against the company's today; custom dates are `from` and `to`. */
export const periods = ['MONTH_TO_DATE', 'LAST_MONTH', 'YEAR_TO_DATE', 'LAST_30_DAYS'] as const;
export type Period = (typeof periods)[number];
export function periodRange(period: Period, today: string) {
  if (period === 'LAST_MONTH') return { from: monthFrom(today, -1), to: addDays(monthFrom(today, 0), -1) };
  if (period === 'YEAR_TO_DATE') return { from: `${today.slice(0, 4)}-01-01`, to: today };
  if (period === 'LAST_30_DAYS') return { from: addDays(today, -29), to: today };
  return { from: monthFrom(today, 0), to: today };
}
export const rangeQuery = z
  .object({ period: z.enum(periods).optional(), from: calendarDate.optional(), to: calendarDate.optional() })
  .strict();
export function dateRange(input: z.infer<typeof rangeQuery>, today: string, fallback: Period) {
  if (input.period && (input.from || input.to)) throw new BadRequestException('Choose a period or dates, not both');
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates');
  const period = input.from ? 'CUSTOM' : (input.period ?? fallback);
  const { from, to } =
    input.from && input.to ? { from: input.from, to: input.to } : periodRange(period as Period, today);
  if (from > to) throw new BadRequestException('The start date must not be after the end date');
  if (daysBetween(from, to) > 3660) throw new BadRequestException('Choose at most ten years');
  return { period, from, to };
}

// ---------- Overview ----------

export const overviewLabels = {
  newLeads: 'New leads',
  newRequests: 'New requests',
  convertedQuotes: 'Converted quotes',
  newOneOffJobs: 'New one-off jobs',
  newRecurringJobs: 'New recurring jobs',
} as const;

/** Counts for a period (month to date by default) or dates, each against the same dates of the previous year. */
export async function insightsOverview(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  const clock = await companyClock(tx, companyId, now);
  const { period, from, to } = dateRange(parse(rangeQuery, query), clock.today, 'MONTH_TO_DATE');
  const previous = { from: yearEarlier(from), to: yearEarlier(to) };
  const counts = async (range: { from: string; to: string }) => {
    const createdAt = between(range.from, range.to, clock.timeZone);
    const [newLeads, newRequests, convertedQuotes, newOneOffJobs, newRecurringJobs] = await Promise.all([
      // Every client starts as a lead, so the new leads are the clients added.
      tx.client.count({ where: { companyId, createdAt } }),
      tx.serviceRequest.count({ where: { companyId, createdAt } }),
      // A quote is converted when its job is created.
      tx.job.count({ where: { companyId, createdAt, quoteId: { not: null } } }),
      tx.job.count({ where: { companyId, createdAt, recurringRule: null } }),
      tx.job.count({ where: { companyId, createdAt, recurringRule: { not: null } } }),
    ]);
    return { newLeads, newRequests, convertedQuotes, newOneOffJobs, newRecurringJobs };
  };
  const [current, before] = await Promise.all([counts({ from, to }), counts(previous)]);
  const keys = Object.keys(overviewLabels) as (keyof typeof overviewLabels)[];
  return {
    period,
    from,
    to,
    previous,
    today: clock.today,
    timeZone: clock.timeZone,
    metrics: keys.map((key) => ({
      key,
      label: overviewLabels[key],
      value: current[key],
      previous: before[key],
      trendBps: trendBps(current[key], before[key]),
    })),
  };
}

// ---------- Revenue ----------

export const revenueRanges = [
  'LAST_12_WEEKS',
  'THIS_YEAR',
  'LAST_12_MONTHS',
  'LAST_YEAR_TO_DATE',
  'LAST_2_YEARS_TO_DATE',
  'LAST_3_YEARS_TO_DATE',
] as const;
export const revenueQuery = z.object({ range: z.enum(revenueRanges).default('THIS_YEAR') }).strict();
type Bucket = { start: string; end: string; label: string };
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A range's buckets, oldest first: weeks from the company's first weekday, or calendar months; the last one holds today. */
export function revenueBuckets(range: (typeof revenueRanges)[number], today: string, weekStartsOn: number): Bucket[] {
  if (range === 'LAST_12_WEEKS') {
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const thisWeek = addDays(today, -((weekday - weekStartsOn + 7) % 7));
    return Array.from({ length: 12 }, (_, index) => {
      const start = addDays(thisWeek, (index - 11) * 7);
      return { start, end: addDays(start, 7), label: start };
    });
  }
  const years = {
    THIS_YEAR: 0,
    LAST_12_MONTHS: 0,
    LAST_YEAR_TO_DATE: 1,
    LAST_2_YEARS_TO_DATE: 2,
    LAST_3_YEARS_TO_DATE: 3,
  }[range];
  // This year shows all twelve months; the others end with this month.
  const first = range === 'LAST_12_MONTHS' ? monthFrom(today, -11) : `${Number(today.slice(0, 4)) - years}-01-01`;
  const count = range === 'THIS_YEAR' || range === 'LAST_12_MONTHS' ? 12 : 12 * years + Number(today.slice(5, 7));
  return Array.from({ length: count }, (_, index) => {
    const start = monthFrom(first, index);
    return {
      start,
      end: monthFrom(start, 1),
      label: `${monthNames[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}`,
    };
  });
}

/** Sent invoice revenue in each bucket. */
export async function revenueIn(
  tx: Tx,
  companyId: string,
  buckets: { start: string; end: string }[],
  timeZone: string,
) {
  const invoices = await tx.invoice.findMany({
    where: {
      companyId,
      status: { notIn: ['DRAFT', 'VOID'] },
      issuedAt: {
        gte: localMidnight(buckets[0].start, timeZone),
        lt: localMidnight(buckets[buckets.length - 1].end, timeZone),
      },
    },
    select: { issuedAt: true, subtotalCents: true, discountCents: true },
  });
  const totals = buckets.map(() => 0);
  for (const invoice of invoices) {
    const day = localDate(invoice.issuedAt!, timeZone);
    const index = buckets.findIndex((bucket) => day >= bucket.start && day < bucket.end);
    if (index >= 0) totals[index] += invoice.subtotalCents - invoice.discountCents;
  }
  return totals;
}

/** Revenue by week or month; "this year" also gives last year's months and both years to date. */
export async function insightsRevenue(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  const input = parse(revenueQuery, query);
  const clock = await companyClock(tx, companyId, now);
  const buckets = revenueBuckets(input.range, clock.today, clock.weekStartsOn);
  const current = await revenueIn(tx, companyId, buckets, clock.timeZone);
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const result = {
    range: input.range,
    unit: input.range === 'LAST_12_WEEKS' ? 'WEEK' : 'MONTH',
    timeZone: clock.timeZone,
    currency: clock.currency,
    totalCents: sum(current),
    buckets: buckets.map((bucket, index) => ({
      start: bucket.start,
      label: bucket.label,
      revenueCents: current[index],
    })),
  };
  if (input.range !== 'THIS_YEAR') return result;
  const previous = await revenueIn(
    tx,
    companyId,
    buckets.map((bucket) => ({ start: yearEarlier(bucket.start), end: yearEarlier(bucket.end) })),
    clock.timeZone,
  );
  // Through today, and through the same day last year.
  const yearStart = `${clock.today.slice(0, 4)}-01-01`;
  const [thisYear, lastYear] = await Promise.all([
    revenueIn(tx, companyId, [{ start: yearStart, end: addDays(clock.today, 1) }], clock.timeZone),
    revenueIn(
      tx,
      companyId,
      [{ start: yearEarlier(yearStart), end: addDays(yearEarlier(clock.today), 1) }],
      clock.timeZone,
    ),
  ]);
  return {
    ...result,
    buckets: result.buckets.map((bucket, index) => ({ ...bucket, previousYearCents: previous[index] })),
    previousYearTotalCents: sum(previous),
    yearToDateCents: thisYear[0],
    previousYearToDateCents: lastYear[0],
    yearToDateTrendBps: trendBps(thisYear[0], lastYear[0]),
  };
}

/**
 * The value of "sent first invoices" of the leads created in the last 90 days, by lead source. It is the lead source
 * report for those 90 days, so the widget and the report it opens agree (that report's invoice value, which is
 * each first invoice's total).
 */
export async function insightsRevenueByLeadSource(tx: Tx, companyId: string, now = new Date()) {
  const clock = await companyClock(tx, companyId, now);
  const from = addDays(clock.today, -89);
  const report = await leadSourceReport(tx, companyId, { from, to: clock.today });
  const sources = report.rows
    .filter((row) => row.invoiceValueCents > 0)
    .map((row) => ({
      leadSourceId: row.leadSourceId,
      name: row.name,
      cents: row.invoiceValueCents,
      leads: row.withInvoice,
      shareBps: shareBps(row.invoiceValueCents, report.totals.invoiceValueCents),
    }));
  return {
    from,
    to: clock.today,
    timeZone: clock.timeZone,
    currency: clock.currency,
    totalCents: report.totals.invoiceValueCents,
    sources,
  };
}

// ---------- Cashflow ----------

export const methodLabels: Record<string, string> = {
  CASH: 'Cash',
  CHECK: 'Check',
  BANK_TRANSFER: 'Bank transfer',
  CARD: 'Card',
  OTHER: 'Other',
};

/** Paid in full within [from, to): the days from being sent to the paid date, by company-local dates. */
export function paymentDays(
  invoices: {
    status: string;
    issuedAt: Date | null;
    payments: { createdAt: Date }[];
    depositApplications: { appliedAt: Date }[];
  }[],
  from: number,
  to: number,
  timeZone: string,
) {
  return invoices.flatMap((invoice) => {
    const paid = paidDate(invoice);
    if (!paid || !invoice.issuedAt || paid.getTime() < from || paid.getTime() >= to) return [];
    return [Math.max(0, daysBetween(localDate(invoice.issuedAt, timeZone), localDate(paid, timeZone)))];
  });
}
const averageOf = (values: number[]) =>
  values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;

/**
 * Receivables, projected income, invoice payment time and payment methods (a period, the last 30 days by default, or
 * dates). The clients who owe most are named only for those who may view client balances; the totals are for everyone
 * with Reports.
 */
export async function insightsCashflow(
  tx: Tx,
  companyId: string,
  query: unknown,
  access: { clients: boolean },
  now = new Date(),
) {
  const clock = await companyClock(tx, companyId, now);
  const range = dateRange(parse(rangeQuery, query), clock.today, 'LAST_30_DAYS');
  // Receivables: the client balance summary over all time, with the late balances of the three who owe most.
  const [balances, projected] = await Promise.all([
    clientBalanceReport(tx, companyId, { show: 'OWING' }),
    projectedIncome(tx, companyId, {}, now),
  ]);
  const late = new Map<string, number>();
  for (const row of projected.rows)
    if (row.bucket === 'LATE') late.set(row.clientId, (late.get(row.clientId) ?? 0) + row.balanceCents);
  const soon = projected.categories.find((category) => category.bucket === 'WITHIN_7_DAYS')!;
  // Invoice payment time: invoices paid in full in the last 30 days, against the 30 days before.
  const recentStart = localMidnight(addDays(clock.today, -29), clock.timeZone).getTime(),
    earlierStart = localMidnight(addDays(clock.today, -59), clock.timeZone).getTime();
  const paid = await tx.invoice.findMany({
    where: {
      companyId,
      status: 'PAID',
      issuedAt: { not: null },
      OR: [
        { payments: { some: { createdAt: { gte: new Date(earlierStart) } } } },
        { depositApplications: { some: { releasedAt: null, appliedAt: { gte: new Date(earlierStart) } } } },
      ],
    },
    select: {
      status: true,
      issuedAt: true,
      payments: { select: { createdAt: true } },
      depositApplications: { where: { releasedAt: null }, select: { appliedAt: true } },
      client: { select: { companyNamePrimary: true } },
    },
  });
  const recent = paymentDays(paid, recentStart, now.getTime() + 1, clock.timeZone),
    earlier = paymentDays(paid, earlierStart, recentStart, clock.timeZone);
  // Commercial if the client has the 'Company name is primary name' setting enabled, else residential.
  const kind = (commercial: boolean) => {
    const invoices = paid.filter((invoice) => invoice.client.companyNamePrimary === commercial);
    const now30 = paymentDays(invoices, recentStart, now.getTime() + 1, clock.timeZone),
      before30 = paymentDays(invoices, earlierStart, recentStart, clock.timeZone);
    return {
      averageDays: averageOf(now30),
      invoices: now30.length,
      previousAverageDays: averageOf(before30),
      previousInvoices: before30.length,
    };
  };
  // Payment methods: payments and deposits received in the range, as recorded (refunds are not taken off).
  const received = between(range.from, range.to, clock.timeZone);
  const [payments, deposits] = await Promise.all([
    tx.payment.groupBy({ by: ['method'], where: { companyId, createdAt: received }, _sum: { amountCents: true } }),
    tx.deposit.groupBy({
      by: ['method'],
      where: { companyId, voidedAt: null, receivedAt: received },
      _sum: { amountCents: true },
    }),
  ]);
  const byMethod = new Map<string, number>();
  for (const row of [...payments, ...deposits])
    byMethod.set(row.method, (byMethod.get(row.method) ?? 0) + (row._sum.amountCents ?? 0));
  const collectedCents = [...byMethod.values()].reduce((sum, cents) => sum + cents, 0);
  return {
    today: clock.today,
    timeZone: clock.timeZone,
    currency: clock.currency,
    receivables: {
      clients: balances.overview.owing.count,
      totalCents: balances.overview.owing.totalCents,
      top: access.clients
        ? balances.rows.slice(0, 3).map((row) => ({
            clientId: row.clientId,
            name: row.name,
            balanceCents: row.balanceCents,
            lateCents: late.get(row.clientId) ?? 0,
          }))
        : null,
    },
    projectedIncome: {
      from: clock.today,
      to: addDays(clock.today, 6),
      invoices: soon.count,
      balanceCents: soon.balanceCents,
    },
    paymentTime: {
      averageDays: averageOf(recent),
      invoices: recent.length,
      previousAverageDays: averageOf(earlier),
      previousInvoices: earlier.length,
      residential: kind(false),
      commercial: kind(true),
    },
    paymentMethods: {
      period: range.period,
      from: range.from,
      to: range.to,
      collectedCents,
      methods: [...byMethod.entries()]
        .map(([method, cents]) => ({
          method,
          label: methodLabels[method] ?? method,
          cents,
          shareBps: shareBps(cents, collectedCents),
        }))
        .sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label)),
    },
  };
}

// ---------- Lead conversion ----------

/** Lead conversion time and quote approval time (the last 30 days against the 30 before) and the 90-day lead funnel. */
export async function insightsLeadConversion(tx: Tx, companyId: string, now = new Date()) {
  const clock = await companyClock(tx, companyId, now);
  const recentStart = localMidnight(addDays(clock.today, -29), clock.timeZone),
    earlierStart = localMidnight(addDays(clock.today, -59), clock.timeZone);
  // A lead becomes a client at its first approved quote, job or sent invoice.
  const conversions = await tx.$queryRaw<{ createdAt: Date; convertedAt: Date }[]>`
    SELECT * FROM (SELECT c."createdAt", LEAST(
      (SELECT min(q."approvedAt") FROM "Quote" q WHERE q."companyId" = c."companyId" AND q."clientId" = c.id),
      (SELECT min(j."createdAt") FROM "Job" j WHERE j."companyId" = c."companyId" AND j."clientId" = c.id),
      (SELECT min(i."issuedAt") FROM "Invoice" i WHERE i."companyId" = c."companyId" AND i."clientId" = c.id)) AS "convertedAt"
    FROM "Client" c WHERE c."companyId" = ${companyId}) converted
    WHERE "convertedAt" >= ${earlierStart}`;
  // Quote approval time: from sending (or creating, if never sent) to approval, or to its
  // job when converted without an approval.
  const quotes = await tx.quote.findMany({
    where: {
      companyId,
      OR: [{ approvedAt: { gte: earlierStart } }, { approvedAt: null, job: { createdAt: { gte: earlierStart } } }],
    },
    select: { createdAt: true, sentAt: true, approvedAt: true, job: { select: { createdAt: true } } },
  });
  const approvals = quotes.map((quote) => ({
    startAt: quote.sentAt ?? quote.createdAt,
    endAt: quote.approvedAt ?? quote.job!.createdAt,
  }));
  const spans = (rows: { startAt: Date; endAt: Date }[], from: Date, to: Date) =>
    rows
      .filter((row) => row.endAt >= from && row.endAt < to)
      .map((row) => Math.max(0, row.endAt.getTime() - row.startAt.getTime()));
  const leads = conversions.map((row) => ({ startAt: row.createdAt, endAt: row.convertedAt }));
  const end = new Date(now.getTime() + 1);
  const recentLeads = spans(leads, recentStart, end),
    earlierLeads = spans(leads, earlierStart, recentStart);
  const recentQuotes = spans(approvals, recentStart, end),
    earlierQuotes = spans(approvals, earlierStart, recentStart);
  // Lead funnel: leads created in the last 90 days, those with a sent quote and those with a job.
  const from = addDays(clock.today, -89);
  const created = { companyId, createdAt: { gte: localMidnight(from, clock.timeZone) } };
  const [leadCount, withSentQuote, withJob] = await Promise.all([
    tx.client.count({ where: created }),
    tx.client.count({ where: { ...created, quotes: { some: { sentAt: { not: null } } } } }),
    tx.client.count({ where: { ...created, jobs: { some: {} } } }),
  ]);
  return {
    today: clock.today,
    timeZone: clock.timeZone,
    conversionTime: {
      averageDays: averageDays(recentLeads),
      clients: recentLeads.length,
      previousAverageDays: averageDays(earlierLeads),
      previousClients: earlierLeads.length,
    },
    quoteApprovalTime: {
      averageDays: averageDays(recentQuotes),
      quotes: recentQuotes.length,
      previousAverageDays: averageDays(earlierQuotes),
      previousQuotes: earlierQuotes.length,
    },
    funnel: { from, to: clock.today, leads: leadCount, withSentQuote, withJob },
  };
}
