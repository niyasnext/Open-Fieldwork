import assert from 'node:assert/strict';
import test from 'node:test';
import { jobCosting, type CostingJob } from './job-costing';

// The job profit bar. The contract is docs/features/job-costing.md.
const kolkata = 'Asia/Kolkata';
const now = new Date('2026-10-16T12:00:00+05:30');
const line = (quantity: number, unitPriceCents: number, unitCostCents: number) => ({
  quantity,
  unitPriceCents,
  unitCostCents,
  totalCents: Math.round(quantity * unitPriceCents),
});
const base = (extra: Partial<CostingJob> = {}): CostingJob => ({
  status: 'ACTIVE',
  recurringRule: null,
  billingBasis: 'MANUAL',
  discountCents: 0,
  lineItems: [],
  visits: [],
  timeEntries: [],
  expenses: [],
  invoicingReminders: [],
  ...extra,
});
const hours = (count: number, rate: number, startedAt = new Date('2026-10-10T09:00:00+05:30'), ended = true) => ({
  startedAt,
  endedAt: ended ? new Date(startedAt.getTime() + count * 3600000) : null,
  durationSeconds: count * 3600,
  hourlyCostCents: rate,
});

test('a one-off job: line items less the discount, minus item, labor and expense costs', () => {
  const costing = jobCosting(
    base({
      discountCents: 5000,
      lineItems: [line(2, 25000, 9000), line(1, 10000, 0)],
      timeEntries: [hours(3, 2500), hours(1.5, 3000)],
      expenses: [
        { amountCents: 4200, expenseDate: '2026-09-01' },
        { amountCents: -700, expenseDate: '2026-09-02' },
      ],
    }),
    now,
    kolkata,
  );
  assert.deepEqual(
    [costing.window, costing.revenueCents, costing.lineItemCostCents, costing.laborCostCents, costing.expenseCents],
    ['ALL_TIME', 55000, 18000, 12000, 3500],
  );
  assert.deepEqual(
    [costing.totalCostCents, costing.profitCents, costing.marginBps, costing.complete],
    [33500, 21500, 3909, false],
  );
});

test('item costs round half up to a cent, as line totals do', () => {
  const costing = jobCosting(base({ lineItems: [{ ...line(1, 0, 100), quantity: '1.005' }] }), now, kolkata);
  assert.equal(costing.lineItemCostCents, 101);
});

test('labor counts stopped timers only, to the second', () => {
  const running = hours(2, 2500, new Date('2026-10-16T09:00:00+05:30'), false);
  const costing = jobCosting(
    base({ lineItems: [line(1, 10000, 0)], timeEntries: [running, { ...hours(1, 3600), durationSeconds: 1801 }] }),
    now,
    kolkata,
  );
  assert.deepEqual([costing.laborCostCents, costing.runningTimers], [1801, 1]);
});

test('a closed job shows its margin; a job without revenue has none', () => {
  assert.equal(
    jobCosting(base({ status: 'COMPLETED', lineItems: [line(1, 10000, 2500)] }), now, kolkata).complete,
    true,
  );
  assert.equal(
    jobCosting(base({ status: 'COMPLETED', lineItems: [line(1, 10000, 2500)] }), now, kolkata).marginBps,
    7500,
  );
  assert.equal(jobCosting(base(), now, kolkata).marginBps, null);
  assert.equal(
    jobCosting(base({ lineItems: [line(1, 1000, 3000)] }), now, kolkata).marginBps,
    -20000,
    'a loss is a negative margin',
  );
});

test('a per-visit recurring job: the last 30 days including today, by visit start', () => {
  const visit = (date: string, priceCents = 4000, status = 'COMPLETED') => ({
    startAt: new Date(`${date}T09:00:00+05:30`),
    status,
    lineItems: [line(1, priceCents, 1500)],
  });
  const costing = jobCosting(
    base({
      recurringRule: '{}',
      billingBasis: 'PER_VISIT',
      lineItems: [line(1, 4000, 1500)],
      visits: [
        visit('2026-09-16'),
        visit('2026-09-17'),
        visit('2026-10-01', 5000),
        visit('2026-10-16', 4000, 'SCHEDULED'),
        visit('2026-10-20', 4000, 'SCHEDULED'),
        visit('2026-10-02', 4000, 'CANCELLED'),
        { startAt: null, status: 'SCHEDULED', lineItems: [line(1, 4000, 1500)] },
      ],
      timeEntries: [
        hours(1, 2000, new Date('2026-09-16T23:59:00+05:30')),
        hours(1, 2000, new Date('2026-09-17T00:00:00+05:30')),
      ],
      expenses: [
        { amountCents: 900, expenseDate: '2026-09-16' },
        { amountCents: 300, expenseDate: '2026-10-16' },
      ],
    }),
    now,
    kolkata,
  );
  assert.deepEqual([costing.window, costing.fromDate, costing.toDate], ['LAST_30_DAYS', '2026-09-17', '2026-10-16']);
  // 17 Sep, 1 Oct (custom price) and 16 Oct (today, not yet done) start in the window; 16 Sep, 20 Oct, cancelled and dateless do not.
  assert.deepEqual([costing.visits, costing.revenueCents, costing.lineItemCostCents], [3, 13000, 4500]);
  assert.deepEqual(
    [costing.laborCostCents, costing.expenseCents],
    [2000, 300],
    "time and expenses on the window's own days",
  );
});

test('a fixed-price recurring job: the job price times the invoice reminders due in the window', () => {
  const costing = jobCosting(
    base({
      recurringRule: '{}',
      billingBasis: 'FIXED_PERIOD',
      discountCents: 1000,
      lineItems: [line(1, 20000, 5000)],
      visits: [
        { startAt: new Date('2026-10-05T09:00:00+05:30'), status: 'COMPLETED', lineItems: [line(1, 20000, 5000)] },
      ],
      invoicingReminders: [
        { dueDate: '2026-09-16' },
        { dueDate: '2026-09-17' },
        { dueDate: '2026-10-16' },
        { dueDate: '2026-10-17' },
      ],
    }),
    now,
    kolkata,
  );
  assert.deepEqual(
    [costing.invoiceReminders, costing.revenueCents, costing.lineItemCostCents, costing.profitCents],
    [2, 38000, 5000, 33000],
  );
});
