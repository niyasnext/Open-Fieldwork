# Invoice closure: bad debt, void, draft deletion and collection follow-up

Staff can close out an invoice that will not be collected in full: write it off as bad debt, void it, delete a draft that was never sent, or stop collection follow-up without changing any money.

Routes use `/api/v1` and cookie authentication. Field users get 403 and other companies' invoices are 404. For office users, bad debt, void and deleting a draft need the invoices Delete level; reopening a bad debt and collection follow-up need the invoices Edit level ([permissions.md](permissions.md)).

## Bad debt

`POST /invoices/:id/bad-debt` takes `{reason?: string}` (trimmed, 1–500 characters, internal only; strict). An ISSUED or PARTIALLY_PAID invoice with a balance becomes `BAD_DEBT` with `badDebtAt` (now), `badDebtCents` (exactly `totalCents − paidCents`) and `badDebtReason`. Audit: `invoice.bad_debt` `{badDebtCents, statusBefore, reason?}`. Unsent payment-reminder occurrences are cancelled (`DOCUMENT_INELIGIBLE`). Repeating the call on a bad-debt invoice returns it unchanged (the first reason is kept). DRAFT, PAID, VOID and zero-balance invoices are 409.

`POST /invoices/:id/reopen` (no body) unmarks bad debt: status returns to PARTIALLY_PAID when payments exist, otherwise ISSUED, and the write-off fields are cleared. Audit: `invoice.bad_debt_reversed` `{writtenOffCents, statusAfter}`. Cancelled reminders are not restored; staff can email the invoice again (an invoice that already has an episode keeps it). An open invoice is returned unchanged; other statuses are 409.

Invoice projections include `badDebtAt`, `badDebtCents`, `badDebtReason` and `capabilities.canCloseAsBadDebt` / `capabilities.canReopen`.

### Effects elsewhere

- Payments are refused while written off (payments accept only ISSUED/PARTIALLY_PAID).
- Delivery groups exclude it; selecting it gives `SKIP`/`NOT_DELIVERABLE_STATUS`, and the delivery ledger accepts that skipped status.
- The customer portal hides bad-debt invoices. The customer PDF shows status "CLOSED" and a zero balance due, without naming the write-off.
- Payment reminders and client archiving treat it as closed.
- `GET /reports`: billed revenue still includes the invoice, while outstanding, overdue and aging exclude written-off balances. `totals.badDebtCents` is the sum written off, and `badDebt[]` lists `{id, number, clientName, totalCents, paidCents, badDebtCents, badDebtAt}` newest first. Company `profitCents` subtracts `badDebtCents`. Job revenue keeps the billed allocation; there is no per-job write-off allocation. An invoice counts as overdue from the day after its due date, in the company's time zone.
- The dashboard's outstanding balance excludes it.
- A bad-debt invoice still counts as having billed its work.

### Database guard

The SQL-only `Invoice_bad_debt_check` (migration 012) ties the `BAD_DEBT` status to the date and amount, and requires the amount to equal the remaining balance, so a payment cannot silently change a written-off invoice. A reason is allowed only on a write-off, with 1–500 characters. `InvoiceDeliveryItem_outcome_check` accepts `BAD_DEBT` as a skipped `statusBefore`.

## Void

`POST /invoices/:id/void` takes `{reason: 'DUPLICATE' | 'CREATED_IN_ERROR' | 'CLIENT_REQUEST'}` (strict). Eligible: DRAFT or ISSUED with no recorded payment. Partly paid, paid, bad-debt and zero-total settled invoices are 409; repeating on a voided invoice returns it unchanged. Invoices paid only through deposits can be voided, and voiding releases every applied deposit (`INVOICE_VOIDED`) back to client credit ([deposits](deposits.md); `releaseInvoiceDeposits` in `apps/api/src/finance/invoice-void.ts`). In one serializable transaction with the source jobs locked:

1. Status VOID with `voidedAt` and `voidReason`. The invoice becomes read-only: edit, issue, mark-sent, bad debt, reopen, payments and delivery are refused, and `capabilities.canVoid` is false.
2. Every charge of the invoice gets `releasedAt`; a `single:<jobId>` `billingKey` becomes `void:<invoiceId>`.
3. Its visit reservations are copied to `InvoiceVisitRelease` (visit, job, charge, service date, reserved and released times) and removed, so the visits are unbilled again.
4. INVOICED invoicing reminders whose `invoiceId` is this invoice, or that it billed part of (`InvoicingReminderInvoice` links), reopen: state OPEN, resolution fields cleared, version incremented, audited as `invoicing.reminder_reopened` with reason `INVOICE_VOIDED`. Links remain as history.
5. Payment-reminder occurrences are cancelled.
6. If the invoice was ISSUED and has billing recipients, an `invoice.void_notice` email is queued to the current billing recipients ("…has been voided", no payment due). Drafts send nothing.
7. Audit `invoice.voided` `{reason, statusBefore, releasedVisitIds, releasedDeposits, reopenedReminderIds, noticeOutboxId}`.

Everywhere work counts as billed, voided invoices and released claims no longer count:

- `jobInvoiceWhere`, which feeds one-off "already invoiced", single-job creation, job edit/billing-basis/recurrence locks and close-time reminders;
- fixed-period claims;
- batch options;
- client-profile counts;
- the job's current `invoice`.

History listings (job billing overview, client and property history) still show voided invoices. A job that was invoiced before closing and has no reminder does not get a new one. Reports leave voided invoices out of revenue, outstanding and aging, and the client hub shows them with no balance.

### Database guard

The rules are in migration 013. The partial unique index `InvoiceCharge_active_claim_key` allows one unreleased whole-job claim (a concurrent duplicate is 409). `Invoice_void_check` allows `voidedAt` and `voidReason` only on VOID, unpaid invoices with a listed reason. Guard triggers enforce:

- a voided invoice never changes status (`Invoice_void_final_check`);
- only a voided invoice releases claims, and a release is permanent (`InvoiceCharge_release_check`);
- release history belongs to a voided invoice of the same company (`InvoiceVisitRelease_invoice_check`) and is append-only (`InvoiceVisitRelease_append_only`).

## Deleting a draft

A draft that was never sent can be deleted when it has no payments, deposits, refunds or other records that must be kept. A sent invoice is voided instead.

- **Route:** `DELETE /invoices/:id` (invoices Delete level, as for void and bad debt; another company's invoice is 404). The answer is `{deleted, id, number, releasedVisitIds, reopenedReminderIds}`.
- **Eligible:** status Draft with no issue date. Marking a draft as sent issues it, so it is voided instead. Anything else is 409 `INVOICE_NOT_DRAFT`.
- **Kept, so refused:** a draft with payments, refunds, deposit applications (an applied deposit, or one applied and then removed, since applications are append-only), a delivery record, payment reminders, release history, queued or sent emails, or files on its notes is 409 `INVOICE_HAS_RECORDS`, with `blockers` and a message that names them and says to void it instead. `capabilities.canDelete` is false while a deposit is applied.
- **What happens,** in one serializable transaction with its source jobs locked: invoicing reminders it resolved, or resolved after it billed part of their coverage, reopen as they do on void (audited `invoicing.reminder_reopened` with reason `INVOICE_DELETED`) and their links go; its visit reservations, lines, charges and job allocations are removed with it, so the jobs, visits and billing periods can be invoiced again without release history (it was never issued); its notes (none with files) and custom field values go; the invoice is deleted.
- **Record:** the audit entry `invoice.deleted` keeps the number, title, client, jobs, total, batch, released visits, reopened reminders and notes removed. The delete log lists it as "Invoice #n — title" with its client, and the activity feed as "deleted draft invoice #n". The number is not reused.
- **Database:** the totals and progress guards skip an invoice that no longer exists, and the append-only tables that would refuse the deletion are exactly the blockers above.
- **Web:** "Delete draft" on the invoice page (beside Void), with a confirmation that says what is removed and what keeps a draft; a refusal shows its message in the dialog.
- **Tests:** `tests/integration/invoice-draft-deletion.test.mjs` (who may delete, the states refused, the record, a one-off job, a per-visit draft, a combined draft and its reminders, deposits and files) and `apps/api/src/finance/invoice-deletion.test.ts`.

## Close collection follow-up

Financial settlement and collection follow-up are separate. Paid needs recorded payments or credits that settle the balance, bad debt is an explicit write-off and void is a cancellation. Closing collection follow-up is an administrative record only.

- **Routes:** `POST /invoices/:id/collection-follow-up/close` `{reason}` (1 to 500 characters once trimmed, required) and `POST /invoices/:id/collection-follow-up/reopen` `{reason?}`. Both need office access and the invoices Edit level (403 otherwise; another company's invoice is 404) and answer with the follow-up state below. `GET /invoices/:id` includes it as `collectionFollowUp`.
- **State:** `{closed, current, history, collectible, capabilities: {canClose, canReopen}}`. `history` lists every closure, oldest first, with who closed and reopened it, when and why. `collectible` is true while the invoice is issued or partly paid with a balance.
- **Eligible:** only an issued or partly paid invoice with a balance can be closed. Draft, paid, void and bad-debt invoices, or one with nothing owed, are 409 `NO_COLLECTION_FOLLOW_UP`. A second close is 409 `FOLLOW_UP_ALREADY_CLOSED`; reopening with nothing closed is 409 `FOLLOW_UP_NOT_CLOSED`. The invoice row is locked while either runs.
- **Unchanged:** the invoice's status, total, payments, balance and due date; dashboard and report outstanding totals; invoice aging and aged receivables; client balances and statements; the client hub, which still shows the invoice the client owes; manual sending. Nothing is written off and no payment is created.
- **Suppressed while closed:**
  - Payment reminders: closing works out the invoice's live reminder episodes again, cancelling unsent ones with `FOLLOW_UP_CLOSED` ([reminders](reminders.md)). A manual re-send keeps the episode, so they stay cancelled.
  - Due-date Notify automations: the run is skipped with `FOLLOW_UP_CLOSED`, and a message queued before the closure is cancelled when the worker reaches it ([automations](automations.md)).
- **Reopening:** reminders are worked out again; those still to come are scheduled, and those whose time passed while follow-up was closed are skipped (`PAST_CONFIGURATION`), not sent late.
- **Payments while closed:** recorded as usual. A part payment keeps follow-up closed. If the invoice is paid in full (or later voided or written off), the closure stays open on record with `collectible` false and can still be reopened; if a refund brings a balance back, reminders stay stopped until someone reopens follow-up.
- **Record:** audit entries `invoice.collection_follow_up_closed` and `invoice.collection_follow_up_reopened` keep the closure, reason, status and balance at that moment. The activity feed shows "closed collection follow-up on" and "reopened collection follow-up on" the invoice.
- **Database:** the append-only `InvoiceCollectionClosure` table (migration 110) allows at most one open closure per invoice (partial unique index), a trimmed reason, same-company invoice and users, an eligible invoice when inserted, and a reopen that can only be written once and changes nothing else. Deleting is refused.
- **Web:** the "Collection follow-up" card on the invoice page (office users; buttons for invoices Edit) with Close and Reopen dialogs, the reason, who and when, and earlier closures.
- **Tests:** `tests/integration/invoice-collection-closure.test.mjs` (who may act, eligibility, unchanged money and reports, reminders, payments, automations, the database guard), `tests/integration/permissions.test.mjs` (view-only invoices refused), `apps/api/src/finance/collection-follow-up.test.ts` and `apps/web/tests/collection-follow-up.test.cjs`.

## Not supported

- Deleting sent invoices (void them instead).
- Telling the client about a bad-debt write-off.
- Text message void notices.

The invoices report filtered to Bad debt lists and exports written-off invoices ([invoices-report.md](invoices-report.md)). Refunds are covered in [refunds](refunds.md); a refunded invoice returns to Partially paid or Awaiting payment by itself.
