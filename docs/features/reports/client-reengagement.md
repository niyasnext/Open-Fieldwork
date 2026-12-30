# Client re-engagement

- **Route:** `GET /reports/client-reengagement` (no filters; any query is 400) returns `{since, timeZone, currency, columns, rows}`: clients, not archived, whose most recent closed job closed before `since`, the same date a year ago in the company time zone (29 February becomes 28 February). A job closed on or after that date counts as closed in the last 12 months.
  - Clients that never had a closed job are not listed (the report targets former customers). A client with an active job can still be listed, for example one with an ongoing recurring job.
  - Most recently closed first, then by name; at most 5,000.
- **Columns:** Name (fixed, linked to the client), Phone #, Email, Billing address and Last job closed (the local date).
- **CSV:** `GET /reports/client-reengagement/csv?columns=` (`client-reengagement-report.csv`).
- **Web:** a **Client re-engagement** card after Team productivity with Columns, both exports and the table.
