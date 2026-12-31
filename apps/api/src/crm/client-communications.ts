import { Prisma } from '@prisma/client';
import { seesPricing, viewsArea } from '../common/permissions';

/**
 * The emails Open Fieldwork queued for a client, resolved from each outbox event's quote, invoice, payment, request,
 * job, reminder or form. Staff notices (quote replies, new online requests and profit digests) are not client
 * communications and never match. A form report counts only when it was emailed to the client's or one of its
 * contacts' addresses. Client hub login emails and general emails name the client directly.
 */
export const COMMUNICATION_PAGE = 100;

export type CommunicationRow = {
  id: string;
  type: string;
  status: string;
  attempts: number;
  createdAt: Date;
  processedAt: Date | null;
  lastError: string | null;
  kind: string;
  entityId: string | null;
  number: number | null;
  title: string | null;
  subject: string | null;
  recipients: unknown;
  clientId: string;
  clientName: string;
  /** A copy of the email as sent is kept (migration 091). */
  hasCopy: boolean;
  /** Addresses the mail server refused while it took the email for the others. */
  refused?: unknown;
  /** The bounces and complaints Amazon SES reported for this email, oldest first. */
  feedback?: unknown;
};

type Actor = { role: string; companyId: string; permissions?: unknown };
/** The emails about records of areas that are off for this person, which every list leaves out. */
function hiddenCommunications(actor: Actor) {
  const off = {
    requests: !viewsArea(actor, 'requests'),
    quotes: !viewsArea(actor, 'quotes'),
    jobs: !viewsArea(actor, 'jobs'),
    invoices: !viewsArea(actor, 'invoices'),
  };
  const kinds = [
    ...(off.requests ? ['REQUEST'] : []),
    ...(off.quotes ? ['QUOTE'] : []),
    ...(off.jobs ? ['JOB'] : []),
    ...(off.invoices ? ['INVOICE', 'CLIENT_PAYMENT'] : []),
  ];
  // Emails that name only the client.
  const types = [
    ...(off.jobs ? ['chemical_treatment.email_requested'] : []),
    ...(off.invoices ? ['client.statement_requested', 'deposit.receipt_requested'] : []),
  ];
  return Prisma.sql`${kinds.length ? Prisma.sql`AND m.kind NOT IN (${Prisma.join(kinds)})` : Prisma.empty}
    ${types.length ? Prisma.sql`AND NOT (m.kind = 'CLIENT' AND e.type IN (${Prisma.join(types)}))` : Prisma.empty}`;
}
/** Quote, invoice, payment, deposit and statement emails state amounts: their text needs Show pricing. */
const statesAmounts = (row: Pick<CommunicationRow, 'kind' | 'type'>) =>
  ['QUOTE', 'INVOICE', 'CLIENT_PAYMENT'].includes(row.kind) ||
  ['client.statement_requested', 'deposit.receipt_requested'].includes(row.type);
export const readsText = (actor: Actor, row: Pick<CommunicationRow, 'kind' | 'type'>) =>
  seesPricing(actor) || !statesAmounts(row);

/** One client's messages (the Communication tab), or every client's in a window (the Client Communications report). */
export type CommunicationScope = { clientId?: string; window?: { gte: Date; lt: Date }; eventId?: string };
export function communicationsSql(
  actor: Actor,
  scope: CommunicationScope,
  options: { limit: number; sentOnly?: boolean },
) {
  const companyId = actor.companyId;
  // Sent through the local sandbox or accepted by the SMTP relay.
  const sent = options.sentOnly ? Prisma.sql`AND e.status IN ('DELIVERED_LOCAL', 'DELIVERED')` : Prisma.empty;
  const order = options.sentOnly
    ? Prisma.sql`e."processedAt" DESC NULLS LAST, e.id DESC`
    : Prisma.sql`e."createdAt" DESC, e.id DESC`;
  const only = scope.eventId ? Prisma.sql`AND e.id = ${scope.eventId}` : Prisma.empty;
  const window = scope.window
    ? Prisma.sql`AND e."createdAt" >= ${scope.window.gte} AND e."createdAt" < ${scope.window.lt}`
    : Prisma.empty;
  // Each branch names the message's client; with a client in scope it must be that one (static expressions only).
  const match = (expression: string) =>
    scope.clientId
      ? Prisma.sql`${Prisma.raw(expression)} = ${scope.clientId}`
      : Prisma.sql`${Prisma.raw(expression)} IS NOT NULL`;
  return Prisma.sql`
    SELECT e.id, e.type, e.status, e.attempts, e."createdAt", e."processedAt", e."lastError",
      m.kind, m."entityId", m.number, m.title, m.subject, COALESCE(m.recipients, sent_copy.recipients) AS recipients, m."clientId", cl.name AS "clientName",
      (sent_copy."outboxId" IS NOT NULL) AS "hasCopy", e.payload->'refusedRecipients' AS refused,
      (SELECT jsonb_agg(jsonb_build_object('kind', f.kind, 'detail', f.detail, 'recipients', to_jsonb(f.recipients),
          'occurredAt', to_char(f."occurredAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY f."occurredAt", f.id)
        FROM "EmailFeedbackEvent" f WHERE f."outboxEventId" = e.id AND f."companyId" = e."companyId" AND f.kind IN ('BOUNCE', 'COMPLAINT')) AS feedback
    FROM "OutboxEvent" e
    CROSS JOIN LATERAL (
      SELECT 'QUOTE'::text AS kind, q.id AS "entityId", q.number, q.title, NULL::text AS subject,
        -- The people the email was pinned to, then the addresses the sender added.
        CASE WHEN ep.id IS NOT NULL AND jsonb_typeof(e.payload->'otherTo') = 'array' THEN COALESCE(ep."acceptedRecipients", ep."originalRecipients") || (e.payload->'otherTo') ELSE COALESCE(ep."acceptedRecipients", ep."originalRecipients") END AS recipients, q."clientId" AS "clientId"
      FROM "Quote" q LEFT JOIN "ReminderEpisode" ep ON ep."originalOutboxId" = e.id
      WHERE e.type IN ('quote.send_requested', 'quote.approval_confirmation') AND q.id = e.payload->>'quoteId' AND ${match('q."clientId"')}
      UNION ALL
      SELECT 'INVOICE', i.id, i.number, i.title, NULL, CASE WHEN ep.id IS NOT NULL AND jsonb_typeof(e.payload->'otherTo') = 'array' THEN COALESCE(ep."acceptedRecipients", ep."originalRecipients") || (e.payload->'otherTo') ELSE COALESCE(ep."acceptedRecipients", ep."originalRecipients") END, i."clientId"
      FROM "Invoice" i LEFT JOIN "ReminderEpisode" ep ON ep."originalOutboxId" = e.id
      WHERE e.type IN ('invoice.send_requested', 'invoice.void_notice', 'payment.receipt_requested') AND i.id = e.payload->>'invoiceId' AND ${match('i."clientId"')}
      UNION ALL
      SELECT 'QUOTE', q.id, q.number, q.title, e.payload->>'subject', NULL, q."clientId"
      FROM "Quote" q WHERE e.type = 'automation.notify' AND e.payload->>'entity' = 'QUOTE' AND q.id = e.payload->>'entityId' AND ${match('q."clientId"')}
      UNION ALL
      SELECT 'INVOICE', i.id, i.number, i.title, e.payload->>'subject', NULL, i."clientId"
      FROM "Invoice" i WHERE e.type = 'automation.notify' AND e.payload->>'entity' = 'INVOICE' AND i.id = e.payload->>'entityId' AND ${match('i."clientId"')}
      UNION ALL
      SELECT 'CLIENT_PAYMENT', p.id, NULL, NULL, NULL, NULL, p."clientId"
      FROM "ClientPayment" p WHERE e.type = 'client_payment.receipt_requested' AND p.id = e.payload->>'clientPaymentId' AND ${match('p."clientId"')}
      UNION ALL
      SELECT 'CLIENT', NULL, NULL, NULL, NULL, CASE WHEN e.payload->>'email' IS NULL THEN NULL ELSE jsonb_build_array(e.payload->>'email') END, e.payload->>'clientId'
      WHERE e.type IN ('client.statement_requested', 'portal.login_email') AND ${match("e.payload->>'clientId'")}
      UNION ALL
      SELECT 'CLIENT', NULL, NULL, NULL, e.payload->>'subject', e.payload->'recipients', e.payload->>'clientId' WHERE e.type = 'client.general_email' AND ${match("e.payload->>'clientId'")}
      UNION ALL
      SELECT 'JOB', j.id, j.number, j.title, NULL, NULL, j."clientId"
      FROM "JobSignature" s JOIN "Job" j ON j.id = s."jobId"
      WHERE e.type = 'job.signature_copy' AND s.id = e.payload->>'signatureId' AND ${match('j."clientId"')}
      UNION ALL
      SELECT 'REQUEST', r.id, NULL, r.title, NULL, NULL, r."clientId"
      FROM "ServiceRequest" r WHERE e.type IN ('request.booking_confirmed', 'request.booking_declined', 'request.received_confirmation') AND r.id = e.payload->>'requestId' AND ${match('r."clientId"')}
      UNION ALL
      SELECT CASE WHEN ep."quoteId" IS NULL THEN 'INVOICE' ELSE 'QUOTE' END, COALESCE(q.id, i.id), COALESCE(q.number, i.number), COALESCE(q.title, i.title),
        attempt.subject, attempt.recipients, COALESCE(q."clientId", i."clientId")
      FROM "ReminderOccurrence" o JOIN "ReminderEpisode" ep ON ep.id = o."episodeId"
        LEFT JOIN "Quote" q ON q.id = ep."quoteId" LEFT JOIN "Invoice" i ON i.id = ep."invoiceId"
        LEFT JOIN LATERAL (SELECT a.subject, a.recipients FROM "ReminderAttempt" a WHERE a."outboxId" = e.id ORDER BY a."authorizedAt" DESC LIMIT 1) attempt ON true
      WHERE e.type = 'reminder.send_requested' AND o.id = e.payload->>'occurrenceId' AND ${match('COALESCE(q."clientId", i."clientId")')}
      UNION ALL
      SELECT CASE WHEN a."visitId" IS NULL THEN 'REQUEST' ELSE 'JOB' END, COALESCE(j.id, r.id), j.number, COALESCE(j.title, r.title), a.subject, a.recipients, COALESCE(j."clientId", r."clientId")
      FROM "AppointmentReminder" a
        LEFT JOIN "Visit" v ON v.id = a."visitId" LEFT JOIN "Job" j ON j.id = v."jobId"
        LEFT JOIN "RequestAssessment" ra ON ra.id = a."assessmentId" LEFT JOIN "ServiceRequest" r ON r.id = ra."requestId"
      WHERE e.type = 'appointment.reminder' AND a."outboxId" = e.id AND ${match('COALESCE(j."clientId", r."clientId")')}
      UNION ALL
      SELECT CASE WHEN j.id IS NULL THEN 'REQUEST' ELSE 'JOB' END, COALESCE(j.id, r.id), j.number, COALESCE(j.title, r.title), e.payload->>'subject',
        jsonb_build_array(e.payload->>'recipient'), COALESCE(j."clientId", r."clientId")
      FROM "ChecklistInstance" ci
        LEFT JOIN "Visit" v ON v.id = ci."visitId" LEFT JOIN "Job" j ON j.id = COALESCE(ci."jobId", v."jobId")
        LEFT JOIN "RequestAssessment" ra ON ra.id = ci."assessmentId" LEFT JOIN "ServiceRequest" r ON r.id = ra."requestId"
      WHERE e.type = 'checklist.email_requested' AND ci.id = e.payload->>'instanceId' AND ${match('COALESCE(j."clientId", r."clientId")')}
        AND lower(e.payload->>'recipient') IN (
          SELECT lower(c.email) FROM "Client" c WHERE c.id = COALESCE(j."clientId", r."clientId") AND c.email IS NOT NULL
          UNION SELECT lower(cc.email) FROM "ClientContact" cc WHERE cc."clientId" = COALESCE(j."clientId", r."clientId") AND cc.email IS NOT NULL)
      UNION ALL
      SELECT CASE WHEN j.id IS NULL THEN 'CLIENT' ELSE 'JOB' END, j.id, j.number, j.title, NULL, jsonb_build_array(e.payload->>'recipient'), t."clientId"
      FROM "ChemicalTreatment" t LEFT JOIN "Job" j ON j.id = t."jobId"
      WHERE e.type = 'chemical_treatment.email_requested' AND t.id = e.payload->>'treatmentId' AND ${match('t."clientId"')}
        AND lower(e.payload->>'recipient') IN (
          SELECT lower(c.email) FROM "Client" c WHERE c.id = t."clientId" AND c.email IS NOT NULL
          UNION SELECT lower(cc.email) FROM "ClientContact" cc WHERE cc."clientId" = t."clientId" AND cc.email IS NOT NULL)
      UNION ALL
      SELECT CASE WHEN q.id IS NULL THEN 'CLIENT' ELSE 'QUOTE' END, q.id, q.number, q.title, NULL, NULL, d."clientId"
      FROM "Deposit" d LEFT JOIN "Quote" q ON q.id = d."quoteId"
      WHERE e.type = 'deposit.receipt_requested' AND d.id = e.payload->>'depositId' AND ${match('d."clientId"')}
      UNION ALL
      SELECT 'JOB', j.id, j.number, j.title, NULL, NULL, j."clientId"
      FROM "JobFollowUp" f JOIN "Job" j ON j.id = f."jobId"
      WHERE e.type = 'job.follow_up' AND f."outboxId" = e.id AND ${match('j."clientId"')}
    ) m
    JOIN "Client" cl ON cl.id = m."clientId" AND cl."companyId" = ${companyId}
    -- The copy kept when it was sent (migration 091) gives its recipients when none were recorded otherwise.
    LEFT JOIN "SentEmail" sent_copy ON sent_copy."outboxId" = e.id AND sent_copy."companyId" = e."companyId"
    WHERE e."companyId" = ${companyId} ${sent} ${window} ${only} ${hiddenCommunications(actor)}
    ORDER BY ${order}
    LIMIT ${options.limit}`;
}

/** Recipients are stored as addresses or as {name, email} entries; the list shows the addresses. */
export function recipientEmails(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const emails = value.map((entry) =>
    typeof entry === 'string'
      ? entry
      : entry && typeof entry === 'object' && typeof (entry as { email?: unknown }).email === 'string'
        ? (entry as { email: string }).email
        : null,
  );
  return [...new Set(emails.filter((email): email is string => !!email))];
}

export function presentCommunication(actor: Actor, row: CommunicationRow) {
  const text = readsText(actor, row),
    refused = recipientEmails(row.refused);
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    attempts: row.attempts,
    createdAt: row.createdAt,
    processedAt: row.processedAt,
    error: ['FAILED', 'NEEDS_CONFIGURATION'].includes(row.status) ? row.lastError : null,
    cancelReason: row.status === 'CANCELED' ? row.lastError : null,
    reference: { kind: row.kind, id: row.entityId, number: row.number, title: row.title },
    subject: text ? row.subject : null,
    recipients: recipientEmails(row.recipients).filter((email) => !refused.includes(email)),
    refused,
    hasCopy: text && !!row.hasCopy,
    feedback: Array.isArray(row.feedback)
      ? (row.feedback as { kind: string; detail: string | null; recipients: string[]; occurredAt: string }[]).map(
          (entry) => ({
            kind: entry.kind,
            detail: entry.detail,
            recipients: entry.recipients,
            occurredAt: entry.occurredAt,
          }),
        )
      : [],
  };
}
