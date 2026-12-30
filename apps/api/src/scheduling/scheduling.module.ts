import { applyToLaterVisits } from './future-visits';
import { ScheduleTasksController } from './schedule-tasks.controller';
import { ScheduleEventsController } from './schedule-events.controller';
import { ScheduleSettingsController } from './schedule-settings';
import { crewAssignmentFilter, crewIdsField, withCrewMembers } from '../teams/crew-assignments';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Response } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { fieldVisit, nameAndAddressVisit, office } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { date, id, pageFields, pageHeaders, pageLimit, parse, patchOf } from '../common/validation';
import { attachNewVisitChecklists, ensureChecklistCompletion } from '../checklists/checklist-hooks';
import { visitCompletedInvoicing } from '../invoicing/invoicing-hooks';
import { nameAndAddressOnly, ownScheduleOnly, RequirePermission, requirePermission } from '../common/permissions';
import { moveVisits, visitMoveInput } from './visit-moves';
import { bulkSchedule, bulkScheduleInput } from './bulk-schedule';
import { newlyAssigned, queueTeamNotice, teamNoticeField } from './team-notice';
import { teamReminderField } from './team-reminder';
import { visitDeletionBlockers, visitDeletionRefusal } from '../work/job-status';
import {
  MAX_VISITS_PER_REQUEST,
  editedVisitTimes,
  resolveVisitTimes,
  sameTimes,
  scheduleSnapshot,
  touchesSchedule,
  visitSchedule,
  visitScheduleFields,
  type VisitTimes,
} from './visit-schedule';
// Timed (start and end), anytime (a local date) or unscheduled (`schedule: "UNSCHEDULED"`) visits.
const visitInput = z
  .object({
    ...visitScheduleFields,
    assignedUserIds: z.array(id).max(100).default([]),
    // Crews chosen in the assignment field add their members.
    crewIds: crewIdsField.optional(),
    // "Email team when assigned".
    notifyTeam: teamNoticeField,
    // Minutes before a timed start, or null for none.
    teamReminderMinutes: teamReminderField,
  })
  .strict();
const visitBatchInput = z.object({ visits: z.array(visitInput).min(1).max(MAX_VISITS_PER_REQUEST) }).strict();
type VisitInput = z.infer<typeof visitInput>;
export const visitInclude = {
  job: {
    select: {
      id: true,
      number: true,
      title: true,
      status: true,
      // The online-booking indicator on schedule cards.
      bookedAt: true,
      client: { select: { id: true, name: true, phone: true } },
      property: true,
    },
  },
  assignments: {
    include: { user: { select: { id: true, name: true, role: true } } },
  },
  // Who completed the visit.
  completedBy: { select: { id: true, name: true } },
};
/** The unscheduled drawer also shows staff each visit's job value (for sorting by value). */
const unscheduledInclude = { ...visitInclude, job: { select: { ...visitInclude.job.select, totalCents: true } } };
export async function validateSchedule(
  tx: Prisma.TransactionClient,
  companyId: string,
  startAt: Date,
  endAt: Date,
  userIds: string[],
  exceptVisitId?: string,
  exceptAssessmentId?: string,
) {
  if (endAt <= startAt || endAt.getTime() - startAt.getTime() > 7 * 86400000)
    throw new BadRequestException('Visit must end after start, within seven days');
  await validateAssignees(tx, companyId, userIds);
  if (userIds.length) {
    // Anytime visits have no time of day, so they neither block nor are blocked by timed appointments.
    const conflict = await tx.visit.findFirst({
      where: {
        companyId,
        id: exceptVisitId ? { not: exceptVisitId } : undefined,
        anytime: false,
        status: { in: ['SCHEDULED', 'IN_PROGRESS'] },
        startAt: { lt: endAt },
        endAt: { gt: startAt },
        assignments: { some: { userId: { in: userIds } } },
      },
    });
    if (conflict)
      throw new ConflictException({
        message: 'An assigned team member is already scheduled at this time',
        conflictingVisitId: conflict.id,
      });
    const assessmentConflict = await tx.requestAssessment.findFirst({
      where: {
        companyId,
        id: exceptAssessmentId ? { not: exceptAssessmentId } : undefined,
        anytime: false,
        status: { in: ['SCHEDULED', 'IN_PROGRESS'] },
        startAt: { lt: endAt },
        endAt: { gt: startAt },
        assignments: { some: { userId: { in: userIds } } },
      },
    });
    if (assessmentConflict)
      throw new ConflictException({
        message: 'An assigned team member has an assessment at this time',
        conflictingAssessmentId: assessmentConflict.id,
      });
  }
}
async function validateAssignees(tx: Prisma.TransactionClient, companyId: string, userIds: string[]) {
  if (new Set(userIds).size !== userIds.length) throw new BadRequestException('Duplicate assignee');
  const count = await tx.user.count({
    where: { id: { in: userIds }, companyId, active: true },
  });
  if (count !== userIds.length) throw new BadRequestException('Invalid assignee');
}
/**
 * Timed visits and assessments get the duration and conflict checks; anytime and unscheduled ones only valid assignees
 *.
 */
export async function validateVisitTimes(
  tx: Prisma.TransactionClient,
  companyId: string,
  times: VisitTimes,
  userIds: string[],
  exceptVisitId?: string,
  exceptAssessmentId?: string,
) {
  if (times.startAt && times.endAt && !times.anytime)
    return validateSchedule(tx, companyId, times.startAt, times.endAt, userIds, exceptVisitId, exceptAssessmentId);
  return validateAssignees(tx, companyId, userIds);
}
type ScheduledJob = Prisma.JobGetPayload<{ include: { lineItems: true } }>;
async function createVisit(
  tx: Prisma.TransactionClient,
  actor: AuthRequest['actor'],
  job: ScheduledJob,
  { crewIds, ...requested }: VisitInput,
  timeZone: string,
) {
  const input = {
    ...requested,
    assignedUserIds: await withCrewMembers(tx, actor.companyId, requested.assignedUserIds, crewIds),
  };
  const times = resolveVisitTimes(input, timeZone);
  await validateVisitTimes(tx, actor.companyId, times, input.assignedUserIds);
  const visit = await insertVisit(tx, actor, job, times, input.assignedUserIds, {
    teamReminderMinutes: requested.teamReminderMinutes,
  });
  if (requested.notifyTeam)
    await queueTeamNotice(tx, actor.companyId, 'VISIT', visit.id, input.assignedUserIds, !!times.startAt);
  return visit;
}
/**
 * A checked visit with the job's priced lines, its team and the job's checklists. The actor may be automatic (a null
 * id) for a visit booked online.
 */
export async function insertVisit(
  tx: Prisma.TransactionClient,
  actor: { id: string | null; companyId: string },
  job: ScheduledJob,
  times: VisitTimes,
  userIds: string[],
  extra: { teamReminderMinutes?: number | null } = {},
) {
  const result = await tx.visit.create({
    data: {
      companyId: actor.companyId,
      teamReminderMinutes: extra.teamReminderMinutes ?? null,
      jobId: job.id,
      taxBps: job.taxBps,
      pricingCapturedAt: new Date(),
      lineItems: {
        create: job.lineItems.map(
          ({ name, quantity, unitPriceCents, unitCostCents, taxable, totalCents, position }) => ({
            name,
            quantity,
            unitPriceCents,
            unitCostCents,
            taxable,
            totalCents,
            position,
          }),
        ),
      },
      ...times,
      assignments: {
        create: userIds.map((userId) => ({ userId })),
      },
    },
    include: visitInclude,
  });
  await record(tx, actor, 'visit.created', 'visit', result.id, { schedule: visitSchedule(result) });
  await attachNewVisitChecklists(tx, actor, job.id, result.id);
  return result;
}
async function schedulableJob(tx: Prisma.TransactionClient, companyId: string, jobId: string) {
  const job = await tx.job.findFirst({
    where: { id: jobId, companyId },
    include: { lineItems: { orderBy: { position: 'asc' } } },
  });
  if (!job) throw new NotFoundException('Job not found');
  if (job.status !== 'ACTIVE') throw new ConflictException('Only active jobs can be scheduled');
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
  return { job, timeZone: company.timeZone };
}
/** What each caller sees of a visit: field users without prices; users limited to name and address see the client name and service address only. */
const shapeVisits = <T extends Parameters<typeof nameAndAddressVisit>[0]>(
  actor: { role: string; permissions?: unknown },
  visits: T[],
) =>
  nameAndAddressOnly(actor)
    ? visits.map(nameAndAddressVisit)
    : actor.role === 'FIELD'
      ? visits.map(fieldVisit)
      : visits;
@ApiTags('Scheduling')
@Controller()
class SchedulingController {
  constructor(private readonly db: PrismaService) {}
  @Get('visits') async list(
    @Req() req: AuthRequest,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(
      z
        .object({
          from: date.optional(),
          to: date.optional(),
          unscheduled: z.enum(['true', 'false']).optional(),
          crewId: id.optional(),
          ...pageFields(),
        })
        .strict(),
      query,
    );
    if (input.from && input.to && new Date(input.to) <= new Date(input.from))
      throw new BadRequestException('Invalid date range');
    // `unscheduled=true` lists the dateless visits for the schedule's unscheduled panel, oldest first.
    const unscheduled = input.unscheduled === 'true';
    if (unscheduled && (input.from || input.to))
      throw new BadRequestException('Unscheduled visits have no dates to filter');
    // A crew shows the work of its current members. The unscheduled drawer filtered by crew
    // also keeps every unassigned visit, so unassigned work is never hidden.
    const crew = await crewAssignmentFilter(this.db, req.actor, input.crewId);
    const where: Prisma.VisitWhereInput = {
      companyId: req.actor.companyId,
      ...(unscheduled && input.crewId ? { OR: [crew, { assignments: { none: {} } }] } : crew),
      // Field users and office users limited to their own schedule see the visits they are assigned to.
      ...(ownScheduleOnly(req.actor) ? { assignments: { some: { userId: req.actor.id } } } : {}),
      ...(unscheduled ? { startAt: null, status: 'SCHEDULED' as const } : {}),
      ...(input.from ? { endAt: { gt: new Date(input.from) } } : {}),
      ...(input.to ? { startAt: { lt: new Date(input.to) } } : {}),
    };
    const [total, visits] = await Promise.all([
      this.db.visit.count({ where }),
      this.db.visit.findMany({
        where,
        // Staff can sort the drawer by the job's value (removed for office users without Show pricing).
        include:
          unscheduled && req.actor.role !== 'FIELD' && !nameAndAddressOnly(req.actor)
            ? unscheduledInclude
            : visitInclude,
        orderBy: [unscheduled ? { createdAt: 'asc' } : { startAt: 'asc' }, { id: 'asc' }],
        skip: input.offset,
        take: input.limit,
      }),
    ]);
    pageHeaders(res, total, input);
    return shapeVisits(req.actor, visits);
  }
  /**
   * The company's order of unscheduled visits, as the drawer shows it to everyone. Listed visits take positions in
   * order; other unscheduled visits leave the order (they follow, oldest first). A visit leaves it when it gets a
   * date (database trigger).
   */
  @RequirePermission({ schedule: 'EDIT_ALL' })
  @Put('visits/unscheduled-order')
  async order(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(
      z
        .object({ visitIds: z.array(id).max(pageLimit) })
        .strict()
        .refine((value) => new Set(value.visitIds).size === value.visitIds.length, 'List each visit once'),
      body,
    );
    return this.db.serial(async (tx) => {
      const visits = await tx.visit.findMany({
        where: { companyId: req.actor.companyId, id: { in: input.visitIds } },
        select: { id: true, startAt: true, status: true },
      });
      if (visits.length !== input.visitIds.length) throw new NotFoundException('Visit not found');
      if (visits.some((visit) => visit.startAt || visit.status !== 'SCHEDULED'))
        throw new ConflictException('Only unscheduled visits can be ordered; refresh the list and try again');
      await tx.visit.updateMany({
        where: { companyId: req.actor.companyId, queuePosition: { not: null }, id: { notIn: input.visitIds } },
        data: { queuePosition: null },
      });
      for (const [position, visitId] of input.visitIds.entries())
        await tx.visit.update({ where: { id: visitId }, data: { queuePosition: position } });
      await record(tx, req.actor, 'visit.unscheduled_reordered', 'company', req.actor.companyId, {
        visitIds: input.visitIds,
      });
      return { visitIds: input.visitIds };
    });
  }
  @RequirePermission({ schedule: 'EDIT_ALL' })
  @Post('jobs/:id/visits')
  create(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(visitInput, body);
    return this.db.serial(async (tx) => {
      const { job, timeZone } = await schedulableJob(tx, req.actor.companyId, jobId);
      return createVisit(tx, req.actor, job, input, timeZone);
    });
  }
  /** Several visits in one step (up to 20), on consecutive or chosen dates; all are created or none. */
  @RequirePermission({ schedule: 'EDIT_ALL' })
  @Post('jobs/:id/visits/batch')
  createMany(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(visitBatchInput, body);
    return this.db.serial(async (tx) => {
      const { job, timeZone } = await schedulableJob(tx, req.actor.companyId, jobId);
      const visits = [];
      for (const [index, visit] of input.visits.entries()) {
        try {
          visits.push(await createVisit(tx, req.actor, job, visit, timeZone));
        } catch (error) {
          if (error instanceof BadRequestException || error instanceof ConflictException) {
            const response = error.getResponse();
            const detail = typeof response === 'object' && response !== null ? response : { message: String(response) };
            const message = (detail as { message?: unknown }).message;
            const payload = {
              ...detail,
              message: `Visit ${index + 1}: ${Array.isArray(message) ? message.join(', ') : String(message)}`,
              visitIndex: index,
            };
            throw error instanceof ConflictException
              ? new ConflictException(payload)
              : new BadRequestException(payload);
          }
          throw error;
        }
      }
      return { visits };
    });
  }
  /** Move selected visits of a one-off job to new dates together; all move or none do. */
  @RequirePermission({ schedule: 'EDIT_ALL' })
  @Post('jobs/:id/visits/move')
  move(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(visitMoveInput, body);
    return this.db.serial(async (tx) => {
      const moved = await moveVisits(tx, req.actor, jobId, input.moves);
      return {
        moved: moved.length,
        visits: await tx.visit.findMany({
          where: { id: { in: input.moves.map((row) => row.visitId) } },
          orderBy: { startAt: 'asc' },
          include: visitInclude,
        }),
      };
    });
  }
  /**
   * A visit with nothing recorded against it is deleted with its team, prices, unanswered
   * forms and open invoicing reminders; otherwise 409 VISIT_HAS_RECORDS names what is recorded and the visit can be
   * cancelled instead. The job and its other visits are unchanged. Audited.
   */
  // Deleting from the schedule needs DELETE_ALL.
  @RequirePermission({ schedule: 'DELETE_ALL' })
  @Delete('visits/:id')
  async remove(@Req() req: AuthRequest, @Param('id') visitId: string) {
    office(req.actor);
    const companyId = req.actor.companyId;
    return this.db.serial(async (tx) => {
      const visit = await tx.visit.findFirst({
        where: { id: visitId, companyId },
        select: {
          id: true,
          jobId: true,
          status: true,
          startAt: true,
          endAt: true,
          anytime: true,
          clientConfirmedAt: true,
          job: { select: { number: true } },
        },
      });
      if (!visit) throw new NotFoundException('Visit not found');
      const forms = { companyId, visitId };
      const [timeEntries, reminders, invoiceVisits, releases, invoicedLines, answeredForms, invoicingHistory] =
        await Promise.all([
          tx.timeEntry.count({ where: { companyId, visitId } }),
          tx.appointmentReminder.count({ where: { companyId, visitId } }),
          tx.invoiceVisit.count({ where: { visitId } }),
          tx.invoiceVisitRelease.count({ where: { companyId, visitId } }),
          tx.invoiceLineItem.count({ where: { sourceVisitId: visitId } }),
          tx.checklistInstance.count({
            where: {
              ...forms,
              OR: [{ submissions: { some: {} } }, { assets: { some: {} } }, { emails: { some: {} } }],
            },
          }),
          tx.invoicingReminder.count({ where: { companyId, visitId, state: { not: 'OPEN' } } }),
        ]);
      const blockers = visitDeletionBlockers({
        started: visit.status === 'IN_PROGRESS' || visit.status === 'COMPLETED' ? 1 : 0,
        timeEntries,
        reminders,
        confirmations: visit.clientConfirmedAt ? 1 : 0,
        invoiced: invoiceVisits + releases + invoicedLines,
        checklists: answeredForms,
        invoicingHistory,
      });
      if (blockers.length)
        throw new ConflictException({ message: visitDeletionRefusal(blockers), code: 'VISIT_HAS_RECORDS', blockers });
      const removedForms = await tx.checklistInstance.deleteMany({ where: forms });
      const openReminders = await tx.invoicingReminder.deleteMany({ where: { companyId, visitId, state: 'OPEN' } });
      await tx.visit.delete({ where: { id: visitId } });
      const { timeZone } = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
      await record(tx, req.actor, 'visit.deleted', 'visit', visitId, {
        jobId: visit.jobId,
        jobNumber: visit.job.number,
        schedule: scheduleSnapshot(visit, timeZone),
        status: visit.status,
        forms: removedForms.count,
        invoicingReminders: openReminders.count,
      });
      return { id: visitId, jobId: visit.jobId, deleted: true };
    });
  }
  /**
   * Several scheduled visits and assessments to a new day or the unscheduled list
   * and/or a new team, all or none. Everyone's schedule; no client notice.
   */
  @Post('schedule/reschedule-reassign') bulk(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    requirePermission(req.actor, { schedule: 'EDIT_ALL' });
    const input = parse(bulkScheduleInput, body);
    return this.db.serial((tx) => bulkSchedule(tx, req.actor, input));
  }
  @Patch('visits/:id') update(@Req() req: AuthRequest, @Param('id') visitId: string, @Body() body: unknown) {
    const input = parse(
      patchOf(visitInput)
        .extend({
          completeAnyway: z.boolean().optional(),
          // Also give the job's later scheduled visits this time of day and team.
          applyToFuture: z.boolean().optional(),
          status: z.enum(['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']).optional(),
        })
        .strict(),
      body,
    );
    if (Object.values(input).every((value) => value === undefined)) throw new BadRequestException('Nothing to change');
    if (input.completeAnyway && input.status !== 'COMPLETED')
      throw new BadRequestException('completeAnyway only applies when completing a visit');
    if (input.applyToFuture && input.status !== undefined)
      throw new BadRequestException('Only a new time of day or team applies to future visits');
    const scheduleEdit = touchesSchedule(input);
    const teamEdit = input.assignedUserIds !== undefined || input.crewIds !== undefined;
    // The team reminder belongs with the team, so it is everyone's schedule.
    const reminderEdit = input.teamReminderMinutes !== undefined;
    // Changing the team, cancelling or carrying a change to later visits is editing everyone's schedule. A new date
    // or time is editing the visit's schedule: everyone's, or a visit the user is
    // assigned to. Starting and completing are not schedule editing.
    const own = ownScheduleOnly(req.actor);
    if (teamEdit || reminderEdit || input.status === 'CANCELLED' || input.applyToFuture)
      requirePermission(req.actor, { schedule: 'EDIT_ALL' });
    // Cancelling a visit takes it off the schedule, so it needs DELETE_ALL.
    if (input.status === 'CANCELLED') requirePermission(req.actor, { schedule: 'DELETE_ALL' });
    if (scheduleEdit) requirePermission(req.actor, { schedule: own ? 'EDIT_OWN' : 'EDIT_ALL' });
    // Office users with everyone's schedule start and complete visits with job editing; those limited to their own schedule
    // start and complete their assigned visits unless they only view it. Field users keep their assigned-visit rule.
    if (input.status === 'IN_PROGRESS' || input.status === 'COMPLETED')
      requirePermission(req.actor, own ? { schedule: 'COMPLETE_OWN' } : { area: 'jobs', level: 'EDIT' });
    return this.db.serial(async (tx) => {
      const visit = await tx.visit.findFirst({
        where: { id: visitId, companyId: req.actor.companyId },
        include: { assignments: true, job: true },
      });
      if (!visit) throw new NotFoundException('Visit not found');
      if (own && !visit.assignments.some((a) => a.userId === req.actor.id))
        throw new NotFoundException('Visit not found');
      if (req.actor.role === 'FIELD') {
        if (!visit.assignments.some((a) => a.userId === req.actor.id)) throw new NotFoundException('Visit not found');
        if (scheduleEdit || teamEdit || reminderEdit || input.status === 'CANCELLED')
          throw new ForbiddenException('Field users can start or complete assigned visits');
      }
      if (['COMPLETED', 'CANCELLED'].includes(visit.status)) {
        if (
          input.status === visit.status &&
          Object.keys(input).every((key) => ['status', 'completeAnyway'].includes(key))
        ) {
          const existing = await tx.visit.findUniqueOrThrow({
            where: { id: visitId },
            include: visitInclude,
          });
          return shapeVisits(req.actor, [existing])[0];
        }
        throw new ConflictException('Completed or cancelled visits are immutable');
      }
      if (input.status === 'SCHEDULED' && visit.status === 'IN_PROGRESS')
        throw new ConflictException('An in-progress visit cannot return to scheduled');
      const company = await tx.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: { timeZone: true },
      });
      const current: VisitTimes = { startAt: visit.startAt, endAt: visit.endAt, anytime: visit.anytime };
      const times = editedVisitTimes(current, input, company.timeZone);
      // An unscheduled visit is scheduled before it is started or completed; a started visit keeps its date.
      if (
        !times.startAt &&
        (visit.status === 'IN_PROGRESS' || input.status === 'IN_PROGRESS' || input.status === 'COMPLETED')
      )
        throw new ConflictException(
          visit.status === 'IN_PROGRESS'
            ? 'A visit in progress cannot be unscheduled'
            : 'Schedule this visit before starting or completing it',
        );
      // Chosen crews add their current members to the people kept or chosen.
      const users = await withCrewMembers(
        tx,
        req.actor.companyId,
        input.assignedUserIds ?? visit.assignments.map((a) => a.userId),
        input.crewIds,
      );
      if (scheduleEdit || teamEdit) await validateVisitTimes(tx, req.actor.companyId, times, users, visitId);
      if (input.status === 'COMPLETED')
        await ensureChecklistCompletion(tx, req.actor, { visitId }, input.completeAnyway ?? false);
      // Reschedules and reassignments keep their before/after values for the activity history. A client
      // confirmation was given for the old time, so a new time clears it.
      const rescheduled = !sameTimes(current, times);
      const confirmationCleared = rescheduled && visit.clientConfirmedAt !== null;
      const result = await tx.visit.update({
        where: { id: visitId },
        data: {
          ...times,
          status: input.status,
          ...(confirmationCleared ? { clientConfirmedAt: null } : {}),
          ...(reminderEdit ? { teamReminderMinutes: input.teamReminderMinutes } : {}),
          // Completion records when and by whom.
          ...(input.status === 'COMPLETED' ? { completedAt: new Date(), completedById: req.actor.id } : {}),
          ...(teamEdit
            ? {
                assignments: {
                  deleteMany: {},
                  create: users.map((userId) => ({ userId })),
                },
              }
            : {}),
        },
        include: visitInclude,
      });
      const before = visit.assignments.map((a) => a.userId).sort(),
        after = [...users].sort();
      const reassigned = teamEdit && before.join() !== after.join();
      // Only the people this edit adds are told.
      if (input.notifyTeam && teamEdit)
        await queueTeamNotice(
          tx,
          req.actor.companyId,
          'VISIT',
          visitId,
          newlyAssigned(before, after),
          !!result.startAt,
        );
      await record(tx, req.actor, 'visit.updated', 'visit', visitId, {
        status: result.status,
        // The change to completed, as the activity feed shows it (the status alone repeats on later edits).
        ...(result.status === 'COMPLETED' && visit.status !== 'COMPLETED' ? { completed: true } : {}),
        ...(rescheduled
          ? { from: scheduleSnapshot(current, company.timeZone), to: scheduleSnapshot(times, company.timeZone) }
          : {}),
        ...(reassigned ? { assignedUserIds: { from: before, to: after } } : {}),
        ...(confirmationCleared ? { clientConfirmationCleared: visit.clientConfirmedAt!.toISOString() } : {}),
        ...(reminderEdit && visit.teamReminderMinutes !== result.teamReminderMinutes
          ? { teamReminderMinutes: { from: visit.teamReminderMinutes, to: result.teamReminderMinutes } }
          : {}),
      });
      if (input.status === 'COMPLETED') await visitCompletedInvoicing(tx, req.actor, visitId, result.completedAt!);
      if (input.applyToFuture) {
        const updatedFuture = await applyToLaterVisits(
          tx,
          req.actor,
          visit,
          { ...(scheduleEdit ? { times } : {}), ...(teamEdit ? { userIds: users } : {}) },
          company.timeZone,
          validateVisitTimes,
        );
        return { ...result, updatedFuture };
      }
      return shapeVisits(req.actor, [result])[0];
    });
  }
}
@Module({
  controllers: [SchedulingController, ScheduleTasksController, ScheduleEventsController, ScheduleSettingsController],
})
export class SchedulingModule {}
