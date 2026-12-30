# Invoices report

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

## CSV

`GET /reports/invoices/csv` takes the same filters and `columns` (comma-separated keys; unknown keys 400).

- **Columns:** without `columns`, every column; with it, Invoice # and the chosen columns.
- **Delivery:** the file downloads (`invoices-report.csv`, UTF-8 with a byte-order mark).
- **Content:** the first line names the report, the date filter and range, any type chosen, the time zone and the currency. Amounts are decimals. Cells that could start a formula are prefixed with `'`; plain numbers, negative ones included, are not. The same cell rule applies to the taxation, checklist and chemical CSVs.

## Web

Reports page, under Taxation: **Invoices**.

- **Filters:** client, date type and range (Today, Yesterday, This week, Last week, Last 30 days, This month, Last month, This year, Last 12 months, All time, Custom range). Weeks start on the company's first day of the week.
- **Columns:** checkboxes remembered in this browser; Invoice # always shows.
- **Export:** **Export CSV** (the shown columns) and **Export all columns**.
- **Invoice types:** a row of six buttons (Draft, Awaiting payment, Past due, Paid, Bad debt, Void) with each count and total; choosing one filters the report, choosing it again clears it.
- **Table:** the totals, then the rows, 100 at a time with **Show more**.
