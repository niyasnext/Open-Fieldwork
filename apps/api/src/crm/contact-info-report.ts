import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse } from '../common/validation';
import { MAX_REPORT_INVOICES } from '../finance/invoices-report';
import { taxSelect, taxView } from '../finance/taxes';
import { localDate } from '../time/time-policy';
import { isLead, leadCounts } from './client-lifecycle';

type Tx = Prisma.TransactionClient;

/**
 * Client contact info: every client with its contact details and lead state, and every property with its address and
 * tax. No filters; archived clients and their properties are left out.
 */
export const contactInfoQuery = z.object({}).strict();
export const contactInfoCsvQuery = z.object({ columns: z.string().max(4000).optional() }).strict();
export const clientContactColumns = [
  { key: 'lead', label: 'Lead' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'billingAddress', label: 'Billing address' },
  { key: 'createdDate', label: 'Created date' },
  { key: 'leadSource', label: 'Lead source' },
] as const;
export const propertyColumns = [
  { key: 'propertyName', label: 'Property name' },
  { key: 'street', label: 'Street' },
  { key: 'city', label: 'City' },
  { key: 'postalCode', label: 'Postal code' },
  { key: 'taxName', label: 'Tax name' },
  { key: 'taxRate', label: 'Tax rate (%)' },
] as const;
/** Basis points as a percentage without trailing zeros ("8.25", "18"). */
export const percentText = (bps: number) => (bps / 100).toFixed(2).replace(/\.?0+$/, '');

async function companyOf(tx: Tx, companyId: string) {
  return tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
}
function tooMany(count: number, what: string) {
  if (count > MAX_REPORT_INVOICES)
    throw new BadRequestException(
      `More than ${MAX_REPORT_INVOICES.toLocaleString('en')} ${what}; export from the client list instead`,
    );
}

export async function clientContactsReport(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  parse(contactInfoQuery, query);
  const company = await companyOf(tx, companyId);
  const where = { companyId, archived: false };
  tooMany(await tx.client.count({ where }), 'clients');
  const clients = await tx.client.findMany({
    where,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      phone: true,
      email: true,
      billingAddress: true,
      createdAt: true,
      leadSource: { select: { name: true } },
      ...leadCounts,
    },
  });
  const rows = clients.map((client) => ({
    id: client.id,
    name: client.name,
    lead: isLead(client._count) ? 'Yes' : 'No',
    phone: client.phone,
    email: client.email,
    billingAddress: client.billingAddress,
    createdDate: localDate(client.createdAt, company.timeZone),
    leadSource: client.leadSource?.name ?? null,
  }));
  // The lead column is "Lead (as of <now>)": the state is the current one.
  return {
    asOf: now.toISOString(),
    timeZone: company.timeZone,
    columns: clientContactColumns,
    summary: { clients: rows.length, leads: rows.filter((row) => row.lead === 'Yes').length },
    rows,
  };
}

export async function propertiesReport(tx: Tx, companyId: string, query: unknown) {
  parse(contactInfoQuery, query);
  const company = await companyOf(tx, companyId);
  const where = { companyId, client: { archived: false } };
  tooMany(await tx.property.count({ where }), 'properties');
  const properties = await tx.property.findMany({
    where,
    orderBy: [{ client: { name: 'asc' } }, { name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      address: true,
      city: true,
      postalCode: true,
      client: { select: { id: true, name: true } },
      tax: { select: taxSelect },
    },
  });
  const rows = properties.map((property) => {
    // A property without its own tax uses the company's default on new documents; the report shows only its own.
    const tax = property.tax ? taxView(property.tax, null) : null;
    return {
      id: property.id,
      clientId: property.client.id,
      clientName: property.client.name,
      propertyName: property.name,
      street: property.address,
      city: property.city,
      postalCode: property.postalCode,
      taxName: tax?.name ?? null,
      taxRate: tax ? percentText(tax.rateBps) : null,
    };
  });
  return { timeZone: company.timeZone, columns: propertyColumns, summary: { properties: rows.length }, rows };
}

function toCsv(
  title: string[],
  first: string,
  columns: readonly { key: string; label: string }[],
  rows: Record<string, unknown>[],
  firstKey: string,
  chosen: string | undefined,
) {
  const known = new Map<string, string>(columns.map((column) => [column.key, column.label]));
  const keys =
    chosen === undefined
      ? columns.map((column) => column.key)
      : [
          ...new Set(
            chosen
              .split(',')
              .map((key) => key.trim())
              .filter(Boolean),
          ),
        ];
  const unknown = keys.filter((key) => !known.has(key));
  if (unknown.length) throw new BadRequestException(`Unknown report column: ${unknown.slice(0, 3).join(', ')}`);
  const lines = [
    title,
    [first, ...keys.map((key) => known.get(key)!)],
    ...rows.map((row) => [row[firstKey], ...keys.map((key) => row[key] ?? null)] as (string | number | null)[]),
  ];
  return csvFile(lines);
}
export async function clientContactsCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns } = parse(contactInfoCsvQuery, query);
  const report = await clientContactsReport(tx, companyId, {});
  return toCsv(
    ['Client contact info', `Lead as of ${localDate(new Date(report.asOf), report.timeZone)}`, report.timeZone],
    'Contact',
    report.columns,
    report.rows,
    'name',
    columns,
  );
}
export async function propertiesCsv(tx: Tx, companyId: string, query: unknown) {
  const { columns } = parse(contactInfoCsvQuery, query);
  const report = await propertiesReport(tx, companyId, {});
  return toCsv(
    ['Property list', `${report.summary.properties} properties`, report.timeZone],
    'Client name',
    report.columns,
    report.rows,
    'clientName',
    columns,
  );
}
