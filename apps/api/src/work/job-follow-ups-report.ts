import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { communicationStatus } from '../crm/client-communications-report';
import { MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { calendarDate } from '../time/time-input';
import { addDays, localDate, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * Who has received the follow-up survey, as well as any scores or written feedback. Jobs appear only when the
 * follow-up had the survey toggled on: the follow-ups that asked the survey question, by when they were queued, with
 * the answer. Not included: a View Email action (Open Fieldwork does not keep a copy of each sent message).
 */
export const followUpReportQuery = z.object({ from: calendarDate.optional(), to: calendarDate.optional() }).strict();
export const followUpReportColumns = [
  { key: 'sentDate', label: 'Sent' },
  { key: 'job', label: 'Job' },
  { key: 'question', label: 'Question' },
  { key: 'score', label: 'Score' },
  { key: 'comment', label: 'Feedback' },
  { key: 'respondedDate', label: 'Answered' },
  { key: 'sentBy', label: 'Sent by' },
  { key: 'status', label: 'Status' },
] as const;

/** The average of the answers, to one decimal, or null when none. */
export const averageScore = (scores: number[]) =>
  scores.length ? Math.round((scores.reduce((sum, score) => sum + score, 0) / scores.length) * 10) / 10 : null;

export async function followUpReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(followUpReportQuery, query);
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates, or neither for all time');
  if (input.from && input.to && input.from > input.to)
    throw new BadRequestException('The start date must not be after the end date');
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
  const window =
    input.from && input.to
      ? { gte: localMidnight(input.from, company.timeZone), lt: localMidnight(addDays(input.to, 1), company.timeZone) }
      : undefined;
  const found = await tx.jobFollowUp.findMany({
    where: { companyId, survey: true, ...(window ? { createdAt: window } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: MAX_REPORT_INVOICES + 1,
    select: {
      id: true,
      outboxId: true,
      createdAt: true,
      automatic: true,
      sentById: true,
      question: true,
      score: true,
      comment: true,
      respondedAt: true,
      job: { select: { id: true, number: true, title: true, client: { select: { id: true, name: true } } } },
    },
  });
  const truncated = found.length > MAX_REPORT_INVOICES,
    page = found.slice(0, MAX_REPORT_INVOICES);
  const [events, people, copies] = await Promise.all([
    tx.outboxEvent.findMany({
      where: { companyId, id: { in: page.map((row) => row.outboxId) } },
      select: { id: true, status: true },
    }),
    tx.user.findMany({
      where: { companyId, id: { in: page.map((row) => row.sentById).filter((value): value is string => !!value) } },
      select: { id: true, name: true },
    }),
    // Which follow-ups have the copy kept when they were sent.
    tx.sentEmail.findMany({
      where: { companyId, outboxId: { in: page.map((row) => row.outboxId) } },
      select: { outboxId: true },
    }),
  ]);
  const copied = new Set(copies.map((copy) => copy.outboxId));
  const status = new Map(events.map((event) => [event.id, communicationStatus(event.status)])),
    names = new Map(people.map((person) => [person.id, person.name]));
  const rows = page.map((row) => ({
    id: row.id,
    clientId: row.job.client.id,
    clientName: row.job.client.name,
    jobId: row.job.id,
    jobNumber: row.job.number,
    jobTitle: row.job.title,
    sentAt: row.createdAt.toISOString(),
    sentDate: localDate(row.createdAt, company.timeZone),
    question: row.question,
    score: row.score,
    comment: row.comment,
    respondedAt: row.respondedAt?.toISOString() ?? null,
    respondedDate: row.respondedAt ? localDate(row.respondedAt, company.timeZone) : null,
    automatic: row.automatic,
    sentBy: row.automatic
      ? 'Automatically, when the job closed'
      : (names.get(row.sentById ?? '') ?? 'Former team member'),
    status: status.get(row.outboxId) ?? 'Not sent',
    outboxId: row.outboxId,
    hasCopy: copied.has(row.outboxId),
  }));
  const answered = rows.filter((row) => row.score !== null).map((row) => row.score as number);
  return {
    from: input.from ?? null,
    to: input.to ?? null,
    timeZone: company.timeZone,
    columns: followUpReportColumns,
    truncated,
    summary: { sent: rows.length, answered: answered.length, averageScore: averageScore(answered) },
    rows,
  };
}

type Row = Awaited<ReturnType<typeof followUpReport>>['rows'][number];
export function followUpCell(row: Row, key: string): string | null {
  if (key === 'job') return `#${row.jobNumber} ${row.jobTitle}`;
  if (key === 'score') return row.score === null ? null : String(row.score);
  return (row as unknown as Record<string, string | null>)[key] ?? null;
}

export async function followUpReportCsv(tx: Tx, companyId: string, query: unknown) {
  const report = await followUpReport(tx, companyId, query);
  const keys = report.columns.map((column) => column.key as string);
  const title = [
    'Job follow-up emails report',
    `Sent: ${report.from ? `${report.from} to ${report.to}` : 'All time'}`,
    report.timeZone,
  ];
  const lines = [
    title,
    ['Client name', ...report.columns.map((column) => column.label)],
    ...report.rows.map((row) => [row.clientName, ...keys.map((key) => followUpCell(row, key))]),
  ];
  // A byte-order mark, as in the other exports, so spreadsheets read the text as UTF-8.
  return csvFile(lines);
}
