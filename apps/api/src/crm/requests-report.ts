import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { id, parse } from '../common/validation';
import { MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { answerText, type Answer } from '../intake/request-form-policy';
import { calendarDate } from '../time/time-input';
import { addDays, localDate, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * Every request with chosen columns, filtered by client, status and a created or assessment date range, with a status
 * overview that the client filter does not change. The answers to request form questions become one column per
 * question label (matches questions by their exact wording too).
 */
export const REQUEST_STATUSES = ['NEW', 'ASSESSMENT', 'ASSESSMENT_COMPLETED', 'CONVERTED', 'ARCHIVED'] as const;
export const requestStatusLabels: Record<string, string> = {
  NEW: 'New',
  ASSESSMENT: 'Assessment scheduled',
  ASSESSMENT_COMPLETED: 'Assessment completed',
  CONVERTED: 'Converted',
  ARCHIVED: 'Archived',
};
export const requestsReportQuery = z
  .object({
    dateField: z.enum(['CREATED', 'ASSESSMENT']).default('CREATED'),
    from: calendarDate.optional(),
    to: calendarDate.optional(),
    clientId: id.optional(),
    status: z.enum(REQUEST_STATUSES).optional(),
  })
  .strict();
export const requestsCsvQuery = requestsReportQuery.extend({ columns: z.string().max(4000).optional() }).strict();
/** At most this many question columns (the most answered first). */
export const MAX_QUESTION_COLUMNS = 50;

/** The fixed Requested on column comes first; the rest can be chosen. Question columns follow as `question:<label>`. */
export const requestReportColumns = [
  { key: 'clientName', label: 'Client name' },
  { key: 'clientEmail', label: 'Client email' },
  { key: 'clientPhone', label: 'Client phone' },
  { key: 'serviceStreet', label: 'Service street' },
  { key: 'serviceCity', label: 'Service city' },
  { key: 'servicePostalCode', label: 'Service postal code' },
  { key: 'title', label: 'Request title' },
  { key: 'assessment', label: 'Assessment date' },
  { key: 'assignedTo', label: 'Assigned to' },
  { key: 'quoteNumbers', label: 'Quote #s' },
  { key: 'jobNumbers', label: 'Job #s' },
  { key: 'status', label: 'Status' },
  { key: 'createdDate', label: 'Created date' },
] as const;

/** "No assessment", "Unscheduled", or the assessment's local date. */
export function assessmentText(assessment: { startAt: Date | null } | null, timeZone: string) {
  if (!assessment) return 'No assessment';
  return assessment.startAt ? localDate(assessment.startAt, timeZone) : 'Unscheduled';
}
/** The answers as label → text; a repeated label keeps the first answer. */
export function answersByLabel(answers: unknown) {
  const out: Record<string, string> = {};
  if (!Array.isArray(answers)) return out;
  for (const answer of answers as Answer[])
    if (answer && typeof answer.label === 'string' && !(answer.label in out)) out[answer.label] = answerText(answer);
  return out;
}

const select = {
  id: true,
  title: true,
  status: true,
  createdAt: true,
  requestedAt: true,
  answers: true,
  convertedQuoteId: true,
  convertedJobId: true,
  client: { select: { id: true, name: true, email: true, phone: true } },
  property: { select: { address: true, city: true, postalCode: true } },
  assessment: { select: { startAt: true, assignments: { select: { user: { select: { name: true } } } } } },
} satisfies Prisma.ServiceRequestSelect;

export async function requestsReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(requestsReportQuery, query);
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates, or neither for all time');
  if (input.from && input.to && input.from > input.to)
    throw new BadRequestException('The start date must not be after the end date');
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
  if (
    input.clientId &&
    !(await tx.client.findFirst({ where: { id: input.clientId, companyId }, select: { id: true } }))
  )
    throw new NotFoundException('Client not found');
  const window =
    input.from && input.to
      ? { gte: localMidnight(input.from, company.timeZone), lt: localMidnight(addDays(input.to, 1), company.timeZone) }
      : undefined;
  const dated: Prisma.ServiceRequestWhereInput = {
    companyId,
    ...(window && input.dateField === 'CREATED' ? { createdAt: window } : {}),
    // "Assessment within": requests whose assessment is scheduled in the range (an unscheduled one is in no range).
    ...(input.dateField === 'ASSESSMENT' ? { assessment: { startAt: window ?? { not: null } } } : {}),
  };
  const where = { ...dated, ...(input.clientId ? { clientId: input.clientId } : {}) };
  if ((await tx.serviceRequest.count({ where })) > MAX_REPORT_INVOICES)
    throw new BadRequestException(
      `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} requests match; choose a shorter date range or a client`,
    );
  const [requests, overview] = await Promise.all([
    tx.serviceRequest.findMany({ where, select, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] }),
    // The client filter does not change the overview.
    tx.serviceRequest.groupBy({ by: ['status'], where: dated, _count: { _all: true } }),
  ]);
  const quoteIds = requests.map((request) => request.convertedQuoteId).filter((value): value is string => !!value);
  const jobIds = requests.map((request) => request.convertedJobId).filter((value): value is string => !!value);
  const [quotes, jobs] = await Promise.all([
    quoteIds.length
      ? tx.quote.findMany({ where: { companyId, id: { in: quoteIds } }, select: { id: true, number: true } })
      : [],
    jobIds.length
      ? tx.job.findMany({ where: { companyId, id: { in: jobIds } }, select: { id: true, number: true } })
      : [],
  ]);
  const quoteNumber = new Map(quotes.map((quote) => [quote.id, quote.number])),
    jobNumber = new Map(jobs.map((job) => [job.id, job.number]));
  const day = (value: Date | null) => (value ? localDate(value, company.timeZone) : null);
  const presented = requests.map((request) => ({
    id: request.id,
    status: request.status,
    statusLabel: requestStatusLabels[request.status],
    requestedOn: day(request.requestedAt ?? request.createdAt),
    createdDate: day(request.createdAt),
    clientId: request.client.id,
    clientName: request.client.name,
    clientEmail: request.client.email,
    clientPhone: request.client.phone,
    serviceStreet: request.property?.address ?? null,
    serviceCity: request.property?.city ?? null,
    servicePostalCode: request.property?.postalCode ?? null,
    title: request.title,
    assessment: assessmentText(request.assessment, company.timeZone),
    assignedTo: [...new Set(request.assessment?.assignments.map((assignment) => assignment.user.name) ?? [])].sort(
      (a, b) => a.localeCompare(b),
    ),
    quoteNumbers:
      request.convertedQuoteId && quoteNumber.has(request.convertedQuoteId)
        ? [quoteNumber.get(request.convertedQuoteId)!]
        : [],
    jobNumbers:
      request.convertedJobId && jobNumber.has(request.convertedJobId) ? [jobNumber.get(request.convertedJobId)!] : [],
    answers: answersByLabel(request.answers),
  }));
  const rows = input.status ? presented.filter((row) => row.status === input.status) : presented;
  // One column per question asked in the listed requests, the most answered first.
  const asked = new Map<string, number>();
  for (const row of rows) for (const label of Object.keys(row.answers)) asked.set(label, (asked.get(label) ?? 0) + 1);
  const questions = [...asked.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_QUESTION_COLUMNS)
    .map(([label]) => ({ key: `question:${label}`, label }));
  const statusCounts = Object.fromEntries(
    REQUEST_STATUSES.map((status) => [status, overview.find((group) => group.status === status)?._count._all ?? 0]),
  ) as Record<(typeof REQUEST_STATUSES)[number], number>;
  return {
    dateField: input.dateField,
    from: input.from ?? null,
    to: input.to ?? null,
    clientId: input.clientId ?? null,
    status: input.status ?? null,
    timeZone: company.timeZone,
    columns: [...requestReportColumns, ...questions],
    statusCounts,
    rows,
  };
}

type RequestRow = Awaited<ReturnType<typeof requestsReport>>['rows'][number];
export function requestCell(row: RequestRow, key: string): string | number | null {
  if (key.startsWith('question:')) return row.answers[key.slice(9)] ?? null;
  switch (key) {
    case 'status':
      return row.statusLabel;
    case 'assignedTo':
      return row.assignedTo.join(', ');
    case 'quoteNumbers':
      return row.quoteNumbers.map((number) => `#${number}`).join(', ');
    case 'jobNumbers':
      return row.jobNumbers.map((number) => `#${number}`).join(', ');
    default:
      return (row as unknown as Record<string, string | number | null>)[key] ?? null;
  }
}

export async function requestsCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns: chosen, ...rest } = parse(requestsCsvQuery, query);
  const report = await requestsReport(tx, companyId, rest);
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
  const range = report.from ? `${report.from} to ${report.to}` : 'All time';
  const title = [
    'Requests report',
    `${report.dateField === 'CREATED' ? 'Created' : 'Assessment'} within: ${range}`,
    ...(report.status ? [`Status: ${requestStatusLabels[report.status]}`] : []),
    report.timeZone,
  ];
  const header = ['Requested on', ...keys.map((key) => known.get(key)!)];
  const lines = report.rows.map((row) => [row.requestedOn, ...keys.map((key) => requestCell(row, key))]);
  return csvFile([title, header, ...lines]);
}
