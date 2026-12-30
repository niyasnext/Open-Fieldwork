import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvCell } from '../checklists/checklist-policy';
import { id, parse } from '../common/validation';
import { MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { localDate } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * What was deleted, from which client, by whom and when, newest first, filtered by the person who deleted it. Built
 * from the audit log's deletion entries, so it covers what Open Fieldwork lets people delete; quotes and requests are
 * archived and sent invoices voided rather than deleted (a draft invoice never sent can be deleted).
 */
export const deleteLogQuery = z.object({ userId: id.optional() }).strict();
export const deleteLogCsvQuery = deleteLogQuery.extend({ columns: z.string().max(4000).optional() }).strict();
export const deleteLogColumns = [
  { key: 'type', label: 'Type' },
  { key: 'title', label: 'Title' },
  { key: 'client', label: 'Client' },
  { key: 'deletedBy', label: 'Deleted by' },
  { key: 'deletedOn', label: 'Deleted on' },
] as const;

type Meta = Record<string, unknown>;
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const object = (value: unknown): Meta =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Meta) : {};
/** Each deletion the audit log records: its type, a title from what the entry kept, and where to find its client. */
export const deletionKinds: Record<
  string,
  {
    type: string;
    title: (meta: Meta, timeZone: string) => string | null;
    clientId?: (meta: Meta) => string | null;
    jobId?: (meta: Meta) => string | null;
  }
> = {
  'client.deleted': { type: 'Client', title: (meta) => text(meta.name) },
  'property.deleted': {
    type: 'Property',
    title: (meta) => [text(meta.name), text(meta.address)].filter(Boolean).join(' — ') || null,
    clientId: (meta) => text(meta.clientId),
  },
  'invoice.deleted': {
    type: 'Invoice',
    title: (meta) => `Invoice #${meta.number ?? '?'}${text(meta.title) ? ` — ${text(meta.title)}` : ''}`,
    clientId: (meta) => text(meta.clientId),
  },
  'job.deleted': {
    type: 'Job',
    title: (meta) => `Job #${meta.number ?? '?'}${text(meta.title) ? ` — ${text(meta.title)}` : ''}`,
    clientId: (meta) => text(meta.clientId),
  },
  'visit.deleted': {
    type: 'Visit',
    title: (meta, timeZone) => {
      const schedule = object(meta.schedule),
        day =
          text(schedule.anytime) ??
          (text(schedule.startAt) ? localDate(new Date(String(schedule.startAt)), timeZone) : null);
      return `Visit on job #${meta.jobNumber ?? '?'}${day ? ` (${day})` : ' (unscheduled)'}`;
    },
    jobId: (meta) => text(meta.jobId),
  },
  'expense.deleted': {
    type: 'Expense',
    title: (meta) => text(object(meta.before).name),
    jobId: (meta) => text(object(meta.before).jobId),
  },
  'time.deleted': {
    type: 'Time entry',
    title: (meta, timeZone) => {
      const before = object(meta.before),
        day = text(before.startedAt) ? localDate(new Date(String(before.startedAt)), timeZone) : null;
      return [text(before.categoryName) ?? 'Time', day].filter(Boolean).join(' on ');
    },
    jobId: (meta) => text(object(meta.before).jobId),
  },
  'note.deleted': {
    type: 'Note',
    title: (meta) => {
      const change = Array.isArray(meta.changes) ? object(meta.changes[0]) : {};
      const body = text(change.before);
      return body ? (body.length > 80 ? `${body.slice(0, 79)}…` : body) : 'Note';
    },
    clientId: (meta) => (meta.entityType === 'CLIENT' || meta.entityType === 'client' ? text(meta.entityId) : null),
    jobId: (meta) => (meta.entityType === 'JOB' || meta.entityType === 'job' ? text(meta.entityId) : null),
  },
  'product.deleted': { type: 'Product or service', title: (meta) => text(meta.name) },
  'custom_field.deleted': { type: 'Custom field', title: (meta) => text(meta.name) },
  'quote_template.deleted': { type: 'Quote template', title: (meta) => text(meta.name) },
  'request_form.deleted': { type: 'Request form', title: (meta) => text(meta.title) },
  'crew.deleted': { type: 'Crew', title: (meta) => text(meta.name) },
  'chemical.deleted': { type: 'Chemical', title: (meta) => text(meta.name) },
  'tank_mixture.deleted': { type: 'Tank mixture', title: (meta) => text(meta.name) },
  'opportunity_task.deleted': { type: 'Task', title: (meta) => text(meta.title) },
  'schedule_task.deleted': {
    type: 'Schedule task',
    // Deleting a repeating task can take its later dates along; the entry keeps how many.
    title: (meta) => {
      const title = text(meta.title),
        deleted = Number(meta.deleted);
      return title && deleted > 1 ? `${title} (${deleted} tasks)` : title;
    },
  },
  'schedule_event.deleted': {
    type: 'Schedule event',
    title: (meta, timeZone) => {
      const title = text(meta.title),
        startAt = text(meta.startAt);
      return title && startAt ? `${title} (${localDate(new Date(startAt), timeZone)})` : title;
    },
  },
  'payment_term.deleted': { type: 'Payment term', title: (meta) => text(meta.name) },
};

export async function deleteLogReport(tx: Tx, companyId: string, query: unknown) {
  const input = parse(deleteLogQuery, query);
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
  if (input.userId && !(await tx.user.findFirst({ where: { id: input.userId, companyId }, select: { id: true } })))
    throw new NotFoundException('Team member not found');
  const where: Prisma.AuditLogWhereInput = {
    companyId,
    action: { in: Object.keys(deletionKinds) },
    ...(input.userId ? { actorId: input.userId } : {}),
  };
  const total = await tx.auditLog.count({ where });
  const entries = await tx.auditLog.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: MAX_REPORT_INVOICES,
    select: {
      id: true,
      action: true,
      entityId: true,
      metadata: true,
      createdAt: true,
      actor: { select: { name: true } },
    },
  });
  // Clients: directly, or through a job that may itself have been deleted since.
  const jobIds = new Set<string>(),
    clientIds = new Set<string>();
  for (const entry of entries) {
    const kind = deletionKinds[entry.action],
      meta = object(entry.metadata);
    const clientId = entry.action === 'client.deleted' ? entry.entityId : kind.clientId?.(meta);
    if (clientId) clientIds.add(clientId);
    const jobId = kind.jobId?.(meta);
    if (jobId) jobIds.add(jobId);
  }
  // Notes on quotes, invoices and requests: those records are never deleted, so their client is current.
  const ownerClient = new Map<string, string>();
  const owned = (type: string) =>
    entries
      .filter(
        (entry) => entry.action === 'note.deleted' && String(object(entry.metadata).entityType).toUpperCase() === type,
      )
      .map((entry) => String(object(entry.metadata).entityId));
  const [quoteIds, invoiceIds, requestIds] = [owned('QUOTE'), owned('INVOICE'), owned('REQUEST')];
  for (const row of [
    ...(quoteIds.length
      ? await tx.quote.findMany({ where: { companyId, id: { in: quoteIds } }, select: { id: true, clientId: true } })
      : []),
    ...(invoiceIds.length
      ? await tx.invoice.findMany({
          where: { companyId, id: { in: invoiceIds } },
          select: { id: true, clientId: true },
        })
      : []),
    ...(requestIds.length
      ? await tx.serviceRequest.findMany({
          where: { companyId, id: { in: requestIds } },
          select: { id: true, clientId: true },
        })
      : []),
  ]) {
    ownerClient.set(row.id, row.clientId);
    clientIds.add(row.clientId);
  }
  const jobClient = new Map<string, string>();
  if (jobIds.size) {
    for (const job of await tx.job.findMany({
      where: { companyId, id: { in: [...jobIds] } },
      select: { id: true, clientId: true },
    }))
      jobClient.set(job.id, job.clientId);
    const gone = [...jobIds].filter((jobId) => !jobClient.has(jobId));
    if (gone.length)
      for (const log of await tx.auditLog.findMany({
        where: { companyId, action: 'job.deleted', entityId: { in: gone } },
        select: { entityId: true, metadata: true },
      })) {
        const clientId = text(object(log.metadata).clientId);
        if (clientId) jobClient.set(log.entityId, clientId);
      }
    for (const clientId of jobClient.values()) clientIds.add(clientId);
  }
  const names = new Map<string, string>();
  if (clientIds.size) {
    for (const client of await tx.client.findMany({
      where: { companyId, id: { in: [...clientIds] } },
      select: { id: true, name: true },
    }))
      names.set(client.id, client.name);
    const gone = [...clientIds].filter((clientId) => !names.has(clientId));
    if (gone.length)
      for (const log of await tx.auditLog.findMany({
        where: { companyId, action: 'client.deleted', entityId: { in: gone } },
        select: { entityId: true, metadata: true },
      })) {
        const name = text(object(log.metadata).name);
        if (name) names.set(log.entityId, name);
      }
  }
  const rows = entries.map((entry) => {
    const kind = deletionKinds[entry.action],
      meta = object(entry.metadata);
    const jobId = kind.jobId?.(meta);
    const clientId =
      entry.action === 'client.deleted'
        ? entry.entityId
        : (kind.clientId?.(meta) ??
          (jobId ? (jobClient.get(jobId) ?? null) : null) ??
          ownerClient.get(String(meta.entityId)) ??
          null);
    return {
      id: entry.id,
      type: kind.type,
      title: kind.title(meta, company.timeZone),
      client: clientId ? (names.get(clientId) ?? null) : null,
      deletedBy: entry.actor?.name ?? null,
      deletedAt: entry.createdAt.toISOString(),
      deletedOn: localDate(entry.createdAt, company.timeZone),
    };
  });
  return {
    userId: input.userId ?? null,
    timeZone: company.timeZone,
    columns: deleteLogColumns,
    total,
    truncated: total > entries.length,
    rows,
  };
}

export async function deleteLogCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns, ...rest } = parse(deleteLogCsvQuery, query);
  const report = await deleteLogReport(tx, companyId, rest);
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
    'Delete log',
    report.truncated
      ? `Latest ${report.rows.length} of ${report.total}`
      : `${report.total} ${report.total === 1 ? 'deletion' : 'deletions'}`,
    report.timeZone,
  ];
  const lines = [
    title,
    keys.map((key) => known.get(key)!),
    ...report.rows.map((row) => keys.map((key) => (row as unknown as Record<string, string | null>)[key] ?? null)),
  ];
  return '﻿' + lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
