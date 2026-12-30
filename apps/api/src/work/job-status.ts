import { Prisma } from '@prisma/client';
import { addDays, localDate, localMidnight } from '../time/time-policy';

/**
 * Jobs List statuses: the status a job shows, derived from its stored status, open visits and invoicing
 * reminders in the company time zone.
 * - Closed jobs (COMPLETED, or the legacy ARCHIVED) show Requires invoicing while an invoicing reminder is due, then Archived.
 * - Active jobs show Late (an open visit's scheduled date has passed), Today, Upcoming, Unscheduled (only dateless open
 *   visits), or Action required (no upcoming, today or unscheduled visits: schedule more or close the job).
 * An active job that needs invoicing keeps its work status; the separate "Requires invoicing" flag says so.
 */
export const jobDisplayStatuses = [
  'LATE',
  'TODAY',
  'UPCOMING',
  'UNSCHEDULED',
  'ACTION_REQUIRED',
  'REQUIRES_INVOICING',
  'ARCHIVED',
] as const;
export type JobDisplayStatus = (typeof jobDisplayStatuses)[number];
/** List filters overlap like the per-status counts: Active covers every open job, and a job can be late and upcoming. */
export const jobFilters = ['ACTIVE', ...jobDisplayStatuses, 'ENDING_SOON'] as const;
export type JobFilter = (typeof jobFilters)[number];
type VisitWhen = { status: string; startAt: Date | null; endAt: Date | null; anytime: boolean };

const open = (visit: { status: string }) => visit.status === 'SCHEDULED' || visit.status === 'IN_PROGRESS';
/** The local days a dated visit covers; an end exactly at midnight belongs to the previous day. */
function visitDays(visit: { startAt: Date; endAt: Date; anytime: boolean }, timeZone: string) {
  const first = localDate(visit.startAt, timeZone);
  return { first, last: visit.anytime ? first : localDate(new Date(visit.endAt.getTime() - 1), timeZone) };
}

export function jobDisplayStatus(
  job: { status: string; visits: VisitWhen[] },
  requiresInvoicing: boolean,
  now: Date,
  timeZone: string,
): JobDisplayStatus {
  if (job.status !== 'ACTIVE') return requiresInvoicing ? 'REQUIRES_INVOICING' : 'ARCHIVED';
  const today = localDate(now, timeZone);
  const openVisits = job.visits.filter(open);
  const dated = openVisits.flatMap((visit) =>
    visit.startAt && visit.endAt
      ? [visitDays({ startAt: visit.startAt, endAt: visit.endAt, anytime: visit.anytime }, timeZone)]
      : [],
  );
  if (dated.some((days) => days.last < today)) return 'LATE';
  if (dated.some((days) => days.first <= today && days.last >= today)) return 'TODAY';
  if (dated.some((days) => days.first > today)) return 'UPCOMING';
  if (openVisits.some((visit) => !visit.startAt)) return 'UNSCHEDULED';
  return 'ACTION_REQUIRED';
}

/**
 * An active job with work still to do whose open visits all have dates and the last of them ends between today and 30
 * days from today. A job with only late visits is Late rather than ending, and one with a placeholder visit still has
 * undated work.
 */
export const ENDING_WINDOW_DAYS = 30;
export function endingSoon(job: { status: string; visits: VisitWhen[] }, now: Date, timeZone: string) {
  if (job.status !== 'ACTIVE') return false;
  const openVisits = job.visits.filter(open);
  if (!openVisits.length || openVisits.some((visit) => !visit.startAt || !visit.endAt)) return false;
  const today = localDate(now, timeZone);
  const end = openVisits
    .map((visit) => visitDays({ startAt: visit.startAt!, endAt: visit.endAt!, anytime: visit.anytime }, timeZone).last)
    .sort()
    .at(-1)!;
  return end >= today && end <= addDays(today, ENDING_WINDOW_DAYS);
}

/** Database filters with the same day boundaries as `jobDisplayStatus`. */
export function jobFilterWhere(filter: JobFilter, now: Date, timeZone: string): Prisma.JobWhereInput {
  const today = localDate(now, timeZone);
  const todayStart = localMidnight(today, timeZone),
    tomorrowStart = localMidnight(addDays(today, 1), timeZone);
  const openStatus = { in: ['SCHEDULED', 'IN_PROGRESS'] as ('SCHEDULED' | 'IN_PROGRESS')[] };
  const dueReminder: Prisma.InvoicingReminderWhereInput = { state: 'OPEN', dueDate: { lte: today } };
  switch (filter) {
    case 'ACTIVE':
      return { status: 'ACTIVE' };
    case 'LATE':
      return { status: 'ACTIVE', visits: { some: { status: openStatus, endAt: { lte: todayStart } } } };
    case 'TODAY':
      return {
        status: 'ACTIVE',
        visits: { some: { status: openStatus, startAt: { lt: tomorrowStart }, endAt: { gt: todayStart } } },
      };
    case 'UPCOMING':
      return { status: 'ACTIVE', visits: { some: { status: openStatus, startAt: { gte: tomorrowStart } } } };
    case 'UNSCHEDULED':
      return { status: 'ACTIVE', visits: { some: { status: openStatus, startAt: null } } };
    case 'ACTION_REQUIRED':
      return {
        status: 'ACTIVE',
        visits: { none: { status: openStatus, OR: [{ startAt: null }, { endAt: { gt: todayStart } }] } },
      };
    case 'REQUIRES_INVOICING':
      return { invoicingReminders: { some: dueReminder } };
    case 'ARCHIVED':
      return { status: { in: ['COMPLETED', 'ARCHIVED'] }, invoicingReminders: { none: dueReminder } };
    case 'ENDING_SOON': {
      const horizon = localMidnight(addDays(today, ENDING_WINDOW_DAYS + 1), timeZone);
      return {
        status: 'ACTIVE',
        visits: {
          some: { status: openStatus, endAt: { gt: todayStart, lte: horizon } },
          none: { status: openStatus, OR: [{ startAt: null }, { endAt: { gt: horizon } }] },
        },
      };
    }
  }
}

/** Open visits of a job a close must resolve: due (started, or scheduled today or earlier) and later (the rest). */
export function openVisitsAtClose<T extends VisitWhen>(visits: T[], now: Date, timeZone: string) {
  const today = localDate(now, timeZone);
  const openVisits = visits.filter(open);
  const due = openVisits.filter(
    (visit) =>
      visit.status === 'IN_PROGRESS' ||
      (visit.startAt &&
        visitDays({ startAt: visit.startAt, endAt: visit.endAt!, anytime: visit.anytime }, timeZone).first <= today),
  );
  return { due, later: openVisits.filter((visit) => !due.includes(visit)) };
}

/**
 * Delete job. Open Fieldwork keeps financial, labor, communication and field records, so only a job with nothing
 * recorded against it can be deleted; any other job is closed instead. These are the records that block deletion.
 */
export type JobRecords = {
  invoices: number;
  timeEntries: number;
  expenses: number;
  startedVisits: number;
  reminders: number;
  confirmations: number;
  attachments: number;
  checklists: number;
  /** What a client signed is kept. */ signatures?: number;
  /** Chemical treatment records are kept. */ chemicalTreatments?: number;
  /** follow-up emails are kept. */ followUps?: number;
};
const recordNames: Record<keyof JobRecords, [string, string]> = {
  invoices: ['invoice', 'invoices'],
  timeEntries: ['time entry', 'time entries'],
  expenses: ['expense', 'expenses'],
  startedVisits: ['started or completed visit', 'started or completed visits'],
  reminders: ['appointment reminder', 'appointment reminders'],
  confirmations: ['client-confirmed visit', 'client-confirmed visits'],
  attachments: ['file', 'files'],
  checklists: ['completed checklist', 'completed checklists'],
  signatures: ['client signature', 'client signatures'],
  chemicalTreatments: ['chemical treatment record', 'chemical treatment records'],
  followUps: ['job follow-up', 'job follow-ups'],
};
export function jobDeletionBlockers(records: JobRecords): string[] {
  return (Object.keys(recordNames) as (keyof JobRecords)[])
    .filter((key) => (records[key] ?? 0) > 0)
    .map((key) => `${records[key]} ${recordNames[key][records[key] === 1 ? 0 : 1]}`);
}
/**
 * Delete a visit. Same policy as jobs: a visit with nothing recorded against it can be deleted; any other is
 * cancelled instead, so its records stay. These are the records that block it.
 */
export type VisitRecords = {
  started: number;
  timeEntries: number;
  reminders: number;
  confirmations: number;
  invoiced: number;
  checklists: number;
  invoicingHistory: number;
};
const visitRecordNames: Record<keyof VisitRecords, [string, string]> = {
  started: ['start or completion', 'starts or completions'],
  timeEntries: ['time entry', 'time entries'],
  reminders: ['appointment reminder', 'appointment reminders'],
  confirmations: ['client confirmation', 'client confirmations'],
  invoiced: ['invoice', 'invoices'],
  checklists: ['completed checklist', 'completed checklists'],
  invoicingHistory: ['resolved invoicing reminder', 'resolved invoicing reminders'],
};
export function visitDeletionBlockers(records: VisitRecords): string[] {
  return (Object.keys(visitRecordNames) as (keyof VisitRecords)[])
    .filter((key) => records[key] > 0)
    .map((key) => `${records[key]} ${visitRecordNames[key][records[key] === 1 ? 0 : 1]}`);
}
export function visitDeletionRefusal(blockers: string[]) {
  const list =
    blockers.length > 1 ? `${blockers.slice(0, -1).join(', ')} and ${blockers[blockers.length - 1]}` : blockers[0];
  return `This visit has ${list}, so it cannot be deleted. Cancel it instead to keep its records.`;
}
export function jobDeletionRefusal(blockers: string[]) {
  const list =
    blockers.length > 1 ? `${blockers.slice(0, -1).join(', ')} and ${blockers[blockers.length - 1]}` : blockers[0];
  return `This job has ${list}, so it cannot be deleted. Close it instead to keep its records.`;
}
