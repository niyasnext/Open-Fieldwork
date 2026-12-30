# Recurring jobs report

Newest job first, at most 5,000 jobs. Cancelled visits are left out (they are kept on the job but not reported).

- **Route:** `GET /reports/recurring-jobs?billing=ALL|PER_VISIT|FIXED_PERIOD&active=ALL|ACTIVE|CLOSED&from=&to=&clientId=`; **Started** means the job's first visit starts in the range.
  - **Columns:** Job #, Job title, Client name, email and phone, Service street, city and postal code, Billing address, Billing type (Per visit, Fixed price, or Not set), Invoice reminders (the job's reminder plan in the job page's words; Open Fieldwork reminds staff to invoice rather than invoicing by itself), Visits assigned to, Line items, Total, Completed visits, Number of invoices, Schedule start and end dates (first and last visit) and each job custom field. No job costing.
  - **Summary:** jobs listed, how many are active, and their completed visits.
- **CSV:** `GET /reports/recurring-jobs/csv` with the same filters and `columns` (`recurring-jobs-report.csv`).
- **Web:** a **Recurring jobs** card after One-off jobs with its filters, Columns, both exports, the summary and the table.
