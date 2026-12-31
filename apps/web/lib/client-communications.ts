import type { CommunicationFeedback } from './email-deliverability';

/** The emails queued for one client (GET /clients/:id/communications). */
export type CommunicationReference = {
  kind: 'QUOTE' | 'INVOICE' | 'JOB' | 'REQUEST' | 'CLIENT_PAYMENT' | 'CLIENT';
  id: string | null;
  number: number | null;
  title: string | null;
};
export type Communication = {
  id: string;
  type: string;
  status: string;
  attempts: number;
  createdAt: string;
  processedAt: string | null;
  error: string | null;
  /** Why a cancelled email was not sent. */
  cancelReason?: string | null;
  reference: CommunicationReference;
  subject: string | null;
  recipients: string[];
  /** Addresses the mail server refused; the email went to the recipients. */
  refused?: string[];
  /** A copy of the email as sent is kept and can be viewed. */
  hasCopy?: boolean;
  /** Bounces and complaints Amazon SES reported for this email. */
  feedback?: CommunicationFeedback[];
};
export type ClientCommunications = { items: Communication[]; hasMore: boolean; lastSent: Communication | null };

function documentName(reference: CommunicationReference) {
  if (reference.kind === 'QUOTE') return `quote #${reference.number}`;
  if (reference.kind === 'INVOICE') return `invoice #${reference.number}`;
  if (reference.kind === 'JOB') return `job #${reference.number}`;
  if (reference.kind === 'REQUEST') return reference.title ? `request “${reference.title}”` : 'request';
  return '';
}
const capital = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** What the message was, named by the record it is about. */
export function communicationTitle(item: Communication) {
  const reference = item.reference,
    name = documentName(reference);
  switch (item.type) {
    case 'quote.send_requested':
      return `${capital(name)} sent`;
    case 'quote.approval_confirmation':
      return `${capital(name)} approval confirmation`;
    case 'invoice.send_requested':
      return `${capital(name)} sent`;
    case 'invoice.void_notice':
      return `${capital(name)} void notice`;
    case 'payment.receipt_requested':
      return `Payment receipt for ${name}`;
    case 'client_payment.receipt_requested':
      return 'Payment receipt';
    case 'deposit.receipt_requested':
      return reference.kind === 'QUOTE' ? `Deposit receipt for ${name}` : 'Deposit receipt';
    case 'job.follow_up':
      return `Follow-up for ${name}`;
    case 'client.statement_requested':
      return 'Account statement';
    case 'portal.login_email':
      return 'Client hub login email';
    case 'client.general_email':
      return 'Email';
    case 'job.signature_copy':
      return `Signed copy of ${name}`;
    case 'request.booking_confirmed':
      return 'Booking confirmation';
    case 'request.booking_declined':
      return 'Booking declined';
    case 'request.received_confirmation':
      return 'Request received';
    case 'reminder.send_requested':
      return `${capital(name)} follow-up`;
    case 'appointment.reminder':
      return reference.kind === 'JOB' ? `Visit reminder for ${name}` : 'Assessment reminder';
    case 'automation.notify':
      return `Automated message about ${name}`;
    case 'checklist.email_requested':
      return `Form report for ${name}`;
    default:
      return 'Email';
  }
}

/** The record the message is about, when it has a page. */
export function communicationHref(item: Communication) {
  const { kind, id } = item.reference;
  if (!id) return null;
  if (kind === 'QUOTE') return `/quotes/${id}`;
  if (kind === 'INVOICE') return `/invoices/${id}`;
  if (kind === 'JOB') return `/jobs/${id}`;
  if (kind === 'REQUEST') return `/requests/${id}`;
  return null;
}

/** A captured message is dated when it was captured; anything else when it was queued. */
export const communicationDate = (item: Communication) =>
  ['DELIVERED_LOCAL', 'DELIVERED'].includes(item.status) && item.processedAt ? item.processedAt : item.createdAt;
