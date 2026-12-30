# Reports

Open Fieldwork's reports give office staff read-only views of invoices, receivables, transactions, products and services, quotes, requests, jobs, visits, team time, clients, client communications, deletions and lead sources, each with a CSV export. Most have filters and selectable columns. Routes use `/api/v1` and cookie authentication. The taxation report is described in [taxes.md](taxes.md#taxation-report).

## Access

Administrators, and office users with the **Reports** permission (which needs Show pricing). Office users also need to view the areas a report shows: invoices for the invoice, client balance, receivables and transaction reports; quotes for the quotes and salesperson reports; requests for the requests report; jobs for the visits, one-off jobs, recurring jobs and team productivity reports; quotes, jobs and invoices for the clients report; and all four for lead sources (`areaRoutes` in `apps/api/src/common/permissions.ts`). Reports that list the client base also need clients on the menu ([permissions.md](permissions.md#clients-of-assigned-work)). Anything missing is 403, field users get 403, and signed-out requests get 401. A report below names any further requirement.

## Invoices report

`GET /reports/invoices?dateField=&from=&to=&clientId=` returns `{dateField, from, to, clientId, timeZone, currency, columns, summary, rows}`, read in one snapshot.

- **Filters:**
  - `dateField`: `CREATED` (the default), `ISSUED`, `DUE` or `PAID`.
  - `from` and `to`: company-local inclusive dates, both or neither (all time). One without the other, or a start after the end, is a 400.
  - `clientId`: one client of the company (404 otherwise).
  - **Paid date:** when a paid invoice was paid in full, its latest payment or applied deposit. Only paid invoices have one.
  - `status`: narrows the rows, the summary and the CSV to one invoice type (see below); an unknown type is a 400.
- **Limit:** at most 5,000 invoices; more is a 400 asking for a shorter range or a client.
- **Order:** newest invoice number first.
- **Columns:** Invoice # (fixed, linked in the web app), then Client name, Client email, Sent to, Billing address, Service street, Service city, Service postal code, Subject, Created date, Issued date, Due date, Marked paid date, Days to paid, Visits assigned to, Job #s, Status, Line items, Total, Balance, Tax (%), Deposit, Discount, Tax amount, and each invoice custom field (`custom:<id>`).
  - **Sent to:** the addresses of the invoice's first emailed send once delivered (accepted recipients, else the original ones). An invoice only marked as sent, or not yet delivered, has none.
  - **Billing address:** a client keeps one billing address text, so it is one column.
  - **Service address:** the invoice's property, else its job's, else its first source job's.
  - **Visits assigned to:** the people on the visits the invoice bills, or, for an invoice that bills no visits, on its jobs' visits; names in alphabetical order.
  - **Status:** Draft, Awaiting payment, Partially paid, Past due (awaiting or partially paid after the due date), Paid, Void or Bad debt.
  - **Balance:** total less paid; void and bad-debt invoices owe nothing.
  - **Line items:** each line as "Hedge trim (2, 90.00)".
  - **Days to paid:** whole days from the issued date to the paid date.
- **Summary:** the matching invoices' count, total, payments collected (paid amounts), balance and tax.
- **Invoice types:** `statusCounts` gives the count and total of each type among the invoices the other filters match: `DRAFT`, `AWAITING_PAYMENT` (including partly paid), `PAST_DUE`, `PAID`, `BAD_DEBT` and `VOID`. The counts stay when `status` narrows the rows. `BAD_DEBT` doubles as the bad debt report.
- **Weekly chart:** `weekly` is `{ weekStartsOn, weeks: [{ start, count, issuedCents, collectedCents }], omittedWeeks }`.
  - **Which invoices:** the invoices the client and date filters match, whatever the type filter. Drafts (never issued) and void invoices are left out; bad debt keeps its issued value. The chart follows the client filter.
  - **Weeks:** each invoice counts in the company week of its local issued date (`TimeSettings.weekStartsOn`, default Monday). `issuedCents` is the invoices' totals and `collectedCents` what has been paid on them so far (payments and applied deposits, as in the summary), whenever it was paid.
  - **Span:** an issued-date range charts every week from the range's first to its last, empty weeks included. Other date types chart from the first to the last week with an issued invoice. At most the latest 53 weeks are charted; `omittedWeeks` counts the rest.
  - **Web:** two bars a week (Issued dark, Collected light) under the totals, about eight week labels ending at the latest week, a tooltip per week ("Week of Oct 12: ₹5,738.30 issued (11 invoices), ₹1,480.00 collected") and a description for screen readers.

### CSV

`GET /reports/invoices/csv` takes the same filters and `columns` (comma-separated keys; unknown keys 400).

- **Columns:** without `columns`, every column; with it, Invoice # and the chosen columns.
- **Delivery:** the file downloads (`invoices-report.csv`, UTF-8 with a byte-order mark).
- **Content:** the first line names the report, the date filter and range, any type chosen, the time zone and the currency. Amounts are decimals. Cells that could start a formula are prefixed with `'`; plain numbers, negative ones included, are not. The same cell rule applies to the taxation, checklist and chemical CSVs.

### Web

Reports page, under Taxation: **Invoices**.

- **Filters:** client, date type and range (Today, Yesterday, This week, Last week, Last 30 days, This month, Last month, This year, Last 12 months, All time, Custom range). Weeks start on the company's first day of the week.
- **Columns:** checkboxes remembered in this browser; Invoice # always shows.
- **Export:** **Export CSV** (the shown columns) and **Export all columns**.
- **Invoice types:** a row of six buttons (Draft, Awaiting payment, Past due, Paid, Bad debt, Void) with each count and total; choosing one filters the report, choosing it again clears it.
- **Table:** the totals, then the rows, 100 at a time with **Show more**.

## Client balance summary

- **Route:** `GET /reports/client-balances?from=&to=&show=ALL|OWING|CREDIT` returns `{from, to, show, timeZone, currency, overview, rows}`, read in one snapshot. Dates are company-local and inclusive, both or neither (all time); otherwise 400.
- **Amounts per client:**
  - _invoiced_: invoices sent in the range (issued or marked as sent; bad debt included, drafts and voided invoices not);
  - _written off_: bad debt recorded in the range;
  - _paid to date_: payments recorded in the range, less refunds made in it, plus deposits received in it (voided deposits never);
  - _initial balance_: standing initial balances set in the range;
  - _balance_ = invoiced + initial balance − written off − paid. Over all time it equals the client's billing-card balance (open invoice balances less unapplied credit); a range gives the balance built up within it.
- **Rows:** clients with any of these amounts, largest balance first (then by name), with name, phone and email. `show` keeps owing (positive) or credit (negative) clients.
- **Overview:** the number of clients owing and the total owed; the number with credit and the total credit.
- **CSV:** `GET /reports/client-balances/csv` (same filters; `client-balance-summary.csv`) with Client, Balance, Paid to date, Invoiced, Initial balance, Written off, Phone and Email.
- **Web:** a **Client balances** card under Invoices: Show (All clients with activity, Owing, With credit), a period (This year, Last 12 months, All time, Custom range), the two overview figures, the table (names link to the client; credit reads "₹25.00 credit") and **Export CSV**.

## Products and services

- **Route:** `GET /reports/products-services?from=&to=` returns `{from, to, timeZone, currency, totals, columns, rows}`, read in one snapshot. Dates as for the other reports (both or neither; 400 otherwise).
- **Uses:**
  - _quoted_: lines on quotes sent in the range; an optional item the client left out is not counted;
  - _jobs_: lines on scheduled jobs (with a dated visit), dated by their first dated visit;
  - _invoiced_: lines on invoices sent in the range (issued or marked as sent; bad debt included, drafts and voided invoices not). A progress invoice's line counts its billed share, not the item total.
- **Items:** line items copy a catalog item's name rather than linking to it, so lines group by name, ignoring case and repeated spaces; the first spelling names the row. A catalog item of the same name gives its type (Service or Product); otherwise "Not in catalog".
- **Each row:** the number of lines and their amount for each use. Rows are sorted by invoiced amount, then quoted, then scheduled, then name; totals follow.
- **Columns:** `columns` (`{key, label}` after Item). The CSV takes `columns=` (comma-separated keys, in the order asked; unknown keys are 400; without it, every column). Shared rule: `common/report-columns.ts`.
- **CSV:** `GET /reports/products-services/csv` (`products-and-services.csv`) with Item, Type, In catalog, the three counts and amounts, and a Total line.
- **Web:** a **Products and services** card under Client balances, with the Invoices report's ranges, **Columns** (kept in the browser), the table with a total row, **Export CSV** (chosen columns) and **Export all columns**.

## Projected income and aged receivables

- **Invoices:** those awaiting payment (issued or partly paid) with a balance; drafts, paid, void and bad-debt invoices owe nothing here. Days are company-local whole days (the business report's aging totals count from the due instant).
- **Projected income:** `GET /reports/projected-income?bucket=` returns `{today, timeZone, currency, bucket, categories, columns, rows}`. `columns` (`{key, label}` after Invoice #) are client, email, phone, subject, issued date, due date, days until due or days late, category, total, balance; aged receivables returns them too.
  - **Categories:** Late, Due within 7 days (today to 6 days), Due in 7 to 30 days, Due in 31 to 60 days, Due in over 60 days, No due date. Each has a count and a balance.
  - **Rows:** invoice number, subject, client name, email and phone, issued and due dates, days until due (negative when late), total, balance and category; late first, then by due date, undated last.
  - **Filter:** `bucket` narrows the rows; the categories stay. An unknown category is a 400.
- **Aged receivables:** `GET /reports/aged-receivables?bucket=`: only late invoices, with days late, in 1–30, 31–60, 61–90 and over 90 days late, the latest first.
- **CSV:** `GET /reports/receivables/csv?view=PROJECTED|AGED&bucket=&columns=` (`receivables.csv`) with the client's email and phone (useful for follow-up), dates, days, category, total and balance, and a Total line. A category of the other view is a 400. `columns=` (comma-separated keys) gives Invoice # and the chosen columns in the order asked, with the total under Balance when it is chosen; unknown keys are 400; without it, every column. The CSV keeps the report order.
- **Web:** a **Projected income** card under Client balances with a Projected income | Aged receivables switch, the category buttons (pressed to filter, again to clear), the table (invoice numbers link to the invoice; "Due today", "In 10 days", "40 days late"; rows sort by a clicked header, empty values last) and **Export CSV**.

## Quotes

- **Route:** `GET /reports/quotes?dateField=DRAFTED|APPROVED|CONVERTED&from=&to=&clientId=&salespersonId=&status=` returns `{…filters, timeZone, currency, columns, statusCounts, conversion, summary, rows}`, read in one snapshot. Dates as for the other reports; an unknown client or salesperson is a 404; at most 5,000 quotes.
- **Columns:** Quote # (fixed, linked), then Client name, email and phone, Service street, city and postal code, Salesperson, Title, Status, Line items (counted lines; an optional item the client left out is not listed), Subtotal, Total, Discount, Required deposit, Collected deposit (deposits recorded against the quote, voided ones not), Job #s, Sent by user, Drafted date, Sent date, Sent to, Changes requested date, Approved date, Converted date, Archived date, and each quote custom field.
  - **From the audit log** (the quote itself keeps only the latest send): the first send (or re-approval request) gives the sent date and the sender; the first change request (staff or client hub) gives its date; the latest archiving gives the archived date of an archived quote.
  - **Sent to:** the recipients of the first send (accepted ones once delivered).
  - **Converted date:** when its job was created.
  - **Total:** the quote total after discount and tax.
- **Status overview:** `statusCounts` counts Draft, Awaiting response, Changes requested, Approved, Converted and Archived among the quotes the other filters match; `status` narrows the rows, the summary and the CSV.
- **Sent and converted:** quotes first sent in the range and quotes converted in the range, with their counts and values, and the rate converted ÷ sent (more than 100% when quotes converted without being sent; none without sends). They follow the client and salesperson filters but not the drafted, approved or converted filter.
  - **By month:** `conversion.monthly` is `{ months: [{ month, sentCount, sentCents, convertedCount, convertedCents, ratePercent }], omittedMonths }`.
    - **Which month:** a quote counts in the company-local month of its first send, and a conversion in the month its job was created. The month's rate is converted ÷ sent, or null when nothing was sent.
    - **Span:** a date range sets the months shown, empty ones included. Without a range they run from the first to the last month with activity, at most the latest 24 (`omittedMonths` counts the rest). It follows the client and salesperson filters and the range, not the drafted, approved or converted filter.
    - **Web:** two bars a month (Sent and Converted values) under the figures, with the counts, values and rate in each month's tooltip and the description.
- **CSV:** `GET /reports/quotes/csv` with the same filters and `columns` (`quotes-report.csv`).
- **Web:** a **Quotes** card after Lead sources: client, salesperson, date and range filters, Columns, both exports, figures for quotes sent, converted, the conversion rate and quotes listed, six status buttons that filter, and the table.

## Requests

- **Route:** `GET /reports/requests?dateField=CREATED|ASSESSMENT&from=&to=&clientId=&status=` returns `{…filters, timeZone, columns, statusCounts, rows}`, newest first, at most 5,000.
  - **Created within:** when the request was created (submitted or entered).
  - **Assessment within:** when its assessment is scheduled; an unscheduled assessment is in no range.
- **Columns:** Requested on (fixed, linked: the requested date, else the created date), then Client name, email and phone, Service street, city and postal code, Request title, Assessment date ("No assessment", "Unscheduled" or the date), Assigned to (the assessment's team), Quote #s and Job #s (the quote or job it was converted into), Status, Created date, and one column per request form question.
  - **Questions:** answers are matched by the question's wording, so a reworded question starts a new column; at most 50 question columns, the most answered first.
- **Status overview:** counts of New, Assessment scheduled, Assessment completed, Converted and Archived for the date filter; the client filter does not change it. `status` narrows the rows and the CSV.
- **CSV:** `GET /reports/requests/csv` with the same filters and `columns` (`requests-report.csv`).
- **Web:** a **Requests** card after Quotes: client, date and range filters, Columns (questions included), both exports, five status buttons that filter, and the table.

## Client communications

- **Route:** `GET /reports/client-communications?from=&to=` returns `{from, to, timeZone, columns, truncated, summary, rows}`: every email queued for a client, newest first, by when it was requested (both dates or neither), at most the latest 5,000. The messages and their clients are the client Communication tab's (`apps/api/src/crm/client-communications.ts`): quote, invoice, receipt, statement, client hub login, general, signature copy, booking, follow-up, appointment reminder, automated and form report emails; staff notices never appear.
- **Columns:** Client name (fixed, linked), Via (always Email: Open Fieldwork sends no text messages), Sent date (when the mail channel accepted it: the local test mailbox, the SMTP relay or Amazon SES), To, Subject (the record's description and link when the email has no subject of its own), Status, Type, Requested (the instant).
  - **Status:** Sent (accepted by the mail channel, which does not prove it reached the inbox), Not sent (waiting, or "Not sent: email is not set up"), Failed, Cancelled.
- **Summary:** emails, sent, not sent and failed.
- **Not supported:** open tracking, bounces and complaints (Amazon SES feedback is shown elsewhere, see [email-feedback.md](email-feedback.md)), and columns for the sender, CC, BCC and attachments.
- **CSV:** `GET /reports/client-communications/csv` with the same range and `columns` (`client-communications-report.csv`).
- **Web:** a **Client communications** card after Client contact info with "Sent within" ranges (This week, This month, Last 12 months, Last 30 days, Last 90 days, This calendar year, A custom range), Columns, both exports, the four totals and the table.

## Client contact info and property list

No filters (any query is 400); archived clients and their properties are left out; at most 5,000 rows.

- **Contact info:** `GET /reports/client-contacts` returns `{asOf, timeZone, columns, summary: {clients, leads}, rows}` by client name. Columns: Contact (fixed, linked), Lead ("Yes" or "No" now, by the client list's lead rule; the web header reads "Lead (as of <now>)"), Phone, Email, Billing address (hidden until chosen), Created date and Lead source. A client has one name, so there is no separate company column.
- **Properties:** `GET /reports/properties` returns `{timeZone, columns, summary: {properties}, rows}` by client name, then property name. Columns: Client name (fixed, linked), Property name, Street, City, Postal code, Tax name and Tax rate (%) (the property's own tax; a group shows its combined rate; none when the property uses the company default). Properties keep one address line, a city and a postal code.
- **CSV:** `GET /reports/client-contacts/csv` and `GET /reports/properties/csv` with `columns` (`client-contact-info.csv`, `property-list.csv`).
- **Web:** a **Client contact info** card after Clients with a "Contact info | Properties" select, the counts, Columns, both exports and the table.

## Delete log

- **Route:** `GET /reports/delete-log?userId=` returns `{userId, timeZone, columns, total, truncated, rows}`: the audit log's deletion entries, newest first, at most the latest 5,000 (`truncated` says when there are more). An unknown team member is 404; any other query is 400.
- **What is listed:** clients, properties, jobs, visits, expenses, time entries, notes, products and services, custom fields, quote templates, request forms, crews, chemicals, tank mixtures, sales pipeline tasks, schedule tasks and events, payment terms and draft invoices. Quotes and requests are archived, and sent invoices voided, rather than deleted, so they never appear.
- **Columns:** Type; Title from what the deletion kept ("Job #42 — Hedges", "Visit on job #42 (2046-01-05)" or "(unscheduled)", "Visit on 2026-10-17" for a time entry's category and day, a note's first 80 characters, "Order mulch (12 tasks)" for a repeating schedule task deleted with its later dates, "Team lunch (2026-10-17)" for a schedule event); Client (directly, or through the job or quote, invoice or request a record belonged to; a deleted job or client is resolved from its own deletion entry); Deleted by; Deleted on (the local date; `deletedAt` keeps the instant).
- **CSV:** `GET /reports/delete-log/csv?userId=&columns=` (`delete-log.csv`).
- **Web:** a **Delete log** card after Client re-engagement with an "Everyone | <member>" filter, the count, Export CSV and the table ("No deletions recorded" when empty).

## Client re-engagement

- **Route:** `GET /reports/client-reengagement` (no filters; any query is 400) returns `{since, timeZone, currency, columns, rows}`: clients, not archived, whose most recent closed job closed before `since`, the same date a year ago in the company time zone (29 February becomes 28 February). A job closed on or after that date counts as closed in the last 12 months.
  - Clients that never had a closed job are not listed (the report targets former customers). A client with an active job can still be listed, for example one with an ongoing recurring job.
  - Most recently closed first, then by name; at most 5,000.
- **Columns:** Name (fixed, linked to the client), Phone #, Email, Billing address and Last job closed (the local date).
- **CSV:** `GET /reports/client-reengagement/csv?columns=` (`client-reengagement-report.csv`).
- **Web:** a **Client re-engagement** card after Team productivity with Columns, both exports and the table.

## Transaction list

All invoices and recorded payments in a range. Online payment attempts that did not succeed are left out.

- **Route:** `GET /reports/transactions?type=ALL|PAID|REFUNDED|INVOICED&from=&to=&groupBy=day|week` (both dates or neither) returns `{type, from, to, timeZone, currency, columns, overview, rows, chart}`, newest first, at most 5,000 listed.
  - **Entries:** invoices issued (sent; drafts and voided invoices left out) on their issue date; invoice payments and payments for several invoices (once) on their entry date; deposits on their received date (deposits voided as mistakes left out; a refunded deposit stays, with its refund date); refunds of payments on their refund date; and a refunded deposit's refund on the day it was refunded.
  - **Overview:** paid or deposited, refunded and invoiced, each a count and a total, over every entry in the range; the type filter narrows the list, not the overview. **Balance:** invoiced less paid or deposited, plus refunded.
- **Columns:** Client name (fixed, linked), Date, Type (Invoice, Payment, Deposit, Refund), Total, Note (a refund's note), Reference / check # (the recorded reference), Invoice #, Method, Job # (the invoices' jobs), Postal code (the invoice's property), Paid - tax (the part of the amount applied to invoices that is not their tax, by each invoice's own tax share; for an invoice, its total less tax; none for a deposit not yet applied), Refunded on (a payment's latest refund, or a refunded deposit's refund date).
- **Chart (Growth and Cumulative):** `groupBy=day|week` (default day) adds `chart: {groupBy, regrouped, omitted, points: [{start, paidCents, refundedCents, invoicedCents, cumulativePaidCents, cumulativeRefundedCents, cumulativeInvoicedCents}]}`.
  - It draws the overview's three figures (paid or deposited, refunded, invoiced) for every entry in the range on its entry date. The type filter narrows the list, not the chart.
  - Every day or week of the range is a point, zeros included (`apps/api/src/finance/transaction-chart.ts`). "All time" spans the first to the last entry. A daily chart over 400 days becomes weekly (`regrouped`), and at most 520 weeks are drawn (`omitted`; the running totals still count them). Weeks start on the company's week start (Monday by default) and are labeled by their first day.
  - The CSV ignores `groupBy` and carries the list.
- **CSV:** `GET /reports/transactions/csv` with the same filters and `columns` (`transaction-list.csv`).
- **Web:** a **Transaction list** card after Receivables with "Entry date within" (the Client communications ranges, default This month), three clickable figures (Paid or deposited, Refunded, Invoiced) and the balance, Columns, both exports and the table. It also offers List, Growth and Cumulative views, with Day and Week for the charts: three lines in the figures' names, an amount axis, and a note that each figure counts every entry whatever type the list shows (`apps/web/lib/transaction-chart.ts`).

## Timesheets

Office users with Reports and everyone's timesheets, and administrators.

- **Route:** `GET /reports/timesheets?from=&to=&groupBy=day|week` (both dates or neither) returns `{from, to, timeZone, columns, summary: {entries, hours, people: [{userId, name, seconds, hours}]}, rows, chart}`: finished, undeleted time entries started in the range (local dates), by person, then start; at most 5,000. A running timer has no end yet and appears once stopped. Rows include `approved`.
- **Columns:** Name (fixed), Date, Start time and End time (local HH:mm), Hours (two decimals), Working on (the category and the job or request it was for, linked: "Visit: Job #12 — Hedges"; otherwise the category), Note, Client name (through the job, visit or assessment; hidden until chosen).
- **Chart (Growth and Cumulative):** `chart: {groupBy, regrouped, omitted, points: [{start, createdHours, approvedHours, cumulativeCreatedHours, cumulativeApprovedHours}]}`; `groupBy` is `day` (default) or `week`, anything else is 400.
  - Created is the hours of every finished entry on the company-local day it started. Approved counts only the entries approved or paid, on the same day.
  - Every day or week of the range is a point. With all time, the points run from the first entry to the last.
  - Weeks start on the company's week start (time settings, Monday by default) and are labeled by their first day.
  - A range of more than 400 days by day is shown by week (`regrouped`). Beyond 520 weeks, only the latest are shown (`omitted`); the earlier ones still count in the running totals.
  - The CSV ignores `groupBy`.
  - **Web:** the card has **List**, **Growth** and **Cumulative**, and Day and Week for the charts. The SVG line chart shows both series with a legend, a rounded hours axis, spaced date labels, a tooltip per point (created and approved hours) and a description for screen readers.
  - **Tests:** `apps/api/src/time/timesheet-chart.test.ts`, `apps/web/tests/timesheet-chart.test.cjs`, and the timesheets scenario in `tests/integration/invoices-report.test.mjs`.
- **CSV:** `GET /reports/timesheets/csv` with the same range and `columns` (`timesheets-report.csv`).
- **Web:** a **Timesheets** card after Salesperson performance with the same ranges as Client communications (default This week), per-person and total hours, Columns, both exports and the table.

## Salesperson performance

- **Route:** `GET /reports/salesperson-performance?from=&to=` (both or neither) returns `{from, to, timeZone, currency, columns, summary, rows}`: one row per team member named as salesperson on a quote drafted in the range, or on an invoice issued in it, by name.
  - **Quotes:** those drafted in the range, whenever they were sent, converted or archived. Sent: ever sent. Converted: became a job. Archived: archived now. Values are quote totals.
  - **Conversion rate:** converted ÷ (sent + converted without ever being sent), one decimal; none when the base is zero. (Only approved quotes convert, and they were sent, so the second term is normally zero.)
  - **Issued invoices:** sent invoices (issued, partly paid, paid or bad debt) issued in the range that name the salesperson, with their totals.
- **Summary:** salespeople, sent, converted, drafted and issued values, and the overall conversion rate.
- **CSV:** `GET /reports/salesperson-performance/csv` with the same range and `columns` (`salesperson-performance-report.csv`).
- **Web:** a **Salesperson performance** card after Team productivity with "Drafted within" (default Last 30 days), Columns, Export CSV, four totals and the table.

## Team productivity

Office users with Reports, everyone's timesheets and viewing jobs (Reports already needs Show pricing), and administrators.

- **Route:** `GET /reports/team-productivity?from=&to=` (by visit date; both or neither) returns `{from, to, timeZone, currency, columns, summary, rows}`: one row per active team member, plus deactivated members with work in the range, by name.
- **Visits:** the member's assigned visits starting in the range. Cancelled visits never count.
- **Job revenue,** for visits in the range:
  - a one-off job's value with its **last** visit, when that visit is in the range (the value is the job's line items after its discount, before tax: the job costing revenue);
  - each visit of a recurring per-visit job at its own price;
  - any other visit whose priced lines differ from the job's (a customized visit price), at its own price.
  - **Split:** among the visit's assignees by the finished time each tracked on that visit; equally when none of them tracked any; an assignee who tracked nothing while another did gets nothing. Time from someone not assigned does not count. Whole cents that add up (largest remainder). Revenue on a visit nobody was assigned to is shown in the summary as not attributed.
- **Time:** finished, undeleted time entries started in the range. **Time tracked on jobs:** entries on a job or visit; **General time tracked:** the rest (including assessment time); **Total time tracked**; all as HH:mm.
- **Job productivity:** revenue per hour of job time; **Overall productivity:** revenue per hour of all time; none without time.
- **CSV:** `GET /reports/team-productivity/csv` with the same range and `columns` (`team-productivity-report.csv`).
- **Web:** a **Team productivity** card after Clients with ranges (Last week, Last 30 days, Last month, This year, Last 12 months, All time, Custom range), Columns, Export CSV, four totals (Visits, Job revenue, Not attributed, Time tracked) and the table.

## Clients

- **Route:** `GET /reports/clients?status=ALL|ACTIVE|LEAD&leadSource=ALL|WITH|WITHOUT&from=&to=` returns `{…filters, timeZone, currency, columns, summary, rows}`, by client name, at most 5,000. Archived clients are left out.
  - **Status:** leads, active clients, or both. A client is a lead until a job is created for them, an invoice is sent to them or one of their quotes is approved (the client list's rule, `apps/api/src/crm/client-lifecycle.ts`).
  - **Lead source:** with one, without one, or either. **Created:** when the client was added, in the company time zone.
- **Columns:** Client (fixed, linked), Status and Created date, Lead source, optional UTM source, medium, campaign and content (from the tags of the request or booking link that created the client; see [request-forms.md](request-forms.md)), Sent quotes and their value (quotes ever sent; drafts not), Jobs and their value (every job, at its total), Sent invoices and their value (issued or marked as sent, bad debt included; drafts and voided invoices not), Conversion rate (the share of the client's sent quotes that became jobs, one decimal; none without a sent quote).
- **Summary:** clients listed and how many are leads, and the sent quotes, jobs and sent invoices values.
- **CSV:** `GET /reports/clients/csv` with the same filters and `columns` (`clients-report.csv`).
- **Web:** a **Clients** card after Recurring jobs: "Leads and active | Active | Leads", "With or without lead source | With lead source | Without lead source", the created range, Columns, both exports, the summary and the table.

## One-off and recurring jobs

Both are newest job first, at most 5,000 jobs, and leave cancelled visits out (cancelled visits are kept on the job but not reported).

- **One-off route:** `GET /reports/one-off-jobs?dateField=SCHEDULED_VISITS|SCHEDULED_START|CREATED|CLOSED|UNSCHEDULED&from=&to=&clientId=` returns `{…filters, timeZone, currency, costing, columns, summary, rows}`.
  - **Scheduled visits within:** jobs with a visit starting in the range. **Scheduled start within:** the job's first visit starts in the range. **Job created**, **Closed within** (closed jobs by when they closed). All time: every job with a dated visit, every job, or every closed job. **Unscheduled visits:** jobs with a visit without a date; dates are then refused (400).
  - **Columns:** Job # (fixed, linked), Created date, Client name, Lead source, Title, Schedule start date (the first visit), Closed date, Visits assigned to, Total revenue (the line items before discount and tax), Client email and phone, Line items, Billing address, Service street, city and postal code, Invoice #s (not voided), Quote #, Quote discount, Online booking (Yes when the job came from a booking form) and each job custom field.
  - **Job costing columns** (only for users with the Job costing permission; others get neither the columns nor the values, and asking the CSV for one is 400): Expenses total, Time tracked (payable time as HH:mm), Labour cost total, Line item cost total, Total costs, Profit and Profit % (one decimal). They are the job's profit bar exactly (revenue after the job discount, payable time, undeleted expenses), so the report and the job page agree.
  - **Summary:** jobs listed and their total revenue, plus total costs and profit with Job costing. The summary follows the listed jobs and every filter.
- **Recurring route:** `GET /reports/recurring-jobs?billing=ALL|PER_VISIT|FIXED_PERIOD&active=ALL|ACTIVE|CLOSED&from=&to=&clientId=`; **Started** means the job's first visit starts in the range.
  - **Columns:** Job #, Job title, Client name, email and phone, Service street, city and postal code, Billing address, Billing type (Per visit, Fixed price, or Not set), Invoice reminders (the job's reminder plan in the job page's words; Open Fieldwork reminds staff to invoice rather than invoicing by itself), Visits assigned to, Line items, Total, Completed visits, Number of invoices, Schedule start and end dates (first and last visit) and each job custom field. No job costing.
  - **Summary:** jobs listed, how many are active, and their completed visits.
- **CSV:** `GET /reports/one-off-jobs/csv` and `GET /reports/recurring-jobs/csv` with the same filters and `columns` (`one-off-jobs-report.csv`, `recurring-jobs-report.csv`).
- **Web:** **One-off jobs** and **Recurring jobs** cards after Visits, each with its filters, Columns, both exports, the summary and the table.

## Visits

- **Route:** `GET /reports/visits?dateMode=START|UNSCHEDULED&from=&to=&clientId=&item=&completed=ALL|YES|NO&assignedTo=` returns `{…filters, timeZone, currency, columns, totals, rows}`, in start order, at most 5,000.
  - **Start within:** visits starting in the range (all time: every dated visit). **Unscheduled:** visits without a date; dates are then refused (400). Cancelled visits are never listed and do not count towards a one-off job's scheduled visits.
  - **Line item:** visits with a line of that name (ignoring case and spaces); the web offers the catalog's items.
  - **Completed:** completed visits, or the others. **Assigned to:** a team member, or `UNASSIGNED` for visits with nobody.
- **Columns:** Job # (fixed, linked), then Date ("(anytime)" for anytime visits, "Unscheduled" without one), Visit title (the job title; visits have no title of their own), Client name, email and phone, Service street, city and postal code, Visit completed, Assigned to, Line items (the visit's own priced lines), One-off job, Visit based, Scheduled duration (hours as a decimal; none for anytime visits), Time tracked (finished, undeleted time entries on the visit, as HH:mm), Job type (One-off or Recurring), and each job custom field.
  - **One-off job:** the job's value divided over its scheduled visits, in whole cents that add up to the job's value; an unscheduled visit shows none.
  - **Visit based:** for recurring jobs billed per visit, the visit's own price (its lines). Fixed-period recurring jobs show neither.
- **Totals:** one-off jobs (each job with a listed visit once, at its whole value), recurring jobs (the per-visit prices) and their sum, with the number of visits. The client filter narrows the rows but not the totals; every other filter changes both.
- **CSV:** `GET /reports/visits/csv` with the same filters and `columns` (`visits-report.csv`), ending with a Totals line.
- **Web:** a **Visits** card after Requests: "Start within | Unscheduled", the range (start within only), client, line item, "All visits | Completed | Not completed" and "Anyone | Unassigned | <member>" filters, Columns, both exports, four totals and the table.

## Lead sources

- **Route:** `GET /reports/lead-sources?from=&to=` returns `{from, to, timeZone, currency, totals, columns, rows}`, read in one snapshot. The dates filter when leads were created (both or neither; 400 otherwise).
- **Leads:** every client starts as a lead, so the leads of a range are the clients created in it, grouped by their lead source ("No lead source" when none, listed last).
- **Per source:** the number of leads; how many have a request, a quote or a job (any status); how many have a sent invoice (issued or marked as sent, bad debt included, drafts and voided invoices not); and the invoice value, the total of each lead's first sent invoice (earliest sent, then lowest number), because the first payment is what counts.
- **Order:** by invoice value, then leads, then name; a total row follows. An inactive source is shown as such.
- **Columns:** `columns` (`{key, label}` after Lead source). The CSV takes `columns=` (comma-separated keys, in the order asked; unknown keys are 400; without it, every column).
- **CSV:** `GET /reports/lead-sources/csv` (`lead-source-report.csv`) with the same columns and a Total line.
- **Web:** a **Lead sources** card under Products and services, with ranges (Last week, Last 30 days, Last month, This year, Last 12 months, All time, Custom range), **Columns** (kept in the browser), the table with a total row, **Export CSV** and **Export all columns**.

## Not supported

- The date a client first viewed a quote or invoice in the client hub (it is not recorded).
- Emailing a report's CSV; files download. The checklist report is the exception ([checklists.md](checklists.md)).

## Tests

`tests/integration/invoices-report.test.mjs`, `apps/api/src/finance/invoices-report.test.ts`, `apps/web/tests/invoices-report.test.cjs`.
