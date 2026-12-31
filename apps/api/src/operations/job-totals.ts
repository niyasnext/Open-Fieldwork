import { Prisma } from '@prisma/client';

export type JobTotals = {
  id: string;
  number: number;
  title: string;
  clientName: string;
  billingBasis: string;
  revenueCents: number;
  expenseCents: number;
  laborCostCents: number;
  materialCostCents: number;
};

/**
 * Every job of the company with what it earned and cost so far, newest first; added up in the database, because a
 * company has many thousands of jobs.
 *
 * - Revenue: a job earns its own allocation of a combined invoice. Scalar links without a membership (unenrolled
 *   history) still count once, never alongside their allocation. Drafts and void invoices do not count.
 * - Material: the lines of a one-off job, or those of the completed visits of a recurring one.
 * - Labor: stopped, payable time, rounded to a cent per entry.
 */
export const jobTotalsSql = (companyId: string) => Prisma.sql`
  WITH revenue AS (
    SELECT billed."jobId", sum(billed.cents) AS cents FROM (
      SELECT ij."jobId", ij."subtotalCents" - ij."discountCents" AS cents
      FROM "InvoiceJob" ij JOIN "Invoice" i ON i.id = ij."invoiceId"
      WHERE ij."companyId" = ${companyId} AND i.status NOT IN ('DRAFT', 'VOID')
      UNION ALL
      SELECT i."jobId", i."subtotalCents" - i."discountCents"
      FROM "Invoice" i
      WHERE i."companyId" = ${companyId} AND i."jobId" IS NOT NULL AND i.status NOT IN ('DRAFT', 'VOID')
        AND NOT EXISTS (
          SELECT 1 FROM "InvoiceJob" ij
          WHERE ij."companyId" = i."companyId" AND ij."jobId" = i."jobId" AND ij."invoiceId" = i.id)
    ) billed GROUP BY billed."jobId"
  ), expense AS (
    SELECT e."jobId", sum(e."amountCents") AS cents FROM "Expense" e
    WHERE e."companyId" = ${companyId} AND e."jobId" IS NOT NULL AND e."deletedAt" IS NULL GROUP BY e."jobId"
  ), labor AS (
    SELECT t."jobId", sum(round(t."durationSeconds"::numeric * t."hourlyCostCents" / 3600)) AS cents
    FROM "TimeEntry" t
    WHERE t."companyId" = ${companyId} AND t."jobId" IS NOT NULL AND t."deletedAt" IS NULL
      AND t.payable AND t."endedAt" IS NOT NULL
    GROUP BY t."jobId"
  ), material AS (
    SELECT j.id AS "jobId", sum(round(l.quantity * l."unitCostCents")) AS cents
    FROM "Job" j JOIN "JobLineItem" l ON l."jobId" = j.id
    WHERE j."companyId" = ${companyId} AND coalesce(j."recurringRule", '') = '' GROUP BY j.id
    UNION ALL
    SELECT j.id, sum(round(l.quantity * l."unitCostCents"))
    FROM "Job" j JOIN "Visit" v ON v."jobId" = j.id JOIN "VisitLineItem" l ON l."visitId" = v.id
    WHERE j."companyId" = ${companyId} AND j."recurringRule" <> '' AND v."companyId" = ${companyId}
      AND v.status = 'COMPLETED'
    GROUP BY j.id
  )
  SELECT j.id, j.number, j.title, c.name AS "clientName", j."billingBasis"::text AS "billingBasis",
    coalesce(revenue.cents, 0)::float8 AS "revenueCents", coalesce(expense.cents, 0)::float8 AS "expenseCents",
    coalesce(labor.cents, 0)::float8 AS "laborCostCents", coalesce(material.cents, 0)::float8 AS "materialCostCents"
  FROM "Job" j JOIN "Client" c ON c.id = j."clientId"
    LEFT JOIN revenue ON revenue."jobId" = j.id LEFT JOIN expense ON expense."jobId" = j.id
    LEFT JOIN labor ON labor."jobId" = j.id LEFT JOIN material ON material."jobId" = j.id
  WHERE j."companyId" = ${companyId} ORDER BY j."createdAt" DESC`;
