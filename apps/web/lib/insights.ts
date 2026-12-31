// How the Insights page reads. Pure helpers; the API owns every figure.
export type Period = 'MONTH_TO_DATE' | 'LAST_MONTH' | 'YEAR_TO_DATE' | 'LAST_30_DAYS' | 'CUSTOM';
export type Metric = { key: string; label: string; value: number; previous: number; trendBps: number | null };
export type Overview = {
  period: Period;
  from: string;
  to: string;
  previous: { from: string; to: string };
  today: string;
  timeZone: string;
  metrics: Metric[];
};
export type RevenueRange =
  | 'LAST_12_WEEKS'
  | 'THIS_YEAR'
  | 'LAST_12_MONTHS'
  | 'LAST_YEAR_TO_DATE'
  | 'LAST_2_YEARS_TO_DATE'
  | 'LAST_3_YEARS_TO_DATE';
export type RevenueBucket = { start: string; label: string; revenueCents: number; previousYearCents?: number };
export type Revenue = {
  range: RevenueRange;
  unit: 'WEEK' | 'MONTH';
  totalCents: number;
  buckets: RevenueBucket[];
  previousYearTotalCents?: number;
  yearToDateCents?: number;
  previousYearToDateCents?: number;
  yearToDateTrendBps?: number | null;
};
export type LeadSourceRevenue = {
  from: string;
  to: string;
  totalCents: number;
  sources: { leadSourceId: string | null; name: string; cents: number; leads: number; shareBps: number }[];
};
export type Cashflow = {
  today: string;
  receivables: {
    clients: number;
    totalCents: number;
    /** The clients who owe most; null when the user may not view client balances. */
    top: { clientId: string; name: string; balanceCents: number; lateCents: number }[] | null;
  };
  projectedIncome: { from: string; to: string; invoices: number; balanceCents: number };
  paymentTime: PaymentTime & { residential: PaymentTime; commercial: PaymentTime };
  paymentMethods: {
    period: Period;
    from: string;
    to: string;
    collectedCents: number;
    methods: { method: string; label: string; cents: number; shareBps: number }[];
  };
};
export type Average = { averageDays: number | null; previousAverageDays: number | null };
export type PaymentTime = Average & { invoices: number; previousInvoices: number };
export type LeadConversion = {
  today: string;
  conversionTime: Average & { clients: number; previousClients: number };
  quoteApprovalTime: Average & { quotes: number; previousQuotes: number };
  funnel: { from: string; to: string; leads: number; withSentQuote: number; withJob: number };
};

export const overviewPeriods: [Period, string][] = [
  ['MONTH_TO_DATE', 'Month to date'],
  ['LAST_MONTH', 'Last month'],
  ['YEAR_TO_DATE', 'Year to date'],
  ['CUSTOM', 'Custom'],
];
export const methodPeriods: [Period, string][] = [
  ['LAST_30_DAYS', 'Last 30 days'],
  ['MONTH_TO_DATE', 'Month to date'],
  ['YEAR_TO_DATE', 'Year to date'],
];
export const revenueRanges: [RevenueRange, string][] = [
  ['LAST_12_WEEKS', 'Last 12 weeks'],
  ['THIS_YEAR', 'This year'],
  ['LAST_12_MONTHS', 'Last 12 months'],
  ['LAST_YEAR_TO_DATE', 'Last year to date'],
  ['LAST_2_YEARS_TO_DATE', 'Last 2 years to date'],
  ['LAST_3_YEARS_TO_DATE', 'Last 3 years to date'],
];

/** The query for a period, or for custom dates once both are chosen (null until then). */
export function periodQuery(period: Period, from = '', to = '') {
  if (period !== 'CUSTOM') return `period=${period}`;
  return from && to ? `from=${from}&to=${to}` : null;
}

/** A percentage from basis points: whole above ten percent, one decimal below. */
export function percentText(bps: number) {
  const value = Math.abs(bps);
  return value >= 1000 || value === 0
    ? `${Math.round(value / 100)}%`
    : `${(Math.round(value / 10) / 10).toFixed(1).replace(/\.0$/, '')}%`;
}

/**
 * A trend chip: up, down or flat against the earlier figure. `lowerIsBetter` marks times, where a fall is good news.
 * Nothing to compare with reads "No earlier data".
 */
export function trend(bps: number | null, lowerIsBetter = false) {
  if (bps === null) return { text: 'No earlier data', tone: 'none' as const };
  if (bps === 0) return { text: 'No change', tone: 'flat' as const };
  const good = lowerIsBetter ? bps < 0 : bps > 0;
  return { text: `${bps > 0 ? '▲' : '▼'} ${percentText(bps)}`, tone: good ? ('good' as const) : ('bad' as const) };
}

/** The change between two averages in days, as a trend in basis points (null when either is missing). */
export function averageTrendBps(average: Average) {
  if (average.averageDays === null || average.previousAverageDays === null || average.previousAverageDays === 0)
    return null;
  return Math.round(((average.averageDays - average.previousAverageDays) * 10_000) / average.previousAverageDays);
}

export const daysText = (days: number | null) => (days === null ? '—' : `${days} ${days === 1 ? 'day' : 'days'}`);

/** Bar heights (0–100) on one scale for both series, with a sliver for anything above zero. */
export function barHeights(values: number[], others: number[] = []) {
  const top = Math.max(1, ...values, ...others);
  const height = (value: number) => (value > 0 ? Math.max(2, Math.round((value / top) * 100)) : 0);
  return { bars: values.map(height), others: others.map(height) };
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** An axis label: a week's first day ("Oct 12"), a month ("Oct"), or a month and year when the range spans years. */
export function axisLabel(start: string, range: RevenueRange) {
  const month = months[Number(start.slice(5, 7)) - 1];
  if (range === 'LAST_12_WEEKS') return `${month} ${Number(start.slice(8, 10))}`;
  return range === 'THIS_YEAR' || range === 'LAST_12_MONTHS' ? month : `${month} ’${start.slice(2, 4)}`;
}

/** Every nth axis label so long ranges stay readable: all of 12 or fewer, else about a dozen. */
export const labelStep = (count: number) => (count <= 12 ? 1 : Math.ceil(count / 12));

/**
 * Whether a bar's axis label shows: `major` always, `minor` except on phones (every other label, so dates such as
 * "Oct 12" do not overlap), `none` never. Month names alone fit all twelve.
 */
export function labelKind(index: number, count: number, range: RevenueRange): 'major' | 'minor' | 'none' {
  if (range === 'THIS_YEAR' || range === 'LAST_12_MONTHS') return 'major';
  const step = labelStep(count);
  if (index % step !== 0) return 'none';
  return (index / step) % 2 === 0 ? 'major' : 'minor';
}

/** The funnel's steps with each one's share of the leads. */
export function funnelSteps(funnel: LeadConversion['funnel']) {
  const share = (count: number) => (funnel.leads ? Math.round((count * 10_000) / funnel.leads) : 0);
  return [
    { key: 'leads', label: 'Leads created', count: funnel.leads, shareBps: funnel.leads ? 10_000 : 0 },
    {
      key: 'withSentQuote',
      label: 'With a sent quote',
      count: funnel.withSentQuote,
      shareBps: share(funnel.withSentQuote),
    },
    { key: 'withJob', label: 'With a job', count: funnel.withJob, shareBps: share(funnel.withJob) },
  ];
}
