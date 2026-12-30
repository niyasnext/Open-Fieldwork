# Deposits and client credit

Quotes can require a deposit, staff record deposits received outside the app, and deposits are applied to invoices as payment or held as client credit. The deposits staff record are bookkeeping for money already received; recording one moves no money.

Routes use `/api/v1` and cookie authentication. Field users get 403 and other companies' records are 404. Office users need the Payments permission to record, correct, refund, apply, remove or void a deposit, and viewing invoices for `GET /clients/:id/billing` ([permissions.md](permissions.md)).

## Quote requirement

`POST /quotes` and `PATCH /quotes/:id` accept `deposit: {kind: 'NONE'|'FIXED'|'PERCENT', value}` (strict):

- FIXED takes cents and may not exceed the total when saved (400).
- PERCENT takes basis points from 1 to 10000.
- NONE takes 0.

The quote stores `depositKind`, `depositValue` and `depositCents`, the amount currently required. A PATCH without `deposit` keeps the requirement and recalculates it for the new total. A percentage rounds half up and follows the total, including the client's optional-item selection (`POST /portal/quotes/:id/selection`). A fixed deposit is capped at a smaller total.

The required deposit appears on the quote detail, the portal, the quote email ("Required deposit"), and the quote PDF (below the total).

## Recording deposits

- `POST /quotes/:id/deposits` records a deposit for an **APPROVED or CONVERTED** quote (409 otherwise). A quote's non-voided deposits never exceed its total.
- `POST /clients/:id/deposits` records client credit with no quote.

Both take `{amountCents, method: CASH|CHECK|BANK_TRANSFER|CARD|OTHER, reference?, receivedAt?, idempotencyKey}`. A date received more than a day ahead is 400; the day of leeway allows for the company-local day. A retry with the same key returns the same deposit; the same key with different details is a 409. Audit: `deposit.recorded`.

Recording a deposit (on a quote or as client credit; not a repeat with the same key) queues `deposit.receipt_requested`, sent like a payment receipt: the company's RECEIPT template (amount, method, the company-local day), then the deposit as recorded ("a deposit for quote #N" or "held as credit on your account"), the reference and the offline note, to the client's billing addresses for the quote's property. A deposit voided before sending is not receipted (`DEPOSIT_VOIDED`). The client's communications list "Deposit receipt (for quote #N)" (`tests/integration/deposit-receipts.test.mjs`).

The client hub can also take a quote's required deposit through the online payment core, which today has only a simulated gateway that moves no money (see [payments](payments.md)). Deposits recorded that way are not edited or voided.

`POST /deposits/:id/void {reason: RECORDED_IN_ERROR|DUPLICATE|REFUNDED}` voids a deposit recorded by mistake. It returns 409 while any of the deposit is applied, and a repeat returns the deposit unchanged. Deposits are never deleted, and the amount never changes; to fix an amount, void the deposit and record it again. Audit: `deposit.voided`.

## Correcting a deposit

A deposit's date received, method and reference can be corrected; its amount cannot.

- **Route:** `PATCH /deposits/:id {version, method?, reference?, receivedAt?}`. It needs the Payments permission for office users (`office()`: no field users). `reference: null` or blank clears it. At least one field is required, and anything else (amount, client, quote) is 400.
- **Rules:**
  - The version must match the deposit (409 "This deposit changed; refresh and try again") and rises by one with each correction.
  - A voided deposit, including a refunded one, is not edited (409).
  - A date received more than a day ahead is 400, as when recording.
  - A change of nothing returns the deposit unchanged, with no new version or audit entry.
- **Effects:** applications, credit and invoices are unchanged. The client's account, statement lines and reports show the new method, reference and date, and the oldest-first automatic application follows the new date. A receipt already sent is not sent again.
- **Audit:** `deposit.edited` with the fields changed and their values before and after.
- **Database:** `Deposit.version` starts at 1. The `fieldwork_deposit_guard` trigger allows two kinds of update on a deposit that is not voided:
  - a void, which changes only `voidedAt` and `voidReason`;
  - a correction, which changes only `method`, `reference` and `receivedAt`, with the version raised by exactly one.

  Everything else is refused, except moving a deposit to the primary client in a client merge ([client-merge.md](client-merge.md)). `tests/migrations/deposit-edits.mjs` checks the rejections.

- **Web:** on the client's Billing and credit card, a pencil button on each deposit that is not voided opens Edit deposit (method, date received, details). A deposit voided as Refunded says "Refunded to the client".
- **Tests:** `apps/api/src/finance/deposit-policy.test.ts`, `apps/web/tests/deposit-presentation.test.cjs`, `tests/integration/deposit-edits.test.mjs`, `tests/migrations/deposit-edits.mjs`.

## Refunding deposit credit

A refund of deposit credit is recorded as it is for payments ([refunds](refunds.md)): the deposit stays as received, and the refund lowers its credit left. A whole unapplied deposit can also be voided as `REFUNDED`.

- **Route:** `POST /deposits/:id/refunds {amountCents, method, reference?, note?, refundedAt?, idempotencyKey}`, the payment refund input. It needs the Payments permission for office users (`office()`: no field users).
- **Amount:** at most the unapplied credit: `availableCents` = amount − active applications − refunds (400 beyond it).
  - When nothing is unapplied, the answer is 409: "All of this deposit is applied to invoices; remove it from an invoice before refunding it", or "This deposit has been refunded in full".
  - Applied credit is refunded only after it is removed from its invoice, or through a payment refund on that invoice.
- **Date:** `refundedAt` defaults to now. It is any company-local day from the day the deposit was received to today.
  - Days, not instants, are compared, because a deposit recorded "today" in the web app is stored at noon, which may still be ahead.
  - A time later today is stored as now.
  - A refund dated at or before the deposit's own time on the same day is stored one second after it. Statements list a charge before a credit at the same instant, so this keeps the refund after the money it returns.
- **Idempotency:** a retry with the same key returns the deposit; the same key with other details, compared as for payment refunds, is 409. Audited as `deposit.refunded` with the credit before and after.
- **Voided deposits:** a voided deposit is not refunded (409). A deposit with refunds is not voided (409 "Part of this deposit is refunded; refund the rest instead of voiding it"). Voiding a whole unapplied deposit as `REFUNDED` is allowed.
- **Corrections:** the date received of a deposit cannot be moved to a company-local day after one of its refunds (400).
- **Where it counts:**
  - Every reader of deposit credit subtracts it: the client's billing (`creditCents`, `balanceCents`), the portal credit, invoice application (`availableCents`), and the reports' `clientCreditCents`.
  - It is also a refund of money received. The statement charges it on the day returned ("Deposit credit refunded to the client (deposit on account; bank transfer, ref. …)").
  - The payments list shows it as a `REFUND` row (status `REFUNDED`, no invoice; the deposit itself stays `RECORDED`). The transactions report shows a Refund row, and the deposit's "Refunded on" date.
  - It lowers the reports' `receivedCents` (and adds to `refundedCents`), and the dashboard's collected amount and monthly trend.
  - It also lowers the client balance report's paid amount, the client's lifetime value, the quotes report's collected deposit, and the taxation report's unallocated credit on the day it was returned.
  - Insights payment methods still count deposits as received.
- **Database (added in migration 106):**
  - `DepositRefund` rows belong to their deposit's company (`DepositRefund_deposit_scope_fkey`) and are never changed or deleted.
  - Values are checked (`DepositRefund_record_check`), and a voided deposit is refused (`DepositRefund_deposit_check`).
  - The deferred `Deposit_balance_check` keeps active applications plus refunds within the deposit, and a voided deposit with neither.
  - `tests/migrations/deposit-refunds.mjs` checks the rejections.
- **Web:** on the client's Billing and credit card, a deposit with unapplied credit has **Refund**.
  - Its dialog offers the unapplied amount, how it was returned, the date, a reference and an internal note, and explains that applied credit is removed from its invoice first.
  - Refunds show as lines under the deposit. Its badge reads Partly refunded, or Refunded when all of it was returned.
  - Void is hidden once any of it is refunded.
- **Tests:**
  - Unit: `apps/web/tests/deposit-presentation.test.cjs`, `apps/web/tests/payments.test.cjs` and `apps/web/tests/refunds.test.cjs`.
  - Integration: `tests/integration/deposit-refunds.test.mjs` (every view above, the rules and who may refund).
  - Migration guard: `tests/migrations/deposit-refunds.mjs`.

## Applying, removing and void

Invoices carry `depositCents` (applied deposits) and `depositApplications` (with released history). **`paidCents` = payments − their refunds + `depositCents`**, so every balance, reminder, delivery, bad-debt write-off and report uses the deposit-aware balance.

- **Automatic.** When an invoice is created from jobs, whether single job, recurring cycle or combined batch, the remaining credit of deposits recorded for those jobs' quotes is applied, oldest first, up to the invoice balance. This is audited as `deposit.applied` with `automatic: true`. Any remainder stays linked to the quote for that job's next invoice.
- **Manual.** `POST /invoices/:id/deposits {depositId, amountCents?, idempotencyKey}` applies part or all of a deposit to a DRAFT, ISSUED or PARTIALLY_PAID invoice.
  - The deposit must belong to the same client (409 otherwise) and not be voided.
  - The amount is at most the deposit's remaining credit and the invoice balance. Without an amount, as much as both allow is applied.
  - A sent invoice becomes PARTIALLY_PAID or PAID; reaching PAID cancels unsent payment reminders.
- **Remove.** `POST /invoices/:id/deposits/:applicationId/remove` releases an application back to credit (`releaseReason: REMOVED`), unless the invoice is VOID or BAD_DEBT (409).
  - The balance reopens and the status follows (PAID → PARTIALLY_PAID/ISSUED).
  - Removing twice changes nothing.
  - Cancelled reminders are not restored.
- **Sending a draft.** Issue and mark as sent treat applied deposits as paid: a draft covered by deposits is PAID when sent, partly covered is PARTIALLY_PAID.
- **Draft edits.** A draft cannot be edited below its applied deposits, and its client cannot change while it has any (409).
- **Void.** Void releases every applied deposit (`INVOICE_VOIDED`) before the status changes, so the deposits return to client credit; the audit `invoice.voided` lists `releasedDeposits`. Invoices paid only through deposits (including PARTIALLY_PAID and PAID) can be voided, while a recorded payment still blocks void until it is refunded in full. A sent invoice's void notice is still queued ([invoice closure](invoice-closure.md)).

## Client account balance

`GET /clients/:id/billing` returns:

- `outstandingCents`: ISSUED and PARTIALLY_PAID balances.
- `creditCents`: remaining credit of non-voided deposits.
- `balanceCents`: outstanding minus credit; negative means credit on account.
- `openInvoices` and every deposit with `appliedCents`, `availableCents` and its applications.

The portal overview adds `creditCents`, and portal invoices carry `depositCents`. Statements and opening balances are covered in [statements](statements.md).

## Reports

`GET /reports` totals:

- `receivedCents`: recorded payments plus non-voided deposits. Applying a deposit is not counted again.
- `depositsReceivedCents`.
- `clientCreditCents`.

The dashboard's `collectedCents` and monthly series also count deposits by `receivedAt`; months are company-local. Billed revenue and profit are unchanged.

## Database guard

SQL-only invariants on the quote's deposit requirement, `Invoice.depositCents`, `Deposit` and `DepositApplication` (from migration 015, with later changes in 031, 070, 105 and 106):

- **Scope keys.** Composite company/client foreign keys tie each deposit to its client and quote, and each application to a deposit and an invoice of the same client.
- **CHECK constraints:**
  - `Quote_deposit_check` (NONE, a fixed amount capped at the total, or a half-up percentage);
  - `Invoice_deposit_check` (deposits are part of the paid amount);
  - `Deposit_record_check`;
  - `DepositApplication_record_check`.
- **Guards** (`fieldwork_deposit_guard`):
  - deposits change only by being voided once or corrected as described above (`Deposit_append_only`);
  - quote deposits need an approved or converted quote (`Deposit_quote_check`);
  - applications are released once and never deleted (`DepositApplication_append_only`), and touch only open invoices, never VOID or BAD_DEBT ones (`DepositApplication_invoice_check`).
- **Deferred reconciliation at commit:**
  - `Deposit_balance_check`: no over-application, no applied voided deposit, and quote deposits within the quote total;
  - `Invoice_paid_check`: `depositCents` equals the active applications, and `paidCents` equals payments minus their refunds plus `depositCents`.

## Not supported

- Editing a deposit's amount (void it and record it again).
- Tips.

Payment schedules, including a first installment taken as a deposit, are described in [progress invoicing](progress-invoicing.md).
