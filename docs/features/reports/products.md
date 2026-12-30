# Products and services report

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
