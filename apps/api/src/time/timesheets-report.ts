import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { calendarDate } from './time-input';
import { addDays, localDate, localMidnight } from './time-policy';
import { timesheetChart } from './timesheet-chart';

type Tx = Prisma.TransactionClient;

/**
 * Every finished time entry started in a range, with each person's total hours. It also has Growth and Cumulative
 * charts (timesheet-chart.ts), by day or week (`groupBy`); the CSV carries the list.
 */
export const timesheetsQuery = z
  .object({ from: calendarDate.optional(), to: calendarDate.optional(), groupBy: z.enum(['day', 'week']).optional() })
  .strict();
export const timesheetsCsvQuery = timesheetsQuery.extend({ columns: z.string().max(4000).optional() }).strict();
export const timesheetColumns = [
  { key: 'date', label: 'Date' },
  { key: 'startTime', label: 'Start time' },
  { key: 'endTime', label: 'End time' },
  { key: 'hours', label: 'Hours' },
  { key: 'workingOn', label: 'Working on' },
  { key: 'note', label: 'Note' },
  { key: 'clientName', label: 'Client name' },
] as const;

/** A local clock time ("07:05"). */
export function localClock(instant: Date, timeZone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    instant,
  );
}
/** Hours to two decimals, from seconds. */
export const hoursOf = (seconds: number) => Math.round((seconds / 3600) * 100) / 100;
/** What the time was for: the job or request when the entry has one, otherwise its category. */
export function workingOn(entry: {
  categoryName: string;
  job: { number: number; title: string } | null;
  requestTitle: string | null;
}) {
  if (entry.job) return `${entry.categoryName}: Job #${entry.job.number} — ${entry.job.title}`;
  if (entry.requestTitle) return `${entry.categoryName}: ${entry.requestTitle}`;
  return entry.categoryName;
}

export async function timesheetsReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(timesheetsQuery, query);
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates, or neither for all time');
  if (input.from && input.to && input.from > input.to)
    throw new BadRequestException('The start date must not be after the end date');
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, timeSettings: { select: { weekStartsOn: true } } },
  });
  const window =
    input.from && input.to
      ? { gte: localMidnight(input.from, company.timeZone), lt: localMidnight(addDays(input.to, 1), company.timeZone) }
      : undefined;
  // Finished, undeleted entries; a running timer has no end yet and joins once stopped.
  const where: Prisma.TimeEntryWhereInput = {
    companyId,
    deletedAt: null,
    endedAt: { not: null },
    ...(window ? { startedAt: window } : {}),
  };
  if ((await tx.timeEntry.count({ where })) > MAX_REPORT_INVOICES)
    throw new BadRequestException(
      `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} time entries match; choose a shorter date range`,
    );
  const entries = await tx.timeEntry.findMany({
    where,
    orderBy: [{ user: { name: 'asc' } }, { startedAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      startedAt: true,
      endedAt: true,
      durationSeconds: true,
      categoryName: true,
      note: true,
      payable: true,
      status: true,
      user: { select: { id: true, name: true } },
      job: { select: { id: true, number: true, title: true, client: { select: { id: true, name: true } } } },
      visit: {
        select: {
          job: { select: { id: true, number: true, title: true, client: { select: { id: true, name: true } } } },
        },
      },
      assessment: {
        select: { request: { select: { id: true, title: true, client: { select: { id: true, name: true } } } } },
      },
    },
  });
  const rows = entries.map((entry) => {
    const job = entry.job ?? entry.visit?.job ?? null,
      request = entry.assessment?.request ?? null,
      client = job?.client ?? request?.client ?? null;
    return {
      id: entry.id,
      userId: entry.user.id,
      name: entry.user.name,
      date: localDate(entry.startedAt, company.timeZone),
      startTime: localClock(entry.startedAt, company.timeZone),
      endTime: localClock(entry.endedAt!, company.timeZone),
      seconds: Math.round(entry.durationSeconds),
      hours: hoursOf(entry.durationSeconds),
      payable: entry.payable,
      approved: entry.status === 'APPROVED' || entry.status === 'PAID',
      workingOn: workingOn({ categoryName: entry.categoryName, job, requestTitle: request?.title ?? null }),
      note: entry.note,
      jobId: job?.id ?? null,
      requestId: request?.id ?? null,
      clientId: client?.id ?? null,
      clientName: client?.name ?? null,
    };
  });
  const people = new Map<string, { userId: string; name: string; seconds: number }>();
  for (const row of rows) {
    const person = people.get(row.userId) ?? { userId: row.userId, name: row.name, seconds: 0 };
    person.seconds += row.seconds;
    people.set(row.userId, person);
  }
  const totalSeconds = rows.reduce((sum, row) => sum + row.seconds, 0);
  return {
    from: input.from ?? null,
    to: input.to ?? null,
    timeZone: company.timeZone,
    columns: timesheetColumns,
    summary: {
      entries: rows.length,
      hours: hoursOf(totalSeconds),
      people: [...people.values()].map((person) => ({ ...person, hours: hoursOf(person.seconds) })),
    },
    rows,
    // The Growth and Cumulative views (week start from the company's time settings, Monday by default).
    chart: timesheetChart(
      rows,
      { from: input.from ?? null, to: input.to ?? null },
      input.groupBy ?? 'day',
      company.timeSettings?.weekStartsOn ?? 1,
    ),
  };
}

export async function timesheetsCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns, groupBy: _groupBy, ...rest } = parse(timesheetsCsvQuery, query);
  const report = await timesheetsReport(tx, companyId, rest);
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
    'Timesheets report',
    `Started: ${report.from ? `${report.from} to ${report.to}` : 'All time'}`,
    report.timeZone,
    `${report.summary.hours} hours`,
  ];
  const lines = [
    title,
    ['Name', ...keys.map((key) => known.get(key)!)],
    ...report.rows.map((row) => [
      row.name,
      ...keys.map((key) => (row as unknown as Record<string, string | number | null>)[key] ?? null),
    ]),
  ];
  return csvFile(lines);
}
