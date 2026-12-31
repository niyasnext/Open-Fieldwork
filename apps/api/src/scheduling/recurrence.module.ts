import { crewIdsField, withCrewMembers } from '../teams/crew-assignments';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Module,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { accessibleJob, fieldVisit, office } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { date, id, parse } from '../common/validation';
import { generateOccurrences } from './recurrence';
import { validateSchedule, visitInclude } from './scheduling.module';
import { attachNewVisitChecklists } from '../checklists/checklist-hooks';
import { defaultRecurringInvoicing, followSeriesInvoicing } from '../invoicing/invoicing-hooks';
import { jobInvoiceWhere } from '../finance/billing-ledger';
import { RequirePermission } from '../common/permissions';
import { localDate } from '../time/time-policy';
import { describeRepeat, MAX_SERIES_VISITS } from './repeat-rule';
import {
  changeInput,
  changePlan,
  checkPattern,
  createSeriesVisits,
  currentSeries,
  seriesForField,
  describeStored,
  occurrenceTimes,
  removeReplacedVisits,
  seriesInput,
  tooMany,
  type SeriesInput,
  type StoredSeries,
} from './series';

type Tx = Prisma.TransactionClient;
const recurrenceInput = z
  .object({
    startAt: date,
    endAt: date,
    frequency: z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY']),
    occurrences: z.number().int().min(2).max(52),
    assignedUserIds: z.array(id).max(100).default([]),
    // Crews add their members to every visit of the series.
    crewIds: crewIdsField.optional(),
  })
  .strict();
/** A body with `repeat` is a series in today's terms; one with `frequency` keeps the original weekly, two-weekly or monthly count. */
const isSeriesBody = (body: unknown) => !!body && typeof body === 'object' && 'repeat' in body;
const previewInput = changeInput.omit({ confirmReplace: true });
@ApiTags('Recurring scheduling')
@Controller('jobs')
class RecurrenceController {
  constructor(private readonly db: PrismaService) {}
  @Get(':id/recurrence') async get(@Req() req: AuthRequest, @Param('id') jobId: string) {
    const job = await accessibleJob(this.db, req.actor, jobId);
    const visits = await this.db.visit.findMany({
      where: {
        jobId,
        companyId: req.actor.companyId,
        ...(req.actor.role === 'FIELD' ? { assignments: { some: { userId: req.actor.id } } } : {}),
      },
      include: visitInclude,
      orderBy: { startAt: 'asc' },
    });
    const { timeZone } = await this.db.company.findUniqueOrThrow({
      where: { id: req.actor.companyId },
      select: { timeZone: true },
    });
    const series = currentSeries(job.recurringRule, timeZone),
      field = req.actor.role === 'FIELD';
    return {
      rule: field
        ? seriesForField(job.recurringRule)
        : job.recurringRule
          ? (JSON.parse(job.recurringRule) as unknown)
          : null,
      // The series in today's terms (the change form starts from it) and its description.
      series: series && (field ? { ...series, assignedUserIds: undefined } : series),
      description: series ? describeRepeat(series.repeat) : null,
      visits: field ? visits.map(fieldVisit) : visits,
    };
  }
  @RequirePermission({ schedule: 'EDIT_ALL' }, { area: 'jobs', level: 'EDIT' })
  @Post(':id/recurrence')
  @ApiOperation({
    summary: "Create a job's repeating visits in the company time zone",
    description:
      'One series per active job without visits. A body with repeat {every: DAY|WEEK|MONTH|YEAR, interval, weekdays|monthDays|monthWeekdays} from startDate (startTime and endTime, or neither for anytime visits) until ends {after, unit} or {on}, at most 366 visits. The original body {startAt, endAt, frequency: WEEKLY|BIWEEKLY|MONTHLY, occurrences: 2–52} still works. Ambiguous/nonexistent DST clock times fail. Billing setup and manual invoicing cadence are independent of visit recurrence.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: true,
      properties: {
        startDate: { type: 'string', format: 'date' },
        startTime: { type: 'string', nullable: true },
        endTime: { type: 'string', nullable: true },
        repeat: { type: 'object' },
        ends: { type: 'object' },
        startAt: { type: 'string', format: 'date-time' },
        endAt: { type: 'string', format: 'date-time' },
        frequency: { type: 'string', enum: ['WEEKLY', 'BIWEEKLY', 'MONTHLY'] },
        occurrences: { type: 'integer', minimum: 2, maximum: 52 },
        assignedUserIds: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 100,
        },
        crewIds: { type: 'array', items: { type: 'string' }, maxItems: 20 },
      },
    },
  })
  create(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    if (isSeriesBody(body)) return this.createSeries(req, jobId, parse(seriesInput, body));
    const input = parse(recurrenceInput, body);
    if (new Set(input.assignedUserIds).size !== input.assignedUserIds.length)
      throw new BadRequestException('Duplicate assignee');
    return this.db.serial(async (tx) => {
      const job = await tx.job.findFirst({
        where: { id: jobId, companyId: req.actor.companyId },
        include: { lineItems: { orderBy: { position: 'asc' } } },
      });
      if (!job) throw new NotFoundException('Job not found');
      const company = await tx.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
      });
      const { crewIds, ...requested } = input;
      const rule = {
        ...requested,
        startAt: new Date(input.startAt).toISOString(),
        endAt: new Date(input.endAt).toISOString(),
        assignedUserIds: [...(await withCrewMembers(tx, req.actor.companyId, input.assignedUserIds, crewIds))].sort(),
        timeZone: company.timeZone,
        billingMode: 'MANUAL' as const,
      };
      const encoded = JSON.stringify(rule);
      if (job.recurringRule) {
        if (job.recurringRule !== encoded)
          throw new ConflictException('This job already has a different recurrence series');
        return { rule, visits: await this.visits(tx, req, jobId) };
      }
      await this.assertSchedulable(tx, req, job);
      let occurrences: ReturnType<typeof generateOccurrences>;
      try {
        occurrences = generateOccurrences(
          new Date(input.startAt),
          new Date(input.endAt),
          input.frequency,
          input.occurrences,
          company.timeZone,
        );
      } catch (error) {
        throw new BadRequestException((error as Error).message);
      }
      for (const occurrence of occurrences) {
        await validateSchedule(tx, req.actor.companyId, occurrence.startAt, occurrence.endAt, rule.assignedUserIds);
        const visit = await tx.visit.create({
          data: {
            ...occurrence,
            companyId: req.actor.companyId,
            jobId,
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
            assignments: {
              create: rule.assignedUserIds.map((userId) => ({ userId })),
            },
          },
        });
        await attachNewVisitChecklists(tx, req.actor, jobId, visit.id);
      }
      await tx.job.update({
        where: { id: jobId },
        data: { recurringRule: encoded },
      });
      await defaultRecurringInvoicing(
        tx,
        req.actor,
        jobId,
        occurrences[0].startAt,
        occurrences[occurrences.length - 1].startAt,
      );
      await record(tx, req.actor, 'job.recurrence_created', 'job', jobId, {
        frequency: rule.frequency,
        occurrences: rule.occurrences,
        timeZone: rule.timeZone,
      });
      return { rule, visits: await this.visits(tx, req, jobId) };
    });
  }

  /**
   * A summary before saving: how many visits a new or changed series makes, its first and last dates and, for a
   * change, how many upcoming visits it replaces and which it keeps. Nothing is saved.
   */
  @RequirePermission({ schedule: 'EDIT_ALL' }, { area: 'jobs', level: 'EDIT' })
  @Post(':id/recurrence/preview')
  preview(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(previewInput, body);
    return this.db.$transaction(
      async (tx) => {
        const job = await tx.job.findFirst({
          where: { id: jobId, companyId: req.actor.companyId },
          select: { id: true, recurringRule: true },
        });
        if (!job) throw new NotFoundException('Job not found');
        const { timeZone } = await tx.company.findUniqueOrThrow({
          where: { id: req.actor.companyId },
          select: { timeZone: true },
        });
        const dates = checkPattern(input);
        const description = describeRepeat(input.repeat);
        if (!job.recurringRule)
          return {
            description,
            visits: Math.min(dates.length, MAX_SERIES_VISITS),
            tooMany: dates.length > MAX_SERIES_VISITS,
            first: dates[0] ?? null,
            last: dates.length > MAX_SERIES_VISITS ? null : (dates[dates.length - 1] ?? null),
            replaces: 0,
            kept: [],
          };
        const from = this.changeFrom(input.from, timeZone);
        const plan = await changePlan(tx, req.actor.companyId, jobId, from, timeZone);
        const keptDates = new Set(plan.kept.map((visit) => visit.date));
        const fresh = dates.filter((day) => day >= from && !keptDates.has(day));
        return {
          description,
          from,
          visits: Math.min(fresh.length, MAX_SERIES_VISITS),
          tooMany: fresh.length > MAX_SERIES_VISITS,
          first: fresh[0] ?? null,
          last: fresh.length > MAX_SERIES_VISITS ? null : (fresh[fresh.length - 1] ?? null),
          replaces: plan.replace.length,
          kept: plan.kept.map(({ date: day, reasons }) => ({ date: day, reasons })),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /**
   * Change a recurring job's repeating schedule from a date (today or later; from a visit, its date). Upcoming visits
   * with nothing recorded on them are replaced by the new series' visits, which take the job's current line items and
   * the given team; the rest are kept and their dates skipped. Replacing any visit needs `confirmReplace: true`. A
   * month-end plan made with the series follows its new last visit (followSeriesInvoicing); an explicit plan stays.
   */
  @RequirePermission({ schedule: 'EDIT_ALL' }, { area: 'jobs', level: 'EDIT' })
  @Put(':id/recurrence')
  change(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(changeInput, body);
    return this.db.serial(async (tx) => {
      const job = await tx.job.findFirst({
        where: { id: jobId, companyId: req.actor.companyId },
        include: { lineItems: { orderBy: { position: 'asc' } } },
      });
      if (!job) throw new NotFoundException('Job not found');
      if (!job.recurringRule)
        throw new ConflictException("Only a recurring job's schedule can be changed; this job has no repeating visits");
      if (job.status !== 'ACTIVE') throw new ConflictException("Only an active job's schedule can be changed");
      const { timeZone } = await tx.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: { timeZone: true },
      });
      const from = this.changeFrom(input.from, timeZone);
      const dates = checkPattern(input);
      const plan = await changePlan(tx, req.actor.companyId, jobId, from, timeZone);
      const keptDates = new Set(plan.kept.map((visit) => visit.date));
      const fresh = dates.filter((day) => day >= from && !keptDates.has(day));
      tooMany(fresh);
      if (plan.replace.length && !input.confirmReplace)
        throw new ConflictException({
          message: `This change replaces ${plan.replace.length} upcoming ${plan.replace.length === 1 ? 'visit' : 'visits'} from ${from}; changes made to them on their own are lost. Confirm to continue.`,
          code: 'SERIES_REPLACES_VISITS',
          replaces: plan.replace.length,
        });
      const userIds = [
        ...(await withCrewMembers(tx, req.actor.companyId, input.assignedUserIds, input.crewIds)),
      ].sort();
      const before = describeStored(job.recurringRule, timeZone);
      const removed = await removeReplacedVisits(tx, req.actor.companyId, plan.replace);
      await createSeriesVisits(tx, req.actor, job, occurrenceTimes(input, fresh, timeZone), userIds);
      const rule: StoredSeries = {
        version: 2,
        startDate: input.startDate,
        startTime: input.startTime,
        endTime: input.endTime,
        repeat: input.repeat,
        ends: input.ends,
        assignedUserIds: userIds,
        timeZone,
        billingMode: 'MANUAL',
        changedFrom: from,
      };
      await tx.job.update({ where: { id: jobId }, data: { recurringRule: JSON.stringify(rule) } });
      const invoicing = await followSeriesInvoicing(tx, req.actor, jobId);
      await record(tx, req.actor, 'job.recurrence_changed', 'job', jobId, {
        from,
        before,
        after: describeRepeat(input.repeat),
        ends: input.ends,
        removed: plan.replace.length,
        created: fresh.length,
        kept: plan.kept.length,
        forms: removed.forms,
        invoicingReminders: removed.invoicingReminders,
        ...(invoicing ? { invoicingPlanEnd: invoicing.endDate } : {}),
        timeZone,
      });
      return {
        rule,
        removed: plan.replace.length,
        created: fresh.length,
        kept: plan.kept,
        invoicing,
        visits: await this.visits(tx, req, jobId),
      };
    });
  }

  private createSeries(req: AuthRequest, jobId: string, input: SeriesInput) {
    return this.db.serial(async (tx) => {
      const job = await tx.job.findFirst({
        where: { id: jobId, companyId: req.actor.companyId },
        include: { lineItems: { orderBy: { position: 'asc' } } },
      });
      if (!job) throw new NotFoundException('Job not found');
      const { timeZone } = await tx.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: { timeZone: true },
      });
      const userIds = [
        ...(await withCrewMembers(tx, req.actor.companyId, input.assignedUserIds, input.crewIds)),
      ].sort();
      const rule: StoredSeries = {
        version: 2,
        startDate: input.startDate,
        startTime: input.startTime,
        endTime: input.endTime,
        repeat: input.repeat,
        ends: input.ends,
        assignedUserIds: userIds,
        timeZone,
        billingMode: 'MANUAL',
      };
      const encoded = JSON.stringify(rule);
      if (job.recurringRule) {
        if (job.recurringRule !== encoded)
          throw new ConflictException('This job already has a different recurrence series');
        return { rule, visits: await this.visits(tx, req, jobId) };
      }
      await this.assertSchedulable(tx, req, job);
      const dates = checkPattern(input);
      tooMany(dates);
      const asNeeded = input.repeat.every === 'AS_NEEDED';
      if (!dates.length && !asNeeded)
        throw new BadRequestException('This schedule has no visits; check the start date, the days and the end');
      const occurrences = occurrenceTimes(input, dates, timeZone);
      await createSeriesVisits(tx, req.actor, job, occurrences, userIds);
      await tx.job.update({ where: { id: jobId }, data: { recurringRule: encoded } });
      // "As needed": no visits now, so no month-end plan is made from them.
      if (occurrences.length)
        await defaultRecurringInvoicing(
          tx,
          req.actor,
          jobId,
          occurrences[0].startAt,
          occurrences[occurrences.length - 1].startAt,
        );
      await record(tx, req.actor, 'job.recurrence_created', 'job', jobId, {
        repeat: describeRepeat(input.repeat),
        ends: input.ends,
        visits: dates.length,
        timeZone,
      });
      return { rule, visits: await this.visits(tx, req, jobId) };
    });
  }
  private async assertSchedulable(tx: Tx, req: AuthRequest, job: { id: string; status: string }) {
    if (job.status !== 'ACTIVE') throw new ConflictException('Only active jobs can be scheduled');
    if (await tx.visit.count({ where: { jobId: job.id } }))
      throw new ConflictException('Create recurring schedules before adding individual visits');
    if (await tx.invoice.count({ where: jobInvoiceWhere(req.actor.companyId, job.id) }))
      throw new ConflictException('An invoiced job cannot become recurring');
    if (await tx.jobInstallment.count({ where: { jobId: job.id } }))
      throw new ConflictException('A job with a payment schedule cannot become recurring; remove the schedule first');
  }
  /** A change applies from today unless a later date is given; a past date is refused. */
  private changeFrom(from: string | undefined, timeZone: string) {
    const today = localDate(new Date(), timeZone);
    if (from !== undefined && from < today)
      throw new BadRequestException('A schedule change applies from today or a later date');
    return from ?? today;
  }
  private visits(tx: Tx, req: AuthRequest, jobId: string) {
    return tx.visit.findMany({
      where: { jobId, companyId: req.actor.companyId },
      include: visitInclude,
      orderBy: { startAt: 'asc' },
    });
  }
}
@Module({ controllers: [RecurrenceController] })
export class RecurrenceModule {}
