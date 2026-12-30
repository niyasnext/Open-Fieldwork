import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { id, parse } from '../common/validation';
import { decimal, lineSummary, MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { itemKey } from '../finance/products-report';
import { customValueText } from '../operations/custom-fields';
import { calendarDate } from '../time/time-input';
import { addDays, localDate, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * Visits that start in a range (or unscheduled ones) with chosen columns, filtered by client, line item, completion
 * and assignee, with one-off, recurring per-visit and overall totals that every filter but the client changes.
 */
export const visitsReportQuery = z
  .object({
    dateMode: z.enum(['START', 'UNSCHEDULED']).default('START'),
    from: calendarDate.optional(),
    to: calendarDate.optional(),
    clientId: id.optional(),
    item: z.string().trim().min(1).max(200).optional(),
    completed: z.enum(['ALL', 'YES', 'NO']).default('ALL'),
    // A team member's id, or UNASSIGNED.
    assignedTo: id.optional(),
  })
  .strict();
export const visitsCsvQuery = visitsReportQuery.extend({ columns: z.string().max(4000).optional() }).strict();

/** The fixed Job # column comes first; the rest can be chosen. Job custom fields follow as `custom:<id>`. */
export const visitReportColumns = [
  { key: 'date', label: 'Date' },
  { key: 'title', label: 'Visit title' },
  { key: 'clientName', label: 'Client name' },
  { key: 'clientEmail', label: 'Client email' },
  { key: 'clientPhone', label: 'Client phone' },
  { key: 'serviceStreet', label: 'Service street' },
  { key: 'serviceCity', label: 'Service city' },
  { key: 'servicePostalCode', label: 'Service postal code' },
  { key: 'completed', label: 'Visit completed' },
  { key: 'assignedTo', label: 'Assigned to' },
  { key: 'lineItems', label: 'Line items' },
  { key: 'oneOffValue', label: 'One-off job' },
  { key: 'visitBasedValue', label: 'Visit based' },
  { key: 'scheduledDuration', label: 'Scheduled duration' },
  { key: 'timeTracked', label: 'Time tracked' },
  { key: 'jobType', label: 'Job type' },
] as const;

/** Hours as a decimal ("0.5"); null without a set time. */
export function durationHours(visit: { startAt: Date | null; endAt: Date | null; anytime: boolean }) {
  if (!visit.startAt || !visit.endAt || visit.anytime) return null;
  return Math.round(((visit.endAt.getTime() - visit.startAt.getTime()) / 3_600_000) * 100) / 100;
}
/** Seconds as HH:mm ("1:05"), as timesheets show time. */
export function hoursMinutes(seconds: number) {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}
/** A one-off job's value split over its scheduled visits; whole cents, the remainder on the first visits. */
export function oneOffShare(jobTotalCents: number, scheduledVisits: number, position: number) {
  if (scheduledVisits <= 0) return jobTotalCents;
  const base = Math.trunc(jobTotalCents / scheduledVisits),
    rest = jobTotalCents - base * scheduledVisits;
  return base + (position < Math.abs(rest) ? Math.sign(rest) : 0);
}

const select = {
  id: true,
  startAt: true,
  endAt: true,
  anytime: true,
  status: true,
  job: {
    select: {
      id: true,
      number: true,
      title: true,
      totalCents: true,
      recurringRule: true,
      billingBasis: true,
      client: { select: { id: true, name: true, email: true, phone: true } },
      property: { select: { address: true, city: true, postalCode: true } },
      visits: {
        where: { startAt: { not: null }, status: { not: 'CANCELLED' } },
        orderBy: [{ startAt: 'asc' as const }, { id: 'asc' as const }],
        select: { id: true },
      },
    },
  },
  assignments: { select: { user: { select: { name: true } } } },
  lineItems: { orderBy: { position: 'asc' as const }, select: { name: true, quantity: true, totalCents: true } },
  timeEntries: { where: { deletedAt: null, endedAt: { not: null } }, select: { durationSeconds: true } },
} satisfies Prisma.VisitSelect;

export async function visitsReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(visitsReportQuery, query);
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates, or neither for all time');
  if (input.from && input.to && input.from > input.to)
    throw new BadRequestException('The start date must not be after the end date');
  if (input.dateMode === 'UNSCHEDULED' && input.from)
    throw new BadRequestException('Unscheduled visits have no start date to filter by');
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, currency: true },
  });
  if (
    input.clientId &&
    !(await tx.client.findFirst({ where: { id: input.clientId, companyId }, select: { id: true } }))
  )
    throw new NotFoundException('Client not found');
  if (
    input.assignedTo &&
    input.assignedTo !== 'UNASSIGNED' &&
    !(await tx.user.findFirst({ where: { id: input.assignedTo, companyId }, select: { id: true } }))
  )
    throw new NotFoundException('Team member not found');
  const window =
    input.from && input.to
      ? { gte: localMidnight(input.from, company.timeZone), lt: localMidnight(addDays(input.to, 1), company.timeZone) }
      : undefined;
  const filtered: Prisma.VisitWhereInput = {
    companyId,
    ...(input.dateMode === 'UNSCHEDULED' ? { startAt: null } : { startAt: window ?? { not: null } }),
    // Cancelled visits are left out.
    status:
      input.completed === 'YES'
        ? 'COMPLETED'
        : input.completed === 'NO'
          ? { in: ['SCHEDULED', 'IN_PROGRESS'] }
          : { not: 'CANCELLED' },
    ...(input.assignedTo === 'UNASSIGNED'
      ? { assignments: { none: {} } }
      : input.assignedTo
        ? { assignments: { some: { userId: input.assignedTo } } }
        : {}),
  };
  if ((await tx.visit.count({ where: filtered })) > MAX_REPORT_INVOICES)
    throw new BadRequestException(
      `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} visits match; choose a shorter date range or more filters`,
    );
  // The client filter narrows the rows but not the totals; every other filter applies to both.
  let visits = await tx.visit.findMany({ where: filtered, select, orderBy: [{ startAt: 'asc' }, { id: 'asc' }] });
  if (input.item) {
    const key = itemKey(input.item);
    visits = visits.filter((visit) => visit.lineItems.some((line) => itemKey(line.name) === key));
  }
  const fields = await tx.customField.findMany({
    where: { companyId, target: 'JOB', archivedAt: null },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, name: true, valueType: true, defaultValue: true },
  });
  const jobIds = [...new Set(visits.map((visit) => visit.job.id))];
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
  const presented = visits.map((visit) => {
    const recurring = !!visit.job.recurringRule;
    const position = visit.job.visits.findIndex((other) => other.id === visit.id);
    const perVisit = recurring && visit.job.billingBasis === 'PER_VISIT';
    return {
      id: visit.id,
      jobId: visit.job.id,
      jobNumber: visit.job.number,
      clientId: visit.job.client.id,
      date: visit.startAt ? localDate(visit.startAt, company.timeZone) : null,
      anytime: visit.anytime,
      title: visit.job.title,
      clientName: visit.job.client.name,
      clientEmail: visit.job.client.email,
      clientPhone: visit.job.client.phone,
      serviceStreet: visit.job.property?.address ?? null,
      serviceCity: visit.job.property?.city ?? null,
      servicePostalCode: visit.job.property?.postalCode ?? null,
      completed: visit.status === 'COMPLETED',
      status: visit.status,
      assignedTo: [...new Set(visit.assignments.map((assignment) => assignment.user.name))].sort((a, b) =>
        a.localeCompare(b),
      ),
      lineItems: lineSummary(visit.lineItems),
      // One-off: the job's value over its scheduled visits; recurring with per-visit billing: the visit's own price.
      // An unscheduled visit has no scheduled share; the totals still count its job once.
      oneOffCents:
        recurring || position < 0 ? null : oneOffShare(visit.job.totalCents, visit.job.visits.length, position),
      visitBasedCents: perVisit ? visit.lineItems.reduce((sum, line) => sum + line.totalCents, 0) : null,
      scheduledHours: durationHours(visit),
      trackedSeconds: visit.timeEntries.reduce((sum, entry) => sum + entry.durationSeconds, 0),
      jobType: recurring ? 'Recurring' : 'One-off',
      custom: Object.fromEntries(
        fields.map((field) => {
          const key = `${visit.job.id}:${field.id}`;
          return [field.id, customValueText(field.valueType, stored.has(key) ? stored.get(key) : field.defaultValue)];
        }),
      ),
      oneOffJobCents: recurring ? 0 : visit.job.totalCents,
    };
  });
  // Totals: each one-off job once at its whole value, plus the per-visit prices of recurring jobs (fixed-price ones are left out).
  const oneOffJobs = new Map(
    presented.filter((row) => row.jobType === 'One-off').map((row) => [row.jobId, row.oneOffJobCents]),
  );
  const totals = {
    oneOffCents: [...oneOffJobs.values()].reduce((sum, cents) => sum + cents, 0),
    recurringCents: presented.reduce((sum, row) => sum + (row.visitBasedCents ?? 0), 0),
    totalCents: 0,
    visits: presented.length,
  };
  totals.totalCents = totals.oneOffCents + totals.recurringCents;
  const rows = (input.clientId ? presented.filter((row) => row.clientId === input.clientId) : presented).map(
    ({ oneOffJobCents: _whole, ...row }) => row,
  );
  return {
    dateMode: input.dateMode,
    from: input.from ?? null,
    to: input.to ?? null,
    clientId: input.clientId ?? null,
    item: input.item ?? null,
    completed: input.completed,
    assignedTo: input.assignedTo ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    columns: [...visitReportColumns, ...fields.map((field) => ({ key: `custom:${field.id}`, label: field.name }))],
    totals,
    rows,
  };
}

type VisitRow = Awaited<ReturnType<typeof visitsReport>>['rows'][number];
export function visitCell(row: VisitRow, key: string): string | number | null {
  if (key.startsWith('custom:')) return row.custom[key.slice(7)] ?? null;
  switch (key) {
    case 'date':
      return row.date ? `${row.date}${row.anytime ? ' (anytime)' : ''}` : 'Unscheduled';
    case 'completed':
      return row.completed ? 'Yes' : 'No';
    case 'assignedTo':
      return row.assignedTo.join(', ');
    case 'oneOffValue':
      return row.oneOffCents === null ? null : decimal(row.oneOffCents);
    case 'visitBasedValue':
      return row.visitBasedCents === null ? null : decimal(row.visitBasedCents);
    case 'scheduledDuration':
      return row.scheduledHours;
    case 'timeTracked':
      return hoursMinutes(row.trackedSeconds);
    default:
      return (row as unknown as Record<string, string | number | null>)[key] ?? null;
  }
}

export async function visitsCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns: chosen, ...rest } = parse(visitsCsvQuery, query);
  const report = await visitsReport(tx, companyId, rest);
  const known = new Map(report.columns.map((column) => [column.key, column.label]));
  const keys =
    chosen === undefined
      ? report.columns.map((column) => column.key)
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
  const range =
    report.dateMode === 'UNSCHEDULED'
      ? 'Unscheduled'
      : report.from
        ? `Start within ${report.from} to ${report.to}`
        : 'Start within: all time';
  const title = ['Visits report', range, report.timeZone, report.currency];
  const header = ['Job #', ...keys.map((key) => known.get(key)!)];
  const lines = report.rows.map((row) => [row.jobNumber, ...keys.map((key) => visitCell(row, key))]);
  lines.push([
    'Totals',
    `One-off jobs ${decimal(report.totals.oneOffCents)}`,
    `Recurring jobs ${decimal(report.totals.recurringCents)}`,
    `Total ${decimal(report.totals.totalCents)}`,
  ]);
  return csvFile([title, header, ...lines]);
}
