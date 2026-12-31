// Bounces and complaints reported by Amazon SES, and the addresses Open Fieldwork no longer
// emails because of them. Pure helpers; the API decides what is suppressed (apps/api/src/communications/email-feedback.ts).
export type SuppressionReason = 'HARD_BOUNCE' | 'COMPLAINT';
export type FeedbackKind = 'BOUNCE' | 'COMPLAINT' | 'DELIVERY';
export type Suppression = {
  id: string;
  address: string;
  reason: SuppressionReason;
  detail: string | null;
  occurredAt: string;
  outboxEventId: string | null;
  createdAt: string;
  lifted: { at: string; by: string | null; reason: string | null } | null;
};
export type FeedbackEvent = {
  id: string;
  kind: FeedbackKind;
  detail: string | null;
  recipients: string[];
  occurredAt: string;
  receivedAt: string;
  outboxEventId: string | null;
};
export type EmailDeliverability = {
  feedback: {
    configured: boolean;
    topics: number;
    subscription: { state: 'CONFIRMED' | 'UNSUBSCRIBED' | string; at: string } | null;
  };
  suppressions: Suppression[];
  events: FeedbackEvent[];
};
/** A bounce or complaint shown on a client's Communication tab. */
export type CommunicationFeedback = {
  kind: 'BOUNCE' | 'COMPLAINT';
  detail: string | null;
  recipients: string[];
  occurredAt: string;
};

export const suppressionReasonLabels: Record<SuppressionReason, string> = {
  HARD_BOUNCE: 'Bounced',
  COMPLAINT: 'Marked as spam',
};

/** "PERMANENT/General" → "Permanent bounce (general)"; complaint types are named as the mailbox provider reported them. */
export function feedbackDetail(kind: string, detail: string | null) {
  if (kind === 'BOUNCE') {
    const [type = 'UNDETERMINED', sub] = (detail ?? '').split('/');
    const name = type === 'PERMANENT' ? 'Permanent bounce' : type === 'TRANSIENT' ? 'Temporary bounce' : 'Bounce';
    return sub ? `${name} (${sub.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()})` : name;
  }
  if (kind === 'COMPLAINT')
    return detail === 'not-spam'
      ? 'Reported as not spam'
      : `Spam complaint${detail && detail !== 'complaint' ? ` (${detail})` : ''}`;
  if (kind === 'DELIVERY') return 'Delivered to the mailbox server';
  return detail ?? kind;
}

/** What the Communication tab says about a bounce or complaint on one email. */
export function communicationFeedbackNote(entries: CommunicationFeedback[] | undefined) {
  if (!entries?.length) return null;
  return entries
    .map((entry) => `${feedbackDetail(entry.kind, entry.detail)}: ${entry.recipients.join(', ') || 'a recipient'}`)
    .join(' · ');
}

/** Addresses the mail server refused while the others got the email. */
export function refusedNote(addresses: string[] | undefined) {
  if (!addresses?.length) return null;
  return `Not delivered to ${addresses.join(', ')}: the mail server refused ${addresses.length === 1 ? 'this address' : 'these addresses'}. Check ${addresses.length === 1 ? 'it' : 'them'} on the client.`;
}

/** Delivery errors that need words rather than a code. */
export function communicationErrorText(code: string | null) {
  if (code === 'RECIPIENT_SUPPRESSED')
    return 'Not sent: every recipient bounced or complained earlier. An administrator can allow the address again in Settings → Email replies and delivery, then retry.';
  if (code === 'RECIPIENT_NOT_ALLOWED')
    return 'Not sent: the recipient is outside the email domains allowed for testing.';
  if (code === 'RELAY_RECIPIENT_NOT_ACCEPTED' || code === 'LOCAL_RECIPIENT_NOT_ACCEPTED')
    return 'Not sent: the mail server refused every recipient. Check the addresses, then retry.';
  if (code === 'DELIVERED_NOT_RECORDED')
    return 'Sent, but Open Fieldwork could not record it. Check with the recipient before retrying, or it may arrive twice.';
  return code;
}

/** The setup line for administrators: where feedback stands. */
export function feedbackSetup(data: EmailDeliverability['feedback']) {
  if (!data.configured)
    return 'Bounce and complaint reports are not set up yet. Until they are, addresses that bounce keep being emailed. The server needs SES_FEEDBACK_TOPIC_ARNS (see docs/features/email-feedback.md).';
  const topics = `${data.topics} SNS topic${data.topics === 1 ? '' : 's'}`;
  if (!data.subscription) return `Listening on ${topics}; no subscription has been confirmed yet.`;
  return data.subscription.state === 'CONFIRMED'
    ? `Listening on ${topics}; the subscription is confirmed.`
    : `Listening on ${topics}, but the subscription was removed at SNS. Subscribe this server again.`;
}
