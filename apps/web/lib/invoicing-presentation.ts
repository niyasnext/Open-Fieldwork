import type { InvoicingMode, InvoicingRef, InvoicingReminder } from './invoicing-types';

export const invoicingModeLabel = (mode: InvoicingMode) =>
  ({
    NONE: 'No automatic reminders',
    AFTER_VISIT: 'After each completed visit',
    ON_CLOSE: 'When the job closes',
    MONTH_END: 'At month end',
    CUSTOM: 'Custom calendar schedule',
  })[mode];
export function invoicingReason(reason: string) {
  const labels: Record<string, string> = {
    BILLING_NOT_CONFIGURED: 'Choose a recurring billing method before preparing an invoice.',
    PAST_ENROLLMENT: 'This schedule includes dates before today. Explicitly include past dates to save it.',
    NO_COMPLETED_VISITS: 'There are no completed, unbilled visits in this selection.',
    INCOMPLETE_COVERAGE: 'Some covered work is still incomplete or unbilled. This reminder will stay open.',
    JOB_ARCHIVED: 'This job is archived.',
    ALREADY_INVOICED: 'This work already has an invoice.',
    ONE_OFF_ALREADY_INVOICED: 'This one-off job already has an invoice.',
    ONE_OFF_SCHEDULED: 'This job is billed by its payment schedule. Create its next installment from the job.',
    REMINDER_RESOLVED: 'This reminder has already been resolved.',
    EXPLICIT_PERIOD_REQUIRED: 'Fixed-price billing needs an explicit service period.',
    INCOMPLETE_COVERED_VISITS: 'Covered visits remain incomplete. This reminder stays open for the remaining work.',
    PARTIAL_COVERAGE: 'Some covered work remains unbilled. This reminder stays open.',
    NO_NEW_COVERED_WORK: 'This draft includes no new work covered by this reminder.',
  };
  return (
    labels[reason] ||
    (/^[A-Z0-9_]+$/.test(reason)
      ? reason
          .toLowerCase()
          .replaceAll('_', ' ')
          .replace(/^./, (letter) => letter.toUpperCase())
      : reason)
  );
}
export function invoicingCoverage(
  reminder: Pick<InvoicingReminder, 'coverage' | 'coverageStartDate' | 'coverageEndDate'>,
) {
  if (reminder.coverage === 'PERIOD')
    return `${reminder.coverageStartDate} to ${reminder.coverageEndDate} (end excluded)`;
  return reminder.coverage === 'VISIT' ? 'One completed visit' : 'Remaining job work';
}
export function invoicingSource(source: InvoicingReminder['source']) {
  return {
    MANUAL: 'Added by staff',
    AFTER_VISIT: 'After visit completion',
    ON_CLOSE: 'When the job closed',
    CALENDAR: 'Calendar billing plan',
    LATE_VISIT: 'Late-completed work in a previously invoiced period',
  }[source];
}
/** New coverage links are authoritative; the scalar is only an older-response fallback. */
export function reminderInvoiceLinks(reminder: {
  invoices?: { id: string; number: number }[];
  invoiceId?: string | null;
}): { id: string; number?: number }[] {
  const rows = reminder.invoices ?? (reminder.invoiceId ? [{ id: reminder.invoiceId }] : []);
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
}
/** Preserve historical assignments when only dates or notes are corrected. */
export function invoicingEditPayload(
  reminder: Pick<InvoicingReminder, 'version' | 'dueDate' | 'assignee' | 'note'>,
  fields: { dueDate: string; assigneeId: string | null; note: string | null },
) {
  const body: { version: number; dueDate?: string; assigneeId?: string | null; note?: string | null } = {
    version: reminder.version,
  };
  if (fields.dueDate !== reminder.dueDate) body.dueDate = fields.dueDate;
  if (fields.assigneeId !== (reminder.assignee?.id || null)) body.assigneeId = fields.assigneeId;
  const note = fields.note?.trim() || null;
  if (note !== reminder.note) body.note = note;
  if (Object.keys(body).length === 1) throw new Error('Change the date, staff member, or note before saving.');
  return body;
}
/** Sorting request references makes selection order irrelevant without changing reviewed versions. */
export function invoicingRefs(reminders: InvoicingRef[]) {
  const seen = new Set<string>();
  return reminders
    .map(({ id, version }) => {
      if (seen.has(id)) throw new Error('A reminder can only be selected once.');
      seen.add(id);
      return { id, version };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}
/** The API supplies a path, but invoice creation is restricted to this reviewed job. */
export function invoicingCreatePath(path: string, jobId: string) {
  const normalized = path.replace(/^\/api\/v1\//, '').replace(/^\//, '');
  if (normalized !== `jobs/${jobId}/invoice` && normalized !== `jobs/${jobId}/billing-invoices`)
    throw new Error('The invoice preview returned an unexpected creation path. Refresh the preview.');
  return normalized;
}

/** History IDs are navigation targets, never user-facing identity labels. */
export function invoicingHistoryValue(
  field: string,
  value: unknown,
  state: unknown,
  staff: { id: string; name: string }[] = [],
): { text: string; href?: string } {
  if (field === 'assigneeId')
    return {
      text: value == null ? 'Unassigned' : staff.find((person) => person.id === value)?.name || 'Assigned staff member',
    };
  if (value == null) return { text: '—' };
  if (field === 'invoiceId')
    return typeof value === 'string' && value
      ? { text: 'View invoice', href: `/invoices/${encodeURIComponent(value)}` }
      : { text: 'Invoice' };
  if (field === 'state')
    return {
      text:
        (
          { OPEN: 'Open', INVOICED: 'Invoice created', DISMISSED: 'Dismissed', CANCELED: 'Cancelled' } as Record<
            string,
            string
          >
        )[String(value)] || String(value),
    };
  if (field === 'resolutionReason') {
    if (state === 'INVOICED' && value === 'DRAFT_CREATED') return { text: 'Draft invoice created' };
    if (state === 'CANCELED' && value === 'PLAN_REPLACED') return { text: 'Replaced by an updated invoicing plan' };
  }
  // In particular, a staff-written dismissal reason is preserved verbatim,
  // even when it happens to equal a known system code.
  return { text: String(value) };
}
