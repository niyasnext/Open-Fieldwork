import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { id, parse } from '../common/validation';
import { decimal, lineSummary, MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { customValueText } from '../operations/custom-fields';
import { jobCosting } from '../operations/job-costing';
import { hoursMinutes } from '../scheduling/visits-report';
import { calendarDate } from '../time/time-input';
import { addDays, localDate, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * Jobs with chosen columns. One-off jobs are filtered by client and by scheduled visits, scheduled start, creation or
 * closing in a range (or by unscheduled visits) and, for users with Job costing, carry cost and profit columns.
 * Recurring jobs are filtered by client, billing type, active or closed, and when they started.
 */
const range = { from: calendarDate.optional(), to: calendarDate.optional(), clientId: id.optional() };
export const oneOffJobsQuery = z
  .object({
    dateField: z
      .enum(['SCHEDULED_VISITS', 'SCHEDULED_START', 'CREATED', 'CLOSED', 'UNSCHEDULED'])
      .default('SCHEDULED_VISITS'),
    ...range,
  })
  .strict();
export const recurringJobsQuery = z
  .object({
    billing: z.enum(['ALL', 'PER_VISIT', 'FIXED_PERIOD']).default('ALL'),
    active: z.enum(['ALL', 'ACTIVE', 'CLOSED']).default('ALL'),
    ...range,
  })
  .strict();
const csvExtra = { columns: z.string().max(4000).optional() };
export const oneOffJobsCsvQuery = oneOffJobsQuery.extend(csvExtra).strict();
export const recurringJobsCsvQuery = recurringJobsQuery.extend(csvExtra).strict();

export const oneOffJobColumns = [
  { key: 'createdDate', label: 'Created date' },
  { key: 'clientName', label: 'Client name' },
  { key: 'leadSource', label: 'Lead source' },
  { key: 'title', label: 'Title' },
  { key: 'scheduleStartDate', label: 'Schedule start date' },
  { key: 'closedDate', label: 'Closed date' },
  { key: 'visitsAssignedTo', label: 'Visits assigned to' },
  { key: 'totalRevenue', label: 'Total revenue' },
  { key: 'clientEmail', label: 'Client email' },
  { key: 'clientPhone', label: 'Client phone' },
  { key: 'lineItems', label: 'Line items' },
  { key: 'billingAddress', label: 'Billing address' },
  { key: 'serviceStreet', label: 'Service street' },
  { key: 'serviceCity', label: 'Service city' },
  { key: 'servicePostalCode', label: 'Service postal code' },
  { key: 'invoiceNumbers', label: 'Invoice #s' },
  { key: 'quoteNumber', label: 'Quote #' },
  { key: 'quoteDiscount', label: 'Quote discount' },
  { key: 'onlineBooking', label: 'Online booking' },
] as const;
/** Shown only to users with Job costing. */
export const costingColumns = [
  { key: 'expensesTotal', label: 'Expenses total' },
  { key: 'timeTracked', label: 'Time tracked' },
  { key: 'laborCost', label: 'Labour cost total' },
  { key: 'lineItemCost', label: 'Line item cost total' },
  { key: 'totalCosts', label: 'Total costs' },
  { key: 'profit', label: 'Profit' },
  { key: 'profitPercent', label: 'Profit %' },
] as const;
export const recurringJobColumns = [
  { key: 'title', label: 'Job title' },
  { key: 'clientName', label: 'Client name' },
  { key: 'clientEmail', label: 'Client email' },
  { key: 'clientPhone', label: 'Client phone' },
  { key: 'serviceStreet', label: 'Service street' },
  { key: 'serviceCity', label: 'Service city' },
  { key: 'servicePostalCode', label: 'Service postal code' },
  { key: 'billingAddress', label: 'Billing address' },
  { key: 'billingType', label: 'Billing type' },
  { key: 'invoiceReminders', label: 'Invoice reminders' },
  { key: 'visitsAssignedTo', label: 'Visits assigned to' },
  { key: 'lineItems', label: 'Line items' },
  { key: 'total', label: 'Total' },
  { key: 'completedVisits', label: 'Completed visits' },
  { key: 'invoiceCount', label: 'Number of invoices' },
  { key: 'scheduleStartDate', label: 'Schedule start date' },
  { key: 'scheduleEndDate', label: 'Schedule end date' },
] as const;
export const billingTypeLabels: Record<string, string> = {
  PER_VISIT: 'Per visit',
  FIXED_PERIOD: 'Fixed price',
  MANUAL: 'Not set',
};
/** The job page's invoice reminder wording (Open Fieldwork reminds staff to invoice; it does not invoice automatically). */
export const reminderLabels: Record<string, string> = {
  NONE: 'No automatic reminders',
  AFTER_VISIT: 'After each completed visit',
  ON_CLOSE: 'When the job closes',
  MONTH_END: 'At month end',
  CUSTOM: 'Custom calendar schedule',
};
/** Profit as a percentage of revenue to one decimal place; none without revenue. */
export const profitPercent = (profitCents: number, revenueCents: number) =>
  revenueCents > 0 ? Math.round((profitCents / revenueCents) * 1000) / 10 : null;

const jobSelect = {
  id: true,
  number: true,
  title: true,
  status: true,
  createdAt: true,
  completedAt: true,
  bookedAt: true,
  recurringRule: true,
  billingBasis: true,
  subtotalCents: true,
  discountCents: true,
  totalCents: true,
  client: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      billingAddress: true,
      leadSource: { select: { name: true } },
    },
  },
  property: { select: { address: true, city: true, postalCode: true } },
  quote: { select: { number: true, discountCents: true } },
  invoicingPlan: { select: { mode: true } },
  lineItems: {
    orderBy: { position: 'asc' as const },
    select: { name: true, quantity: true, unitPriceCents: true, unitCostCents: true, totalCents: true },
  },
  visits: {
    orderBy: [{ startAt: 'asc' as const }, { id: 'asc' as const }],
    select: {
      startAt: true,
      status: true,
      lineItems: { select: { quantity: true, unitPriceCents: true, unitCostCents: true, totalCents: true } },
      assignments: { select: { user: { select: { name: true } } } },
    },
  },
  // As the job page's profit bar counts them (job-costing.controller.ts): payable time, live reminders.
  timeEntries: {
    where: { deletedAt: null, payable: true },
    select: { startedAt: true, endedAt: true, durationSeconds: true, hourlyCostCents: true },
  },
  expenses: { where: { deletedAt: null }, select: { amountCents: true, expenseDate: true } },
  invoicingReminders: { where: { state: { not: 'CANCELED' } }, select: { dueDate: true } },
  invoices: { where: { status: { not: 'VOID' } }, select: { id: true, number: true } },
  invoiceJobs: {
    where: { invoice: { status: { not: 'VOID' } } },
    select: { invoice: { select: { id: true, number: true } } },
  },
} satisfies Prisma.JobSelect;
type JobRow = Prisma.JobGetPayload<{ select: typeof jobSelect }>;
/** Cancelled visits are left out. */
const liveVisits = (job: JobRow) => job.visits.filter((visit) => visit.status !== 'CANCELLED');
/** The schedule start: the first live dated visit. */
const firstStart = (job: JobRow) => liveVisits(job).find((visit) => visit.startAt)?.startAt ?? null;
const startsWithin = (job: JobRow, window: { gte: Date; lt: Date }) => {
  const first = firstStart(job);
  return !!first && first >= window.gte && first < window.lt;
};

async function prepare(tx: Tx, companyId: string, input: { from?: string; to?: string; clientId?: string }) {
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates, or neither for all time');
  if (input.from && input.to && input.from > input.to)
    throw new BadRequestException('The start date must not be after the end date');
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, currency: true },
  });
  if (
    input.clientId &&
    !(await tx.client.findFirst({ where: { id: input.clientId, companyId }, select: { id: true } }))
  )
    throw new NotFoundException('Client not found');
  const window =
    input.from && input.to
      ? { gte: localMidnight(input.from, company.timeZone), lt: localMidnight(addDays(input.to, 1), company.timeZone) }
      : undefined;
  return { company, window };
}
async function customValues(tx: Tx, companyId: string, jobIds: string[]) {
  const fields = await tx.customField.findMany({
    where: { companyId, target: 'JOB', archivedAt: null },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, name: true, valueType: true, defaultValue: true },
  });
  const values =
    fields.length && jobIds.length
      ? await tx.customFieldValue.findMany({
          where: {
            companyId,
            entityType: 'JOB',
            entityId: { in: jobIds },
            fieldId: { in: fields.map((field) => field.id) },
          },
          select: { entityId: true, fieldId: true, value: true },
        })
      : [];
  const stored = new Map(values.map((row) => [`${row.entityId}:${row.fieldId}`, row.value]));
  return {
    fields,
    of: (jobId: string) =>
      Object.fromEntries(
        fields.map((field) => {
          const key = `${jobId}:${field.id}`;
          return [field.id, customValueText(field.valueType, stored.has(key) ? stored.get(key) : field.defaultValue)];
        }),
      ) as Record<string, string | null>,
  };
}
/** What both reports share about a job. */
function common(job: JobRow, timeZone: string) {
  const day = (value: Date | null | undefined) => (value ? localDate(value, timeZone) : null);
  const live = liveVisits(job),
    dated = live.filter((visit) => visit.startAt);
  const invoiceNumbers = [
    ...new Map(
      [...job.invoices, ...job.invoiceJobs.map((row) => row.invoice)].map((invoice) => [invoice.id, invoice.number]),
    ).values(),
  ].sort((a, b) => a - b);
  return {
    id: job.id,
    jobNumber: job.number,
    title: job.title,
    status: job.status,
    clientId: job.client.id,
    clientName: job.client.name,
    clientEmail: job.client.email,
    clientPhone: job.client.phone,
    billingAddress: job.client.billingAddress,
    serviceStreet: job.property?.address ?? null,
    serviceCity: job.property?.city ?? null,
    servicePostalCode: job.property?.postalCode ?? null,
    visitsAssignedTo: [
      ...new Set(live.flatMap((visit) => visit.assignments.map((assignment) => assignment.user.name))),
    ].sort((a, b) => a.localeCompare(b)),
    lineItems: lineSummary(job.lineItems),
    scheduleStartDate: day(dated[0]?.startAt),
    scheduleEndDate: day(dated.at(-1)?.startAt),
    invoiceNumbers,
  };
}

export async function oneOffJobsReport(
  tx: Tx,
  companyId: string,
  query: unknown,
  options: { costing: boolean },
  now = new Date(),
) {
  const input = parse(oneOffJobsQuery, query);
  if (input.dateField === 'UNSCHEDULED' && input.from)
    throw new BadRequestException('Unscheduled visits have no dates to filter by');
  const { company, window } = await prepare(tx, companyId, input);
  const where: Prisma.JobWhereInput = {
    companyId,
    recurringRule: null,
    ...(input.clientId ? { clientId: input.clientId } : {}),
    ...(input.dateField === 'SCHEDULED_VISITS'
      ? { visits: { some: { startAt: window ?? { not: null }, status: { not: 'CANCELLED' } } } }
      : {}),
    ...(input.dateField === 'CREATED' && window ? { createdAt: window } : {}),
    ...(input.dateField === 'CLOSED' ? { status: { not: 'ACTIVE' }, ...(window ? { completedAt: window } : {}) } : {}),
    ...(input.dateField === 'UNSCHEDULED' ? { visits: { some: { startAt: null, status: { not: 'CANCELLED' } } } } : {}),
    ...(input.dateField === 'SCHEDULED_START'
      ? { visits: { some: { startAt: { not: null }, status: { not: 'CANCELLED' } } } }
      : {}),
  };
  if ((await tx.job.count({ where })) > MAX_REPORT_INVOICES)
    throw new BadRequestException(
      `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} jobs match; choose a shorter date range or a client`,
    );
  let jobs = await tx.job.findMany({ where, select: jobSelect, orderBy: { number: 'desc' } });
  // Scheduled start: the job's first dated visit falls in the range.
  if (input.dateField === 'SCHEDULED_START' && window) jobs = jobs.filter((job) => startsWithin(job, window));
  const custom = await customValues(
    tx,
    companyId,
    jobs.map((job) => job.id),
  );
  const rows = jobs.map((job) => {
    const cost = jobCosting(job, now, company.timeZone);
    const tracked = job.timeEntries
      .filter((entry) => entry.endedAt)
      .reduce((sum, entry) => sum + entry.durationSeconds, 0);
    return {
      ...common(job, company.timeZone),
      createdDate: localDate(job.createdAt, company.timeZone),
      closedDate: job.status !== 'ACTIVE' && job.completedAt ? localDate(job.completedAt, company.timeZone) : null,
      leadSource: job.client.leadSource?.name ?? null,
      // The sum of the line items, before discounts and tax.
      totalRevenueCents: job.lineItems.reduce((sum, line) => sum + line.totalCents, 0),
      quoteNumber: job.quote?.number ?? null,
      quoteDiscountCents: job.quote ? job.quote.discountCents : null,
      onlineBooking: !!job.bookedAt,
      custom: custom.of(job.id),
      ...(options.costing
        ? {
            costing: {
              expensesCents: cost.expenseCents,
              trackedSeconds: tracked,
              laborCents: cost.laborCostCents,
              lineItemCostCents: cost.lineItemCostCents,
              totalCostCents: cost.totalCostCents,
              profitCents: cost.profitCents,
              revenueCents: cost.revenueCents,
              profitPercent: profitPercent(cost.profitCents, cost.revenueCents),
            },
          }
        : {}),
    };
  });
  const summary = {
    jobs: rows.length,
    revenueCents: rows.reduce((sum, row) => sum + row.totalRevenueCents, 0),
    ...(options.costing
      ? {
          costCents: rows.reduce((sum, row) => sum + (row.costing?.totalCostCents ?? 0), 0),
          profitCents: rows.reduce((sum, row) => sum + (row.costing?.profitCents ?? 0), 0),
        }
      : {}),
  };
  return {
    dateField: input.dateField,
    from: input.from ?? null,
    to: input.to ?? null,
    clientId: input.clientId ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    costing: options.costing,
    columns: [
      ...oneOffJobColumns,
      ...(options.costing ? costingColumns : []),
      ...custom.fields.map((field) => ({ key: `custom:${field.id}`, label: field.name })),
    ],
    summary,
    rows,
  };
}

export async function recurringJobsReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(recurringJobsQuery, query);
  const { company, window } = await prepare(tx, companyId, input);
  const where: Prisma.JobWhereInput = {
    companyId,
    recurringRule: { not: null },
    ...(input.clientId ? { clientId: input.clientId } : {}),
    ...(input.billing !== 'ALL' ? { billingBasis: input.billing } : {}),
    ...(input.active === 'ACTIVE'
      ? { status: 'ACTIVE' }
      : input.active === 'CLOSED'
        ? { status: { not: 'ACTIVE' } }
        : {}),
  };
  if ((await tx.job.count({ where })) > MAX_REPORT_INVOICES)
    throw new BadRequestException(
      `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} jobs match; choose more filters`,
    );
  let jobs = await tx.job.findMany({ where, select: jobSelect, orderBy: { number: 'desc' } });
  // Started: the job's first dated visit falls in the range.
  if (window) jobs = jobs.filter((job) => startsWithin(job, window));
  const custom = await customValues(
    tx,
    companyId,
    jobs.map((job) => job.id),
  );
  const rows = jobs.map((job) => ({
    ...common(job, company.timeZone),
    billingType: billingTypeLabels[job.billingBasis] ?? job.billingBasis,
    invoiceReminders: reminderLabels[job.invoicingPlan?.mode ?? 'NONE'] ?? job.invoicingPlan?.mode ?? 'Off',
    totalCents: job.totalCents,
    completedVisits: job.visits.filter((visit) => visit.status === 'COMPLETED').length,
    active: job.status === 'ACTIVE',
    custom: custom.of(job.id),
  }));
  const rowsWithCount = rows.map((row) => ({ ...row, invoiceCount: row.invoiceNumbers.length }));
  return {
    billing: input.billing,
    active: input.active,
    from: input.from ?? null,
    to: input.to ?? null,
    clientId: input.clientId ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    columns: [
      ...recurringJobColumns,
      ...custom.fields.map((field) => ({ key: `custom:${field.id}`, label: field.name })),
    ],
    summary: {
      jobs: rowsWithCount.length,
      active: rowsWithCount.filter((row) => row.active).length,
      completedVisits: rowsWithCount.reduce((sum, row) => sum + row.completedVisits, 0),
    },
    rows: rowsWithCount,
  };
}

type OneOffRow = Awaited<ReturnType<typeof oneOffJobsReport>>['rows'][number];
type RecurringRow = Awaited<ReturnType<typeof recurringJobsReport>>['rows'][number];
export function jobCell(
  row: Partial<OneOffRow & RecurringRow> & { custom: Record<string, string | null> },
  key: string,
): string | number | null {
  if (key.startsWith('custom:')) return row.custom[key.slice(7)] ?? null;
  const costing = row.costing;
  switch (key) {
    case 'visitsAssignedTo':
      return (row.visitsAssignedTo ?? []).join(', ');
    case 'invoiceNumbers':
      return (row.invoiceNumbers ?? []).map((number) => `#${number}`).join(', ');
    case 'quoteNumber':
      return row.quoteNumber ? `#${row.quoteNumber}` : null;
    case 'totalRevenue':
      return decimal(row.totalRevenueCents ?? 0);
    case 'quoteDiscount':
      return row.quoteDiscountCents === null || row.quoteDiscountCents === undefined
        ? null
        : decimal(row.quoteDiscountCents);
    case 'onlineBooking':
      return row.onlineBooking ? 'Yes' : 'No';
    case 'total':
      return decimal(row.totalCents ?? 0);
    case 'expensesTotal':
      return costing ? decimal(costing.expensesCents) : null;
    case 'timeTracked':
      return costing ? hoursMinutes(costing.trackedSeconds) : null;
    case 'laborCost':
      return costing ? decimal(costing.laborCents) : null;
    case 'lineItemCost':
      return costing ? decimal(costing.lineItemCostCents) : null;
    case 'totalCosts':
      return costing ? decimal(costing.totalCostCents) : null;
    case 'profit':
      return costing ? decimal(costing.profitCents) : null;
    case 'profitPercent':
      return costing?.profitPercent ?? null;
    default:
      return (row as unknown as Record<string, string | number | null>)[key] ?? null;
  }
}

function toCsv(
  title: string[],
  columns: { key: string; label: string }[],
  rows: (Parameters<typeof jobCell>[0] & { jobNumber: number })[],
  chosen: string | undefined,
) {
  const known = new Map(columns.map((column) => [column.key, column.label]));
  const keys =
    chosen === undefined
      ? columns.map((column) => column.key)
      : [
          ...new Set(
            chosen
              .split(',')
              .map((key) => key.trim())
              .filter(Boolean),
          ),
        ];
  const unknown = keys.filter((key) => !known.has(key));
  if (unknown.length) throw new BadRequestException(`Unknown report column: ${unknown.slice(0, 3).join(', ')}`);
  const header = ['Job #', ...keys.map((key) => known.get(key)!)];
  const lines = rows.map((row) => [row.jobNumber, ...keys.map((key) => jobCell(row, key))]);
  return csvFile([title, header, ...lines]);
}
const dateFieldLabels: Record<string, string> = {
  SCHEDULED_VISITS: 'Scheduled visits within',
  SCHEDULED_START: 'Scheduled start within',
  CREATED: 'Job created',
  CLOSED: 'Closed within',
  UNSCHEDULED: 'Unscheduled visits',
};
export async function oneOffJobsCsv(tx: Tx, companyId: string, query: unknown, options: { costing: boolean }) {
  const { columns, ...rest } = parse(oneOffJobsCsvQuery, query);
  const report = await oneOffJobsReport(tx, companyId, rest, options);
  const when =
    report.dateField === 'UNSCHEDULED'
      ? dateFieldLabels.UNSCHEDULED
      : `${dateFieldLabels[report.dateField]}: ${report.from ? `${report.from} to ${report.to}` : 'All time'}`;
  return toCsv(['One-off jobs report', when, report.timeZone, report.currency], report.columns, report.rows, columns);
}
export async function recurringJobsCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns, ...rest } = parse(recurringJobsCsvQuery, query);
  const report = await recurringJobsReport(tx, companyId, rest);
  const when = `Started: ${report.from ? `${report.from} to ${report.to}` : 'All time'}`;
  return toCsv(['Recurring jobs report', when, report.timeZone, report.currency], report.columns, report.rows, columns);
}
