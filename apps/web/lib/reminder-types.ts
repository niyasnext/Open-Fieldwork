export type ReminderKind = 'QUOTE' | 'INVOICE';
export type QuoteReminderRule = { slot: 1 | 2; enabled: boolean; daysAfter: number; subject: string; body: string };
export type InvoiceReminderRule = QuoteReminderRule & { localTime: string };
export type ReminderRules = { quoteRules: QuoteReminderRule[]; invoiceRules: InvoiceReminderRule[] };
export type ReminderSettings = ReminderRules & {
  version: number;
  timeZone: string;
  adapter: 'DISABLED' | 'LOCAL_MAILPIT' | 'SMTP_RELAY';
  tokens: string[];
  /** The variables each kind of follow-up may use. */
  tokensByKind?: Record<'QUOTE' | 'INVOICE', string[]>;
  reconciliation: { pending: boolean; version: number; cursor: string | null };
  capabilities: { canEdit: boolean };
};
export type ReminderRecipient = { source: 'PRIMARY' | 'CONTACT'; contactId?: string; name: string; email: string };
export type ReminderState =
  'SCHEDULED' | 'QUEUED' | 'DELIVERED_LOCAL' | 'DELIVERED' | 'FAILED' | 'NEEDS_CONFIGURATION' | 'CANCELED' | 'SKIPPED';
export type ReminderOccurrence = {
  id: string;
  version: number;
  kind: ReminderKind;
  documentId: string;
  documentNumber: number;
  episodeId: string;
  slot: 1 | 2;
  configVersion: number;
  dueAt: string;
  dueLocal: string;
  timeZone: string;
  state: ReminderState;
  reason: string | null;
  userCanceled: boolean;
  outboxId: string | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
  rule: QuoteReminderRule | InvoiceReminderRule;
  capabilities: { canCancel: boolean; canSendNow: boolean; canRetry: boolean };
  reasons: string[];
};
export type ReminderAttempt = {
  id: string;
  occurrenceId: string;
  outboxId: string;
  authorizedAt: string;
  finishedAt: string | null;
  recipients: ReminderRecipient[];
  /** Null without Show pricing: the message states amounts. */
  subject: string | null;
  body: string | null;
  documentStatus: string;
  balanceCents: number;
  result: 'AUTHORIZED' | 'DELIVERED_LOCAL' | 'DELIVERED' | 'FAILED';
  error: string | null;
};
export type ReminderEpisode = {
  id: string;
  version: number;
  kind: ReminderKind;
  documentId: string;
  requestedAt: string;
  timeZone: string;
  originalRecipients: ReminderRecipient[];
  acceptedRecipients: ReminderRecipient[] | null;
  capturedAt: string | null;
  originalOutboxId: string;
  originalDeliveryStatus: string;
  paused: boolean;
  supersededAt: string | null;
};
export type DocumentReminders = {
  kind: ReminderKind;
  documentId: string;
  legacy: boolean;
  episode: ReminderEpisode | null;
  eligibleRecipients: ReminderRecipient[];
  occurrences: ReminderOccurrence[];
  attempts: ReminderAttempt[];
  capabilities: { canPause: boolean; canRetryOriginal: boolean };
  reasons: string[];
};
export type ReminderPreview = {
  kind: ReminderKind;
  documentId: string;
  timeZone: string;
  subjectPreview: {
    slot: number;
    subject: string;
    body: string;
    dueAt: string | null;
    dueLocal: string | null;
    reasons: string[];
  }[];
  recipients: ReminderRecipient[];
  legacy: boolean;
};
