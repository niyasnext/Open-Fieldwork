import { OpenAPIObject } from '@nestjs/swagger';
import { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
const str: SchemaObject = { type: 'string' },
  bool: SchemaObject = { type: 'boolean' },
  int: SchemaObject = { type: 'integer' },
  date: SchemaObject = { ...str, format: 'date-time' };
const object = (properties: Record<string, SchemaObject>, required = Object.keys(properties)): SchemaObject => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const array = (items: SchemaObject): SchemaObject => ({ type: 'array', items });
const nullable = (item: SchemaObject): SchemaObject => ({ ...item, nullable: true });
const version = { ...int, minimum: 1 },
  slot = { ...int, enum: [1, 2] },
  kind = { ...str, enum: ['QUOTE', 'INVOICE'] };
const ruleFields = {
  slot,
  enabled: bool,
  daysAfter: { ...int, minimum: 0, maximum: 90 },
  subject: { ...str, minLength: 1, maxLength: 200, description: 'Plain text and whitelisted {{tokens}}; no CR/LF' },
  body: { ...str, minLength: 1, maxLength: 5000 },
};
const quoteRule = object(ruleFields),
  invoiceRule = object({ ...ruleFields, localTime: { ...str, pattern: '^(?:[01]\\d|2[0-3]):[0-5]\\d$' } });
const rules = {
  quoteRules: { ...array(quoteRule), minItems: 2, maxItems: 2 },
  invoiceRules: { ...array(invoiceRule), minItems: 2, maxItems: 2 },
};
const recipient = object(
  { source: { ...str, enum: ['PRIMARY', 'CONTACT'] }, contactId: str, name: str, email: { ...str, format: 'email' } },
  ['source', 'name', 'email'],
);
const state = {
  ...str,
  enum: ['SCHEDULED', 'QUEUED', 'DELIVERED_LOCAL', 'DELIVERED', 'FAILED', 'NEEDS_CONFIGURATION', 'CANCELED', 'SKIPPED'],
};
const occurrence = object({
  id: str,
  version,
  kind,
  documentId: str,
  documentNumber: int,
  episodeId: str,
  slot,
  configVersion: version,
  dueAt: date,
  dueLocal: str,
  timeZone: str,
  state,
  reason: nullable(str),
  userCanceled: bool,
  outboxId: nullable(str),
  createdAt: date,
  updatedAt: date,
  deliveredAt: nullable(date),
  rule: { oneOf: [quoteRule, invoiceRule] },
  capabilities: object({ canCancel: bool, canSendNow: bool, canRetry: bool }),
  reasons: array(str),
});
const episode = object({
  id: str,
  version,
  kind,
  documentId: str,
  requestedAt: date,
  timeZone: str,
  originalRecipients: array(recipient),
  acceptedRecipients: nullable(array(recipient)),
  capturedAt: nullable(date),
  originalOutboxId: str,
  originalDeliveryStatus: str,
  paused: bool,
  supersededAt: nullable(date),
});
const attempt = object({
  id: str,
  occurrenceId: str,
  outboxId: str,
  authorizedAt: date,
  finishedAt: nullable(date),
  recipients: array(recipient),
  subject: nullable(str),
  body: nullable(str),
  documentStatus: str,
  balanceCents: int,
  result: { ...str, enum: ['AUTHORIZED', 'DELIVERED_LOCAL', 'DELIVERED', 'FAILED'] },
  error: nullable(str),
});
const detail = object({
  kind,
  documentId: str,
  legacy: bool,
  episode: nullable(episode),
  eligibleRecipients: array(recipient),
  occurrences: array(occurrence),
  attempts: array(attempt),
  capabilities: object({ canPause: bool, canRetryOriginal: bool }),
  reasons: array(str),
});
const settings = object({
  ...rules,
  version,
  timeZone: str,
  adapter: { ...str, enum: ['DISABLED', 'LOCAL_MAILPIT', 'SMTP_RELAY'] },
  tokens: array(str),
  reconciliation: object({ pending: bool, version, cursor: nullable(str) }),
  capabilities: object({ canEdit: bool }),
});
export function addReminderContracts(document: OpenAPIObject) {
  const contracts: Record<string, { input?: SchemaObject; output: SchemaObject; description: string }> = {
    'get /reminder-settings': {
      output: settings,
      description:
        'OFFICE/ADMIN; exactly two stable slots per kind, disabled defaults. Recipient capture and final gate determine delivery eligibility.',
    },
    'patch /reminder-settings': {
      input: object({ version, ...rules }),
      output: settings,
      description:
        'ADMIN optimistic version update; durable bounded reconciliation replaces future unsent schedules. No legacy recipient backfill or newly enabled past-date catch-up.',
    },
    'post /reminder-settings/preview': {
      input: object({ ...rules, kind, documentId: str }),
      output: object({
        kind,
        documentId: str,
        timeZone: str,
        subjectPreview: array(
          object({
            slot,
            subject: str,
            body: str,
            dueAt: nullable(date),
            dueLocal: nullable(str),
            reasons: array(str),
          }),
        ),
        recipients: array(recipient),
        legacy: bool,
      }),
      description:
        'Read-only candidate-rule preview against a scoped document; server calendar/template/recipient logic, no supplied clock or recipient override.',
    },
    'get /reminders': {
      output: object({ items: array(occurrence), total: int, limit: int, offset: int, hasMore: bool }),
      description:
        'Company-scoped OFFICE/ADMIN schedule/history pagination; reasons are current eligibility, not claims of delivery.',
    },
    'post /reminders/{id}/cancel': {
      input: object({ version, reason: { ...str, minLength: 1, maxLength: 1000 } }),
      output: occurrence,
      description:
        'Permanently cancel this episode slot. In-flight authorized or delivered message cannot be recalled. Settings, resume and retry never revive user cancellation.',
    },
    'post /reminders/{id}/send': {
      input: object({ version, idempotencyKey: { ...str, minLength: 8, maxLength: 150 } }),
      output: object({ occurrence, outboxId: str }),
      description:
        'Explicit idempotent queue-now for eligible SCHEDULED slot; consumes the same slot and cannot cause a second scheduled dispatch. Original local capture required; invoice due date must be reached.',
    },
  };
  for (const plural of ['quotes', 'invoices']) {
    contracts[`get /${plural}/{id}/reminders`] = {
      output: detail,
      description:
        'Current send episode, requested versus actually accepted recipients, current eligible subset, retained occurrences and immutable attempt snapshots. Legacy absence explicit.',
    };
    contracts[`patch /${plural}/{id}/reminders`] = {
      input: object({ version, paused: bool }),
      output: detail,
      description:
        'Versioned current-episode pause/resume. Resume schedules future unsent slots only, preserving permanent cancellation and capture history.',
    };
  }
  for (const [key, contract] of Object.entries(contracts)) {
    const [method, path] = key.split(' '),
      operation = document.paths[`/api/v1${path}`]?.[method as 'get' | 'patch' | 'post'];
    if (!operation) continue;
    operation.description = contract.description;
    operation.security = [{ cookie: [] }];
    if (contract.input)
      operation.requestBody = { required: true, content: { 'application/json': { schema: contract.input } } };
    operation.responses[method === 'post' ? '201' : '200'] = {
      description: 'Success',
      content: { 'application/json': { schema: contract.output } },
    };
    for (const [status, description] of Object.entries({
      400: 'Invalid rule, token, date or query',
      401: 'Authentication required',
      403: 'Office/Admin role required',
      404: 'Scoped document or reminder unavailable',
      409: 'Stale version, ineligible state, canceled slot or retry conflict',
    }))
      operation.responses[status] = { description };
  }
  const list = document.paths['/api/v1/reminders']?.get;
  if (list)
    list.parameters = Object.entries({
      kind,
      documentId: str,
      state,
      from: date,
      to: date,
      limit: { ...int, minimum: 1, maximum: 100, default: 50 },
      offset: { ...int, minimum: 0, maximum: 1000000, default: 0 },
    }).map(([name, schema]) => ({ name, in: 'query', required: false, schema }));
  for (const name of ['ClientInput', 'ClientPatch', 'Client', 'ContactInput', 'ContactPatch', 'Contact']) {
    const schema = document.components?.schemas?.[name];
    if (schema && !('$ref' in schema))
      schema.properties = {
        ...schema.properties,
        quoteFollowupsEnabled: { ...bool, default: true },
        invoiceRemindersEnabled: { ...bool, default: true },
      };
  }
  const retry = document.paths['/api/v1/communications/{id}/retry']?.post;
  if (retry)
    retry.description =
      'OFFICE/ADMIN retry failed/unconfigured local communication. Reminder retries recheck current state, config, episode, original capture, cancellation and recipient preferences; they never revive canceled work.';
  return document;
}
