/**
 * How email leaves this Open Fieldwork installation, from the session (`auth/me` mailDelivery): the local test
 * mailbox (Mailpit, development), the company's SMTP relay (Amazon SES in production), or not set up. Screens
 * describe what happens to a message with these phrases instead of always saying "local test mailbox". Local wording
 * is unchanged.
 */
export type MailDelivery = 'LOCAL_MAILPIT' | 'SMTP_RELAY' | 'DISABLED';
let active: MailDelivery = 'LOCAL_MAILPIT';

export function setMailDelivery(mode?: string | null) {
  active = mode === 'SMTP_RELAY' || mode === 'DISABLED' ? mode : 'LOCAL_MAILPIT';
}
export const getMailDelivery = () => active;
const pick = (mode: MailDelivery, local: string, relay: string, off: string) =>
  mode === 'SMTP_RELAY' ? relay : mode === 'DISABLED' ? off : local;

/** "queued for the local test mailbox" · "queued to send" · "queued; email is not set up yet". */
export const mailQueued = (mode = active) =>
  pick(mode, 'queued for the local test mailbox', 'queued to send', 'queued; email is not set up yet');
/** A sentence after "queued" (with its leading space): " It is not delivered to the client." · "" · " Nothing is sent until email is set up." */
export const mailNotDelivered = (who = 'client', mode = active) =>
  pick(mode, ` It is not delivered to the ${who}.`, '', ' Nothing is sent until email is set up.');
/** In brackets after a message (with its leading space): " (local test mailbox only)" · "" · " (email is not set up yet)". */
export const mailOnly = (mode = active) => pick(mode, ' (local test mailbox only)', '', ' (email is not set up yet)');
/** How a message travels: "through the local test mailbox" · "by email" · "by email once it is set up". */
export const mailVia = (mode = active) =>
  pick(mode, 'through the local test mailbox', 'by email', 'by email once it is set up');
/** Where queued messages end up, as a sentence. */
export const mailWhere = (mode = active) =>
  pick(
    mode,
    'In local development they are captured in the test mailbox and never reach real clients.',
    'They are sent through your email provider.',
    'Email is not set up yet, so they wait until it is.',
  );
/** The reminders' word for delivering a message: "local capture" · "sending" · "sending". */
export const mailCapture = (mode = active) => pick(mode, 'local capture', 'sending', 'sending');
/** A delivered message: "captured locally" · "sent" · "sent". */
export const mailCaptured = (mode = active) => pick(mode, 'captured locally', 'sent', 'sent');
/** Where a document's message is queued: "for the local test mailbox" · "to send to the client" · "to send once email is set up". */
export const mailFor = (mode = active) =>
  pick(mode, 'for the local test mailbox', 'to send to the client', 'to send once email is set up');
/** "queued for <to> in the local test mailbox" · "queued to send to <to>" · "queued for <to>; email is not set up yet". */
export const mailQueuedTo = (to: string, mode = active) =>
  pick(
    mode,
    `queued for ${to} in the local test mailbox`,
    `queued to send to ${to}`,
    `queued for ${to}; email is not set up yet`,
  );
