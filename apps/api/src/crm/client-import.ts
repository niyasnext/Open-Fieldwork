import { BadRequestException, Body, ConflictException, Controller, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin } from '../common/access';
import { unguard } from '../common/csv';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { normalizeLabel } from './contact-policy';
import { clientTitles, type NameParts } from './client-names';
import { phoneKey, type OtherEmail, type OtherPhone } from './contact-methods';

type Tx = Prisma.TransactionClient;

/**
 * Administrators import clients from a spreadsheet. The browser reads the file and suggests a column mapping; this
 * module validates every row, groups rows that describe the same client into one client with several properties,
 * matches clients already in Open Fieldwork (adding only new properties to them), and creates everything in one
 * transaction after a matching preview.
 */
export const importTargets = [
  'ignore',
  'name',
  'firstName',
  'lastName',
  'companyName',
  'isCompany',
  'title',
  'email',
  'mainPhone',
  'mobilePhone',
  'homePhone',
  'workPhone',
  'faxPhone',
  'otherPhone',
  'street',
  'city',
  'state',
  'postalCode',
  'country',
  'propertyName',
  'accessNotes',
  'billingStreet',
  'billingCity',
  'billingState',
  'billingPostalCode',
  'billingCountry',
  'notes',
  'tags',
  'leadSource',
  'archived',
  'quoteFollowups',
  'invoiceFollowups',
  'appointmentReminders',
  'jobFollowUps',
  'accountBalance',
  'customField',
] as const;
export type ImportTarget = (typeof importTargets)[number];
const repeatable: ImportTarget[] = ['ignore', 'customField'];
const nameTargets: ImportTarget[] = ['name', 'firstName', 'lastName', 'companyName'];
/** "Mr.", "mr" or "MR" and so on to a stored title; anything else is null. */
export function importTitle(value: string): NameParts['title'] {
  const key = value.trim().replace(/\.$/, '').toUpperCase();
  return (clientTitles as readonly string[]).includes(key) ? (key as NameParts['title']) : null;
}
export const maxImportRows = 5000,
  maxImportColumns = 100;
/** The largest initial balance (migration 071's check), in cents. */
export const maxOpeningBalanceCents = 100_000_000;
/**
 * An amount such as 1250.50, 1,250.50, 1,23,456.00, -12, (12.50), ₹1,250 or Rs. 1250 to cents (negative for a
 * credit); anything else, or more than two decimals, is null.
 */
export function importAmount(raw: string): number | null {
  let text = raw.trim().replace(/\s+/g, '');
  // One sign at most: parentheses or a minus, before or after a currency sign or code (₹, $, €, £, Rs., INR).
  let signs = 0;
  if (/^\(.*\)$/.test(text)) {
    signs++;
    text = text.slice(1, -1);
  }
  if (text.startsWith('-')) {
    signs++;
    text = text.slice(1);
  }
  text = text.replace(/^(?:[₹$€£]|[Rr]s\.?|[A-Z]{3})/, '').replace(/(?:[₹$€£]|[A-Z]{3})$/, '');
  if (text.startsWith('-')) {
    signs++;
    text = text.slice(1);
  }
  if (signs > 1) return null;
  const negative = signs === 1;
  if (!/^(\d+|\d{1,3}(,\d{2,3})+)(\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.replace(/,/g, '').split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

export const importInput = z
  .object({
    headers: z.array(z.string().overwrite(unguard).max(200)).min(1).max(maxImportColumns),
    rows: z
      .array(z.array(z.string().overwrite(unguard).max(5000)).max(maxImportColumns))
      .min(1)
      .max(maxImportRows),
    mapping: z.array(z.enum(importTargets)),
    skipInvalid: z.boolean().optional(),
    previewToken: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message, path: ['mapping'] });
    if (input.mapping.length !== input.headers.length) issue('Choose a field (or Ignore) for every column');
    for (const target of importTargets)
      if (!repeatable.includes(target) && input.mapping.filter((mapped) => mapped === target).length > 1)
        issue(`Only one column can be imported as ${target}`);
    const custom = input.headers
      .filter((_, i) => input.mapping[i] === 'customField')
      .map((header) => header.trim().toLowerCase());
    if (custom.some((header) => !header)) issue('A custom field column needs a heading');
    if (new Set(custom).size !== custom.length) issue('Custom field columns need different headings');
    if (!input.mapping.some((mapped) => nameTargets.includes(mapped)))
      issue('Map a name column: name, first name, last name or company name');
  });
export type ImportInput = z.infer<typeof importInput>;

export type ImportIssue = { column: string | null; message: string };
type ClientData = {
  name: string;
  title?: NameParts['title'];
  firstName?: string | null;
  lastName?: string | null;
  companyName?: string | null;
  companyNamePrimary?: boolean;
  email: string | null;
  phone: string | null;
  phoneType: OtherPhone['type'];
  otherEmails: OtherEmail[];
  otherPhones: OtherPhone[];
  billingAddress: string | null;
  notes: string | null;
  archived?: boolean;
  quoteFollowupsEnabled?: boolean;
  invoiceRemindersEnabled?: boolean;
  appointmentRemindersEnabled?: boolean;
  jobFollowUpsEnabled?: boolean;
};
type PropertyData = {
  name: string;
  address: string;
  city: string | null;
  postalCode: string | null;
  accessNotes: string | null;
};
export type ParsedRow = {
  index: number;
  errors: ImportIssue[];
  warnings: string[];
  client: ClientData | null;
  keys: string[];
  property: PropertyData | null;
  tags: string[];
  leadSource: string | null;
  custom: Record<string, string>;
  balanceCents: number | null;
};

/** Compares names, emails and addresses ignoring case, width and repeated spaces. */
export const matchKey = (value: string | null | undefined) =>
  (value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
type Matchable = {
  name: string;
  email: string | null;
  phone: string | null;
  otherPhones?: unknown;
  billingAddress: string | null;
};
/**
 * The same client: name plus the first of email, phone or billing address that is present. Any of the phones counts,
 * because a spreadsheet orders them by type and not as the client has them; so there is a key for each.
 */
export const clientKeys = (client: Matchable) => {
  const others = ((client.otherPhones as OtherPhone[] | null | undefined) ?? []).map((phone) => phone.number);
  const values = client.email ? [client.email] : client.phone ? [client.phone, ...others] : [client.billingAddress];
  return values.map((value) => `${matchKey(client.name)}|${matchKey(value)}`);
};
export const clientKey = (client: Matchable) => clientKeys(client)[0];
export const propertyKey = (property: { address: string; city: string | null; postalCode: string | null }) =>
  `${matchKey(property.address)}|${matchKey(property.city)}|${matchKey(property.postalCode)}`;

/** TRUE/FALSE, yes/no, y/n or 1/0; empty is "not given"; anything else is invalid (null). */
export function importBoolean(raw: string): boolean | undefined | null {
  const value = raw.trim().toLowerCase();
  if (!value) return undefined;
  if (['true', 'yes', 'y', '1'].includes(value)) return true;
  if (['false', 'no', 'n', '0'].includes(value)) return false;
  return null;
}
const email = z.string().email().max(320);
const typeNames: Record<string, string> = {
  BOOLEAN: 'true/false',
  NUMBER: 'numeric',
  AREA: 'area',
  DROPDOWN: 'drop-down',
};
const phoneTypeOf: Partial<Record<ImportTarget, OtherPhone['type']>> = {
  mainPhone: 'MAIN',
  mobilePhone: 'MOBILE',
  homePhone: 'HOME',
  workPhone: 'WORK',
  faxPhone: 'FAX',
  otherPhone: 'OTHER',
};

/** One spreadsheet row read through the mapping, with its problems (errors block the row; warnings do not). */
export function readRow(headers: string[], mapping: ImportTarget[], cells: string[], index: number): ParsedRow {
  const errors: ImportIssue[] = [],
    warnings: string[] = [];
  const column = (target: ImportTarget) => {
    const at = mapping.indexOf(target);
    return at < 0 ? null : headers[at]?.trim() || `Column ${at + 1}`;
  };
  const get = (target: ImportTarget) => {
    const at = mapping.indexOf(target);
    return at < 0 ? '' : (cells[at] ?? '').trim().replace(/[ \t]+/g, ' ');
  };
  const fail = (target: ImportTarget | null, message: string) =>
    errors.push({ column: target ? column(target) : null, message });
  const flag = (target: ImportTarget) => {
    const value = importBoolean(get(target));
    if (value === null) fail(target, 'Use TRUE or FALSE (or yes/no).');
    return value ?? undefined;
  };

  const person = get('name') || [get('firstName'), get('lastName')].filter(Boolean).join(' ');
  const isCompany = flag('isCompany');
  const name = (isCompany && get('companyName')) || person || get('companyName');
  if (!name) fail(null, 'Add a name, first name, last name or company name.');
  else if (name.length > 500) fail('name', 'The name is longer than 500 characters.');
  // The first, last and company names are kept as the client's name parts when there is no full name or it is the
  // name they make (as in Open Fieldwork's own export); a different full name is kept as a single name.
  const partName =
    (isCompany && get('companyName')) ||
    [get('firstName'), get('lastName')].filter(Boolean).join(' ') ||
    get('companyName');
  const usesParts = !!partName && (!get('name') || get('name') === partName);
  for (const target of ['firstName', 'lastName', 'companyName'] as const)
    if (usesParts && get(target).length > 200)
      fail(target, 'A first, last or company name has at most 200 characters.');
  const titleText = get('title'),
    title = titleText ? importTitle(titleText) : null;
  if (titleText && !title) fail('title', 'Use Mr., Ms., Mrs., Miss. or Dr.');
  else if (title && !(usesParts && (get('firstName') || get('lastName'))))
    warnings.push('The title is kept only with a first or last name column.');
  const parts = usesParts
    ? {
        title: get('firstName') || get('lastName') ? title : null,
        firstName: get('firstName') || null,
        lastName: get('lastName') || null,
        companyName: get('companyName') || null,
        companyNamePrimary: !!(isCompany && get('companyName')),
      }
    : {};

  const emails = get('email')
    .split(/[,;]/)
    .map((value) => value.trim())
    .filter(Boolean);
  for (const value of emails) if (!email.safeParse(value).success) fail('email', `“${value}” is not an email address.`);
  // A cell can hold several numbers of its type, separated by semicolons (as the export writes them).
  const phones = (Object.keys(phoneTypeOf) as ImportTarget[]).flatMap((target) =>
    get(target)
      .split(';')
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => ({ target, value })),
  );
  for (const phone of phones)
    if (phone.value.length > 50) fail(phone.target, 'A phone number has at most 50 characters.');

  // The first email and phone are the client's; the others are kept with their types (an email's is Other), each
  // once, at most ten; any beyond ten stay in the notes as before.
  const uniqueEmails = emails.filter(
    (value, index) => emails.findIndex((other) => other.toLowerCase() === value.toLowerCase()) === index,
  );
  const uniquePhones = phones.filter(
    (phone, index) => phones.findIndex((other) => phoneKey(other.value) === phoneKey(phone.value)) === index,
  );
  const otherEmails = uniqueEmails.slice(1, 11).map((address) => ({ address, type: 'OTHER' as const }));
  const otherPhones = uniquePhones
    .slice(1, 11)
    .map((phone) => ({ number: phone.value, type: phoneTypeOf[phone.target]!, receivesMessages: false }));
  const extra = [uniqueEmails.length > 11 ? `Other emails: ${uniqueEmails.slice(11).join(', ')}` : ''].filter(Boolean);
  const notes = [get('notes'), ...extra].filter(Boolean).join('\n') || null;
  if (notes && notes.length > 5000) fail('notes', 'The notes are longer than 5,000 characters.');

  const line = (...parts: string[]) => parts.filter(Boolean).join(', ');
  const billingAddress =
    [
      get('billingStreet'),
      [line(get('billingCity'), get('billingState')), get('billingPostalCode')].filter(Boolean).join(' '),
      get('billingCountry'),
    ]
      .filter(Boolean)
      .join('\n') || null;

  let property: PropertyData | null = null;
  const street = get('street');
  if (street) {
    property = {
      name: get('propertyName') || street,
      address: street,
      city: line(get('city'), get('state'), get('country')) || null,
      postalCode: get('postalCode') || null,
      accessNotes: get('accessNotes') || null,
    };
    if (property.name.length > 500 || street.length > 500)
      fail('street', 'A property name or street has at most 500 characters.');
    if ((property.postalCode?.length ?? 0) > 30) fail('postalCode', 'A postal code has at most 30 characters.');
  } else if (get('city') || get('state') || get('postalCode') || get('country') || get('propertyName'))
    warnings.push('No street address, so no property is created for this row.');

  // Repeated tags are kept once, as first written.
  const tagNames = new Map<string, string>();
  for (const tag of get('tags')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean))
    if (!tagNames.has(normalizeLabel(tag))) tagNames.set(normalizeLabel(tag), tag);
  const tags = [...tagNames.values()];
  if (tags.some((tag) => tag.length > 100)) fail('tags', 'A tag has at most 100 characters.');
  if (tags.length > 50) fail('tags', 'A client has at most 50 tags.');

  const custom: Record<string, string> = {};
  mapping.forEach((target, at) => {
    const value = (cells[at] ?? '').trim();
    if (target !== 'customField' || !value) return;
    if (value.length > 2000)
      errors.push({ column: headers[at].trim(), message: 'A custom field value has at most 2,000 characters.' });
    custom[headers[at].trim()] = value;
  });

  // What the client owed before Open Fieldwork, set as the new
  // client's initial balance. A credit is not imported (a deposit on account records one).
  const balanceText = get('accountBalance');
  let balanceCents: number | null = null;
  if (balanceText) {
    const amount = importAmount(balanceText);
    if (amount === null) fail('accountBalance', 'Use a number for the account balance, such as 1250.50.');
    else if (amount > maxOpeningBalanceCents) fail('accountBalance', 'An opening balance is at most 1,000,000.00.');
    else if (amount < 0) warnings.push('A credit balance is not imported; record it as a deposit on account.');
    else if (amount > 0) balanceCents = amount;
  }

  const archived = flag('archived'),
    quoteFollowupsEnabled = flag('quoteFollowups'),
    invoiceRemindersEnabled = flag('invoiceFollowups'),
    appointmentRemindersEnabled = flag('appointmentReminders'),
    jobFollowUpsEnabled = flag('jobFollowUps');
  const client: ClientData = {
    name,
    ...parts,
    email: uniqueEmails[0] ?? null,
    phone: uniquePhones[0]?.value ?? null,
    phoneType: uniquePhones[0] ? phoneTypeOf[uniquePhones[0].target]! : 'MAIN',
    otherEmails,
    otherPhones,
    billingAddress,
    notes,
    ...(archived !== undefined ? { archived } : {}),
    ...(quoteFollowupsEnabled !== undefined ? { quoteFollowupsEnabled } : {}),
    ...(invoiceRemindersEnabled !== undefined ? { invoiceRemindersEnabled } : {}),
    ...(appointmentRemindersEnabled !== undefined ? { appointmentRemindersEnabled } : {}),
    ...(jobFollowUpsEnabled !== undefined ? { jobFollowUpsEnabled } : {}),
  };
  return {
    index,
    errors,
    warnings,
    client: name ? client : null,
    keys: name ? clientKeys(client) : [],
    property,
    tags,
    leadSource: get('leadSource') || null,
    custom,
    balanceCents,
  };
}

export type RowStatus = 'NEW_CLIENT' | 'SAME_CLIENT' | 'EXISTING_CLIENT' | 'INVALID';
export type PropertyStatus = 'NEW' | 'DUPLICATE' | 'NONE';

/** The full plan: per-row outcome, column problems and the counts the preview shows. Nothing is written. */
export async function importPlan(tx: Tx, companyId: string, input: ImportInput) {
  // Blank rows are skipped but keep their place, so row numbers match the spreadsheet.
  const rows = input.rows
    .map((cells, index) => ({ cells, index }))
    .filter(({ cells }) => cells.some((value) => value.trim() !== ''))
    .map(({ cells, index }) => readRow(input.headers, input.mapping, cells, index));
  const columnErrors: ImportIssue[] = [];
  const customHeaders = input.headers
    .filter((_, i) => input.mapping[i] === 'customField')
    .map((header) => header.trim());
  const [sources, tags, fields, clients] = await Promise.all([
    tx.leadSource.findMany({ where: { companyId } }),
    tx.tag.findMany({ where: { companyId } }),
    tx.customField.findMany({ where: { companyId, target: 'CLIENT' } }),
    tx.client.findMany({
      where: { companyId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        otherPhones: true,
        billingAddress: true,
        archived: true,
        properties: { select: { address: true, city: true, postalCode: true } },
      },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  // An unknown heading can become a client text field; an existing field of that name is reused if it is text.
  const fieldFor = new Map<string, { id: string } | null>();
  for (const header of customHeaders) {
    const existing = fields.find((field) => field.name.toLowerCase() === header.toLowerCase());
    if (existing && existing.valueType !== 'TEXT')
      columnErrors.push({
        column: header,
        message: `“${existing.name}” is a ${typeNames[existing.valueType] ?? existing.valueType.toLowerCase()} custom field; only text fields can be imported.`,
      });
    else if (existing?.archivedAt)
      columnErrors.push({
        column: header,
        message: `The custom field “${existing.name}” is archived; unarchive it or ignore this column.`,
      });
    else if (header.length > 100)
      columnErrors.push({ column: header, message: 'A custom field name has at most 100 characters.' });
    fieldFor.set(header, existing ?? null);
  }
  const sourceByName = new Map(sources.map((source) => [source.normalizedName, source]));
  const tagByName = new Map(tags.map((tag) => [tag.normalizedName, tag]));
  for (const row of rows) {
    if (row.leadSource) {
      const source = sourceByName.get(normalizeLabel(row.leadSource));
      if (!source)
        row.errors.push({
          column: input.headers[input.mapping.indexOf('leadSource')]?.trim() || null,
          message: `There is no lead source “${row.leadSource}”. Add it in Settings first, or leave the cell empty.`,
        });
      else if (!source.active)
        row.errors.push({
          column: input.headers[input.mapping.indexOf('leadSource')]?.trim() || null,
          message: `The lead source “${source.name}” is inactive.`,
        });
    }
    for (const tag of row.tags) {
      const existing = tagByName.get(normalizeLabel(tag));
      if (existing && !existing.active)
        row.errors.push({
          column: input.headers[input.mapping.indexOf('tags')]?.trim() || null,
          message: `The tag “${existing.name}” is inactive.`,
        });
    }
  }
  if (columnErrors.length)
    for (const row of rows) for (const error of columnErrors) if (row.custom[error.column!]) row.errors.push(error);

  const existingByKey = new Map<string, (typeof clients)[number]>();
  // A client's own first key goes before another client's further phone.
  for (const keysOf of [(client: Matchable) => [clientKey(client)], clientKeys])
    for (const client of clients)
      for (const key of keysOf(client)) if (!existingByKey.has(key)) existingByKey.set(key, client);
  type Group = {
    key: string;
    first: ParsedRow;
    existing: (typeof clients)[number] | null;
    rows: ParsedRow[];
    properties: PropertyData[];
    seen: Map<string, number>;
  };
  // Each group is found by every key of its client.
  const groups = new Map<string, Group>();
  const outcomes = rows.map((row) => {
    if (row.errors.length || !row.client)
      return { row, status: 'INVALID' as RowStatus, property: 'NONE' as PropertyStatus };
    let group = row.keys.map((key) => groups.get(key)).find((found) => found),
      status: RowStatus;
    if (!group) {
      const existing = row.keys.map((key) => existingByKey.get(key)).find((found) => found) ?? null;
      group = {
        key: row.keys[0],
        first: row,
        existing,
        rows: [],
        properties: [],
        seen: new Map(existing?.properties.map((property) => [propertyKey(property), -1]) ?? []),
      };
      status = existing ? 'EXISTING_CLIENT' : 'NEW_CLIENT';
      if (existing) {
        row.warnings.push(
          "This client is already in Open Fieldwork; only new properties are added and the client's details are not changed.",
        );
        if (row.balanceCents)
          row.warnings.push('The account balance is not imported for a client already in Open Fieldwork.');
        if (existing.archived) row.warnings.push('The existing client is archived.');
      }
    } else {
      status = group.existing ? 'EXISTING_CLIENT' : 'SAME_CLIENT';
      if (
        !group.existing &&
        JSON.stringify({ ...row.client, notes: null }) !== JSON.stringify({ ...group.first.client, notes: null })
      )
        row.warnings.push(`The client details differ from row ${group.first.index + 2}; that row's details are used.`);
      if (!group.existing && row.balanceCents !== group.first.balanceCents)
        row.warnings.push(`The account balance differs from row ${group.first.index + 2}; that row's balance is used.`);
    }
    for (const key of [...row.keys, ...(group.existing ? clientKeys(group.existing) : [])])
      if (!groups.has(key)) groups.set(key, group);
    group.rows.push(row);
    if (!row.property) return { row, status, property: 'NONE' as PropertyStatus };
    const at = group.seen.get(propertyKey(row.property));
    if (at !== undefined) {
      row.warnings.push(at < 0 ? 'The client already has this property.' : `Same property as row ${at + 2}.`);
      return { row, status, property: 'DUPLICATE' as PropertyStatus };
    }
    group.seen.set(propertyKey(row.property), row.index);
    group.properties.push(row.property);
    return { row, status, property: 'NEW' as PropertyStatus };
  });
  const list = [...new Set(groups.values())];
  // Only a new client's first row gives it tags, so only those are created.
  const newTags = new Map<string, string>();
  for (const group of list)
    for (const tag of group.existing ? [] : group.first.tags) {
      const name = normalizeLabel(tag);
      if (!tagByName.has(name) && !newTags.has(name)) newTags.set(name, tag);
    }
  const summary = {
    rows: rows.length,
    valid: outcomes.filter((outcome) => outcome.status !== 'INVALID').length,
    invalid: outcomes.filter((outcome) => outcome.status === 'INVALID').length,
    newClients: list.filter((group) => !group.existing).length,
    existingClients: list.filter((group) => group.existing).length,
    newProperties: list.reduce((sum, group) => sum + group.properties.length, 0),
    duplicateProperties: outcomes.filter((outcome) => outcome.property === 'DUPLICATE').length,
    newTags: [...newTags.values()],
    newCustomFields: customHeaders.filter((header) => !fieldFor.get(header)),
    // Initial balances the new clients get.
    openingBalances: list.filter((group) => !group.existing && group.first.balanceCents).length,
    openingBalanceCents: list.reduce((sum, group) => sum + (group.existing ? 0 : (group.first.balanceCents ?? 0)), 0),
  };
  const items = outcomes.map(({ row, status, property }) => ({
    line: row.index + 2,
    status,
    property,
    errors: row.errors,
    warnings: row.warnings,
    name: row.client?.name ?? null,
    email: row.client?.email ?? null,
    phone: row.client?.phone ?? null,
    address: row.property
      ? [row.property.address, row.property.city, row.property.postalCode].filter(Boolean).join(', ')
      : null,
  }));
  const { previewToken: _token, skipInvalid: _skip, ...data } = input;
  const token = createHash('sha256')
    .update(
      JSON.stringify({
        data,
        summary,
        items: items.map((item) => [item.status, item.property]),
        existing: list.map((group) => group.existing?.id ?? null),
      }),
    )
    .digest('hex');
  return {
    summary,
    columnErrors,
    items,
    token,
    groups: list,
    sources: sourceByName,
    tags: tagByName,
    newTags,
    fieldFor,
    customHeaders,
  };
}

@ApiTags('Client import')
@Controller('client-imports')
export class ClientImportsController {
  constructor(private readonly db: PrismaService) {}

  /** Every row's outcome and the counts; nothing is written. */
  @Post('preview') preview(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(importInput, body);
    return this.db.serial(async (tx) => {
      const { summary, columnErrors, items, token } = await importPlan(tx, req.actor.companyId, input);
      return { summary, columnErrors, items, previewToken: token };
    });
  }

  /** Creates the previewed clients, properties, tags and custom fields in one transaction. */
  @Post() run(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(importInput, body);
    if (!input.previewToken) throw new BadRequestException('Preview the import first');
    return this.db.serial(
      async (tx) => {
        const plan = await importPlan(tx, req.actor.companyId, input);
        if (plan.token !== input.previewToken)
          throw new ConflictException(
            'The spreadsheet or your clients changed since the preview; review the import again',
          );
        if (plan.columnErrors.length) throw new BadRequestException(plan.columnErrors[0].message);
        if (plan.summary.invalid && !input.skipInvalid)
          throw new BadRequestException('Fix the invalid rows, or choose to import only the valid rows');
        if (!plan.summary.newClients && !plan.summary.newProperties)
          throw new BadRequestException('Nothing to import: every client and property is already in Open Fieldwork');
        const companyId = req.actor.companyId,
          now = new Date();
        const createdTags = plan.newTags.size
          ? await tx.tag.createManyAndReturn({
              data: [...plan.newTags].map(([normalizedName, name]) => ({ companyId, name, normalizedName })),
            })
          : [];
        const tagId = new Map<string, string>([
          ...[...plan.tags].map(([key, tag]) => [key, tag.id] as [string, string]),
          ...createdTags.map((tag) => [tag.normalizedName, tag.id] as [string, string]),
        ]);
        const position = await tx.customField.count({ where: { companyId, target: 'CLIENT' } });
        const fieldId = new Map<string, string>();
        for (const [index, header] of plan.customHeaders.entries()) {
          const existing = plan.fieldFor.get(header);
          fieldId.set(
            header,
            existing
              ? existing.id
              : (
                  await tx.customField.create({
                    data: {
                      companyId,
                      target: 'CLIENT',
                      name: header,
                      valueType: 'TEXT',
                      position: position + index,
                      createdById: req.actor.id,
                    },
                  })
                ).id,
          );
        }
        const fresh = plan.groups.filter((group) => !group.existing);
        const created = fresh.length
          ? await tx.client.createManyAndReturn({
              data: fresh.map(({ first }) => {
                const client = first.client!,
                  source = first.leadSource ? plan.sources.get(normalizeLabel(first.leadSource)) : undefined;
                return {
                  companyId,
                  ...client,
                  ...(client.archived ? { archivedAt: now } : {}),
                  ...(source ? { leadSourceId: source.id } : {}),
                };
              }),
              select: { id: true },
            })
          : [];
        const clientId = new Map(fresh.map((group, index) => [group.key, created[index].id]));
        for (const group of plan.groups) if (group.existing) clientId.set(group.key, group.existing.id);
        const properties = plan.groups.flatMap((group) =>
          group.properties.map((property) => ({ companyId, clientId: clientId.get(group.key)!, ...property })),
        );
        if (properties.length) await tx.property.createMany({ data: properties });
        const links = fresh.flatMap((group) =>
          group.first.tags.map((tag) => ({
            companyId,
            clientId: clientId.get(group.key)!,
            tagId: tagId.get(normalizeLabel(tag))!,
          })),
        );
        if (links.length) await tx.clientTag.createMany({ data: links });
        const values = fresh.flatMap((group) =>
          Object.entries(group.first.custom).map(([header, value]) => ({
            companyId,
            fieldId: fieldId.get(header)!,
            entityType: 'CLIENT',
            entityId: clientId.get(group.key)!,
            value,
            updatedById: req.actor.id,
          })),
        );
        if (values.length) await tx.customFieldValue.createMany({ data: values });
        // Each new client's account balance becomes its initial balance (removable on the client's billing page).
        const balances = fresh
          .filter((group) => group.first.balanceCents)
          .map((group) => ({
            companyId,
            clientId: clientId.get(group.key)!,
            amountCents: group.first.balanceCents!,
            details: 'Account balance from the client import',
            idempotencyKey: `client-import:${clientId.get(group.key)!}`,
            createdById: req.actor.id,
          }));
        if (balances.length) {
          const rows = await tx.clientInitialBalance.createManyAndReturn({
            data: balances,
            select: { id: true, clientId: true, amountCents: true },
          });
          await tx.auditLog.createMany({
            data: rows.map((row) => ({
              companyId,
              actorId: req.actor.id,
              action: 'client.initial_balance_set',
              entityType: 'client',
              entityId: row.clientId,
              metadata: {
                initialBalanceId: row.id,
                amountCents: row.amountCents,
                details: 'Account balance from the client import',
                imported: true,
              },
            })),
          });
        }
        const counts = {
          rows: plan.summary.rows,
          importedRows: plan.summary.valid,
          skippedRows: plan.summary.invalid,
          clients: created.length,
          existingClients: plan.summary.existingClients,
          properties: properties.length,
          duplicateProperties: plan.summary.duplicateProperties,
          tags: createdTags.length,
          customFields: plan.customHeaders.filter((header) => !plan.fieldFor.get(header)).length,
          openingBalances: plan.summary.openingBalances,
          openingBalanceCents: plan.summary.openingBalanceCents,
        };
        if (created.length)
          await tx.auditLog.createMany({
            data: created.map((client) => ({
              companyId,
              actorId: req.actor.id,
              action: 'client.imported',
              entityType: 'client',
              entityId: client.id,
            })),
          });
        await record(tx, req.actor, 'client_import.completed', 'company', companyId, counts);
        return { ...counts, clientIds: created.map((client) => client.id) };
      },
      { timeout: 60000 },
    );
  }
}
