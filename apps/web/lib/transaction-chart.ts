/**
 * The overview's three figures, paid or deposited, refunded and invoiced, by day or week; Cumulative shows the
 * running totals. The API groups the amounts; this lays them out for a small SVG chart (see
 * docs/features/reports/transactions.md).
 */
import { niceMax, type ChartView } from './timesheet-chart';

export type TransactionChartPoint = {
  start: string;
  paidCents: number;
  refundedCents: number;
  invoicedCents: number;
  cumulativePaidCents: number;
  cumulativeRefundedCents: number;
  cumulativeInvoicedCents: number;
};
export type TransactionChartData = {
  groupBy: 'day' | 'week';
  regrouped: boolean;
  omitted: number;
  points: TransactionChartPoint[];
};
export type TransactionSeries = 'paid' | 'refunded' | 'invoiced';
export const transactionSeries: readonly (readonly [TransactionSeries, string])[] = [
  ['paid', 'Paid or deposited'],
  ['refunded', 'Refunded'],
  ['invoiced', 'Invoiced'],
];

/** A point's amount for a series in a view, in cents. */
export function seriesCents(point: TransactionChartPoint, series: TransactionSeries, view: Exclude<ChartView, 'list'>) {
  const key = series === 'paid' ? 'Paid' : series === 'refunded' ? 'Refunded' : 'Invoiced';
  return view === 'cumulative' ? point[`cumulative${key}Cents` as const] : point[`${series}Cents` as const];
}

/** The three series as SVG polyline points in a `width` × `height` box, with the axis top in cents. */
export function transactionLines(
  points: TransactionChartPoint[],
  view: Exclude<ChartView, 'list'>,
  width: number,
  height: number,
) {
  const values = Object.fromEntries(
    transactionSeries.map(([series]) => [series, points.map((point) => seriesCents(point, series, view))]),
  ) as Record<TransactionSeries, number[]>;
  const top = niceMax(Math.max(0, ...Object.values(values).flat()));
  const x = (index: number) => (points.length <= 1 ? width / 2 : (index * width) / (points.length - 1));
  const y = (value: number) => height - (value / top) * height;
  const line = (series: number[]) => series.map((value, index) => `${round(x(index))},${round(y(value))}`).join(' ');
  return {
    top,
    values,
    lines: Object.fromEntries(transactionSeries.map(([series]) => [series, line(values[series])])) as Record<
      TransactionSeries,
      string
    >,
  };
}
const round = (value: number) => Math.round(value * 10) / 10;

/** In words, for screen readers: each figure over the range, and for Growth the day or week with the most paid in. */
export function transactionDescription(
  chart: TransactionChartData,
  view: Exclude<ChartView, 'list'>,
  money: (cents: number) => string,
) {
  if (!chart.points.length) return 'Nothing was invoiced, paid or refunded in this period.';
  const per = chart.groupBy === 'week' ? 'week' : 'day';
  const sum = (series: TransactionSeries) =>
    chart.points.reduce((total, point) => total + seriesCents(point, series, 'growth'), 0);
  const totals = `${money(sum('paid'))} paid or deposited, ${money(sum('refunded'))} refunded and ${money(sum('invoiced'))} invoiced over ${chart.points.length} ${per === 'week' ? 'weeks' : 'days'}`;
  if (view === 'cumulative') return `Running totals: ${totals}.`;
  const most = chart.points.reduce((best, point) => (point.paidCents > best.paidCents ? point : best), chart.points[0]);
  return most.paidCents > 0
    ? `${totals}; the most paid in was the ${per} beginning ${most.start}, ${money(most.paidCents)}.`
    : `${totals}.`;
}
