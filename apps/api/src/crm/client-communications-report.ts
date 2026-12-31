import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { Actor } from '../common/access';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { calendarDate } from '../time/time-input';
import { addDays, localDate, localMidnight } from '../time/time-policy';
import { communicationsSql, readsText, recipientEmails, type CommunicationRow } from './client-communications';
import { isDelivered } from '../communications/delivery-status';

type Tx = Prisma.TransactionClient;

/**
 * Every email Open Fieldwork queued for a client, by when it was requested, with its status. Open Fieldwork sends
 * email only (no text messages) and does not track opens, so there is no Opened status or date.
 */
export const communicationsReportQuery = z
  .object({ from: calendarDate.optional(), to: calendarDate.optional() })
  .strict();
export const communicationsCsvQuery = communicationsReportQuery
  .extend({ columns: z.string().max(4000).optional() })
  .strict();
export const communicationColumns = [
  { key: 'via', label: 'Via' },
  { key: 'sentDate', label: 'Sent date' },
  { key: 'to', label: 'To' },
  { key: 'subject', label: 'Subject' },
  { key: 'status', label: 'Status' },
  { key: 'type', label: 'Type' },
  { key: 'requestedAt', label: 'Requested' },
] as const;
/** Statuses: a captured message is Sent; one waiting is Not sent; failures are Failed. */
export const communicationStatus = (status: string) =>
  isDelivered(status)
    ? 'Sent'
    : status === 'PENDING' || status === 'PROCESSING'
      ? 'Not sent'
      : status === 'FAILED'
        ? 'Failed'
        : status === 'NEEDS_CONFIGURATION'
          ? 'Not sent: email is not set up'
          : status === 'CANCELED'
            ? 'Cancelled'
            : status;
/** What the message was (the Communication tab's names, without the record). */
export const communicationTypes: Record<string, string> = {
  'quote.send_requested': 'Quote',
  'quote.approval_confirmation': 'Quote approval confirmation',
  'invoice.send_requested': 'Invoice',
  'invoice.void_notice': 'Invoice void notice',
  'payment.receipt_requested': 'Payment receipt',
  'client_payment.receipt_requested': 'Payment receipt',
  'client.statement_requested': 'Account statement',
  'portal.login_email': 'Client hub login',
  'client.general_email': 'Email',
  'job.signature_copy': 'Signed copy',
  'request.booking_confirmed': 'Booking confirmation',
  'request.booking_declined': 'Booking declined',
  'request.received_confirmation': 'Request received',
  'chemical_treatment.email_requested': 'Chemical treatment record',
  'job.follow_up': 'Job follow-up',
  'deposit.receipt_requested': 'Deposit receipt',
  'reminder.send_requested': 'Follow-up',
  'appointment.reminder': 'Appointment reminder',
  'automation.notify': 'Automated message',
  'checklist.email_requested': 'Form report',
};

export async function communicationsReport(tx: Tx, actor: Actor, query: unknown) {
  const input = parse(communicationsReportQuery, query);
  if (!!input.from !== !!input.to) throw new BadRequestException('Choose both dates, or neither for all time');
  if (input.from && input.to && input.from > input.to)
    throw new BadRequestException('The start date must not be after the end date');
  const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: { timeZone: true } });
  const window =
    input.from && input.to
      ? { gte: localMidnight(input.from, company.timeZone), lt: localMidnight(addDays(input.to, 1), company.timeZone) }
      : undefined;
  const found = await tx.$queryRaw<CommunicationRow[]>(
    communicationsSql(actor, { window }, { limit: MAX_REPORT_INVOICES + 1 }),
  );
  const truncated = found.length > MAX_REPORT_INVOICES;
  const rows = found.slice(0, MAX_REPORT_INVOICES).map((row) => ({
    id: row.id,
    clientId: row.clientId,
    clientName: row.clientName,
    via: 'Email',
    outboxType: row.type,
    type: communicationTypes[row.type] ?? 'Email',
    status: communicationStatus(row.status),
    requestedAt: row.createdAt.toISOString(),
    sentAt: isDelivered(row.status) && row.processedAt ? row.processedAt.toISOString() : null,
    sentDate: isDelivered(row.status) && row.processedAt ? localDate(row.processedAt, company.timeZone) : null,
    to: recipientEmails(row.recipients),
    subject: readsText(actor, row) ? row.subject : null,
    reference: { kind: row.kind, id: row.entityId, number: row.number, title: row.title },
  }));
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  return {
    from: input.from ?? null,
    to: input.to ?? null,
    timeZone: company.timeZone,
    columns: communicationColumns,
    truncated,
    summary: {
      messages: rows.length,
      sent: count('Sent'),
      notSent: rows.filter((row) => row.status.startsWith('Not sent')).length,
      failed: count('Failed'),
    },
    rows,
  };
}

type Row = Awaited<ReturnType<typeof communicationsReport>>['rows'][number];
export function communicationCell(row: Row, key: string): string | null {
  if (key === 'to') return row.to.join(', ');
  if (key === 'requestedAt') return row.requestedAt;
  return (row as unknown as Record<string, string | null>)[key] ?? null;
}

export async function communicationsCsv(tx: Tx, actor: Actor, query: unknown) {
  const { columns, ...rest } = parse(communicationsCsvQuery, query);
  const report = await communicationsReport(tx, actor, rest);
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
    'Client communications report',
    `Requested: ${report.from ? `${report.from} to ${report.to}` : 'All time'}`,
    report.timeZone,
  ];
  const lines = [
    title,
    ['Client name', ...keys.map((key) => known.get(key)!)],
    ...report.rows.map((row) => [row.clientName, ...keys.map((key) => communicationCell(row, key))]),
  ];
  return csvFile(lines);
}
