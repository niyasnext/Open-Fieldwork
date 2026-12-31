import type { ReminderKind, ReminderOccurrence, ReminderRules } from './reminder-types';
import { mailCapture, mailCaptured } from './mail-delivery';

/** Current plans follow stable company slot order; the source history stays untouched. */
export function currentReminderPlan(occurrences: ReminderOccurrence[], episodeId?: string | null) {
  if (!episodeId) return [];
  return occurrences
    .filter((occurrence) => occurrence.episodeId === episodeId)
    .sort((first, second) => first.slot - second.slot);
}

export function reminderStateLabel(state: string) {
  // "local capture" only for the local test mailbox; through the relay it is sending.
  const capture = mailCapture();
  const labels: Record<string, string> = {
    SCHEDULED: 'Scheduled',
    QUEUED: `Queued for ${capture}`,
    PENDING: `Waiting for ${capture}`,
    PROCESSING: `${capture[0].toUpperCase()}${capture.slice(1)} in progress`,
    DELIVERED_LOCAL: 'Captured locally',
    DELIVERED: 'Sent',
    FAILED: 'Failed',
    NEEDS_CONFIGURATION: 'Needs configuration',
    CANCELED: 'Cancelled',
    CANCELLED: 'Cancelled',
    SKIPPED: 'Skipped',
    AUTHORIZED: 'Authorized; capture not confirmed',
  };
  return labels[state] || readableCode(state);
}

export function reminderReasonLabel(reason: string) {
  const labels: Record<string, string> = {
    NO_SEND_EPISODE: 'No original send and recipient record is available.',
    ORIGINAL_RECIPIENTS_EMPTY:
      'No email recipient was recorded for this send. Adding an address later does not enroll this send in reminders.',
    ORIGINAL_NOT_DELIVERED: `The original message has not been ${mailCaptured()} yet.`,
    DOCUMENT_INELIGIBLE: 'The current document status or balance does not allow reminders.',
    NO_ELIGIBLE_RECIPIENTS: 'No original recipients currently qualify for this reminder.',
    AUTOMATION_DISABLED: 'This reminder rule is disabled.',
    EPISODE_PAUSED: 'Reminders for this send are paused.',
    // Staff closed the invoice's collection follow-up; reopening resumes future reminders.
    FOLLOW_UP_CLOSED: 'Collection follow-up is closed for this invoice.',
    QUOTE_ARCHIVED: 'The quote was archived before this email was sent.',
    INVOICE_VOIDED: 'The invoice was voided before this email was sent.',
    INVOICE_WRITTEN_OFF: 'The invoice was written off before this email was sent.',
    EPISODE_SUPERSEDED: 'A later send replaced this schedule.',
    USER_CANCELED: 'This reminder was cancelled by a team member.',
    CONFIG_RECONCILING: 'The server is updating schedules for the latest company rules.',
    DUE_DATE_MISSING: 'Set a payment due date before scheduling invoice reminders.',
    INVOICE_NOT_DUE: 'The invoice has not reached its due date in the company time zone.',
    PAST_CONFIGURATION: 'This time had already passed when the schedule was updated.',
    OLDER_MISSED_SLOT: 'A newer due reminder replaced this missed reminder.',
    ALREADY_CAPTURED: `This reminder was already ${mailCaptured()}.`,
    CONFIG_SUPERSEDED: 'A newer company rule replaced this unsent schedule.',
    INVOICE_NOT_OPEN: 'The invoice was paid or closed before this email was sent.',
    REMINDERS_TURNED_OFF: 'The client turned invoice reminders off.',
  };
  return labels[reason] || readableCode(reason);
}

function readableCode(value: string) {
  return /^[A-Z0-9_]+$/.test(value)
    ? value
        .replaceAll('_', ' ')
        .toLowerCase()
        .replace(/^./, (letter) => letter.toUpperCase())
    : value;
}

/** Display a stored instant in its recorded zone, without calculating a schedule. */
export function reminderDateTime(instant: string | null | undefined, timeZone: string) {
  if (!instant) return 'Not scheduled';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(instant));
  } catch {
    return 'Date unavailable';
  }
}

/** A preview belongs to this exact candidate and document, never to later edits. */
export function reminderPreviewKey(rules: ReminderRules, kind: ReminderKind, documentId: string) {
  return JSON.stringify({ quoteRules: rules.quoteRules, invoiceRules: rules.invoiceRules, kind, documentId });
}
