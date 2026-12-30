# Salesperson performance

- **Route:** `GET /reports/salesperson-performance?from=&to=` (both or neither) returns `{from, to, timeZone, currency, columns, summary, rows}`: one row per team member named as salesperson on a quote drafted in the range, or on an invoice issued in it, by name.
  - **Quotes:** those drafted in the range, whenever they were sent, converted or archived. Sent: ever sent. Converted: became a job. Archived: archived now. Values are quote totals.
  - **Conversion rate:** converted ÷ (sent + converted without ever being sent), one decimal; none when the base is zero. (Only approved quotes convert, and they were sent, so the second term is normally zero.)
  - **Issued invoices:** sent invoices (issued, partly paid, paid or bad debt) issued in the range that name the salesperson, with their totals.
- **Summary:** salespeople, sent, converted, drafted and issued values, and the overall conversion rate.
- **CSV:** `GET /reports/salesperson-performance/csv` with the same range and `columns` (`salesperson-performance-report.csv`).
- **Web:** a **Salesperson performance** card after Team productivity with "Drafted within" (default Last 30 days), Columns, Export CSV, four totals and the table.
