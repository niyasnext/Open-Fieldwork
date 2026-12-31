import type { Prisma } from '@prisma/client';
import { effectivePermissions, viewsArea, type RecordArea } from '../common/permissions';

/** The recorded entries that belong to an area, by what they are about. */
const areaEntries: Partial<Record<RecordArea, string[]>> = {
  requests: ['request', 'assessment'],
  quotes: ['quote', 'deposit', 'quote_template'],
  jobs: ['job', 'visit', 'chemical_treatment'],
  invoices: ['invoice', 'payment', 'invoiceBatch', 'invoiceDelivery', 'invoicingReminder'],
};
/** Entries about a client that are about its balance. */
const balanceActions = [
  'client_payment.recorded',
  'client.initial_balance_set',
  'client.initial_balance_removed',
  'client.statement_emailed',
];

/** What the home page's recent activity leaves out for a person: areas that are off, other people's time and expenses, and profit alerts. */
export function hiddenActivity(actor: { role: string; permissions?: unknown }): Prisma.AuditLogWhereInput[] {
  const p = effectivePermissions(actor);
  const entityTypes = [
    ...Object.entries(areaEntries).flatMap(([area, types]) => (viewsArea(actor, area as RecordArea) ? [] : types)),
    ...(p.timesheets === 'ALL' ? [] : ['timeEntry', 'payrollBatch']),
    ...(p.expenses === 'ALL' ? [] : ['expense']),
  ];
  const actions = [
    ...(viewsArea(actor, 'invoices') ? [] : balanceActions),
    // Profit alert notices carry margins, so only staff with Job costing see them.
    ...(p.jobCosting ? [] : ['job.profit_alert']),
  ];
  return [{ entityType: { in: entityTypes } }, { action: { in: actions } }];
}
