# Client statements

A statement is a client's account history with a running balance, available on screen, as a PDF, or emailed to the client. It also covers initial balances and the statement settings.

## Lines

Lines are in time order; at the same moment, charges come before credits.

| Line                                                       | Date            | Effect                           |
| ---------------------------------------------------------- | --------------- | -------------------------------- |
| Initial balance · details (standing only)                  | when it was set | charge of the amount             |
| Invoice #N · title (issued, partly paid, paid or bad debt) | issued time     | charge of the invoice total      |
| Payment for invoice #N (method, ref.)                      | recorded time   | credit                           |
| Payment applied to account balance: #10, #12 (shown once)  | recorded time   | credit                           |
| Deposit for quote #N or Deposit on account (method, ref.)  | received date   | credit                           |
| Invoice #N written off as bad debt                         | bad-debt time   | credit of the written-off amount |

Refunds also appear as lines.

Drafts and voided invoices never charge, and voided deposits never credit. A deposit share applied to a draft invoice reads "held for draft invoice #N until it is issued" and is not credited until then. As a result, **the closing balance always equals the profile's signed balance**: outstanding minus unapplied credit.

## Periods

- `LIFETIME` (the default) shows everything.
- `SINCE_ZERO` starts after the last line, before the final one, that brought the balance to zero.
- `FROM` with `from=YYYY-MM-DD` starts at that company-local day and carries the earlier balance forward as the opening balance.

## Routes

**`GET /clients/:id/statement?range=&from=`** (office users with Show pricing; FIELD 403; other companies 404) returns:

- `{company, client, range, from, generatedAt, periodStart, openingCents, closingCents, closingLabel, totals: {chargeCents, creditCents}, lines: [{date, kind, description, chargeCents, creditCents, balanceCents}]}`;
- `closingLabel`: "Balance due", "Credit on account" or "Nothing owed".

**`GET /clients/:id/statement/pdf?range=&from=`** returns the same statement as an A4 PDF (statement-<client>-<date>.pdf). The PDF uses the quote and invoice fonts and script rules. It has a summary band, a table with charges, payments and balance, a reference-only note and page numbers.

**`POST /clients/:id/statement/email`** with `{range, from?}` (Show pricing and invoice editing):

- Queues `client.statement_requested` and records `client.statement_emailed` with the closing balance.
- At delivery the statement is rendered from current records and attached as a PDF.
- It goes to the client's primary address and account-wide billing contacts. Property-only contacts do not get whole-account statements.
- A client with no address returns 409.
- The subject and opening text come from the Statement email template ([email-templates.md](email-templates.md)).

Statements are for reference: clients pay individual invoices.

## Initial balance

An initial balance is an amount the client owed before the business used Open Fieldwork. It appears as an outstanding balance on the client's account and can be deleted.

- **Data** (`ClientInitialBalance`, migration 071): amount (1 to 100,000,000 cents), optional details (trimmed, at most 500 characters), who set it and when; never edited. Deleting it sets `removedAt`/`removedById` and keeps the row. A database guard allows only that removal, once, or a client merge's move ([client-merge.md](client-merge.md)); scope keys keep the client and both people in the company. The guard is exercised by `tests/migrations/client-initial-balance.mjs`.
- **`POST /clients/:id/initial-balances`** with `{amountCents, details?, idempotencyKey}` (office users with the Payments permission and administrators; field users 403; another company's client 404): returns `{initialBalance, billing}`; `billing`, the client's billing card, only for users who may view invoices. A client has one standing initial balance: another is 409 `INITIAL_BALANCE_EXISTS` until it is deleted (a merge can bring a second, and both count). A retry with the same key returns the same balance; the key with other details is 409. Audited as `client.initial_balance_set`.
- **`DELETE /clients/:id/initial-balances/:balanceId`** (same access): takes it off the account and returns the same; deleting again changes nothing; a balance of another client's path is 404. Audited as `client.initial_balance_removed`.
- **Where it counts** (standing balances only): the billing card (`initialBalanceCents`, `initialBalances`, and `outstandingCents` includes it), the statement (a charge when it was set), the client balance summary (_Initial balance_ column) and client deletion (an initial balance, removed or not, is account history that blocks deleting the client). Payments go to invoices, so deposits on account are the way to credit an initial balance: they net against it in the balance. Invoice receivables (aged receivables, the dashboard's outstanding invoices) stay invoice-only.
- **Web:** the billing card's **Set initial balance** (while none stands) asks for the amount owed and details; the standing balance is listed with **Delete**.
- **Imported:** the client import's Account balance column sets a new client's initial balance the same way ([client-import.md](client-import.md)).
- **Tests:** `tests/integration/initial-balances.test.mjs`.

## Statement settings

Two settings control how statements read: the sort order of billing history, and a contract/disclaimer shown at the bottom of every statement.

- **Data** (on `InvoicingSettings`, migration 078):
  - `statementOrder`: `NEWEST_FIRST` (the default) or `OLDEST_FIRST`.
  - `statementDisclaimer`: optional, trimmed, at most 5,000 characters.
  - The guard is exercised by `tests/migrations/statement-settings.mjs`.
- **Routes:**
  - `GET /statement-settings`: office users and administrators.
  - `PUT /statement-settings {order, disclaimer}`: administrators; a blank disclaimer removes it. Audited as `statement_settings.updated`.
- **Statements:** the statement, its PDF and the emailed PDF list their lines in that order. Each line keeps its balance after it, so newest first reads upwards in time.
  - The opening balance or balance brought forward sits before the oldest line: at the top for oldest first, at the bottom for newest first.
  - The disclaimer follows the reference note at the bottom, line breaks kept.
- **Web:** Settings, **Statements** (administrators): **Sort order of billing history** and **Contract / disclaimer**, saved with **Save statement settings**. The statement view moves the opening row and shows the disclaimer under the lines.
- **Tests:** `tests/integration/statement-settings.test.mjs`. The statements, refunds and initial balance suites set oldest first, because they read lines in time order.

## Not supported

- Importing initial balances other than through the client import's Account balance column.
- Statements in the client hub.
