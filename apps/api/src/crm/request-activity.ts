import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { addDays, localMidnight, validLocalDate } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * A request's activity feed shows what changed, who changed it and when, newest first, with team, type and date
 * filters and the previous value beside the updated one. Changes are stored in the audit entry's metadata as
 * `changes: [{field, before, after}]` when they happen.
 */
export type ActivityValue = string | string[] | { anytime: string } | { startAt: string; endAt: string } | null;
export type FieldChange = { field: string; before: ActivityValue; after: ActivityValue };
export const activityTypes = ['created', 'updated', 'deleted'] as const;
export type ActivityType = (typeof activityTypes)[number];

/** The changed fields among `[field, before, after]` triples (compared by value). */
export function fieldChanges(pairs: [string, ActivityValue | undefined, ActivityValue | undefined][]): FieldChange[] {
  return pairs
    .map(([field, before, after]) => ({ field, before: before ?? null, after: after ?? null }))
    .filter((change) => JSON.stringify(change.before) !== JSON.stringify(change.after));
}

/** A property as the feed shows it; a snapshot, so a later rename does not rewrite history. */
export async function propertyLabel(tx: Tx, companyId: string, propertyId: string | null | undefined) {
  if (!propertyId) return null;
  const property = await tx.property.findFirst({
    where: { id: propertyId, companyId },
    select: { name: true, address: true },
  });
  return property ? [property.name, property.address].filter(Boolean).join(' · ') : null;
}

/** Assigned team members' names, sorted, for before/after comparison. */
export async function assigneeNames(tx: Tx, companyId: string, userIds: string[]) {
  if (!userIds.length) return [];
  const users = await tx.user.findMany({ where: { companyId, id: { in: userIds } }, select: { name: true } });
  return users.map((user) => user.name).sort((a, b) => a.localeCompare(b));
}

const actions: Record<string, { type: ActivityType; summary: string }> = {
  'request.created': { type: 'created', summary: 'Created the request' },
  'request.portal_created': { type: 'created', summary: 'Submitted the request in the client portal' },
  'request.submitted_online': { type: 'created', summary: 'Submitted the request online' },
  'request.booked_online': { type: 'created', summary: 'Booked online' },
  'request.updated': { type: 'updated', summary: 'Updated the request' },
  'request.archive': { type: 'updated', summary: 'Archived the request' },
  'request.converted': { type: 'updated', summary: 'Converted the request' },
  'assessment.scheduled': { type: 'created', summary: 'Created the assessment' },
  'assessment.updated': { type: 'updated', summary: 'Updated the assessment' },
  'appointment.reminder_sent': { type: 'updated', summary: 'Sent an assessment reminder' },
  'assessment.portal_confirmed': { type: 'updated', summary: 'Confirmed the assessment in the client portal' },
  'checklist.completion_override': { type: 'updated', summary: 'Completed the assessment without its required forms' },
  // Notes on the request.
  'note.created': { type: 'created', summary: 'Added a note' },
  'note.updated': { type: 'updated', summary: 'Changed a note' },
  'note.deleted': { type: 'deleted', summary: 'Deleted a note' },
  'note.file_removed': { type: 'updated', summary: 'Removed a file from a note' },
  'note.files_exported': { type: 'updated', summary: "Exported a note's files" },
};
/** How an audit action reads in the feed; unknown actions on the request or its assessment read as updates. */
export function describeAction(action: string): { type: ActivityType; summary: string } {
  if (actions[action]) return actions[action];
  const verb = action.split('.').pop() ?? action;
  return {
    type: verb === 'deleted' ? 'deleted' : verb === 'created' ? 'created' : 'updated',
    summary: `${verb.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}`,
  };
}

type Metadata = Record<string, unknown> | null;
/**
 * The changes an entry shows. Older entries carry partial metadata: a rescheduled assessment kept its schedule before
 * and after, and a changed instruction only a flag; those are translated, and a note says what is missing.
 */
export function entryChanges(action: string, metadata: Metadata): { changes: FieldChange[]; notes: string[] } {
  const notes: string[] = [];
  if (Array.isArray(metadata?.changes)) {
    if (action === 'request.archive' && Number(metadata?.cancelledAssessments) > 0)
      notes.push('The open assessment was cancelled.');
    return { changes: metadata!.changes as FieldChange[], notes };
  }
  const changes: FieldChange[] = [];
  if (action.startsWith('note.'))
    return { changes, notes: ["The note's text was not recorded for this earlier entry."] };
  if (action === 'assessment.updated' && metadata) {
    if ('scheduleBefore' in metadata || 'scheduleAfter' in metadata)
      changes.push({
        field: 'schedule',
        before: (metadata.scheduleBefore as ActivityValue) ?? null,
        after: (metadata.scheduleAfter as ActivityValue) ?? null,
      });
    if (metadata.instructionsChanged) notes.push('The instructions changed (earlier entries did not keep the text).');
  }
  if (action === 'request.updated' || (action === 'assessment.updated' && !changes.length && !notes.length))
    notes.push('The changed values were not recorded for this earlier entry.');
  if (action === 'request.converted' && metadata?.target) notes.push(`Converted to a ${String(metadata.target)}.`);
  return { changes, notes };
}

export const activityQuery = z
  .object({
    actorId: z.string().min(1).max(100).optional(),
    type: z.enum(activityTypes).optional(),
    from: z.string().refine(validLocalDate, 'Use YYYY-MM-DD').optional(),
    to: z.string().refine(validLocalDate, 'Use YYYY-MM-DD').optional(),
  })
  .strict();

/** The request's feed: its own entries, its assessment's and its notes', newest first, filtered by team member, type and local dates. */
export async function requestActivity(
  tx: Tx,
  companyId: string,
  requestId: string,
  timeZone: string,
  filters: z.infer<typeof activityQuery>,
) {
  if (filters.from && filters.to && filters.from > filters.to)
    throw new BadRequestException('The start date is after the end date');
  const request = await tx.serviceRequest.findFirst({
    where: { id: requestId, companyId },
    select: { id: true, assessment: { select: { id: true } } },
  });
  if (!request) throw new NotFoundException('Request not found');
  const subjects: Prisma.AuditLogWhereInput[] = [{ entityType: 'request', entityId: requestId }];
  if (request.assessment) subjects.push({ entityType: 'assessment', entityId: request.assessment.id });
  // Deleted notes stay in the database, so their history stays in the feed.
  const notes = await tx.note.findMany({ where: { companyId, requestId }, select: { id: true } });
  if (notes.length) subjects.push({ entityType: 'note', entityId: { in: notes.map((note) => note.id) } });
  const rows = await tx.auditLog.findMany({
    where: {
      companyId,
      OR: subjects,
      ...(filters.from || filters.to
        ? {
            createdAt: {
              ...(filters.from ? { gte: localMidnight(filters.from, timeZone) } : {}),
              ...(filters.to ? { lt: localMidnight(addDays(filters.to, 1), timeZone) } : {}),
            },
          }
        : {}),
    },
    include: { actor: { select: { id: true, name: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 500,
  });
  const entries = rows.map((row) => {
    const described = describeAction(row.action);
    const { changes, notes } = entryChanges(row.action, row.metadata as Metadata);
    const portal = row.action.startsWith('request.portal_') || !!(row.metadata as Metadata)?.portalAccessId;
    return {
      id: row.id,
      at: row.createdAt,
      action: row.action,
      subject: row.entityType as 'request' | 'assessment' | 'note',
      type: described.type,
      summary: described.summary,
      actor: row.actor ? { id: row.actor.id, name: row.actor.name } : null,
      by: row.actor?.name ?? (portal ? 'Client (client portal)' : 'Open Fieldwork'),
      changes,
      notes,
    };
  });
  const actors = [
    ...new Map(entries.filter((entry) => entry.actor).map((entry) => [entry.actor!.id, entry.actor!])).values(),
  ].sort((a, b) => a.name.localeCompare(b.name));
  return {
    actors,
    items: entries.filter(
      (entry) =>
        (!filters.type || entry.type === filters.type) && (!filters.actorId || entry.actor?.id === filters.actorId),
    ),
  };
}
