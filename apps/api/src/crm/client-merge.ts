import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { Actor } from '../common/access';
import { record } from '../common/prisma';
import { id } from '../common/validation';
import { mergedOtherMethods } from './contact-methods';

type Tx = Prisma.TransactionClient;

/**
 * Everything of the secondary client moves to the primary client, which survives; the secondary is deleted. The
 * primary's values win, its empty ones take the secondary's, a different email or phone of the secondary is kept as a
 * contact, and different internal notes are kept as a client note. The secondary's client hub links stop working.
 * Merges are permanent. Requests, quotes, jobs, invoices, deposits, payments, notes, files and treatments keep their
 * client by design; the merge is their one sanctioned exception (migration 070: fieldwork.client_merge names this
 * move, inside this transaction).
 */
export const mergeInput = z.object({ secondaryClientId: id }).strict();

/** Records that name a client, moved in this order (properties first, so work keeps a property of its own client). */
const movedTables = [
  'Property',
  'ServiceRequest',
  'Quote',
  'Job',
  'Invoice',
  'InvoiceJob',
  'InvoiceDeliveryItem',
  'Deposit',
  'DepositApplication',
  // After the invoices, quotes and deposits: an online payment always has its document's client.
  'OnlinePayment',
  'ClientPayment',
  'ChemicalTreatment',
  'Note',
  'Attachment',
  'ClientContact',
  'ClientInitialBalance',
  'ScheduleTask',
  'LegalAcknowledgment',
] as const;
const clientFields = {
  id: true,
  name: true,
  email: true,
  phone: true,
  phoneType: true,
  phoneReceivesMessages: true,
  emailType: true,
  archived: true,
  quoteFollowupsEnabled: true,
  invoiceRemindersEnabled: true,
  appointmentRemindersEnabled: true,
  jobFollowUpsEnabled: true,
  otherPhones: true,
  otherEmails: true,
  billingAddress: true,
  notes: true,
  leadSourceId: true,
  utmSource: true,
  utmMedium: true,
  utmCampaign: true,
  utmTerm: true,
  utmContent: true,
  leadSource: { select: { name: true } },
  contacts: { select: { email: true, phone: true } },
} as const;
type MergeClient = Prisma.ClientGetPayload<{ select: typeof clientFields }>;

const same = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
const digits = (value: string | null | undefined) => (value ?? '').replace(/\D/g, '');
/** What the primary takes from the secondary: empty fields filled, a different email or phone kept as a contact and different internal notes kept as a note. */
type Utm = Pick<MergeClient, 'utmSource' | 'utmMedium' | 'utmCampaign' | 'utmTerm' | 'utmContent'>;
const utmKeys = ['utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent'] as const;
export function mergedFields(
  primary: Pick<MergeClient, 'email' | 'phone' | 'billingAddress' | 'notes' | 'leadSourceId' | 'contacts'> &
    Partial<Utm> & { otherPhones?: unknown; otherEmails?: unknown },
  secondary: Pick<MergeClient, 'email' | 'phone' | 'billingAddress' | 'notes' | 'leadSourceId'> & Partial<Utm>,
) {
  const fill: { email?: string; phone?: string; billingAddress?: string; notes?: string; leadSourceId?: string } & {
    [key in (typeof utmKeys)[number]]?: string;
  } = {};
  if (!primary.email && secondary.email) fill.email = secondary.email;
  if (!primary.phone && secondary.phone) fill.phone = secondary.phone;
  if (!primary.billingAddress && secondary.billingAddress) fill.billingAddress = secondary.billingAddress;
  if (!primary.notes?.trim() && secondary.notes?.trim()) fill.notes = secondary.notes;
  if (!primary.leadSourceId && secondary.leadSourceId) fill.leadSourceId = secondary.leadSourceId;
  // A primary with no link tags takes the secondary's, together (they describe one first visit).
  if (utmKeys.every((key) => !primary[key]) && utmKeys.some((key) => secondary[key]))
    for (const key of utmKeys) if (secondary[key]) fill[key] = secondary[key]!;
  // The primary's other phones and emails count as known too.
  const knownEmails = [
    primary.email,
    ...primary.contacts.map((contact) => contact.email),
    ...((primary.otherEmails as { address: string }[] | undefined) ?? []).map((row) => row.address),
  ];
  const knownPhones = [
    primary.phone,
    ...primary.contacts.map((contact) => contact.phone),
    ...((primary.otherPhones as { number: string }[] | undefined) ?? []).map((row) => row.number),
  ]
    .map(digits)
    .filter(Boolean);
  const contactEmail =
    secondary.email && !fill.email && !knownEmails.some((email) => same(email, secondary.email))
      ? secondary.email
      : null;
  const contactPhone =
    secondary.phone && !fill.phone && !knownPhones.includes(digits(secondary.phone)) ? secondary.phone : null;
  const keptNotes =
    !fill.notes && secondary.notes?.trim() && secondary.notes.trim() !== primary.notes?.trim()
      ? secondary.notes.trim()
      : null;
  return {
    fill,
    contact: contactEmail || contactPhone ? { email: contactEmail, phone: contactPhone } : null,
    keptNotes,
  };
}

const emailSwitches = [
  'quoteFollowupsEnabled',
  'invoiceRemindersEnabled',
  'appointmentRemindersEnabled',
  'jobFollowUpsEnabled',
] as const;
/** The emails the secondary's address does not want, as the values to store wherever the merged client has that address. */
export function optedOut(secondary: Pick<MergeClient, 'email' | (typeof emailSwitches)[number]>) {
  const off: { [key in (typeof emailSwitches)[number]]?: false } = {};
  if (secondary.email) for (const key of emailSwitches) if (!secondary[key]) off[key] = false;
  return off;
}

/** The client named in the path, before anything else is read: another company's client is 404, not a validation error. */
export async function requireMergeClient(tx: Tx, companyId: string, clientId: string) {
  if (!(await tx.client.count({ where: { id: clientId, companyId } }))) throw new NotFoundException('Client not found');
}

async function pair(tx: Tx, companyId: string, primaryId: string, secondaryId: string) {
  if (primaryId === secondaryId) throw new BadRequestException('Choose two different clients to merge');
  const [primary, secondary] = await Promise.all([
    tx.client.findFirst({ where: { id: primaryId, companyId }, select: clientFields }),
    tx.client.findFirst({ where: { id: secondaryId, companyId }, select: clientFields }),
  ]);
  if (!primary || !secondary) throw new NotFoundException('Client not found');
  return { primary, secondary };
}

/** The confirmation screen: what moves to the primary client, what it fills and what stops (client hub links). */
export async function mergePreview(tx: Tx, companyId: string, primaryId: string, secondaryId: string) {
  const { primary, secondary } = await pair(tx, companyId, primaryId, secondaryId);
  const where = { companyId, clientId: secondaryId };
  const [
    properties,
    requests,
    quotes,
    jobs,
    invoices,
    payments,
    deposits,
    initialBalances,
    chemicalTreatments,
    notes,
    files,
    contacts,
    tags,
    customFields,
    messages,
    portalLinks,
    tasks,
  ] = await Promise.all([
    tx.property.count({ where }),
    tx.serviceRequest.count({ where }),
    tx.quote.count({ where }),
    tx.job.count({ where }),
    tx.invoice.count({ where }),
    tx.clientPayment.count({ where }),
    tx.deposit.count({ where }),
    tx.clientInitialBalance.count({ where: { ...where, removedAt: null } }),
    tx.chemicalTreatment.count({ where }),
    tx.note.count({ where: { ...where, deletedAt: null } }),
    tx.attachment.count({ where: { companyId, clientId: secondaryId, status: 'READY', removedAt: null } }),
    tx.clientContact.count({ where }),
    tx.clientTag.count({ where: { clientId: secondaryId } }),
    tx.customFieldValue.count({ where: { companyId, entityType: 'CLIENT', entityId: secondaryId } }),
    tx.outboxEvent.count({ where: { companyId, payload: { path: ['clientId'], equals: secondaryId } } }),
    tx.portalAccess.count({ where: { ...where, revokedAt: null, expiresAt: { gt: new Date() } } }),
    tx.scheduleTask.count({ where }),
  ]);
  const { fill, contact, keptNotes } = mergedFields(primary, secondary);
  return {
    primary: { id: primary.id, name: primary.name },
    secondary: { id: secondary.id, name: secondary.name },
    moves: {
      properties,
      requests,
      quotes,
      jobs,
      invoices,
      payments,
      deposits,
      initialBalances,
      chemicalTreatments,
      notes,
      files,
      contacts,
      tags,
      customFields,
      messages,
      tasks,
    },
    fills: Object.keys(fill),
    keepsAsContact: contact,
    keepsNotesAsNote: !!keptNotes,
    portalLinksStopped: portalLinks,
  };
}

/** Merge the secondary client into the primary one, in one transaction. */
export async function mergeClients(tx: Tx, actor: Actor, primaryId: string, secondaryId: string) {
  const companyId = actor.companyId;
  await tx.$queryRaw`SELECT id FROM "Client" WHERE "companyId" = ${companyId} AND id IN (${primaryId}, ${secondaryId}) FOR UPDATE`;
  const preview = await mergePreview(tx, companyId, primaryId, secondaryId);
  const { primary, secondary } = await pair(tx, companyId, primaryId, secondaryId);
  // Migration 070: the guards let rows move from this secondary to this primary, with nothing else changed, in this transaction.
  await tx.$queryRaw`SELECT set_config('fieldwork.client_merge', ${`${secondaryId}>${primaryId}`}, true)`;
  await tx.$executeRawUnsafe('SET CONSTRAINTS ALL DEFERRED');
  for (const table of movedTables)
    await tx.$executeRawUnsafe(
      `UPDATE "${table}" SET "clientId" = $1 WHERE "clientId" = $2 AND "companyId" = $3`,
      primaryId,
      secondaryId,
      companyId,
    );
  // Tags and client custom fields: combined, the primary's values winning.
  await tx.$executeRaw`INSERT INTO "ClientTag" ("companyId", "clientId", "tagId") SELECT "companyId", ${primaryId}, "tagId" FROM "ClientTag" WHERE "clientId" = ${secondaryId} ON CONFLICT DO NOTHING`;
  await tx.clientTag.deleteMany({ where: { clientId: secondaryId } });
  await tx.$executeRaw`UPDATE "CustomFieldValue" SET "entityId" = ${primaryId} WHERE "companyId" = ${companyId} AND "entityType" = 'CLIENT' AND "entityId" = ${secondaryId} AND "fieldId" NOT IN (SELECT "fieldId" FROM "CustomFieldValue" WHERE "companyId" = ${companyId} AND "entityType" = 'CLIENT' AND "entityId" = ${primaryId})`;
  await tx.customFieldValue.deleteMany({ where: { companyId, entityType: 'CLIENT', entityId: secondaryId } });
  // Communications: messages sent to the secondary client (statements, general and login emails) now belong to the primary.
  await tx.$executeRaw`UPDATE "OutboxEvent" SET payload = jsonb_set(payload, '{clientId}', to_jsonb(${primaryId}::text)) WHERE "companyId" = ${companyId} AND payload->>'clientId' = ${secondaryId}`;
  // Client hub: the secondary's links stop working (kept, revoked, for accepted quotes that name them).
  await tx.$executeRaw`UPDATE "PortalAccess" SET "clientId" = ${primaryId}, "revokedAt" = coalesce("revokedAt", now()) WHERE "companyId" = ${companyId} AND "clientId" = ${secondaryId}`;
  const { fill, contact, keptNotes: notesKept } = mergedFields(primary, secondary);
  // The secondary's other phones and emails join the primary's.
  const others = mergedOtherMethods(
    { ...primary, ...fill },
    secondary,
    [...primary.contacts.map((row) => row.phone), contact?.phone ?? null],
    [...primary.contacts.map((row) => row.email), contact?.email ?? null],
  );
  const keptNotes = [notesKept, ...(others?.overflow ?? [])].filter(Boolean).join('\n') || null;
  const off = optedOut(secondary);
  // Work of a client who is not archived never ends up on an archived one.
  const reactivated = primary.archived && !secondary.archived;
  await tx.client.update({
    where: { id: primaryId },
    data: {
      ...fill,
      ...(fill.email ? { emailType: secondary.emailType } : {}),
      ...(fill.phone ? { phoneType: secondary.phoneType, phoneReceivesMessages: secondary.phoneReceivesMessages } : {}),
      ...(fill.email || same(primary.email, secondary.email) ? off : {}),
      ...(others?.data ?? {}),
      ...(reactivated ? { archived: false, archivedAt: null } : {}),
    },
  });
  if (contact)
    await tx.clientContact.create({
      data: {
        companyId,
        clientId: primaryId,
        name: secondary.name,
        role: 'Merged contact details',
        email: contact.email,
        phone: contact.phone,
      },
    });
  if (Object.keys(off).length) {
    const contacts = await tx.clientContact.findMany({
      where: { companyId, clientId: primaryId },
      select: { id: true, email: true },
    });
    const sameAddress = contacts.filter((row) => same(row.email, secondary.email)).map((row) => row.id);
    await tx.clientContact.updateMany({ where: { companyId, id: { in: sameAddress } }, data: off });
  }
  if (keptNotes)
    await tx.note.create({
      data: {
        companyId,
        clientId: primaryId,
        authorId: actor.id,
        body: `Internal notes of ${secondary.name}, merged into this client:\n${keptNotes}`.slice(0, 10000),
        linked: false,
        linkedTo: [],
      },
    });
  await tx.client.delete({ where: { id: secondaryId } });
  await record(tx, actor, 'client.deleted', 'client', secondaryId, {
    name: secondary.name,
    mergedInto: primaryId,
    mergedIntoName: primary.name,
  });
  if (reactivated) await record(tx, actor, 'client.reactivated', 'client', primaryId, { reason: 'MERGE' });
  await record(tx, actor, 'client.merged', 'client', primaryId, {
    secondaryClientId: secondaryId,
    secondaryName: secondary.name,
    moved: preview.moves,
    filled: preview.fills,
    keptAsContact: !!contact,
    keptOtherPhonesAndEmails: others?.added ?? 0,
    keptNotesAsNote: !!keptNotes,
    emailsKeptOff: Object.keys(off),
    portalLinksStopped: preview.portalLinksStopped,
  });
  return { id: primaryId, mergedClientId: secondaryId, moved: preview.moves, filled: preview.fills };
}
