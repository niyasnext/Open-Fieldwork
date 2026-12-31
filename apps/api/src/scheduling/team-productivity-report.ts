import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { decimal } from '../finance/invoices-report';
import { calendarDate } from '../time/time-input';
import { addDays, localMidnight } from '../time/time-policy';
import { hoursMinutes } from './visits-report';

type Tx = Prisma.TransactionClient;

/**
 * Each team member's visits, job revenue and tracked time for visits in a date range, with revenue per hour of job
 * time and of all time.
 */
export const teamProductivityQuery = z.object({ from: calendarDate.optional(), to: calendarDate.optional() }).strict();
export const teamProductivityCsvQuery = teamProductivityQuery
  .extend({ columns: z.string().max(4000).optional() })
  .strict();
export const teamProductivityColumns = [
  { key: 'visits', label: 'Visits' },
  { key: 'jobRevenue', label: 'Job revenue' },
  { key: 'jobTime', label: 'Time tracked on jobs' },
  { key: 'generalTime', label: 'General time tracked' },
  { key: 'totalTime', label: 'Total time tracked' },
  { key: 'jobProductivity', label: 'Job productivity' },
  { key: 'overallProductivity', label: 'Overall productivity' },
] as const;

type Line = { name: string; quantity: Prisma.Decimal | number | string; unitPriceCents: number; totalCents: number };
const lineKey = (line: Line) =>
  `${line.name.trim().replace(/\s+/g, ' ').toLowerCase()}|${Number(line.quantity)}|${line.unitPriceCents}`;
const lineRevenue = (lines: Line[]) => lines.reduce((sum, line) => sum + line.totalCents, 0);
/** A visit has custom line items when it has priced lines that are not the job's own (by name, quantity and unit price). */
export function customLines(visitLines: Line[], jobLines: Line[]) {
  if (!visitLines.length) return false;
  const visit = visitLines.map(lineKey).sort(),
    job = jobLines.map(lineKey).sort();
  return visit.length !== job.length || visit.some((key, index) => key !== job[index]);
}

/**
 * A visit's revenue goes to its assignees in proportion to the time each tracked on it; when none of them tracked
 * time it is split equally, and an assignee who tracked nothing while another did gets nothing. Whole cents that add
 * up (largest remainder, earlier assignees first on ties).
 */
export function allocate(cents: number, assignees: string[], tracked: Map<string, number>) {
  const shares = new Map<string, number>();
  if (!assignees.length) return shares;
  const weights = assignees.map((userId) => tracked.get(userId) ?? 0);
  const weight = weights.reduce((sum, value) => sum + value, 0);
  const parts = weight > 0 ? weights.map((value) => value / weight) : assignees.map(() => 1 / assignees.length);
  const size = Math.abs(cents),
    sign = Math.sign(cents) || 1;
  const exact = parts.map((part) => size * part),
    whole = exact.map(Math.floor);
  let rest = size - whole.reduce((sum, value) => sum + value, 0);
  for (const index of exact.map((value, i) => i).sort((a, b) => exact[b] - whole[b] - (exact[a] - whole[a]) || a - b)) {
    if (rest <= 0) break;
    if (parts[index] > 0) {
      whole[index] += 1;
      rest -= 1;
    }
  }
  assignees.forEach((userId, index) => shares.set(userId, (shares.get(userId) ?? 0) + sign * whole[index]));
  return shares;
}
/** Revenue per hour in cents; none without time. */
export const perHour = (cents: number, seconds: number) => (seconds > 0 ? Math.round((cents * 3600) / seconds) : null);

const lineSelect = { name: true, quantity: true, unitPriceCents: true, totalCents: true } as const;

export async function teamProductivityReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(teamProductivityQuery, query);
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
  // Visits in the range; cancelled visits never happened.
  const inRange: Prisma.VisitWhereInput = { companyId, status: { not: 'CANCELLED' }, startAt: window ?? { not: null } };
  const visits = await tx.visit.findMany({
    where: inRange,
    select: {
      id: true,
      jobId: true,
      assignments: { select: { userId: true } },
      lineItems: { select: lineSelect },
      job: {
        select: { recurringRule: true, billingBasis: true, discountCents: true, lineItems: { select: lineSelect } },
      },
    },
  });
  // Seconds that each person tracked on each visit. Read by a condition of their own: a list of all these visits can be
  // longer than one query may have.
  const trackedOn = new Map<string, Map<string, number>>();
  for (const entry of await tx.timeEntry.findMany({
    where: { companyId, deletedAt: null, endedAt: { not: null }, visit: inRange },
    select: { visitId: true, userId: true, durationSeconds: true },
  })) {
    const tracked = trackedOn.get(entry.visitId!) ?? new Map<string, number>();
    tracked.set(entry.userId, (tracked.get(entry.userId) ?? 0) + entry.durationSeconds);
    trackedOn.set(entry.visitId!, tracked);
  }
  // A one-off job counts once, on its last visit, when that visit is in the range.
  const oneOffJobIds = [...new Set(visits.filter((visit) => !visit.job.recurringRule).map((visit) => visit.jobId))];
  const lastVisits = await tx.$queryRaw<{ id: string; jobId: string }[]>`
    SELECT DISTINCT ON (v."jobId") v."jobId", v.id FROM "Visit" v
    WHERE v."companyId" = ${companyId} AND v."jobId" = ANY(${oneOffJobIds}::text[])
      AND v.status <> 'CANCELLED' AND v."startAt" IS NOT NULL
    ORDER BY v."jobId", v."startAt" DESC, v.id DESC`;
  const lastOf = new Map(lastVisits.map((visit) => [visit.jobId, visit.id]));
  const revenue = new Map<string, number>(),
    visitCount = new Map<string, number>();
  let unattributedCents = 0;
  for (const visit of visits) {
    const assignees = [...new Set(visit.assignments.map((assignment) => assignment.userId))];
    for (const userId of assignees) visitCount.set(userId, (visitCount.get(userId) ?? 0) + 1);
    const recurring = !!visit.job.recurringRule;
    let cents = 0;
    if (!recurring && lastOf.get(visit.jobId) === visit.id)
      cents += lineRevenue(visit.job.lineItems) - visit.job.discountCents;
    if (recurring && visit.job.billingBasis === 'PER_VISIT') cents += lineRevenue(visit.lineItems);
    else if (customLines(visit.lineItems, visit.job.lineItems)) cents += lineRevenue(visit.lineItems);
    if (!cents) continue;
    if (!assignees.length) {
      unattributedCents += cents;
      continue;
    }
    for (const [userId, share] of allocate(cents, assignees, trackedOn.get(visit.id) ?? new Map()))
      revenue.set(userId, (revenue.get(userId) ?? 0) + share);
  }
  // Time: finished, undeleted entries started in the range; job time is any entry on a job or visit, the rest is general.
  const entries = await tx.timeEntry.findMany({
    where: { companyId, deletedAt: null, endedAt: { not: null }, ...(window ? { startedAt: window } : {}) },
    select: { userId: true, jobId: true, visitId: true, durationSeconds: true },
  });
  const jobTime = new Map<string, number>(),
    generalTime = new Map<string, number>();
  for (const entry of entries) {
    const target = entry.jobId || entry.visitId ? jobTime : generalTime;
    target.set(entry.userId, (target.get(entry.userId) ?? 0) + entry.durationSeconds);
  }
  const involved = new Set([...visitCount.keys(), ...revenue.keys(), ...jobTime.keys(), ...generalTime.keys()]);
  // Active team members, and anyone deactivated who has work in the range.
  const users = await tx.user.findMany({
    where: { companyId, OR: [{ active: true }, { id: { in: [...involved] } }] },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, active: true },
  });
  const rows = users.map((user) => {
    const jobSeconds = Math.round(jobTime.get(user.id) ?? 0),
      generalSeconds = Math.round(generalTime.get(user.id) ?? 0),
      cents = revenue.get(user.id) ?? 0;
    return {
      userId: user.id,
      name: user.name,
      active: user.active,
      visits: visitCount.get(user.id) ?? 0,
      jobRevenueCents: cents,
      jobSeconds,
      generalSeconds,
      totalSeconds: jobSeconds + generalSeconds,
      jobProductivityCents: perHour(cents, jobSeconds),
      overallProductivityCents: perHour(cents, jobSeconds + generalSeconds),
    };
  });
  const sum = (key: 'jobRevenueCents' | 'jobSeconds' | 'generalSeconds') =>
    rows.reduce((total, row) => total + row[key], 0);
  return {
    from: input.from ?? null,
    to: input.to ?? null,
    timeZone: company.timeZone,
    currency: company.currency,
    columns: teamProductivityColumns,
    summary: {
      visits: visits.length,
      jobRevenueCents: sum('jobRevenueCents'),
      unattributedCents,
      jobSeconds: sum('jobSeconds'),
      generalSeconds: sum('generalSeconds'),
    },
    rows,
  };
}

type Row = Awaited<ReturnType<typeof teamProductivityReport>>['rows'][number];
export function productivityCell(row: Row, key: string): string | number | null {
  switch (key) {
    case 'visits':
      return row.visits;
    case 'jobRevenue':
      return decimal(row.jobRevenueCents);
    case 'jobTime':
      return hoursMinutes(row.jobSeconds);
    case 'generalTime':
      return hoursMinutes(row.generalSeconds);
    case 'totalTime':
      return hoursMinutes(row.totalSeconds);
    case 'jobProductivity':
      return row.jobProductivityCents === null ? null : decimal(row.jobProductivityCents);
    case 'overallProductivity':
      return row.overallProductivityCents === null ? null : decimal(row.overallProductivityCents);
    default:
      return null;
  }
}

/** The team productivity report exports the same CSV as the other reports. */
export async function teamProductivityCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns, ...rest } = parse(teamProductivityCsvQuery, query);
  const report = await teamProductivityReport(tx, companyId, rest);
  const known = new Map<string, string>(report.columns.map((column) => [column.key, column.label]));
  const keys =
    columns === undefined
      ? report.columns.map((column) => column.key as string)
      : [
          ...new Set(
            columns
              .split(',')
              .map((key) => key.trim())
              .filter(Boolean),
          ),
        ];
  const unknown = keys.filter((key) => !known.has(key));
  if (unknown.length) throw new BadRequestException(`Unknown report column: ${unknown.slice(0, 3).join(', ')}`);
  const title = [
    'Team productivity report',
    `Visits: ${report.from ? `${report.from} to ${report.to}` : 'All time'}`,
    report.timeZone,
    report.currency,
  ];
  const lines = [
    title,
    ['Name', ...keys.map((key) => known.get(key)!)],
    ...report.rows.map((row) => [row.name, ...keys.map((key) => productivityCell(row, key))]),
  ];
  return csvFile(lines);
}
