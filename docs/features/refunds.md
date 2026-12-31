# Refunds

Staff record refunds of payments (and of unapplied deposit credit) against the original payment, so the payment history stays true.

Open Fieldwork does not return money itself. Every refund is recorded after the money was returned outside the app (cash, check, bank transfer, a card processed elsewhere). The payment stays as received, and the refund is a separate record linked to it.

## Data

The SQL rules are in migration 031.

- **`PaymentRefund`** records the payment, its invoice, the amount, the method (cash, check, bank transfer, card processed externally or other), an optional reference and note, the date returned, an idempotency key and who recorded it.
- **Scope:** a refund belongs to its payment's invoice and company (composite foreign key).
- **Never edited:** refunds are never changed or deleted (`PaymentRefund_append_only`).
- **Deferred paid check:** an invoice's paid amount equals its payments minus refunds plus applied deposits (`Invoice_paid_check`), and a payment's refunds never exceed it (`PaymentRefund_total_check`).
- **Deposits:** `Deposit_record_check` accepts the void reason `REFUNDED`, for an unapplied deposit returned to the client.
- **Test:** `tests/migrations/payment-refunds.mjs` checks the rejected writes.

## API

`POST /invoices/:id/payments/:paymentId/refunds` (office users with the Payments permission, like recording a payment) takes `{amountCents, method, reference?, note?, refundedAt?, idempotencyKey}`.

- **When allowed:** on paid or partly paid invoices, for up to what is left of the payment. The date defaults to now. It is any company-local day from the payment's day to today.
- **Time stored:** a time later today is stored as now, and a time before the payment on the same day as one second after it, so the refund always follows its payment.
- **Effect:** the invoice's paid amount drops by the refund, and its status becomes Partially paid, or Awaiting payment when nothing is left. Payment reminders that stopped are not restarted.
- **Bad debt:** refunds are refused ("Reopen this bad-debt invoice before refunding a payment").
- **Retries:** the same key with the same details returns the same refund; different details, including the note, get 409. The date is compared by company-local day, when the retry gives one.
- **Payments for several invoices:** each invoice's share of a client payment is refunded separately, on its own invoice ([client-payments.md](client-payments.md)).
- **Audit:** `payment.refunded`, with the paid amounts and statuses before and after.
- **Invoice detail:** each payment adds `refunds`, `refundedCents`, `refundableCents` and `refundStatus` (`PARTIALLY_REFUNDED` or `REFUNDED`).

`POST /deposits/:id/void` accepts `{reason: "REFUNDED"}` for an unapplied deposit returned to the client. `POST /deposits/:id/refunds` records part or all of a deposit's unapplied credit returned, with this refund input; see [deposits.md](deposits.md). Statements, the payments list, reports, the dashboard and the client's lifetime value count those refunds as they count payment refunds.

## Where refunds count

- **Invoice PDF:** the payment history lists each payment as received and each refund of it, by date, so it adds up to "Recorded payments" in the totals.
- **Statements:** a refund is a charge on the day the money was returned ("Refund of payment for invoice #n (cash, ref. …)"). A refunded deposit stays as a credit when received and is charged back ("Deposit refunded to the client (…)").
- **Payments list:** refunds are rows of kind `REFUND` with status `REFUNDED`, and refunded deposits show status `REFUNDED`. Totals keep recorded, voided and `refundedCents` apart, with filters `kind=REFUND` and `status=REFUNDED`.
- **Dashboard:** money collected is net of refunds, and the monthly trend subtracts a refund in the month it was returned.
- **Reports:** `receivedCents` is net of refunds, with `refundedCents` shown.
- **Client:** the profile's lifetime value is net of refunds. Outstanding and the client balance follow from the invoice's paid amount.
- **Client hub:** clients see the invoice's restored balance. Its payments are listed; its refunds are not.

## Web

The invoice's Payment history shows each payment with a Refunded or Partially refunded badge and one line per refund. Users with Payments get **Record refund**; its dialog explains the offline refund, offers the remaining amount, method, date, reference and note, and confirms with "Refund of <amount> recorded."

The payments list adds a Refunds kind, a Refunded status and the refunded total. The deposit void dialog adds "Refunded to the client", and such deposits read "Refunded".

## Not supported

- Refunding a card through a payment provider.
- Refund receipts to the client: no email is queued.
