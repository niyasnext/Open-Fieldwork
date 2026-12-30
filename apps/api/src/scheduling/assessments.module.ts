import { crewAssignmentFilter } from '../teams/crew-assignments';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Response } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { date, id, pageFields, pageHeaders, parse, patchOf } from '../common/validation';
import { validateVisitTimes } from './scheduling.module';
import {
  dated,
  editedVisitTimes,
  resolveVisitTimes,
  sameTimes,
  scheduleSnapshot,
  touchesSchedule,
  visitScheduleFields,
  type VisitTimes,
} from './visit-schedule';
import { attachNewAssessmentChecklists, ensureChecklistCompletion } from '../checklists/checklist-hooks';
import { ownScheduleOnly, RequirePermission, requirePermission } from '../common/permissions';
import { assigneeNames, fieldChanges } from '../crm/request-activity';
import { newlyAssigned, queueTeamNotice, teamNoticeField } from './team-notice';
import { teamReminderField, teamReminderLabel } from './team-reminder';

// An assessment is timed (start and end), anytime (a local date) or unscheduled ("Schedule later",
// `schedule: "UNSCHEDULED"`), with optional instructions for the team.
const instructions = z
  .string()
  .trim()
  .max(5000)
  .nullable()
  .optional()
  .transform((value) => (value ? value : value === undefined ? undefined : null));
const inputSchema = z
  .object({
    ...visitScheduleFields,
    assignedUserIds: z.array(id).max(100).default([]),
    instructions,
    // "Email team when assigned".
    notifyTeam: teamNoticeField,
    // Minutes before a timed start, or null for none.
    teamReminderMinutes: teamReminderField,
  })
  .strict();
const companyTimeZone = async (tx: Prisma.TransactionClient, companyId: string) =>
  (await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } })).timeZone;
const timesOf = (assessment: { startAt: Date | null; endAt: Date | null; anytime: boolean }): VisitTimes => ({
  startAt: assessment.startAt,
  endAt: assessment.endAt,
  anytime: assessment.anytime,
});
const include = {
  request: {
    select: {
      id: true,
      title: true,
      description: true,
      status: true,
      bookedAt: true,
      approvalPending: true,
      client: { select: { id: true, name: true, phone: true } },
      property: true,
    },
  },
  assignments: {
    include: { user: { select: { id: true, name: true, role: true } } },
  },
};
const scheduleBody = {
  type: 'object' as const,
  additionalProperties: false,
  properties: {
    schedule: { type: 'string', enum: ['TIMED', 'ANYTIME', 'UNSCHEDULED'] },
    startAt: { type: 'string', format: 'date-time' },
    endAt: { type: 'string', format: 'date-time' },
    date: { type: 'string', format: 'date' },
    instructions: { type: 'string', maxLength: 5000, nullable: true },
    notifyTeam: { type: 'boolean' },
    teamReminderMinutes: { type: 'integer', enum: [0, 30, 60, 120, 300, 1440], nullable: true },
    assignedUserIds: {
      type: 'array',
      maxItems: 100,
      items: { type: 'string' },
    },
  },
};
@ApiTags('Request assessments')
@Controller()
class AssessmentsController {
  constructor(private readonly db: PrismaService) {}
  @Get('assessments') async list(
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
    // `unscheduled=true` lists open dateless assessments of open requests for the schedule's unscheduled panel.
    const unscheduled = input.unscheduled === 'true';
    if (unscheduled && (input.from || input.to))
      throw new BadRequestException('Unscheduled assessments have no dates to filter');
    // A crew shows the work of its current members. The unscheduled drawer filtered by crew
    // also keeps every unassigned assessment.
    const crew = await crewAssignmentFilter(this.db, req.actor, input.crewId);
    const where: Prisma.RequestAssessmentWhereInput = {
      companyId: req.actor.companyId,
      ...(unscheduled && input.crewId ? { OR: [crew, { assignments: { none: {} } }] } : crew),
      // Field users and office users limited to their own schedule see the assessments they are assigned to.
      ...(ownScheduleOnly(req.actor) ? { assignments: { some: { userId: req.actor.id } } } : {}),
      ...(unscheduled
        ? {
            startAt: null,
            status: 'SCHEDULED' as const,
            request: { status: { notIn: ['ARCHIVED', 'CONVERTED'] as ('ARCHIVED' | 'CONVERTED')[] } },
          }
        : {}),
      ...(input.from ? { endAt: { gt: new Date(input.from) } } : {}),
      ...(input.to ? { startAt: { lt: new Date(input.to) } } : {}),
    };
    const [total, assessments] = await Promise.all([
      this.db.requestAssessment.count({ where }),
      this.db.requestAssessment.findMany({
        where,
        include,
        orderBy: [unscheduled ? { createdAt: 'asc' } : { startAt: 'asc' }, { id: 'asc' }],
        skip: input.offset,
        take: input.limit,
      }),
    ]);
    pageHeaders(res, total, input);
    return assessments;
  }
  @RequirePermission({ schedule: 'EDIT_ALL' })
  @Post('requests/:id/assessment')
  @ApiOperation({
    summary: 'Schedule one assessment for a request with checked team availability',
  })
  @ApiBody({ schema: scheduleBody })
  create(@Req() req: AuthRequest, @Param('id') requestId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(inputSchema, body);
    return this.db.serial(async (tx) => {
      const request = await tx.serviceRequest.findFirst({
        where: { id: requestId, companyId: req.actor.companyId },
        include: { assessment: { include: { assignments: true } } },
      });
      if (!request) throw new NotFoundException('Request not found');
      if (['CONVERTED', 'ARCHIVED'].includes(request.status))
        throw new ConflictException('Only open requests can receive assessments');
      const times = resolveVisitTimes(input, await companyTimeZone(tx, req.actor.companyId));
      if (request.assessment) {
        const existing = request.assessment;
        if (
          sameTimes(timesOf(existing), times) &&
          (existing.instructions ?? null) === (input.instructions ?? null) &&
          JSON.stringify(existing.assignments.map((a) => a.userId).sort()) ===
            JSON.stringify([...input.assignedUserIds].sort())
        )
          return tx.requestAssessment.findUnique({
            where: { id: existing.id },
            include,
          });
        throw new ConflictException('This request already has an assessment; update it instead');
      }
      await validateVisitTimes(tx, req.actor.companyId, times, input.assignedUserIds);
      await tx.serviceRequest.update({
        where: { id: requestId },
        data: { status: 'ASSESSMENT' },
      });
      const assessment = await tx.requestAssessment.create({
        data: {
          companyId: req.actor.companyId,
          requestId,
          ...times,
          instructions: input.instructions ?? null,
          teamReminderMinutes: input.teamReminderMinutes ?? null,
          assignments: {
            create: input.assignedUserIds.map((userId) => ({ userId })),
          },
        },
        include,
      });
      await attachNewAssessmentChecklists(tx, req.actor, assessment.id);
      if (input.notifyTeam)
        await queueTeamNotice(
          tx,
          req.actor.companyId,
          'ASSESSMENT',
          assessment.id,
          input.assignedUserIds,
          !!times.startAt,
        );
      await record(tx, req.actor, 'assessment.scheduled', 'assessment', assessment.id, {
        requestId,
        schedule: scheduleSnapshot(times, await companyTimeZone(tx, req.actor.companyId)),
        // The feed shows the new assessment's schedule, team and instructions.
        changes: fieldChanges([
          ['schedule', null, scheduleSnapshot(times, await companyTimeZone(tx, req.actor.companyId))],
          ['assignees', [], await assigneeNames(tx, req.actor.companyId, input.assignedUserIds)],
          ['instructions', null, input.instructions ?? null],
          ['requestStatus', request.status, 'ASSESSMENT'],
        ]),
      });
      return assessment;
    });
  }
  @Patch('assessments/:id')
  @ApiBody({
    schema: {
      ...scheduleBody,
      properties: {
        ...scheduleBody.properties,
        status: {
          type: 'string',
          enum: ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
        },
      },
    },
  })
  update(@Req() req: AuthRequest, @Param('id') assessmentId: string, @Body() body: unknown) {
    const input = parse(
      patchOf(inputSchema)
        .extend({
          completeAnyway: z.boolean().optional(),
          status: z.enum(['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']).optional(),
        })
        .strict(),
      body,
    );
    if (Object.values(input).every((value) => value === undefined)) throw new BadRequestException('Nothing to change');
    // Rescheduling, reassigning, cancelling, restoring or changing instructions is schedule editing; starting and
    // completing are not.
    // A new date or time on an assessment the user is assigned to is editing their own
    // schedule; the team, instructions, cancelling and restoring stay with everyone's schedule.
    const own = ownScheduleOnly(req.actor);
    if (
      input.assignedUserIds !== undefined ||
      input.instructions !== undefined ||
      input.teamReminderMinutes !== undefined ||
      input.status === 'CANCELLED' ||
      input.status === 'SCHEDULED'
    )
      requirePermission(req.actor, { schedule: 'EDIT_ALL' });
    // Cancelling an assessment takes it off the schedule, so it needs DELETE_ALL.
    if (input.status === 'CANCELLED') requirePermission(req.actor, { schedule: 'DELETE_ALL' });
    if (touchesSchedule(input)) requirePermission(req.actor, { schedule: own ? 'EDIT_OWN' : 'EDIT_ALL' });
    // Starting and completing: request editing with everyone's schedule, or (own schedule) anything but view-only.
    if (input.status === 'IN_PROGRESS' || input.status === 'COMPLETED')
      requirePermission(req.actor, own ? { schedule: 'COMPLETE_OWN' } : { area: 'requests', level: 'EDIT' });
    return this.db.serial(async (tx) => {
      const assessment = await tx.requestAssessment.findFirst({
        where: { id: assessmentId, companyId: req.actor.companyId },
        include: { assignments: true, request: true },
      });
      if (!assessment) throw new NotFoundException('Assessment not found');
      if (own && !assessment.assignments.some((a) => a.userId === req.actor.id))
        throw new NotFoundException('Assessment not found');
      if (req.actor.role === 'FIELD') {
        if (!assessment.assignments.some((a) => a.userId === req.actor.id))
          throw new NotFoundException('Assessment not found');
        if (
          touchesSchedule(input) ||
          input.assignedUserIds !== undefined ||
          input.instructions !== undefined ||
          input.teamReminderMinutes !== undefined ||
          !['IN_PROGRESS', 'COMPLETED'].includes(input.status ?? '')
        )
          throw new ForbiddenException('Field users can start or complete assigned assessments');
      }
      if (assessment.request.status === 'ARCHIVED')
        throw new ConflictException('Archived request assessments cannot be updated');
      // A booking awaiting approval keeps its held time until it is accepted or declined.
      if (assessment.request.approvalPending)
        throw new ConflictException({
          code: 'BOOKING_PENDING',
          message: 'Accept or decline this booking on the request first',
        });
      if (input.completeAnyway && input.status !== 'COMPLETED')
        throw new BadRequestException('completeAnyway only applies when completing an assessment');
      if (assessment.status === 'COMPLETED') {
        if (
          input.status === 'COMPLETED' &&
          Object.keys(input).every((key) => ['status', 'completeAnyway'].includes(key))
        )
          return tx.requestAssessment.findUnique({
            where: { id: assessmentId },
            include,
          });
        throw new ConflictException('Completed assessments are immutable');
      }
      if (assessment.status === 'CANCELLED' && input.status !== 'SCHEDULED')
        throw new ConflictException('A cancelled assessment must be explicitly rescheduled');
      if (assessment.status === 'IN_PROGRESS' && input.status === 'SCHEDULED')
        throw new ConflictException('An in-progress assessment cannot return to scheduled');
      const timeZone = await companyTimeZone(tx, req.actor.companyId);
      const before = timesOf(assessment);
      const times = editedVisitTimes(before, input, timeZone);
      // An unscheduled assessment is given a date before it is started or completed; a started one keeps its date.
      if (
        !dated(times) &&
        (assessment.status === 'IN_PROGRESS' || ['IN_PROGRESS', 'COMPLETED'].includes(input.status ?? ''))
      )
        throw new ConflictException(
          assessment.status === 'IN_PROGRESS'
            ? 'An assessment in progress cannot be unscheduled'
            : 'Schedule this assessment before starting or completing it',
        );
      const assignees = input.assignedUserIds ?? assessment.assignments.map((a) => a.userId);
      if (touchesSchedule(input) || input.assignedUserIds || input.status === 'SCHEDULED')
        await validateVisitTimes(tx, req.actor.companyId, times, assignees, undefined, assessmentId);
      if (input.status === 'COMPLETED')
        await ensureChecklistCompletion(tx, req.actor, { assessmentId }, input.completeAnyway ?? false);
      if (assessment.request.status !== 'CONVERTED')
        await tx.serviceRequest.update({
          where: { id: assessment.requestId },
          data: {
            status:
              input.status === 'CANCELLED'
                ? 'NEW'
                : input.status === 'COMPLETED'
                  ? 'ASSESSMENT_COMPLETED'
                  : 'ASSESSMENT',
          },
        });
      // A client confirmation was given for the old time (as for visits).
      const confirmationCleared = !sameTimes(before, times) && assessment.clientConfirmedAt !== null;
      const result = await tx.requestAssessment.update({
        where: { id: assessmentId },
        data: {
          ...times,
          ...(confirmationCleared ? { clientConfirmedAt: null } : {}),
          ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
          ...(input.teamReminderMinutes !== undefined ? { teamReminderMinutes: input.teamReminderMinutes } : {}),
          status: input.status,
          ...(input.status === 'COMPLETED' ? { completedAt: new Date() } : {}),
          ...(input.assignedUserIds
            ? {
                assignments: {
                  deleteMany: {},
                  create: assignees.map((userId) => ({ userId })),
                },
              }
            : {}),
        },
        include,
      });
      await record(tx, req.actor, 'assessment.updated', 'assessment', assessmentId, {
        status: result.status,
        ...(!sameTimes(before, times)
          ? { scheduleBefore: scheduleSnapshot(before, timeZone), scheduleAfter: scheduleSnapshot(times, timeZone) }
          : {}),
        ...(confirmationCleared ? { clientConfirmationCleared: assessment.clientConfirmedAt!.toISOString() } : {}),
        ...(input.instructions !== undefined && input.instructions !== assessment.instructions
          ? { instructionsChanged: true }
          : {}),
        // Previous and updated values of everything this edit changed.
        changes: fieldChanges([
          ['schedule', scheduleSnapshot(before, timeZone), scheduleSnapshot(times, timeZone)],
          [
            'assignees',
            await assigneeNames(
              tx,
              req.actor.companyId,
              assessment.assignments.map((a) => a.userId),
            ),
            await assigneeNames(tx, req.actor.companyId, assignees),
          ],
          ['instructions', assessment.instructions, result.instructions],
          // "1 hour before", or None.
          [
            'teamReminder',
            assessment.teamReminderMinutes === null ? null : teamReminderLabel(assessment.teamReminderMinutes),
            result.teamReminderMinutes === null ? null : teamReminderLabel(result.teamReminderMinutes),
          ],
          ['status', assessment.status, result.status],
          [
            'requestStatus',
            assessment.request.status,
            assessment.request.status === 'CONVERTED'
              ? 'CONVERTED'
              : input.status === 'CANCELLED'
                ? 'NEW'
                : input.status === 'COMPLETED'
                  ? 'ASSESSMENT_COMPLETED'
                  : 'ASSESSMENT',
          ],
        ]),
      });
      // Only the people this edit adds are told.
      if (input.notifyTeam && input.assignedUserIds)
        await queueTeamNotice(
          tx,
          req.actor.companyId,
          'ASSESSMENT',
          assessmentId,
          newlyAssigned(
            assessment.assignments.map((a) => a.userId),
            assignees,
          ),
          !!result.startAt,
        );
      return result;
    });
  }
}
@Module({ controllers: [AssessmentsController] })
export class AssessmentsModule {}
