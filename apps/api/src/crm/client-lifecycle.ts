import { Prisma } from '@prisma/client';
import { addDays, localDate, localMidnight } from '../time/time-policy';

/**
 * A client is a lead until a job is created for them, an invoice is sent to them (issued or
 * marked as sent) or one of their quotes is approved. The first of those moments is when they became a client.
 */
export const leadWhere: Prisma.ClientWhereInput = {
  jobs: { none: {} },
  invoices: { none: { issuedAt: { not: null } } },
  quotes: { none: { approvedAt: { not: null } } },
};
export const clientWhere: Prisma.ClientWhereInput = {
  OR: [
    { jobs: { some: {} } },
    { invoices: { some: { issuedAt: { not: null } } } },
    { quotes: { some: { approvedAt: { not: null } } } },
  ],
};
/** Counts that decide the lead label, included with each client. */
export const leadCounts = {
  _count: {
    select: {
      jobs: true,
      invoices: { where: { issuedAt: { not: null } } },
      quotes: { where: { approvedAt: { not: null } } },
    },
  },
} as const;
export const isLead = (counts: { jobs: number; invoices: number; quotes: number }) =>
  counts.jobs + counts.invoices + counts.quotes === 0;

/** List filters: active (not archived, leads included), lead, client (an active client past the lead stage), archived, all. */
export const clientStatuses = ['active', 'lead', 'client', 'archived', 'all'] as const;
export type ClientStatus = (typeof clientStatuses)[number];
export function clientStatusWhere(status: ClientStatus): Prisma.ClientWhereInput {
  if (status === 'all') return {};
  if (status === 'archived') return { archived: true };
  if (status === 'lead') return { archived: false, ...leadWhere };
  if (status === 'client') return { archived: false, ...clientWhere };
  return { archived: false };
}

/** The windows of the client list metrics: the last 30 days including today, the 30 before, and this calendar year. */
export function metricWindows(now: Date, timeZone: string) {
  const today = localDate(now, timeZone);
  return {
    recentStart: localMidnight(addDays(today, -29), timeZone),
    previousStart: localMidnight(addDays(today, -59), timeZone),
    yearStart: localMidnight(`${today.slice(0, 4)}-01-01`, timeZone),
  };
}

/** Last activity: the latest change to the client or any of its requests, quotes, jobs and invoices. */
export const lastActivitySql = (ids: string[]) => Prisma.sql`
  SELECT c.id, GREATEST(c."updatedAt",
    (SELECT max(r."updatedAt") FROM "ServiceRequest" r WHERE r."companyId" = c."companyId" AND r."clientId" = c.id),
    (SELECT max(q."updatedAt") FROM "Quote" q WHERE q."companyId" = c."companyId" AND q."clientId" = c.id),
    (SELECT max(j."updatedAt") FROM "Job" j WHERE j."companyId" = c."companyId" AND j."clientId" = c.id),
    (SELECT max(i."updatedAt") FROM "Invoice" i WHERE i."companyId" = c."companyId" AND i."clientId" = c.id)) AS "lastActivityAt"
  FROM "Client" c WHERE c.id = ANY(${ids}::text[])`;
