# One-off jobs report

Newest job first, at most 5,000 jobs. Cancelled visits are left out (they are kept on the job but not reported).

- **Route:** `GET /reports/one-off-jobs?dateField=SCHEDULED_VISITS|SCHEDULED_START|CREATED|CLOSED|UNSCHEDULED&from=&to=&clientId=` returns `{…filters, timeZone, currency, costing, columns, summary, rows}`.
  - **Scheduled visits within:** jobs with a visit starting in the range. **Scheduled start within:** the job's first visit starts in the range. **Job created**, **Closed within** (closed jobs by when they closed). All time: every job with a dated visit, every job, or every closed job. **Unscheduled visits:** jobs with a visit without a date; dates are then refused (400).
  - **Columns:** Job # (fixed, linked), Created date, Client name, Lead source, Title, Schedule start date (the first visit), Closed date, Visits assigned to, Total revenue (the line items before discount and tax), Client email and phone, Line items, Billing address, Service street, city and postal code, Invoice #s (not voided), Quote #, Quote discount, Online booking (Yes when the job came from a booking form) and each job custom field.
  - **Job costing columns** (only for users with the Job costing permission; others get neither the columns nor the values, and asking the CSV for one is 400): Expenses total, Time tracked (payable time as HH:mm), Labour cost total, Line item cost total, Total costs, Profit and Profit % (one decimal). They are the job's profit bar exactly (revenue after the job discount, payable time, undeleted expenses), so the report and the job page agree.
  - **Summary:** jobs listed and their total revenue, plus total costs and profit with Job costing. The summary follows the listed jobs and every filter.
- **CSV:** `GET /reports/one-off-jobs/csv` with the same filters and `columns` (`one-off-jobs-report.csv`).
- **Web:** a **One-off jobs** card after Visits with its filters, Columns, both exports, the summary and the table.
