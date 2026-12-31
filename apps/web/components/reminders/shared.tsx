'use client';

import { Mail } from 'lucide-react';
import type { ReminderRecipient } from '@/lib/reminder-types';
import { reminderReasonLabel, reminderStateLabel } from '@/lib/reminder-presentation';
import { getMailDelivery } from '@/lib/mail-delivery';

/** With the SMTP relay (MAIL_MODE=smtp) reminders are really sent, so the local-capture note gives way to that. */
export function LocalCaptureNotice({
  disabled = getMailDelivery() === 'DISABLED',
  relay = getMailDelivery() === 'SMTP_RELAY',
}: {
  disabled?: boolean;
  relay?: boolean;
}) {
  return (
    <p className="reminder-notice">
      <Mail size={16} aria-hidden="true" />
      <span>
        {disabled
          ? 'Email is not set up yet. Messages wait until it is.'
          : relay
            ? 'Messages are sent to clients through the company email relay.'
            : 'Messages are captured in the local test mailbox only. They are not delivered to clients.'}
      </span>
    </p>
  );
}

export function ReminderStatus({ state }: { state: string }) {
  const tone = ['DELIVERED_LOCAL', 'DELIVERED'].includes(state)
    ? 'green'
    : ['FAILED', 'NEEDS_CONFIGURATION'].includes(state)
      ? 'red'
      : ['SCHEDULED', 'QUEUED', 'PENDING', 'AUTHORIZED', 'PROCESSING'].includes(state)
        ? 'amber'
        : 'gray';
  return <span className={`badge ${tone}`}>{reminderStateLabel(state)}</span>;
}

export function ReminderReasons({ reasons }: { reasons: string[] }) {
  return reasons.length ? (
    <ul className="reminder-reasons">
      {[...new Set(reasons)].map((reason) => (
        <li key={reason}>{reminderReasonLabel(reason)}</li>
      ))}
    </ul>
  ) : null;
}

export function ReminderRecipients({
  recipients,
  emptyText = 'No recipients.',
}: {
  recipients: ReminderRecipient[];
  emptyText?: string;
}) {
  return recipients.length ? (
    <ul className="reminder-recipients">
      {recipients.map((recipient, index) => (
        <li key={`${recipient.source}:${recipient.contactId || recipient.email}:${index}`}>
          <strong>{recipient.name || recipient.email}</strong>
          <span>{recipient.email}</span>
          <small>{recipient.source === 'PRIMARY' ? 'Primary client address' : 'Client contact'}</small>
        </li>
      ))}
    </ul>
  ) : (
    <p className="reminder-help">{emptyText}</p>
  );
}

export function ReminderPreferenceFields({
  quoteEnabled = true,
  invoiceEnabled = true,
  appointmentEnabled = true,
  followUpEnabled = true,
}: {
  quoteEnabled?: boolean;
  invoiceEnabled?: boolean;
  appointmentEnabled?: boolean;
  followUpEnabled?: boolean;
}) {
  return (
    <fieldset className="reminder-preferences">
      <legend>Follow-up preferences for this recipient</legend>
      <p>
        These preferences apply when this address was an original recipient. They do not send a message or add a new
        address to an existing reminder.
      </p>
      <label className="inline-checkbox">
        <input type="checkbox" name="quoteFollowupsEnabled" defaultChecked={quoteEnabled} />
        Allow quote follow-ups
      </label>
      <label className="inline-checkbox">
        <input type="checkbox" name="invoiceRemindersEnabled" defaultChecked={invoiceEnabled} />
        Allow invoice payment reminders
      </label>
      <label className="inline-checkbox">
        <input type="checkbox" name="appointmentRemindersEnabled" defaultChecked={appointmentEnabled} />
        Allow upcoming assessment and visit reminders
      </label>
      {/* Job closure follow-ups */}
      <label className="inline-checkbox">
        <input type="checkbox" name="jobFollowUpsEnabled" defaultChecked={followUpEnabled} />
        Allow job follow-ups after the work
      </label>
    </fieldset>
  );
}
