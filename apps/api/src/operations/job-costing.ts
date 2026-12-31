import { roundedLineCents } from '../common/money';
import { addDays, localDate, localMidnight } from '../time/time-policy';

/**
 * The job's profit bar. A one-off job is costed over its whole life; a recurring job over
 * the last 30 days including today (in the company time zone), because it may run for years.
 */
export const RECURRING_WINDOW_DAYS = 30;

type Line = {
  quantity: number | string | { toString(): string };
  unitPriceCents: number;
  unitCostCents: number;
  totalCents: number;
};
export type CostingJob = {
  status: string;
  recurringRule: string | null;
  billingBasis: string;
  discountCents: number;
  lineItems: Line[];
  visits: { startAt: Date | null; status: string; lineItems: Line[] }[];
  timeEntries: { startedAt: Date; endedAt: Date | null; durationSeconds: number; hourlyCostCents: number }[];
  expenses: { amountCents: number; expenseDate: string }[];
  invoicingReminders: { dueDate: string }[];
};

/** Quantity × unit amount, rounded to whole cents (as line totals are). */
export const lineAmount = (quantity: Line['quantity'], unitCents: number) =>
  roundedLineCents(Number(quantity.toString()), unitCents);
const lineCost = (lines: Line[]) => lines.reduce((sum, line) => sum + lineAmount(line.quantity, line.unitCostCents), 0);
const lineRevenue = (lines: Line[]) => lines.reduce((sum, line) => sum + line.totalCents, 0);
/** Labor counts stopped timers only; seconds are kept, so the cost can differ slightly from hours × rate. */
const laborCost = (entries: CostingJob['timeEntries']) =>
  entries
    .filter((entry) => entry.endedAt)
    .reduce((sum, entry) => sum + Math.round((entry.durationSeconds * entry.hourlyCostCents) / 3600), 0);

export function jobCosting(job: CostingJob, now: Date, timeZone: string) {
  const recurring = !!job.recurringRule;
  let from: Date | null = null,
    fromDate: string | null = null,
    toDate: string | null = null;
  let revenueCents: number,
    lineItemCostCents: number,
    timeEntries = job.timeEntries,
    expenses = job.expenses,
    counted: { visits?: number; invoiceReminders?: number } = {};
  if (!recurring) {
    // The job's line items before tax, after the job discount.
    revenueCents = lineRevenue(job.lineItems) - job.discountCents;
    lineItemCostCents = lineCost(job.lineItems);
  } else {
    toDate = localDate(now, timeZone);
    fromDate = addDays(toDate, -(RECURRING_WINDOW_DAYS - 1));
    from = localMidnight(fromDate, timeZone);
    const inWindow = (instant: Date) => instant >= from! && instant <= now;
    const visits = job.visits.filter(
      (visit) => visit.startAt && visit.status !== 'CANCELLED' && inWindow(visit.startAt),
    );
    if (job.billingBasis === 'FIXED_PERIOD') {
      // Fixed-price revenue is the job price times the invoice reminders scheduled in the window.
      const reminders = job.invoicingReminders.filter(
        (reminder) => reminder.dueDate >= fromDate! && reminder.dueDate <= toDate!,
      ).length;
      revenueCents = (lineRevenue(job.lineItems) - job.discountCents) * reminders;
      counted = { visits: visits.length, invoiceReminders: reminders };
    } else {
      // Per-visit revenue is the price of each visit starting in the window (custom visit prices included).
      revenueCents = visits.reduce((sum, visit) => sum + lineRevenue(visit.lineItems), 0);
      counted = { visits: visits.length };
    }
    lineItemCostCents = visits.reduce((sum, visit) => sum + lineCost(visit.lineItems), 0);
    timeEntries = job.timeEntries.filter((entry) => inWindow(entry.startedAt));
    // An expense counts on its own (local) date.
    expenses = job.expenses.filter((expense) => expense.expenseDate >= fromDate! && expense.expenseDate <= toDate!);
  }
  const laborCostCents = laborCost(timeEntries);
  const expenseCents = expenses.reduce((sum, expense) => sum + expense.amountCents, 0);
  const totalCostCents = lineItemCostCents + laborCostCents + expenseCents;
  const profitCents = revenueCents - totalCostCents;
  return {
    window: recurring ? ('LAST_30_DAYS' as const) : ('ALL_TIME' as const),
    fromDate,
    toDate,
    revenueCents,
    lineItemCostCents,
    laborCostCents,
    expenseCents,
    totalCostCents,
    profitCents,
    // Margin in basis points (profit / revenue); none without revenue.
    marginBps: revenueCents > 0 ? Math.round((profitCents * 10000) / revenueCents) : null,
    // A finished job shows its margin; one still in progress shows its costs so far.
    complete: job.status !== 'ACTIVE',
    runningTimers: timeEntries.filter((entry) => !entry.endedAt).length,
    ...counted,
  };
}
export type JobCosting = ReturnType<typeof jobCosting>;
