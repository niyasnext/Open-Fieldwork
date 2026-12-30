import { BadRequestException, ConflictException, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { Actor } from '../common/access';
import { id } from '../common/validation';
import { attachNewVisitChecklists } from '../checklists/checklist-hooks';
import { crewIdsField } from '../teams/crew-assignments';
import { addDays, localDate, localMidnight } from '../time/time-policy';
import { visitDeletionBlockers } from '../work/job-status';
import { generateOccurrences, localClockTime, seriesInstant } from './recurrence';
import {
  describeRepeat,
  isLegacyRule,
  legacyRepeat,
  MAX_SERIES_VISITS,
  patternProblem,
  seriesDates,
  seriesPatternFields,
  type SeriesPattern,
} from './repeat-rule';
import { validateVisitTimes } from './scheduling.module';

type Tx = Prisma.TransactionClient;

/** A new series in today's terms, with its team (people and crews). */
export const seriesInput = z
  .object({
    ...seriesPatternFields,
    assignedUserIds: z.array(id).max(100).default([]),
    crewIds: crewIdsField.optional(),
  })
  .strict();
/**
 * A changed series applies from `from` (a local date, today or later; today when left out). `confirmReplace` answers
 * the "I understand" warning.
 */
export const changeInput = seriesInput
  .extend({ from: seriesPatternFields.startDate.optional(), confirmReplace: z.boolean().optional() })
  .strict();
export type SeriesInput = z.infer<typeof seriesInput>;
/** What `Job.recurringRule` holds for a series (older installations may still hold the legacy shape). */
export type StoredSeries = SeriesPattern & {
  version: 2;
  assignedUserIds: string[];
  timeZone: string;
  billingMode: 'MANUAL';
  changedFrom?: string;
};

export function checkPattern(pattern: SeriesPattern) {
  const problem = patternProblem(pattern);
  if (problem) throw new BadRequestException(problem);
  try {
    return seriesDates(pattern);
  } catch (error) {
    throw new BadRequestException((error as Error).message);
  }
}
export function tooMany(dates: string[]) {
  if (dates.length > MAX_SERIES_VISITS)
    throw new BadRequestException(`This schedule makes more than ${MAX_SERIES_VISITS} visits; choose an earlier end`);
}

/** Each date's start and end: the local times, or the whole local day for anytime visits. A clock change that skips or repeats the time names the date. */
export function occurrenceTimes(pattern: SeriesPattern, dates: string[], timeZone: string) {
  return dates.map((date) => {
    if (pattern.startTime === null)
      return {
        date,
        startAt: localMidnight(date, timeZone),
        endAt: localMidnight(addDays(date, 1), timeZone),
        anytime: true,
      };
    try {
      return {
        date,
        startAt: seriesInstant(date, pattern.startTime, timeZone),
        endAt: seriesInstant(date, pattern.endTime!, timeZone),
        anytime: false,
      };
    } catch (error) {
      throw new BadRequestException(`${date}: ${(error as Error).message}`);
    }
  });
}

/**
 * The job's series in today's terms, for the change form: a stored series as it is, or a series stored before
 * 2026-10-18 (weekly, every two weeks or monthly, a number of visits) as the same repeat ending on its last date.
 */
export function currentSeries(
  stored: string | null,
  _timeZone: string,
): (SeriesPattern & { assignedUserIds: string[] }) | null {
  if (!stored) return null;
  const rule = JSON.parse(stored) as unknown;
  if (isLegacyRule(rule)) {
    const startAt = new Date(rule.startAt),
      endAt = new Date(rule.endAt),
      startDate = localDate(startAt, rule.timeZone);
    const last = generateOccurrences(startAt, endAt, rule.frequency, rule.occurrences, rule.timeZone).pop()!;
    // A visit that ran past midnight keeps its start; the form's end time is then the end of that day.
    const endTime = localDate(endAt, rule.timeZone) === startDate ? localClockTime(endAt, rule.timeZone) : '23:59';
    return {
      startDate,
      startTime: localClockTime(startAt, rule.timeZone),
      endTime,
      repeat: legacyRepeat(rule, startDate),
      ends: { on: localDate(last.startAt, rule.timeZone) },
      assignedUserIds: (rule as { assignedUserIds?: string[] }).assignedUserIds ?? [],
    };
  }
  const series = rule as StoredSeries;
  return {
    startDate: series.startDate,
    startTime: series.startTime,
    endTime: series.endTime,
    repeat: series.repeat,
    ends: series.ends,
    assignedUserIds: series.assignedUserIds,
  };
}
/** A stored series as field users see it: the pattern without the team. */
export function seriesForField(stored: string | null) {
  if (!stored) return null;
  const { assignedUserIds: _, ...rule } = JSON.parse(stored) as { assignedUserIds?: string[] };
  return rule;
}
/** "Weekly on Sundays" for either kind of stored series. */
export function describeStored(stored: string | null, timeZone: string) {
  const series = currentSeries(stored, timeZone);
  return series ? describeRepeat(series.repeat) : null;
}

type KeptVisit = { id: string; date: string; reasons: string[] };
/**
 * Regenerates a series' visits from a date. Only upcoming scheduled visits with nothing recorded on them
 * are replaced; a visit that was started, completed or cancelled, or has time, a reminder, a client confirmation, an
 * invoice, an answered checklist or a resolved invoicing reminder, is kept, and the new series skips its date (so a
 * cancelled date stays skipped). Unscheduled visits are left alone.
 */
export async function changePlan(tx: Tx, companyId: string, jobId: string, from: string, timeZone: string) {
  const visits = await tx.visit.findMany({
    where: { companyId, jobId, startAt: { gte: localMidnight(from, timeZone) } },
    select: { id: true, startAt: true, status: true, clientConfirmedAt: true },
    orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
  });
  const ids = visits.map((visit) => visit.id);
  const byVisit = async (rows: Promise<{ visitId: string | null }[]>) => {
    const counts = new Map<string, number>();
    for (const row of await rows) if (row.visitId) counts.set(row.visitId, (counts.get(row.visitId) ?? 0) + 1);
    return counts;
  };
  const where = { companyId, visitId: { in: ids } };
  const [timeEntries, reminders, invoiceVisits, releases, invoicedLines, checklists, invoicingHistory] = ids.length
    ? await Promise.all([
        byVisit(tx.timeEntry.findMany({ where, select: { visitId: true } })),
        byVisit(tx.appointmentReminder.findMany({ where, select: { visitId: true } })),
        byVisit(tx.invoiceVisit.findMany({ where: { visitId: { in: ids } }, select: { visitId: true } })),
        byVisit(tx.invoiceVisitRelease.findMany({ where, select: { visitId: true } })),
        byVisit(
          tx.invoiceLineItem
            .findMany({ where: { sourceVisitId: { in: ids } }, select: { sourceVisitId: true } })
            .then((rows) => rows.map((row) => ({ visitId: row.sourceVisitId }))),
        ),
        byVisit(
          tx.checklistInstance.findMany({
            where: {
              ...where,
              OR: [{ submissions: { some: {} } }, { assets: { some: {} } }, { emails: { some: {} } }],
            },
            select: { visitId: true },
          }),
        ),
        byVisit(
          tx.invoicingReminder.findMany({ where: { ...where, state: { not: 'OPEN' } }, select: { visitId: true } }),
        ),
      ])
    : Array.from({ length: 7 }, () => new Map<string, number>());
  const replace: string[] = [],
    kept: KeptVisit[] = [];
  for (const visit of visits) {
    const count = (map: Map<string, number>) => map.get(visit.id) ?? 0;
    const reasons =
      visit.status === 'CANCELLED'
        ? ['cancelled']
        : visitDeletionBlockers({
            started: visit.status === 'IN_PROGRESS' || visit.status === 'COMPLETED' ? 1 : 0,
            timeEntries: count(timeEntries),
            reminders: count(reminders),
            confirmations: visit.clientConfirmedAt ? 1 : 0,
            invoiced: count(invoiceVisits) + count(releases) + count(invoicedLines),
            checklists: count(checklists),
            invoicingHistory: count(invoicingHistory),
          });
    if (reasons.length) kept.push({ id: visit.id, date: localDate(visit.startAt!, timeZone), reasons });
    else replace.push(visit.id);
  }
  return { replace, kept };
}

/** Removes a replaced visit as deleting it would: its unanswered checklists and open invoicing reminders go with it. */
export async function removeReplacedVisits(tx: Tx, companyId: string, visitIds: string[]) {
  if (!visitIds.length) return { forms: 0, invoicingReminders: 0 };
  const forms = await tx.checklistInstance.deleteMany({ where: { companyId, visitId: { in: visitIds } } });
  const reminders = await tx.invoicingReminder.deleteMany({
    where: { companyId, visitId: { in: visitIds }, state: 'OPEN' },
  });
  await tx.visit.deleteMany({ where: { companyId, id: { in: visitIds } } });
  return { forms: forms.count, invoicingReminders: reminders.count };
}

type SeriesJob = Prisma.JobGetPayload<{ include: { lineItems: true } }>;
/** Creates the series' visits with the job's line items and the team, after checking each against the team's schedule. */
export async function createSeriesVisits(
  tx: Tx,
  actor: Actor,
  job: SeriesJob,
  occurrences: ReturnType<typeof occurrenceTimes>,
  userIds: string[],
) {
  for (const occurrence of occurrences) {
    const times = { startAt: occurrence.startAt, endAt: occurrence.endAt, anytime: occurrence.anytime };
    try {
      await validateVisitTimes(tx, actor.companyId, times, userIds);
    } catch (error) {
      // Name the date that cannot be booked.
      if (error instanceof HttpException && error.getStatus() === 409) {
        const response = error.getResponse();
        throw new ConflictException({
          ...(typeof response === 'object' && response ? response : {}),
          message: `${occurrence.date}: ${error.message}`,
          date: occurrence.date,
        });
      }
      throw error;
    }
    const visit = await tx.visit.create({
      data: {
        ...times,
        companyId: actor.companyId,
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
        assignments: { create: userIds.map((userId) => ({ userId })) },
      },
    });
    await attachNewVisitChecklists(tx, actor, job.id, visit.id);
  }
}
