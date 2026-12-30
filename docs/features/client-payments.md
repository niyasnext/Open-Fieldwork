# Payments for several invoices

Office staff record one payment from a client and split it across several of that client's open invoices. The payments list shows all money received and online payment attempts.

## Route

`POST /clients/:id/payments` (office users with the Payments permission; FIELD 403; other companies 404). The body is strict:

```
{ method: CASH | CHECK | BANK_TRANSFER | CARD | OTHER,
  reference?: 1–300 characters,
  idempotencyKey: 8–100 characters,
  allocations: [{ invoiceId, amountCents }] }
```

`allocations` has 1-50 rows, at most one per invoice, with positive whole amounts.

**Rules:**

- Every invoice belongs to the client and is `ISSUED` or `PARTIALLY_PAID`.
- No amount exceeds its invoice balance. Otherwise the response is 400 naming the invoice, and nothing is recorded.
- The payment is the sum of its allocations (exact allocation; there is no unallocated remainder, so use a deposit for money on account).

**Effects (one serializable transaction):**

- One `ClientPayment`.
- One `Payment` per allocation, with the same method and reference, linked by `clientPaymentId`.
- Invoice `paidCents` and status updated as for single payments (`PAID` stops payment reminders).
- Audit: `client_payment.recorded`.
- One outbox event `client_payment.receipt_requested`.

**Response:** `{clientPayment: {id, amountCents, method, reference, createdAt, recordedBy, allocations: [{paymentId, invoiceId, invoiceNumber, invoiceTitle, amountCents}]}, replayed, billing}`.

**Retries:** the same key and the same details (in any allocation order) return the first payment with `replayed: true`; the same key with other details is 409.

**Receipt:** one message to the client's billing addresses for the invoices' properties, sent through the outbox (see [mail-delivery.md](mail-delivery.md)). It gives the total, the method and reference, and each invoice's share, and states that no payment method was charged.

**Billing history:** `GET /clients/:id/billing` adds `payments`, the client's multi-invoice payments (newest first, up to 100), each shown once with its allocations. Each invoice still lists its share among its payments.

## Payments list

`GET /payments` (office users with Show pricing; FIELD 403) lists money received, newest first:

- each standalone invoice payment;
- each payment for several invoices, once, with `multiInvoice: true` and its allocations;
- each deposit, with its quote and current applications;
- refunds, as rows of kind `REFUND` with status `REFUNDED` (see [refunds.md](refunds.md)).

**Rows:** `{kind: PAYMENT|DEPOSIT|REFUND|ONLINE, multiInvoice, id, clientId, clientName, receivedAt, method, reference, amountCents, status, quoteId, quoteNumber, appliedTo:[{invoiceId, number, amountCents}], online, test}`. A payment's date is its recording time; a deposit uses its received date.

**Query (strict):** `search`, `kind`, `status`, `method`, `from`, `to`, `limit` (1-100, default 25) and `offset`.

- `search` matches the client name, the reference, or an invoice or quote number (`#12` or `12`); wildcards are literal.
- `from` and `to` are inclusive company-local dates, turned into a half-open UTC window (DST-safe). A start after the end returns 400.

**Response:** `{items, total, limit, offset, totals: {recordedCents, voidedCents, refundedCents, pendingCents, reviewCents}, timeZone}`. Totals cover every matching row, not just the page.

### Online payment states

Online payments that clients start in the client hub appear in the list. Only the simulated gateway exists, so in practice these are test payments ([payments.md](payments.md)).

- **Rows:** an online payment that did not succeed is a row of kind `ONLINE`, with status `PENDING`, `REVIEW`, `FAILED`, `CANCELED` or `EXPIRED`.
  - Each row carries its invoice (`appliedTo`) or quote (`quoteNumber`), and the method (`CARD` unless the provider said otherwise).
  - Its reference is the provider's payment id, or the failure code. It is dated when it was started.
  - A succeeded attempt is not a separate row: it is the payment or deposit it recorded.
- **Filters:** `kind=ONLINE`, and `status` takes the five states.
- **Totals:** `pendingCents` and `reviewCents` count attempts. `recordedCents` counts only money received, since no attempt counts as money received.
- **Web:** the Payments page offers the kind "Online attempts" and the statuses Pending, Needs review, Failed, Cancelled and Expired. Rows read "Online payment · invoice #N" or "Online deposit · quote #N" with the method "Card (online)" and the amount muted, and the summary shows "pending online" and "taken online, waiting for review".
- **Transaction list:** `GET /reports/transactions` lists invoices and successful payments only, and keeps only money received.
- **Check:** `apps/web/tests/payments.test.cjs`, and `tests/integration/online-deposits.test.mjs` (failed, review and pending attempts listed with their states, filters and totals, received money unchanged).

### Paid online

Every payments-list row carries `online` and `test`. `online` is true for a payment or deposit recorded by an online payment and for every `ONLINE` attempt. `test` is true when that went through the simulated gateway, where no money moves. Staff-recorded rows, client payments and refunds are false. The invoice's payment history gets `paidOnline` and `testPayment` for each payment; deposits have them too.

The Payments page, the invoice's payment history and the client's deposits read "Card (online)", or "Card (online, test gateway)" for the test gateway (`paidMethodLabel` in `apps/web/lib/deposit-presentation.ts`). Staff-recorded cards read "Card (processed externally)". Check: `apps/web/tests/deposit-presentation.test.cjs`, plus `tests/integration/payment-ledger.test.mjs` (staff rows not online), `tests/integration/online-payments.test.mjs` (the invoice payment and the list row) and `tests/integration/online-deposits.test.mjs` (the deposit row and attempts).

## Database guard

SQL-only invariants on `ClientPayment` and `Payment.clientPaymentId` (migration 019):

- **Scope:** company-scoped keys for the client, the recorder and allocations.
- **`ClientPayment_record_check`:** positive amount, method vocabulary, reference and key lengths.
- **One allocation per invoice:** `Payment_client_payment_invoice_key`.
- **`ClientPayment_append_only`:** a recorded payment is never changed or deleted, and allocations are never edited, moved, attached later or deleted.
- **Deferred `ClientPayment_allocation_check`:** at least one allocation; allocations sum to the payment; they pay that client's invoices with its method and reference.

`Invoice_paid_check` also reconciles each invoice's paid amount with its payments, refunds and deposits.

## Not supported

- Charging a card or bank account from the staff app.
- Moving an allocation to another invoice after recording it.
- A payment with an unallocated remainder (record a deposit on account instead, see [deposits.md](deposits.md)).
- Average payment time and on-time payment figures.
