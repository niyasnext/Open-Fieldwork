# Client balance summary

- **Route:** `GET /reports/client-balances?from=&to=&show=ALL|OWING|CREDIT` returns `{from, to, show, timeZone, currency, overview, rows}`, read in one snapshot. Dates are company-local and inclusive, both or neither (all time); otherwise 400.
- **Amounts per client:**
  - _invoiced_: invoices sent in the range (issued or marked as sent; bad debt included, drafts and voided invoices not);
  - _written off_: bad debt recorded in the range;
  - _paid to date_: payments recorded in the range, less refunds made in it, plus deposits received in it (voided deposits never, and the part held for a draft invoice only once that invoice is sent, as on [statements](../statements.md));
  - _initial balance_: standing initial balances set in the range;
  - _balance_ = invoiced + initial balance − written off − paid. Over all time it equals the client's billing-card balance (open invoice balances less unapplied credit); a range gives the balance built up within it.
- **Rows:** clients with any of these amounts, largest balance first (then by name), with name, phone and email. `show` keeps owing (positive) or credit (negative) clients.
- **Overview:** the number of clients owing and the total owed; the number with credit and the total credit.
- **CSV:** `GET /reports/client-balances/csv` (same filters; `client-balance-summary.csv`) with Client, Balance, Paid to date, Invoiced, Initial balance, Written off, Phone and Email.
- **Web:** a **Client balances** card under Invoices: Show (All clients with activity, Owing, With credit), a period (This year, Last 12 months, All time, Custom range), the two overview figures, the table (names link to the client; credit reads "₹25.00 credit") and **Export CSV**.
