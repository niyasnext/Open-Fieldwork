// The reports: their addresses, their order and the words that find them. Pure and unit-tested.
import { can, nameAndAddressOnly, type Area, type Permissions } from './permissions';

export type ReportTopic = {
  /** The last part of the address: /reports/<key>. */
  key: string;
  name: string;
  description: string;
  /** Other words people look for. */
  words: string;
  /** The record areas an office user must be able to see. The API enforces the same. */
  areas?: Area[];
};

export const reportGroups: { name: string; reports: ReportTopic[] }[] = [
  {
    name: 'Money',
    reports: [
      {
        key: 'invoices',
        name: 'Invoices',
        description: 'Every invoice, by client, status and date',
        words: 'sales billing issued paid due list',
        areas: ['invoices'],
      },
      {
        key: 'receivables',
        name: 'Projected income and late invoices',
        description: 'Unpaid invoices by when they are due or how late they are',
        words: 'aged receivables overdue owed outstanding debtors collect',
        areas: ['invoices'],
      },
      {
        key: 'aging',
        name: 'Invoice aging and bad debt',
        description: 'Unpaid balances by time overdue, and what was written off',
        words: 'overdue uncollectible write off written',
        areas: ['jobs', 'invoices'],
      },
      {
        key: 'client-balances',
        name: 'Client balances',
        description: 'Invoiced, paid and owed per client in a period',
        words: 'account statement owes summary',
        areas: ['invoices'],
      },
      {
        key: 'transactions',
        name: 'Transaction list',
        description: 'Invoices, payments, deposits and refunds by entry date',
        words: 'ledger bookkeeping accountant export',
        areas: ['invoices'],
      },
      {
        key: 'taxation',
        name: 'Taxation',
        description: 'Tax charged and collected per rate',
        words: 'gst vat sales tax return',
        areas: ['invoices'],
      },
    ],
  },
  {
    name: 'Work',
    reports: [
      {
        key: 'job-profitability',
        name: 'Job profitability',
        description: 'Revenue, costs and profit of every job',
        words: 'margin labor expenses materials costing profit alert',
        areas: ['jobs', 'invoices'],
      },
      {
        key: 'visits',
        name: 'Visits',
        description: 'Planned and finished visits, with team and value',
        words: 'schedule appointments completed',
        areas: ['jobs'],
      },
      {
        key: 'one-off-jobs',
        name: 'One-off jobs',
        description: 'Jobs without a repeat, with status and value',
        words: 'single',
        areas: ['jobs'],
      },
      {
        key: 'recurring-jobs',
        name: 'Recurring jobs',
        description: 'Repeating jobs, their schedule and value',
        words: 'repeat contract maintenance monthly weekly',
        areas: ['jobs'],
      },
      {
        key: 'products',
        name: 'Products and services',
        description: 'What was quoted, scheduled and invoiced, per item',
        words: 'items catalog best selling line',
        areas: ['quotes', 'jobs', 'invoices'],
      },
    ],
  },
  {
    name: 'New business',
    reports: [
      {
        key: 'lead-sources',
        name: 'Lead sources',
        description: 'Where new clients come from and what they bring in',
        words: 'marketing referral google advertising',
        areas: ['requests', 'quotes', 'jobs', 'invoices'],
      },
      {
        key: 'requests',
        name: 'Requests',
        description: 'Requests with status, source and dates',
        words: 'enquiry inquiry booking',
        areas: ['requests'],
      },
      {
        key: 'quotes',
        name: 'Quotes',
        description: 'Quotes sent, approved and converted',
        words: 'estimate conversion win rate',
        areas: ['quotes'],
      },
      {
        key: 'salesperson-performance',
        name: 'Salesperson performance',
        description: 'Quotes and conversions per salesperson',
        words: 'sales team commission',
        areas: ['quotes'],
      },
    ],
  },
  {
    name: 'Clients',
    reports: [
      {
        key: 'clients',
        name: 'Clients',
        description: 'Clients with their work and value',
        words: 'customers lifetime',
        areas: ['quotes', 'jobs', 'invoices'],
      },
      {
        key: 'contact-info',
        name: 'Client contact info',
        description: 'Phone numbers, emails and addresses to export',
        words: 'customers mailing list properties',
      },
      {
        key: 'client-reengagement',
        name: 'Client re-engagement',
        description: 'Clients without work in the last 12 months',
        words: 'win back lost inactive',
      },
      {
        key: 'client-communications',
        name: 'Client communications',
        description: 'Emails sent to clients',
        words: 'mail messages delivered opened',
      },
      {
        key: 'job-follow-ups',
        name: 'Job follow-ups',
        description: 'Answers to the survey after a job',
        words: 'feedback rating review survey',
        areas: ['jobs'],
      },
    ],
  },
  {
    name: 'Team',
    reports: [
      {
        key: 'team-productivity',
        name: 'Team productivity',
        description: 'Visits, value and hours per person',
        words: 'employees crew performance',
        areas: ['jobs'],
      },
      {
        key: 'timesheets',
        name: 'Timesheets',
        description: 'Hours by person, job and day',
        words: 'payroll time labor',
      },
      {
        key: 'delete-log',
        name: 'Delete log',
        description: 'Records that were deleted, by whom and when',
        words: 'removed audit',
      },
    ],
  },
];

const all = reportGroups.flatMap((group) => group.reports);
export const reportTopic = (key: string | undefined) => all.find((report) => report.key === key);

type Person = { role: string; permissions?: Permissions | null };

/** The reports this person can use, with those that match a search. */
export function findReports(user: Person, search = '') {
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return reportGroups
    .map((group) => ({
      ...group,
      reports: group.reports.filter((report) => {
        const text = `${report.name} ${report.description} ${report.words} ${group.name}`.toLowerCase();
        return (
          !nameAndAddressOnly(user) &&
          (report.areas ?? []).every((area) => can(user, { area, level: 'VIEW' })) &&
          terms.every((term) => text.includes(term))
        );
      }),
    }))
    .filter((group) => group.reports.length);
}
