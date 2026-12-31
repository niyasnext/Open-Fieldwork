# Reports

Open Fieldwork's reports give office staff read-only views of invoices, receivables, transactions, products and services, quotes, requests, jobs, visits, team time, clients, client communications, deletions and lead sources, each with a CSV export. Most have filters and selectable columns. Routes use `/api/v1` and cookie authentication. The taxation report is described in [taxes.md](taxes.md#taxation-report).

## The reports

Each report has a page here and a file with the same name in `apps/web/components/reports/`; what they share is in `shared.tsx`.

- **Money:** [Invoices](reports/invoices.md), [Client balance summary](reports/client-balance.md), [Projected income and aged receivables](reports/receivables.md), [Transaction list](reports/transactions.md), [Products and services](reports/products.md).
- **Sales:** [Requests](reports/requests.md), [Quotes](reports/quotes.md), [Salesperson performance](reports/salesperson-performance.md), [Lead sources](reports/lead-sources.md).
- **Work:** [One-off jobs](reports/one-off-jobs.md), [Recurring jobs](reports/recurring-jobs.md), [Visits](reports/visits.md), [Team productivity](reports/team-productivity.md), [Timesheets](reports/timesheets.md).
- **Clients:** [Clients](reports/clients.md), [Client re-engagement](reports/client-reengagement.md), [Client contact info and property list](reports/contact-info.md), [Client communications](reports/client-communications.md).
- **Records:** [Delete log](reports/delete-log.md).

## The pages

`/reports` shows what was invoiced and received, a search, the list of reports by subject (Money, Work, New business, Clients, Team) and the revenue goal. It lists only what the person may see. Each report has its own address, `/reports/<key>`, such as `/reports/taxation`, with a field to go to the next report. The list and its search words are in `apps/web/lib/report-list.ts`.

**Taxation**, **Invoice aging and bad debt**, **Job follow-ups** and **Job profitability** are in the list too. The CSV of Job profitability has the jobs shown and is written in the browser (`apps/web/lib/csv.ts`) with the rules of the other files: amounts are decimals, a loss is a negative number, and text that could start a formula gets an apostrophe in front.

## Access

Administrators, and office users with the **Reports** permission (which needs Show pricing). Office users also need to view the areas a report shows: invoices for the invoice, client balance, receivables and transaction reports; quotes for the quotes and salesperson reports; requests for the requests report; jobs for the visits, one-off jobs, recurring jobs, team productivity and job follow-up reports; quotes, jobs and invoices for the clients and products reports; and all four for lead sources (`areaRoutes` in `apps/api/src/common/permissions.ts`). Reports that list the client base also need clients on the menu ([permissions.md](permissions.md#clients-of-assigned-work)). Anything missing is 403, field users get 403, and signed-out requests get 401. A report's page names any further requirement.

## Not supported

- The date a client first viewed a quote or invoice in the client hub (it is not recorded).
- Emailing a report's CSV; files download. The checklist report is the exception ([checklists.md](checklists.md)).

## Tests

`tests/integration/invoices-report.test.mjs`, `apps/api/src/finance/invoices-report.test.ts`, `apps/web/tests/invoices-report.test.cjs`.
