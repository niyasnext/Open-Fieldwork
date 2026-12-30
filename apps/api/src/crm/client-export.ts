import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { id, parse } from '../common/validation';
import { customValueText } from '../operations/custom-fields';
import { titleLabels } from './client-names';
import { allEmails, allPhones } from './contact-methods';

type Tx = Prisma.TransactionClient;

/**
 * Administrators export the client list as CSV or vCard, all of it or only the clients that have every selected tag,
 * with tags, property addresses, contact details and custom fields. The file downloads at once, archived clients are
 * included and marked, and the CSV headings are the ones Open Fieldwork's client import recognises, one row per
 * property, so an export can be imported again.
 */
export const clientExportQuery = z.object({ tagIds: z.string().max(5100).optional() }).strict();
export const CLIENT_EXPORT_LIMIT = 10_000;

const exportSelect = Prisma.validator<Prisma.ClientSelect>()({
  id: true,
  name: true,
  title: true,
  firstName: true,
  lastName: true,
  companyName: true,
  companyNamePrimary: true,
  email: true,
  phone: true,
  phoneType: true,
  emailType: true,
  otherPhones: true,
  otherEmails: true,
  billingAddress: true,
  notes: true,
  archived: true,
  createdAt: true,
  quoteFollowupsEnabled: true,
  invoiceRemindersEnabled: true,
  appointmentRemindersEnabled: true,
  jobFollowUpsEnabled: true,
  leadSource: { select: { name: true } },
  tagLinks: { select: { tag: { select: { name: true } } } },
  properties: {
    select: { name: true, address: true, city: true, postalCode: true, accessNotes: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
});
export type ExportClient = Prisma.ClientGetPayload<{ select: typeof exportSelect }>;
export type ExportField = { id: string; name: string; valueType: string };

/** The clients to export: everyone, or the clients that have every selected tag. */
export async function exportedClients(tx: Tx, companyId: string, query: unknown) {
  const input = parse(clientExportQuery, query);
  const tagIds = input.tagIds
    ? parse(z.array(id).max(50), [
        ...new Set(
          input.tagIds
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean),
        ),
      ])
    : [];
  if (tagIds.length && (await tx.tag.count({ where: { companyId, id: { in: tagIds } } })) !== tagIds.length)
    throw new BadRequestException('Choose tags of this company');
  const where: Prisma.ClientWhereInput = {
    companyId,
    ...(tagIds.length ? { AND: tagIds.map((tagId) => ({ tagLinks: { some: { tagId } } })) } : {}),
  };
  const count = await tx.client.count({ where });
  if (count > CLIENT_EXPORT_LIMIT)
    throw new BadRequestException(
      `That is ${count.toLocaleString('en-US')} clients; choose tags to export at most ${CLIENT_EXPORT_LIMIT.toLocaleString('en-US')} at a time`,
    );
  const clients = await tx.client.findMany({ where, select: exportSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  const fields: ExportField[] = await tx.customField.findMany({
    where: { companyId, target: 'CLIENT', archivedAt: null },
    select: { id: true, name: true, valueType: true },
    orderBy: [{ position: 'asc' }, { name: 'asc' }],
  });
  const values = await tx.customFieldValue.findMany({
    where: {
      companyId,
      entityType: 'CLIENT',
      entityId: { in: clients.map((client) => client.id) },
      fieldId: { in: fields.map((field) => field.id) },
    },
    select: { entityId: true, fieldId: true, value: true },
  });
  const valueOf = new Map(values.map((row) => [`${row.entityId}:${row.fieldId}`, row.value]));
  return { tagIds, clients, fields, valueOf };
}

const flag = (value: boolean) => (value ? 'TRUE' : 'FALSE');
const tagNames = (client: ExportClient) =>
  client.tagLinks.map((link) => link.tag.name).sort((a, b) => a.localeCompare(b));
/** CSV headings, each one Open Fieldwork's client import matches to the same field (Created date is read but not imported). */
export const exportHeadings = [
  'Full name',
  'Title',
  'First name',
  'Last name',
  'Company name',
  'Is company?',
  'Email',
  'Main phone',
  'Mobile phone',
  'Home phone',
  'Work phone',
  'Fax',
  'Other phone',
  'Billing street',
  'Notes',
  'Tags',
  'Lead source',
  'Archived',
  'Quote follow-ups',
  'Invoice reminders',
  'Visit and assessment reminders',
  'Job follow-ups',
  'Created date',
  'Property name',
  'Street',
  'City',
  'Postal code',
  'Access notes',
];

/** The phone columns after Email, in heading order: Main, Mobile, Home, Work, Fax and Other phone. */
const exportPhoneTypes = [['MAIN'], ['MOBILE'], ['HOME'], ['WORK'], ['FAX'], ['OTHER']];

/** One row per property (a client without one gets a single row); client columns repeat, as the import expects. */
export function clientCsv(
  clients: ExportClient[],
  fields: ExportField[],
  valueOf: Map<string, unknown>,
  timeZone: string,
) {
  const created = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const header = [...exportHeadings, ...fields.map((field) => field.name)];
  const rows: unknown[][] = [];
  for (const client of clients) {
    // The name parts (empty for a client with a single name); the import keeps them when they make the full name.
    const base = [
      client.name,
      client.title ? titleLabels[client.title as keyof typeof titleLabels] : '',
      client.firstName ?? '',
      client.lastName ?? '',
      client.companyName ?? '',
      client.firstName || client.lastName || client.companyName ? flag(client.companyNamePrimary) : '',
      // Every email in one cell (the import splits on commas) and the phones by type ("; " between two of a type).
      allEmails(client)
        .map((row) => row.address)
        .join(', '),
      ...exportPhoneTypes.map((types) =>
        allPhones(client)
          .filter((row) => types.includes(row.type))
          .map((row) => row.number)
          .join('; '),
      ),
      client.billingAddress,
      client.notes,
      tagNames(client).join(', '),
      client.leadSource?.name ?? '',
      flag(client.archived),
      flag(client.quoteFollowupsEnabled),
      flag(client.invoiceRemindersEnabled),
      flag(client.appointmentRemindersEnabled),
      flag(client.jobFollowUpsEnabled),
      created.format(client.createdAt),
    ];
    const custom = fields.map(
      (field) => customValueText(field.valueType, valueOf.get(`${client.id}:${field.id}`)) ?? '',
    );
    const properties = client.properties.length ? client.properties : [null];
    for (const property of properties)
      rows.push([
        ...base,
        property?.name ?? '',
        property?.address ?? '',
        property?.city ?? '',
        property?.postalCode ?? '',
        property?.accessNotes ?? '',
        ...custom,
      ]);
  }
  return {
    csv: csvFile([header, ...rows]),
    rows: rows.length,
  };
}

/** RFC 2426 text value: backslash, comma, semicolon and line breaks escaped. */
export const vcardText = (value: string) =>
  value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
/** Lines longer than 75 octets continue on the next line after a space (RFC 2426 folding), never inside a character. */
export function foldLine(line: string) {
  const parts: string[] = [];
  let current = '',
    size = 0;
  for (const char of line) {
    const bytes = Buffer.byteLength(char, 'utf8');
    if (size + bytes > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = '';
      size = 0;
    }
    current += char;
    size += bytes;
  }
  parts.push(current);
  return parts.join('\r\n ');
}
/** Given and family names for N: the last word is the family name ("Asha Rao" → Rao; Asha); one word is the family name. */
export function nameParts(name: string) {
  const words = name.trim().split(/\s+/);
  return words.length > 1
    ? { family: words[words.length - 1], given: words.slice(0, -1).join(' ') }
    : { family: words[0] ?? '', given: '' };
}

/** vCard 3.0 TYPE values for each phone and email type. */
const vcardPhoneTypes: Record<string, string> = {
  MAIN: 'VOICE',
  MOBILE: 'CELL',
  HOME: 'HOME',
  WORK: 'WORK',
  FAX: 'FAX',
  OTHER: 'VOICE',
};
const vcardEmailTypes: Record<string, string> = {
  MAIN: 'INTERNET',
  WORK: 'INTERNET,WORK',
  PERSONAL: 'INTERNET,HOME',
  OTHER: 'INTERNET',
};

/**
 * vCard 3.0, one card per client: name, email, phone, billing address, service property addresses, tags and notes.
 * With name parts, N holds the last name, first name and title and ORG the company; a commercial client with no
 * person is a company card (N empty).
 */
export function clientVcards(clients: ExportClient[]) {
  return (
    clients
      .map((client) => {
        const parted = !!(client.firstName || client.lastName || client.companyName);
        const { family, given } = parted
          ? { family: client.lastName ?? '', given: client.firstName ?? '' }
          : nameParts(client.name);
        const prefix = parted && client.title ? titleLabels[client.title as keyof typeof titleLabels] : '';
        const lines = [
          'BEGIN:VCARD',
          'VERSION:3.0',
          `FN:${vcardText(client.name)}`,
          `N:${vcardText(family)};${vcardText(given)};;${vcardText(prefix)};`,
        ];
        if (parted && client.companyName) lines.push(`ORG:${vcardText(client.companyName)}`);
        for (const row of allEmails(client))
          lines.push(`EMAIL;TYPE=${vcardEmailTypes[row.type] ?? 'INTERNET'}:${vcardText(row.address)}`);
        for (const row of allPhones(client))
          lines.push(`TEL;TYPE=${vcardPhoneTypes[row.type] ?? 'VOICE'}:${vcardText(row.number)}`);
        if (client.billingAddress) lines.push(`ADR;TYPE=POSTAL:;;${vcardText(client.billingAddress)};;;;`);
        for (const property of client.properties)
          lines.push(
            `ADR:;;${vcardText(property.address)};${vcardText(property.city ?? '')};;${vcardText(property.postalCode ?? '')};`,
          );
        const tags = tagNames(client);
        if (tags.length) lines.push(`CATEGORIES:${tags.map(vcardText).join(',')}`);
        if (client.notes) lines.push(`NOTE:${vcardText(client.notes)}`);
        lines.push('END:VCARD');
        return lines.map(foldLine).join('\r\n');
      })
      .join('\r\n') + (clients.length ? '\r\n' : '')
  );
}
