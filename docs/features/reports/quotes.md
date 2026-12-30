# Quotes report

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
