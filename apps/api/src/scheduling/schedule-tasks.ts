import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../common/access';
import { record } from '../common/prisma';
import { effectivePermissions, nameAndAddressOnly, ownScheduleOnly } from '../common/permissions';
import { date, id, pageFields } from '../common/validation';
import { localDate } from '../time/time-policy';
import { generateOccurrences, type Frequency } from './recurrence';
import { newlyAssigned, queueTeamNotice } from './team-notice';
import { teamReminderField } from './team-reminder';
import { editedVisitTimes, resolveVisitTimes, visitScheduleFields } from './visit-schedule';

type Tx = Prisma.TransactionClient;

/**
 * Time on the schedule for work that is not invoiced. A task has a title, optional instructions and client, a date
 * and time or all day, assigned team members, an optional "email team about assignment" and team reminder, and can
 * repeat. Assigned users mark it complete. Who may do what follows the schedule levels: everyone's schedule (edit;
 * delete) works with any task; "their own schedule" users add and change tasks assigned only to themselves; field
 * users see and complete their own tasks.
 */
const title = z.string().trim().min(1, 'Give the task a title').max(200);
const instructions = z
  .string()
  .max(5000)
  .nullable()
  .transform((value) => value?.trim() || null)
  .optional();
const assignees = z
  .array(id)
  .max(50)
  .refine((value) => new Set(value).size === value.length, 'Assign each person once');
const repeat = z
  .object({ frequency: z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY']), occurrences: z.number().int().min(2).max(52) })
  .strict();
// The schedule fields of a visit, without "unscheduled": a task always has a date.
const when = { startAt: visitScheduleFields.startAt, endAt: visitScheduleFields.endAt, date: visitScheduleFields.date };

export const taskInput = z
  .object({
    title,
    instructions,
    clientId: id.nullable().optional(),
    ...when,
    assignedUserIds: assignees.default([]),
    repeat: repeat.optional(),
    emailTeam: z.boolean().optional(),
    teamReminderMinutes: teamReminderField,
  })
  .strict();
export const taskPatch = z
  .object({
    title: title.optional(),
    instructions,
    clientId: id.nullable().optional(),
    ...when,
    assignedUserIds: assignees.optional(),
    emailTeam: z.boolean().optional(),
    teamReminderMinutes: teamReminderField,
  })
  .strict();
export const taskListQuery = z
  .object({ from: date, to: date, crewId: id.optional(), ...pageFields(1000) })
  .strict()
  .refine((value) => new Date(value.to) > new Date(value.from), 'Invalid date range');
export const clientTaskQuery = z
  .object({ status: z.enum(['open', 'all']).default('open'), ...pageFields(200) })
  .strict();
export const deleteTaskInput = z.object({ scope: z.enum(['ONE', 'LATER']).default('ONE') }).strict();

export const taskSelect = {
  id: true,
  title: true,
  instructions: true,
  startAt: true,
  endAt: true,
  anytime: true,
  seriesId: true,
  teamReminderMinutes: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
  client: { select: { id: true, name: true } },
  assignments: { select: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.ScheduleTaskSelect;
type TaskRow = Prisma.ScheduleTaskGetPayload<{ select: typeof taskSelect }> & { createdById?: string };
export const taskView = (task: TaskRow) => ({
  ...task,
  assignees: task.assignments.map((row) => row.user),
  assignments: undefined,
});

const everyonesSchedule = (actor: Actor) =>
  actor.role === 'ADMIN' ||
  (actor.role === 'OFFICE' && ['EDIT_ALL', 'DELETE_ALL'].includes(effectivePermissions(actor).schedule));
const ownSchedule = (actor: Actor) => actor.role === 'OFFICE' && effectivePermissions(actor).schedule === 'EDIT_OWN';
const onlyMine = (actor: Actor, userIds: string[]) => userIds.length === 1 && userIds[0] === actor.id;

/** Who may add or change a task assigned to these people. */
export function mayEditTask(actor: Actor, userIds: string[]) {
  return everyonesSchedule(actor) || (ownSchedule(actor) && onlyMine(actor, userIds));
}
/** Deleting: everyone's schedule with delete, or one's own tasks. */
export function mayDeleteTask(actor: Actor, userIds: string[]) {
  return (
    actor.role === 'ADMIN' ||
    (actor.role === 'OFFICE' && effectivePermissions(actor).schedule === 'DELETE_ALL') ||
    (ownSchedule(actor) && onlyMine(actor, userIds))
  );
}
/** Completing: the people assigned (any role), or anyone who edits everyone's schedule. */
export const mayCompleteTask = (actor: Actor, userIds: string[]) =>
  userIds.includes(actor.id) || everyonesSchedule(actor);

function refuse(message: string): never {
  throw new ForbiddenException(message);
}
/** A task ends after it starts and lasts at most seven days (the database checks the same). */
function checkSpan(startAt: Date, endAt: Date) {
  if (endAt <= startAt) throw new BadRequestException('The end must be after the start');
  if (endAt.getTime() - startAt.getTime() > 7 * 86_400_000)
    throw new BadRequestException('A task lasts at most seven days');
}

/** With client access at NAME_ADDRESS a task names no client (they have no client list to choose from). */
function checkClientAccess(actor: Actor, clientId: string | null | undefined) {
  if (clientId && nameAndAddressOnly(actor))
    throw new ForbiddenException('View full client and property info permission required');
}
async function checkPeople(tx: Tx, companyId: string, clientId: string | null | undefined, userIds: string[]) {
  if (clientId && !(await tx.client.count({ where: { id: clientId, companyId } })))
    throw new NotFoundException('Client not found');
  if (
    userIds.length &&
    (await tx.user.count({ where: { companyId, active: true, id: { in: userIds } } })) !== userIds.length
  )
    throw new BadRequestException('Assign active members of your team');
}

async function load(tx: Tx, actor: Actor, taskId: string) {
  const task = await tx.scheduleTask.findFirst({
    where: { id: taskId, companyId: actor.companyId },
    select: { ...taskSelect, createdById: true, seriesId: true },
  });
  if (!task) throw new NotFoundException('Task not found');
  const userIds = task.assignments.map((row) => row.user.id);
  if (ownScheduleOnly(actor) && !userIds.includes(actor.id)) throw new NotFoundException('Task not found');
  return { task, userIds };
}

/** Tasks starting in a range (the schedule), each person's own for own-schedule and field users. */
export async function listTasks(
  tx: Tx,
  actor: Actor,
  input: z.infer<typeof taskListQuery>,
  crew: Prisma.ScheduleTaskWhereInput = {},
) {
  const where: Prisma.ScheduleTaskWhereInput = {
    companyId: actor.companyId,
    startAt: { lt: new Date(input.to) },
    endAt: { gt: new Date(input.from) },
    ...(ownScheduleOnly(actor) ? { assignments: { some: { userId: actor.id } } } : crew),
  };
  const rows = await tx.scheduleTask.findMany({
    where,
    select: taskSelect,
    orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    skip: input.offset,
    take: input.limit,
  });
  return { total: await tx.scheduleTask.count({ where }), tasks: rows.map(taskView) };
}

export async function clientTasks(tx: Tx, actor: Actor, clientId: string, input: z.infer<typeof clientTaskQuery>) {
  if (!(await tx.client.count({ where: { id: clientId, companyId: actor.companyId } })))
    throw new NotFoundException('Client not found');
  const where: Prisma.ScheduleTaskWhereInput = {
    companyId: actor.companyId,
    clientId,
    ...(input.status === 'open' ? { completedAt: null } : {}),
    ...(ownScheduleOnly(actor) ? { assignments: { some: { userId: actor.id } } } : {}),
  };
  const rows = await tx.scheduleTask.findMany({
    where,
    select: taskSelect,
    orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    skip: input.offset,
    take: input.limit,
  });
  return { total: await tx.scheduleTask.count({ where }), tasks: rows.map(taskView) };
}

export async function createTasks(tx: Tx, actor: Actor, input: z.infer<typeof taskInput>, timeZone: string) {
  if (!mayEditTask(actor, input.assignedUserIds))
    refuse(
      ownSchedule(actor)
        ? 'Assign the task to yourself: you edit only your own schedule'
        : 'Edit schedule permission required',
    );
  checkClientAccess(actor, input.clientId);
  await checkPeople(tx, actor.companyId, input.clientId, input.assignedUserIds);
  const first = resolveVisitTimes({ startAt: input.startAt, endAt: input.endAt, date: input.date }, timeZone);
  if (!first.startAt || !first.endAt) throw new BadRequestException('A task needs a date');
  checkSpan(first.startAt, first.endAt);
  if (first.anytime && input.teamReminderMinutes != null)
    throw new BadRequestException('An all-day task has no start to remind before');
  let times: { startAt: Date; endAt: Date }[] = [{ startAt: first.startAt, endAt: first.endAt }];
  if (input.repeat) {
    try {
      times = generateOccurrences(
        first.startAt,
        first.endAt,
        input.repeat.frequency as Frequency,
        input.repeat.occurrences,
        timeZone,
      );
    } catch (error) {
      throw new BadRequestException((error as Error).message.replace('Visit duration', 'A task'));
    }
    // An all-day task keeps whole local days, whatever the clock changes in between.
    if (first.anytime)
      times = times.map(
        (row) =>
          resolveVisitTimes({ date: localDate(row.startAt, timeZone) }, timeZone) as { startAt: Date; endAt: Date },
      );
  }
  const seriesId = input.repeat ? randomUUID() : null;
  const created = [];
  for (const time of times) {
    const task = await tx.scheduleTask.create({
      data: {
        companyId: actor.companyId,
        clientId: input.clientId ?? null,
        title: input.title,
        instructions: input.instructions ?? null,
        startAt: time.startAt,
        endAt: time.endAt,
        anytime: first.anytime,
        seriesId,
        teamReminderMinutes: input.teamReminderMinutes ?? null,
        createdById: actor.id,
        assignments: { create: input.assignedUserIds.map((userId) => ({ companyId: actor.companyId, userId })) },
      },
      select: taskSelect,
    });
    created.push(task);
  }
  // "Email team about assignment": one email per person for the first task (a series is announced once).
  if (input.emailTeam) await queueTeamNotice(tx, actor.companyId, 'TASK', created[0].id, input.assignedUserIds, true);
  await record(tx, actor, 'schedule_task.created', 'schedule_task', created[0].id, {
    title: input.title,
    tasks: created.length,
    seriesId,
    clientId: input.clientId ?? null,
    assignedUserIds: input.assignedUserIds,
  });
  return created.map(taskView);
}

export async function updateTask(
  tx: Tx,
  actor: Actor,
  taskId: string,
  input: z.infer<typeof taskPatch>,
  timeZone: string,
) {
  const { task, userIds } = await load(tx, actor, taskId);
  const nextUsers = input.assignedUserIds ?? userIds;
  if (!mayEditTask(actor, userIds) || !mayEditTask(actor, nextUsers))
    refuse(ownSchedule(actor) ? 'You edit only tasks assigned to just yourself' : 'Edit schedule permission required');
  checkClientAccess(actor, input.clientId);
  await checkPeople(tx, actor.companyId, input.clientId, input.assignedUserIds ?? []);
  const times = editedVisitTimes(
    { startAt: task.startAt, endAt: task.endAt, anytime: task.anytime },
    { startAt: input.startAt, endAt: input.endAt, date: input.date },
    timeZone,
  );
  if (!times.startAt || !times.endAt) throw new BadRequestException('A task needs a date');
  checkSpan(times.startAt, times.endAt);
  const reminder = input.teamReminderMinutes !== undefined ? input.teamReminderMinutes : task.teamReminderMinutes;
  if (times.anytime && reminder != null) throw new BadRequestException('An all-day task has no start to remind before');
  const updated = await tx.scheduleTask.update({
    where: { id: taskId },
    data: {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
      ...(input.clientId !== undefined ? { clientId: input.clientId } : {}),
      startAt: times.startAt,
      endAt: times.endAt,
      anytime: times.anytime,
      teamReminderMinutes: reminder,
      ...(input.assignedUserIds
        ? {
            assignments: {
              deleteMany: { userId: { notIn: input.assignedUserIds } },
              create: newlyAssigned(userIds, input.assignedUserIds).map((userId) => ({
                companyId: actor.companyId,
                userId,
              })),
            },
          }
        : {}),
    },
    select: taskSelect,
  });
  if (input.emailTeam && input.assignedUserIds)
    await queueTeamNotice(tx, actor.companyId, 'TASK', taskId, newlyAssigned(userIds, input.assignedUserIds), true);
  await record(tx, actor, 'schedule_task.updated', 'schedule_task', taskId, {
    fields: Object.keys(input).filter((key) => key !== 'emailTeam'),
    assignedUserIds: nextUsers,
  });
  return taskView(updated);
}

export async function setTaskDone(tx: Tx, actor: Actor, taskId: string, done: boolean) {
  const { task, userIds } = await load(tx, actor, taskId);
  if (!mayCompleteTask(actor, userIds))
    refuse("Only the people assigned, or anyone who edits everyone's schedule, complete a task");
  if (!!task.completedAt === done) return taskView(task);
  const updated = await tx.scheduleTask.update({
    where: { id: taskId },
    data: done ? { completedAt: new Date(), completedById: actor.id } : { completedAt: null, completedById: null },
    select: taskSelect,
  });
  await record(tx, actor, done ? 'schedule_task.completed' : 'schedule_task.reopened', 'schedule_task', taskId, {
    title: task.title,
  });
  return taskView(updated);
}

/** Deletes the task, or (scope LATER) it and the later tasks of its series. */
export async function deleteTask(tx: Tx, actor: Actor, taskId: string, scope: 'ONE' | 'LATER') {
  const { task, userIds } = await load(tx, actor, taskId);
  if (!mayDeleteTask(actor, userIds))
    refuse(
      ownSchedule(actor)
        ? 'You delete only tasks assigned to just yourself'
        : "Edit and delete everyone's schedule permission required",
    );
  if (scope === 'LATER' && !task.seriesId) throw new BadRequestException('This task does not repeat');
  const targets =
    scope === 'LATER'
      ? await tx.scheduleTask.findMany({
          where: { companyId: actor.companyId, seriesId: task.seriesId, startAt: { gte: task.startAt } },
          select: { id: true, assignments: { select: { userId: true } } },
        })
      : [{ id: task.id, assignments: userIds.map((userId) => ({ userId })) }];
  // Own-schedule users never delete someone else's task from a series.
  if (
    targets.some(
      (row) =>
        !mayDeleteTask(
          actor,
          row.assignments.map((item) => item.userId),
        ),
    )
  )
    refuse('Some later tasks are assigned to other people');
  await tx.scheduleTask.deleteMany({ where: { companyId: actor.companyId, id: { in: targets.map((row) => row.id) } } });
  await record(tx, actor, 'schedule_task.deleted', 'schedule_task', taskId, {
    title: task.title,
    scope,
    deleted: targets.length,
    seriesId: task.seriesId,
  });
  return { id: taskId, deleted: targets.length };
}
