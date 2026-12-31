# Follow-ups and invoice reminders

Quote follow-ups and invoice payment reminders are automatic emails sent after a quote or invoice goes out, on a schedule the company configures. Each document has an episode of up to two stable reminder slots that can be paused, canceled or sent early.

Routes use `/api/v1`.

- **Access:** field users get 403. Office users need the client communications permission to see, cancel or send reminders, and the quote or invoice Edit level to pause them. Only administrators change the settings ([permissions.md](permissions.md)).
- **Mail:** reminders go out through the configured mail mode ([mail-delivery.md](mail-delivery.md)). `adapter` is `DISABLED`, `LOCAL_MAILPIT` or `SMTP_RELAY` (an SMTP relay or Amazon SES).
- **Delivered states:** `DELIVERED_LOCAL` means the local test mailbox captured the message. `DELIVERED` means the mail provider accepted it.

## Settings and templates

`GET /reminder-settings` returns:

```ts
type Kind = 'QUOTE' | 'INVOICE';
type QuoteRule = { slot: 1 | 2; enabled: boolean; daysAfter: number; subject: string; body: string };
type InvoiceRule = QuoteRule & { localTime: string }; // HH:mm
type Rules = { quoteRules: QuoteRule[]; invoiceRules: InvoiceRule[] };
type Settings = Rules & {
  version: number;
  timeZone: string;
  adapter: 'DISABLED' | 'LOCAL_MAILPIT' | 'SMTP_RELAY';
  tokens: string[];
  tokensByKind: { QUOTE: string[]; INVOICE: string[] };
  reconciliation: { pending: boolean; version: number; cursor: string | null };
  capabilities: { canEdit: boolean };
};
```

- **Slots:** each kind has exactly two slots, 1 and 2. All rules start disabled. The default offsets are 2 and 5 days for quotes, and 0 and 3 days at 08:00 for invoices.
- **Days:** 0–90 inclusive. Enabled rules of the same kind must have different days.
- **Text:** `subject` is 1–200 characters on one line; `body` is 1–5000 characters. Both are plain text with variables.
- **Variables for both kinds:** `{{company_name}}`, `{{client_name}}`, `{{document_number}}`, `{{document_total}}`, `{{balance}}` and `{{due_date}}`. Unknown or malformed variables are refused. Money is formatted in the company currency, and a quote's balance equals its total. A missing due date reads "Not set", and an invoice without one gets no reminders.

**More variables:**

- **Both kinds:** `{{client_first_name}}` (the client's first name, else the client name), `{{document_title}}`, `{{company_phone}}` (empty without one) and `{{current_date}}` (the company-local date the message is filled).
- **Quotes only:** `{{days_since_sent}}`: whole local days since the quote's sent date.
- **Invoices only:** `{{days_overdue}}` (whole local days past the due date, 0 when not overdue) and `{{sent_date}}` (the issued date, else "Not sent").
- **Validation:** a variable of the other kind is refused (400 "<name> is not available for quote follow-ups" or "… invoice reminders"). `tokensByKind` lists each kind's own variables, and the settings dialog shows them.
- **Not offered:** the client's account balance, a client hub link (which would hand out portal access) and other client details.
- Tests: `tests/integration/reminders.test.mjs`.

`PATCH /reminder-settings` (administrators) takes `{version, ...Rules}` and returns Settings.

- The latest `version` is always required, even when nothing changes.
- A saved change raises the version and starts reconciliation (see [below](#time-delivery-and-reconciliation-policies)). A change of the company time zone does the same.
- Changes affect future unsent reminders only. Dates that are already past when a rule is enabled or edited are skipped, and a slot that was sent never repeats.

`POST /reminder-settings/preview` takes `{...Rules, kind, documentId}` and returns `{kind,documentId,timeZone,subjectPreview:[{slot,subject,body,dueAt:string|null,dueLocal:string|null,reasons:string[]}],recipients:Recipient[],legacy:boolean}`. It checks the whole set of rules and the document, and creates nothing. The caller cannot supply a clock or recipients.

## Original sends and recipient preferences

Sending a quote, sending it again, and issuing an invoice each start a **send episode**. The episode stores the billing recipients the email was sent to (identity, name and address).

- **Who gets the original:** these pinned recipients, as long as they are still active billing recipients for the property with the same address. A new or changed address never joins silently.
- **When reminders start:** only after the original email is delivered.
- **Changes for one email:** the sender may leave people out of the original (they are not pinned) and add other addresses for it alone (`otherTo`, never reminded). "Send me a copy" is a blind copy of the original only (see [email-recipients.md](email-recipients.md)). An original sent only to added addresses has no accepted recipient, so its reminders end as `ORIGINAL_RECIPIENTS_EMPTY`.
- **Limit:** at most 100 distinct billing recipients. A longer list refuses the send with 400, and nothing is saved.
- **No email address:** a quote or invoice can still be marked as sent with nobody to email. The episode keeps an empty recipient list and reports `ORIGINAL_RECIPIENTS_EMPTY`: there are no reminders, and `canRetryOriginal` is false. Adding an address later does not change that episode.
- **New episodes:** sending a quote again after changes were requested creates a new episode and cancels the old unsent reminders. Repeating an invoice issue returns the existing invoice and episode. Emailing an issued invoice again ([invoice-delivery.md](invoice-delivery.md)) does not start an episode.
- **No episode:** a document without one reports `NO_SEND_EPISODE` and `legacy: true`, and gets no reminders.

Client and contact create and edit inputs take `quoteFollowupsEnabled?:boolean` and `invoiceRemindersEnabled?:boolean`, default true, and responses include both. A reminder goes to the people who received the original and who still:

- have that kind of reminder turned on;
- are active billing recipients for the document's property;
- have the same address (and, for a contact, the same contact record).

New contacts and replacement addresses are not included. All of this is checked again before every delivery attempt and retry.

```ts
type Recipient = { source: 'PRIMARY' | 'CONTACT'; contactId?: string; name: string; email: string };
type State =
  'SCHEDULED' | 'QUEUED' | 'DELIVERED_LOCAL' | 'DELIVERED' | 'FAILED' | 'NEEDS_CONFIGURATION' | 'CANCELED' | 'SKIPPED';
type Occurrence = {
  id: string;
  version: number;
  kind: Kind;
  documentId: string;
  documentNumber: number;
  episodeId: string;
  slot: 1 | 2;
  configVersion: number;
  dueAt: string;
  dueLocal: string;
  timeZone: string;
  state: State;
  reason: string | null;
  userCanceled: boolean;
  outboxId: string | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
  rule: QuoteRule | InvoiceRule;
  capabilities: { canCancel: boolean; canSendNow: boolean; canRetry: boolean };
  reasons: string[];
};
type Attempt = {
  id: string;
  occurrenceId: string;
  outboxId: string;
  authorizedAt: string;
  finishedAt: string | null;
  recipients: Recipient[];
  subject: string;
  body: string;
  documentStatus: string;
  balanceCents: number;
  result: 'AUTHORIZED' | 'DELIVERED_LOCAL' | 'DELIVERED' | 'FAILED';
  error: string | null;
};
type Episode = {
  id: string;
  version: number;
  kind: Kind;
  documentId: string;
  requestedAt: string;
  timeZone: string;
  originalRecipients: Recipient[];
  acceptedRecipients: Recipient[] | null;
  capturedAt: string | null;
  originalOutboxId: string;
  originalDeliveryStatus: string;
  paused: boolean;
  supersededAt: string | null;
};
type Detail = {
  kind: Kind;
  documentId: string;
  legacy: boolean;
  episode: Episode | null;
  eligibleRecipients: Recipient[];
  occurrences: Occurrence[];
  attempts: Attempt[];
  capabilities: { canPause: boolean; canRetryOriginal: boolean };
  reasons: string[];
};
```

### Reading

`GET /quotes/:id/reminders` and `GET /invoices/:id/reminders` return Detail. `occurrences` and `attempts` include earlier episodes of the document; `episode` is the current one. Only `attempts` are evidence of a message; a planned occurrence is not. The message states amounts, so an attempt's `subject` and `body` are null for users without Show pricing.

- `originalRecipients` is who the original email was requested for.
- `acceptedRecipients` and `capturedAt` are saved when the mail adapter accepts the original, and name only the people it accepted. Reminders go to these people, filtered by their current settings. Someone removed before the original went out does not get this episode's reminders, even when made active again.

`GET /reminders` returns `{items:Occurrence[],total,limit,offset,hasMore}`, ordered by `dueAt` (newest first), then id. Follow-ups of quotes or invoices the user may not view are left out. Optional filters:

- `kind`, and `documentId` (which needs `kind`);
- `state`;
- `from` and `to`: UTC due times, both or neither, at most 366 days apart;
- `limit` (default 50, at most 100) and `offset` (default 0, at most 1000000).

### Pausing

`PATCH /quotes/:id/reminders` and `PATCH /invoices/:id/reminders` take `{version, paused:boolean}`, where `version` is the episode's, and return Detail. Pausing cancels unsent reminders. Resuming schedules only slots that are still in the future; canceled and sent slots do not return. A document without an episode is 409, and an earlier episode cannot be changed.

### Canceling

`POST /reminders/:id/cancel` takes `{version, reason}` (reason 1–1000 characters) and returns Occurrence. It cancels that slot for good, including a queued or failed one: no settings change, resume or retry brings it back. A delivered reminder, or one being sent at that moment, is 409. Nothing is deleted.

### Sending now

`POST /reminders/:id/send` takes `{version, idempotencyKey}` (key 8–150 characters) and returns `{occurrence:Occurrence,outboxId:string}`.

- It uses up the slot, so the reminder is not sent again on its schedule.
- The document, original delivery, preferences, settings and pause must all allow it. A quote follow-up can be sent before its due time; an invoice reminder only once the invoice's local due date is reached.
- Canceled, superseded, disabled and sent slots cannot be sent.
- The same key returns the first result. The same key with other input is 409.

### Retrying

`POST /communications/:id/retry` retries a failed reminder email. It checks every rule and recipient again, so a canceled, superseded, disabled or paused reminder stays unsent. A valid retry keeps the occurrence and its Message-ID, and records a new attempt.

## Time, delivery and reconciliation policies

**Due times:**

- Dates are counted in calendar days in the company time zone, never as fixed 24-hour periods.
- A quote follow-up is due at the local time of day the quote was last sent.
- An invoice reminder is due at the configured time, the configured number of days after the invoice's local due date.
- When clocks go back, the earlier of two equal local times is used. When clocks go forward, a time that does not exist moves to the first valid time after it.
- The UTC time, time zone and local label are stored.

**Eligible documents:** quotes awaiting a response, and issued or partly paid invoices with a balance once the local due date is reached.

**Reconciliation** recalculates future unsent reminders against the current settings and time zone. It works in batches and continues after a restart. Sent slots are not repeated.

**Missed reminders:** after an outage, only the newest slot that is already due is queued for each episode; older missed slots become SKIPPED with a reason. Enabling a rule, changing settings or resuming never sends reminders for dates already past.

**Delivery:**

1. One serializable transaction checks the document, episode, settings, cancellation, original delivery and recipients, then records the attempt with the message and balance.
2. The email is sent after that transaction commits. A change made before it stops the reminder; a change made after it cannot recall the message.
3. Delivery is at least once. A crash after the mail server accepts a message can send it again; the stable Message-ID identifies the repeat.
4. Every retry repeats the checks and uses the current balance.

Tests can inject a clock into the services. No route accepts one.

## Not supported

- Text messages.
- More than two reminders per quote or invoice. [Automations](automations.md) can add others.
- Client hub links in reminder messages.

## Collection follow-up closed

While an invoice's collection follow-up is closed (see [invoice-closure.md](invoice-closure.md#close-collection-follow-up)), its payment reminders are suppressed.

- Reconciliation gives the reason `FOLLOW_UP_CLOSED` (state CANCELED) after the superseded and ineligible-document reasons and before paused, so a closure on a paid invoice still reads as ineligible.
- The detail's `reasons` include `FOLLOW_UP_CLOSED`, and the send gate refuses a reminder for that reason.
- Closing and reopening work out the invoice's live episodes again in the same transaction. On reopen, slots still to come are SCHEDULED and slots whose time passed are SKIPPED `PAST_CONFIGURATION`.
- Quotes have no collection follow-up; their reminders are unaffected.
