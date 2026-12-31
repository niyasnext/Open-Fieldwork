// Job Basics: what a job shows and what closing it does. Pure helpers.
export type JobVisitState = { status: string; startAt?: string | null; endAt?: string | null; anytime?: boolean };

/** Jobs that need someone to act: late visits, nothing left scheduled, or an invoicing reminder that is due. */
export function jobAttention(
  jobs: { displayStatus?: string; requiresInvoicing?: boolean; invoicing?: { requiresInvoicing: boolean } }[],
) {
  const count = (status: string) => jobs.filter((job) => job.displayStatus === status).length;
  return {
    late: count('LATE'),
    actionRequired: count('ACTION_REQUIRED'),
    requiresInvoicing: jobs.filter(
      (job) => job.requiresInvoicing || job.invoicing?.requiresInvoicing || job.displayStatus === 'REQUIRES_INVOICING',
    ).length,
  };
}

/**
 * Open visits a close must resolve (the API applies the same rule): due visits have started, or are scheduled today or
 * earlier in the company time zone (`dateKey` converts an instant to that local date); the others are later visits.
 */
export function visitsAtClose(visits: JobVisitState[], todayKey: string, dateKey: (iso: string) => string) {
  const open = visits.filter((visit) => visit.status === 'SCHEDULED' || visit.status === 'IN_PROGRESS');
  const due = open.filter(
    (visit) => visit.status === 'IN_PROGRESS' || (visit.startAt && dateKey(visit.startAt) <= todayKey),
  );
  return { due: due.length, later: open.length - due.length };
}

/** What the delete dialog says will happen (only jobs with nothing recorded can be deleted). */
export function deleteJobCopy(job: { number?: number | string | null; visits?: unknown[] | null }) {
  const visits = job.visits?.length ?? 0;
  return `Delete job #${job.number} permanently. ${visits === 1 ? 'Its visit' : visits ? `Its ${visits} visits` : 'Its schedule'}, line items, notes, custom field values and open invoicing reminders are removed, and it leaves the schedule. A quote or request it came from stays converted. This cannot be undone.`;
}
export const deleteJobLimit =
  'Jobs with invoices, time, expenses, started or completed visits, appointment reminders, client confirmations, files or completed checklists cannot be deleted. Close them instead.';

/** What the close dialog says will happen. */
export function closeJobCopy(counts: { due: number; later: number }, dueChoice: 'COMPLETE' | 'CANCEL') {
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const parts = ['Close this job.'];
  if (counts.due)
    parts.push(
      `${plural(counts.due, 'visit')} from today or earlier ${counts.due === 1 ? 'is' : 'are'} still open and will be ${dueChoice === 'COMPLETE' ? 'marked completed' : 'cancelled'}.`,
    );
  if (counts.later)
    parts.push(
      `${plural(counts.later, 'later or unscheduled visit')} will be removed from the schedule (kept in the history as cancelled).`,
    );
  parts.push(
    'If the job still needs invoicing it shows Requires invoicing; otherwise it is archived. You can reopen it later.',
  );
  return parts.join(' ');
}

/** Success messages for job actions confirmed on the job page. */
export function jobActionNotice(label: string): string | null {
  return (
    (
      {
        'Reopen job': 'Job reopened.',
        'Create invoice': 'Draft invoice created.',
        'Mark invoice as sent': 'Invoice marked as sent.',
        'Reopen invoice': 'Invoice reopened.',
      } as Record<string, string>
    )[label] ?? null
  );
}

/**
 * The jobs list's status filters. They overlap like the API's counts: Active is every open job, Ending within 30 days
 * is a flag the API computes, Requires invoicing covers open and closed jobs with a due reminder, and the rest follow
 * the status a job shows.
 */
export const jobStatusFilters: [string, string][] = [
  ['ACTIVE', 'Active'],
  ['ENDING_SOON', 'Ending within 30 days'],
  ['LATE', 'Late'],
  ['TODAY', 'Today'],
  ['UPCOMING', 'Upcoming'],
  ['UNSCHEDULED', 'Unscheduled'],
  ['ACTION_REQUIRED', 'Action required'],
  ['REQUIRES_INVOICING', 'Requires invoicing'],
  ['ARCHIVED', 'Archived'],
];
export function matchesJobFilter(
  job: { status: string; displayStatus?: string; endingSoon?: boolean; requiresInvoicing?: boolean },
  filter: string,
) {
  if (filter === 'all') return true;
  if (filter === 'ACTIVE') return job.status === 'ACTIVE';
  if (filter === 'ENDING_SOON') return !!job.endingSoon;
  if (filter === 'REQUIRES_INVOICING') return !!job.requiresInvoicing || job.displayStatus === 'REQUIRES_INVOICING';
  return job.displayStatus === filter;
}

export const jobSortOptions: { value: string; label: string; pricing?: boolean }[] = [
  { value: 'newest', label: 'Newest first' },
  { value: 'client', label: 'Client (A–Z)' },
  { value: 'number-desc', label: 'Job number (high to low)' },
  { value: 'number-asc', label: 'Job number (low to high)' },
  { value: 'next-visit', label: 'Next visit' },
  { value: 'status', label: 'Status' },
  { value: 'total', label: 'Total (high to low)', pricing: true },
];
const statusOrder = ['LATE', 'TODAY', 'UPCOMING', 'UNSCHEDULED', 'ACTION_REQUIRED', 'REQUIRES_INVOICING', 'ARCHIVED'];
type SortableJob = {
  number?: number | string | null;
  client?: { name?: string } | null;
  totalCents?: number | null;
  displayStatus?: string;
  createdAt?: string;
  visits?: JobVisitState[] | null;
};
/** The start of the job's next open visit at or after now, or null when it has none. */
export function nextVisitAt(job: SortableJob, now: Date) {
  const starts = (job.visits ?? [])
    .filter(
      (visit) =>
        ['SCHEDULED', 'IN_PROGRESS'].includes(visit.status) &&
        visit.startAt &&
        (visit.endAt ? new Date(visit.endAt) >= now : new Date(visit.startAt) >= now),
    )
    .map((visit) => new Date(visit.startAt as string).getTime());
  return starts.length ? Math.min(...starts) : null;
}
/** The jobs in the chosen order; ties and jobs without a value keep the newest first. */
export function sortJobs<T extends SortableJob>(jobs: T[], sort: string, now: Date) {
  const num = (job: T) => Number(job.number ?? 0) || 0;
  const newest = (a: T, b: T) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || num(b) - num(a);
  const last = (value: number | null | undefined) =>
    value === null || value === undefined ? Number.POSITIVE_INFINITY : value;
  const compare: Record<string, (a: T, b: T) => number> = {
    client: (a, b) => (a.client?.name ?? '').localeCompare(b.client?.name ?? '', undefined, { sensitivity: 'base' }),
    'number-desc': (a, b) => num(b) - num(a),
    'number-asc': (a, b) => num(a) - num(b),
    'next-visit': (a, b) => last(nextVisitAt(a, now)) - last(nextVisitAt(b, now)) || 0,
    status: (a, b) =>
      last(statusOrder.indexOf(a.displayStatus ?? '') < 0 ? null : statusOrder.indexOf(a.displayStatus ?? '')) -
      last(statusOrder.indexOf(b.displayStatus ?? '') < 0 ? null : statusOrder.indexOf(b.displayStatus ?? '')),
    total: (a, b) => (b.totalCents ?? -1) - (a.totalCents ?? -1),
  };
  const chosen = compare[sort];
  return [...jobs].sort((a, b) => (chosen ? chosen(a, b) : 0) || newest(a, b));
}
