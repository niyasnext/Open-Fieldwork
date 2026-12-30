# Online payments

**Status: Open Fieldwork cannot take real online payments.** It includes the provider-neutral core (a provider boundary, checkout, signed webhooks, reconciliation and review) and one gateway, a simulated one for development and tests that never moves money. No adapter for a real payment provider exists, and production refuses the simulated gateway. [Provider integrations](../architecture/integrations.md) describes the conventions a new adapter follows.

With a gateway configured, a client can pay an invoice balance from the client hub, part of it when the invoice allows, or a quote's required deposit. The rest of this document describes that behavior, which only the simulated gateway exercises.

**Rule:** a payment is recorded only when the provider confirms it, by a verified webhook or by reconciliation asking the provider. Starting a checkout records nothing, and nor does the client returning to the client hub. A confirmed payment that would overpay is never applied automatically.

## Modes

| `PAYMENTS_MODE` | What happens                                                                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off` (default) | No online payments. Clients see how to pay the business another way.                                                                                  |
| `simulated`     | The test gateway inside the API. **It never moves money and is refused when `NODE_ENV=production`.** Screens, receipts and payment references say so. |

Any other value stops the API at start-up. A provider adapter would add a mode with its keys and webhook secret, kept in the deployment's environment, never in company settings.

| Variable                          | Effect                                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `PAYMENTS_RECONCILE=off`          | Turns off the five-minute reconciliation pass (on by default).                                             |
| `PAYMENTS_SIMULATED_WEBHOOKS=off` | Simulated mode only: the gateway keeps its webhooks back, so reconciliation can be tested (on by default). |

The company's own choice is **Accept online card payments in the client hub** (`Company.acceptOnlinePayments`, off by default; administrators). Both the deployment's mode and the company's choice are needed.

## The flow

1. **Checkout.** The client opens an issued, unpaid invoice in the client hub and chooses **Pay online**. `POST /portal/invoices/:id/pay {}` (client hub link header):
   - creates a `PENDING` online payment for the **whole balance**. When the invoice allows partial payments, the client may send `{amountCents}`; see [Partial payments online](#partial-payments-online);
   - creates the provider's checkout;
   - returns `{onlinePaymentId, redirectUrl, amountCents, currency, test}`.

   The provider sends the client back to `<web>/portal?payment=<id>`. That address is built by the server and never carries the client hub token, which stays in the tab's session storage.

2. **Provider.** The client pays, is declined or cancels on the provider's page; in simulated mode, the test checkout page `/test-checkout/<session>`.
3. **Webhook.** `POST /webhooks/payments/:provider` (public and server to server: no Origin header, no cookies):
   - it is accepted only with a valid signature over the exact bytes received: `t=<seconds>,v1=<HMAC-SHA256 of "t.body">`, within five minutes;
   - each event is kept once by its id (`PaymentProviderEvent`, with the body's SHA-256), so a repeat does nothing;
   - the event is then applied to the `PENDING` online payment.
4. **Apply** (in one serializable transaction):

   | The provider confirms                                                                                 | Result                                                                                                                                                                                                                     |
   | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | The asked amount, and the invoice still owes at least that                                            | The payment is recorded with the same rule as staff payments (`recordInvoicePayment`): a card payment, its audit, the receipt email, reminders stopped when paid. The online payment becomes `SUCCEEDED` with its payment. |
   | A different amount, or more than the balance left (an offline payment or another checkout came first) | `REVIEW`, with `AMOUNT_MISMATCH` or `BALANCE_CHANGED`. Nothing is applied; staff decide (refund with the provider, or record client credit).                                                                               |
   | A decline, a cancellation or an expiry                                                                | `FAILED` (with the provider's code), `CANCELED` or `EXPIRED`. Nothing is recorded.                                                                                                                                         |

   A finished online payment ignores later events.

5. **Return.** The client hub reads `GET /portal/online-payments/:id` until the provider has answered, then shows one of:
   - "Payment received… Thank you." (and "This was a test payment; no money moved.");
   - received and being checked (review);
   - did not go through, or cancelled, or expired, and nothing was charged.
6. **Reconciliation.** Every five minutes (`PAYMENTS_RECONCILE=off` turns it off), pending online payments older than ten minutes are checked with the provider and applied the same way. A session the provider no longer knows becomes `EXPIRED` once its time has passed. Administrators can run it now (`POST /online-payments/reconcile`).

## Records

`OnlinePayment` stores:

- invoice, client, provider, session, amount and currency;
- `status`, `method`, `providerPaymentId`, `failureCode` or `reviewReason`;
- `paymentId`, `expiresAt` and `completedAt`.

The database keeps these rules (`OnlinePayment_state_check`, `OnlinePayment_guard`, `OnlinePayment_keep` in migrations 102, 107 and 0115; checked by `tests/migrations/online-payments.mjs`):

- only `SUCCEEDED` has its payment;
- only `PENDING` is unfinished;
- only `REVIEW` has a reason, and only `FAILED` a failure code;
- the online payment belongs to its invoice's company and client;
- its payment is a card payment on the same invoice for the same amount;
- the invoice, session and amount never change, and a finished row never changes again;
- rows are never deleted.

The payment's reference reads "Paid online", with "(test gateway, no money moved)" in simulated mode, and the provider's payment id. The receipt email says the payment was made online by card, and for the test gateway that no money moved. Audit entries, with no actor (the provider's confirmation is the system's):

- `payment.online_started`;
- `payment.recorded` and `payment.online_received`;
- `payment.online_review`;
- `payment.online_failed`, `payment.online_canceled` and `payment.online_expired`;
- `settings.online_payments_updated` (by the administrator).

## Routes

| Route                                                                                                                 | Who                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /portal/payment-options`                                                                                         | The client hub link: `{onlinePayments, test, methods}`                                                                                                                                                                                                                                       |
| `POST /portal/invoices/:id/pay {amountCents?}`                                                                        | The client hub link, for the client's own visible invoice; 409 `ONLINE_PAYMENTS_OFF` or `NOTHING_TO_PAY`, 503 when the provider cannot start. An amount other than the balance needs partial payments on that invoice (409 `PARTIAL_NOT_ALLOWED`; 400 `AMOUNT_TOO_HIGH` or `AMOUNT_TOO_LOW`) |
| `PUT /invoices/:id/online-payment-settings {allowPartialOnline}`                                                      | Office staff who edit invoices, with the Payments switch; 409 `PROGRESS_INVOICE` or `NOT_OPEN`                                                                                                                                                                                               |
| `POST /portal/quotes/:id/pay-deposit {}`                                                                              | The client hub link: a quote's deposit still to collect (see [Quote deposits online](#quote-deposits-online))                                                                                                                                                                                |
| `GET /quotes/:id/online-payments`                                                                                     | Office staff with quotes and the Payments switch                                                                                                                                                                                                                                             |
| `GET /portal/online-payments/:id`                                                                                     | The client hub link, the client's own                                                                                                                                                                                                                                                        |
| `POST /webhooks/payments/:provider`                                                                                   | The provider: 400 `BAD_SIGNATURE` or `BAD_WEBHOOK`, 404 for another provider                                                                                                                                                                                                                 |
| `GET /public/test-checkout/:session`, `POST /public/test-checkout/:session/complete {choice: PAY, DECLINE or CANCEL}` | Simulated mode only, by the session id (404 otherwise)                                                                                                                                                                                                                                       |
| `GET/PUT /online-payments/settings`, `POST /online-payments/reconcile`                                                | Administrators                                                                                                                                                                                                                                                                               |
| `GET /invoices/:id/online-payments`                                                                                   | Office staff with invoices and the Payments switch                                                                                                                                                                                                                                           |

## Web

- **Client hub invoice:**
  - **Pay <amount> online** with a test-payment notice in simulated mode;
  - otherwise how to pay;
  - the return message after the payment page.
- **Test checkout page:** the amount and invoice, with Pay with a test card, Decline (test) and Cancel and go back. Its expiry is shown in the viewer's own time with the zone named ("This page expires at 4:35 PM GMT+5:30, your time."), because a client opening it has no company time zone.
- **Staff invoice:** an **Online payments** card with each attempt's state ("Waiting for the payment provider", "Paid online", "Taken, not applied: needs review" with what to do, "Failed", "Cancelled by the client", "Expired").
- **Settings:** the administrator's switch; without a provider, it explains that none is set up.
- **Payments list:** pending, failed and review states also appear in the payments list ([client-payments.md](client-payments.md), "Online payment states").

## Partial payments online

Partial payments are allowed per invoice. They are off by default, and progress invoices never take them.

- **Setting:** `Invoice.allowPartialOnline`, off on every new invoice. `PUT /invoices/:id/online-payment-settings {allowPartialOnline}`:
  - for office staff who edit invoices, with the Payments switch, and not for field users;
  - only on draft, issued or partly paid invoices (409 `NOT_OPEN`), and never on progress invoices (409 `PROGRESS_INVOICE`; the database refuses it too, `Invoice_partial_online_check`);
  - audited as `invoice.online_payment_settings_updated`.
- **Amount:** the client may send `amountCents`. With the setting off, only the whole balance is accepted (409 `PARTIAL_NOT_ALLOWED` otherwise). With it on, any amount from 1.00 up to the balance is accepted (400 `AMOUNT_TOO_LOW` or `AMOUNT_TOO_HIGH`). When the balance is under 1.00, only the whole balance is accepted. Without an amount, the checkout is for the whole balance.
- **Applying:** a confirmed amount that still fits the balance is recorded, and the invoice becomes partly paid or paid. One that no longer fits (a payment recorded meanwhile) waits as `REVIEW` with `BALANCE_CHANGED`.
- **Web:**
  - On the staff invoice, the **Invoice payment settings** card has the switch "Allow client to make partial payments for this invoice". It is hidden on progress invoices and closed invoices.
  - In the client hub, an invoice that allows it shows **Amount to pay**, filled with the balance, with its range, and the button follows the amount ("Pay 40.00 online").
- **Tests:** `apps/api/src/payments/payments.test.ts` (the amount rule), `apps/web/tests/online-payments.test.cjs`, `tests/integration/partial-online-payments.test.mjs`, `tests/migrations/partial-online-payments.mjs`.

## Quote deposits online

The client can pay a quote's required deposit in the client hub through the same core, so today only with the simulated gateway.

- **When:** the quote is approved or converted, and some of its required deposit is still to collect. "Collected" means deposits recorded for the quote and not voided, offline or online.
  - Approval and payment are two steps. The client approves (with their signature), and the approved quote then offers **Pay <amount> deposit online**.
  - Before approval, the client hub says the deposit can be paid here once approved.
- **Checkout:** `POST /portal/quotes/:id/pay-deposit {}` (client hub link header, the client's own visible quote) is the same as the invoice checkout. The amount is the whole deposit still to collect; the client cannot choose it.
  - It returns 409 `NOTHING_TO_PAY` before approval, with no deposit required, or once the deposit is collected.
  - It returns 409 `ONLINE_PAYMENTS_OFF` when online payments are off.
  - The provider's description reads "<company> · Deposit for quote #N" ("estimate" when the company uses that word).
- **Apply:** the provider's confirmation records a card deposit for the quote through the staff rule (`recordDeposit`). The deposit's reference reads "Paid online", with "(test gateway, no money moved)" in simulated mode, and the provider's payment id. The client gets the deposit receipt, from the system (no sender).
  - A different amount gives `REVIEW` with `AMOUNT_MISMATCH`.
  - A quote no longer approved, or a deposit recorded meanwhile that leaves less to collect than was paid, gives `REVIEW` with `DEPOSIT_CHANGED`. Nothing is recorded, and staff decide (refund with the provider, or record a deposit).
  - Declines, cancellations and expiry record nothing.
  - Audit entries sit on the quote: `payment.online_started`, `deposit.recorded`, `payment.online_received`, `payment.online_review`, and so on.
- **Deposits paid online** are the provider's record.
  - They are not edited (409 "A deposit paid online cannot be edited") and not voided (409 "…record a refund once the money is returned").
  - Their credit can be refunded as any deposit's (see [deposits.md](deposits.md), "Refunding deposit credit"), once the money is returned through the provider.
  - They are applied to invoices like any deposit for the quote (automatically when invoicing the converted quote's job).
- **Records:** `OnlinePayment` is for an invoice (`invoiceId`, a `paymentId` when it succeeds) or a quote (`quoteId`, a `depositId` when it succeeds), never both (`OnlinePayment_target_check`).
  - `OnlinePayment_guard` keeps the target and amount fixed. It checks the quote's company and client, and that the deposit is the same card deposit for the same quote and amount.
  - Guard: `tests/migrations/online-deposits.mjs`.
- **Client view:** `GET /portal/online-payments/:id` adds `kind` (`INVOICE` or `DEPOSIT`), `quoteId`, `quoteNumber` and `depositId`. The return message names "the deposit for quote #N". Portal quotes carry `depositPaidCents`.
- **Staff:** `GET /quotes/:id/online-payments` is for office staff with quotes and the Payments switch. The quote page shows an **Online payments** card, as invoices do, and deposits paid online have no edit or void button.
- **Tests:** `apps/web/tests/online-payments.test.cjs`, `apps/web/tests/deposit-presentation.test.cjs`, `tests/integration/online-deposits.test.mjs`, `tests/migrations/online-deposits.mjs`.

## Not supported

- **Real online payments.** No provider adapter is included; each provider needs its own adapter, keys and webhook secret.
- Refunds through a provider. A refund made elsewhere is recorded as in [refunds.md](refunds.md).
- Part payment of a payment schedule installment, saved payment methods, bank payments, tips and wallets.
- Payouts, and automatic recurring charges.

## Tests

- `apps/api/src/payments/payments.test.ts`: configuration, signatures and their window, the simulated gateway's sessions, choices, webhooks and reconciliation view.
- `apps/web/tests/online-payments.test.cjs`.
- `tests/integration/online-payments.test.mjs`: payments off; who may change the setting; the full flow over HTTP (checkout records nothing; the signed webhook records it once; receipt and audit); forged, missing and broken signatures, declines and cancellations; review after the balance changed; reconciliation of a missed webhook, and access; a repeated event applied once, an unknown session, a wrong amount and a late event.
- `tests/migrations/online-payments.mjs`.
