# Lead source report

- **Route:** `GET /reports/lead-sources?from=&to=` returns `{from, to, timeZone, currency, totals, columns, rows}`, read in one snapshot. The dates filter when leads were created (both or neither; 400 otherwise).
- **Leads:** every client starts as a lead, so the leads of a range are the clients created in it, grouped by their lead source ("No lead source" when none, listed last).
- **Per source:** the number of leads; how many have a request, a quote or a job (any status); how many have a sent invoice (issued or marked as sent, bad debt included, drafts and voided invoices not); and the invoice value, the total of each lead's first sent invoice (earliest sent, then lowest number), because the first payment is what counts.
- **Order:** by invoice value, then leads, then name; a total row follows. An inactive source is shown as such.
- **Columns:** `columns` (`{key, label}` after Lead source). The CSV takes `columns=` (comma-separated keys, in the order asked; unknown keys are 400; without it, every column).
- **CSV:** `GET /reports/lead-sources/csv` (`lead-source-report.csv`) with the same columns and a Total line.
- **Web:** a **Lead sources** card under Products and services, with ranges (Last week, Last 30 days, Last month, This year, Last 12 months, All time, Custom range), **Columns** (kept in the browser), the table with a total row, **Export CSV** and **Export all columns**.
