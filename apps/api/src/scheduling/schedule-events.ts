import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { Actor } from '../common/access';
import { effectivePermissions } from '../common/permissions';
import { record } from '../common/prisma';
import { date, pageFields } from '../common/validation';
import { editedVisitTimes, resolveVisitTimes, visitScheduleFields } from './visit-schedule';

type Tx = Prisma.TransactionClient;

/**
 * Items "assigned to your entire team, so everyone can see it on their schedule", such as a team meeting. An event
 * has a name, details and a time or all day, and is greyed out once its time has passed. Creating one needs "Edit
 * their own schedule"; its creator changes or deletes it, as does anyone who edits everyone's schedule; everyone,
 * field users included, sees every event; no repeats.
 */
const title = z.string().trim().min(1, 'Give the event a name').max(200);
const details = z
  .string()
  .max(5000)
  .nullable()
  .transform((value) => value?.trim() || null)
  .optional();
const when = { startAt: visitScheduleFields.startAt, endAt: visitScheduleFields.endAt, date: visitScheduleFields.date };
export const eventInput = z.object({ title, details, ...when }).strict();
export const eventPatch = z.object({ title: title.optional(), details, ...when }).strict();
export const eventListQuery = z
  .object({ from: date, to: date, ...pageFields() })
  .strict()
  .refine((value) => new Date(value.to) > new Date(value.from), 'Invalid date range');
export const eventSelect = {
  id: true,
  title: true,
  details: true,
  startAt: true,
  endAt: true,
  anytime: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ScheduleEventSelect;

const everyonesSchedule = (actor: Pick<Actor, 'role' | 'permissions'>) =>
  actor.role === 'ADMIN' ||
  (actor.role === 'OFFICE' && ['EDIT_ALL', 'DELETE_ALL'].includes(effectivePermissions(actor).schedule));
/** "Edit their own schedule" or more; field users only see events. */
export const mayAddEvents = (actor: Pick<Actor, 'role' | 'permissions'>) =>
  everyonesSchedule(actor) || (actor.role === 'OFFICE' && effectivePermissions(actor).schedule === 'EDIT_OWN');
export const mayChangeEvent = (actor: Pick<Actor, 'id' | 'role' | 'permissions'>, event: { createdById: string }) =>
  everyonesSchedule(actor) || (mayAddEvents(actor) && event.createdById === actor.id);

function span(times: { startAt: Date | null; endAt: Date | null }) {
  if (!times.startAt || !times.endAt) throw new BadRequestException('An event needs a date');
  if (times.endAt <= times.startAt) throw new BadRequestException('The end must be after the start');
  if (times.endAt.getTime() - times.startAt.getTime() > 7 * 86_400_000)
    throw new BadRequestException('An event lasts at most seven days');
  return { startAt: times.startAt, endAt: times.endAt };
}

export async function createEvent(tx: Tx, actor: Actor, input: z.infer<typeof eventInput>, timeZone: string) {
  if (!mayAddEvents(actor)) throw new ForbiddenException('Edit own schedule permission required');
  const times = resolveVisitTimes({ startAt: input.startAt, endAt: input.endAt, date: input.date }, timeZone);
  const event = await tx.scheduleEvent.create({
    data: {
      companyId: actor.companyId,
      title: input.title,
      details: input.details ?? null,
      ...span(times),
      anytime: times.anytime,
      createdById: actor.id,
    },
    select: eventSelect,
  });
  await record(tx, actor, 'schedule_event.created', 'schedule_event', event.id, {
    title: event.title,
    startAt: event.startAt.toISOString(),
    anytime: event.anytime,
  });
  return event;
}

async function load(tx: Tx, actor: Actor, eventId: string) {
  const event = await tx.scheduleEvent.findFirst({
    where: { id: eventId, companyId: actor.companyId },
    select: eventSelect,
  });
  if (!event) throw new NotFoundException('Event not found');
  if (!mayChangeEvent(actor, event))
    throw new ForbiddenException(
      mayAddEvents(actor)
        ? "Only its creator, or someone who edits everyone's schedule, changes an event"
        : 'Edit own schedule permission required',
    );
  return event;
}

export async function updateEvent(
  tx: Tx,
  actor: Actor,
  eventId: string,
  input: z.infer<typeof eventPatch>,
  timeZone: string,
) {
  const event = await load(tx, actor, eventId);
  const times = editedVisitTimes(
    { startAt: event.startAt, endAt: event.endAt, anytime: event.anytime },
    { startAt: input.startAt, endAt: input.endAt, date: input.date },
    timeZone,
  );
  const updated = await tx.scheduleEvent.update({
    where: { id: eventId },
    data: {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.details !== undefined ? { details: input.details } : {}),
      ...span(times),
      anytime: times.anytime,
    },
    select: eventSelect,
  });
  await record(tx, actor, 'schedule_event.updated', 'schedule_event', eventId, { fields: Object.keys(input) });
  return updated;
}

export async function deleteEvent(tx: Tx, actor: Actor, eventId: string) {
  const event = await load(tx, actor, eventId);
  await tx.scheduleEvent.delete({ where: { id: eventId } });
  await record(tx, actor, 'schedule_event.deleted', 'schedule_event', eventId, {
    title: event.title,
    startAt: event.startAt.toISOString(),
  });
  return { id: eventId, deleted: true };
}
