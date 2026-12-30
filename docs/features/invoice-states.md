# Direct work, standalone invoices and invoice states

Work can start as a job without a request or quote, and invoices can be created from a job or on their own. This document lists those entry points and the invoice state machine that governs every invoice.

Past due is shown from the due date and is not a stored state.

## Entry points

| Path                    | Route                                               | Links                                                                                                                                                        |
| ----------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Direct job              | `POST /jobs` (jobs Edit and Show pricing)           | Keeps client, property, items, tax and discount. Has no `quoteId`; job detail returns `quote: null`.                                                         |
| Job invoice             | `POST /jobs/:id/invoice` (invoices Edit)            | Has `jobId`. Copies the job's client, property, items and totals. Invoicing again returns the same draft. A draft edit cannot change its client or property. |
| Standalone invoice      | `POST /invoices` (invoices Edit)                    | Has no `jobId`, source jobs or billed visits. A draft edit may move it to another client.                                                                    |
| From a quote or request | [quote states](quote-states.md), request conversion | Linked as documented there.                                                                                                                                  |

Field users cannot create jobs or invoices.

## Invoice states

| State            | Issue / Mark as sent                                                                                                               | Payment                            | Bad debt   | Reopen                               | Void                       | Edit |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ---------- | ------------------------------------ | -------------------------- | ---- |
| Draft            | → Awaiting payment; Partially paid when applied deposits cover part of the total; Paid when the total is zero or deposits cover it | 409                                | 409        | 409                                  | → Void                     | yes  |
| Awaiting payment | unchanged (idempotent)                                                                                                             | → Partially paid or Paid           | → Bad debt | unchanged                            | → Void                     | 409  |
| Partially paid   | unchanged                                                                                                                          | → Paid when the balance is settled | → Bad debt | unchanged                            | 409 with recorded payments | 409  |
| Paid             | unchanged                                                                                                                          | 409                                | 409        | 409                                  | 409 with recorded payments | 409  |
| Bad debt         | unchanged                                                                                                                          | 409                                | unchanged  | → Awaiting payment or Partially paid | 409                        | 409  |
| Void             | 409                                                                                                                                | 409                                | 409        | 409                                  | unchanged                  | 409  |

- **Permissions:** bad debt and void need the invoices Delete level (403 otherwise); payments need the payments switch.
- **Overpayment:** a payment above the balance is 400.
- **Deposits:** removing an applied deposit can return a Paid or Partially paid invoice to an earlier paid state. An invoice paid only by deposits can be voided, which releases them ([deposits](deposits.md)).
- Bad debt and void are described in [invoice closure](invoice-closure.md).

## Database

SQL rules from migration 027 enforce the states in the database:

- **`Invoice_status_amount_check`:** each status matches its amounts and sent date.
  - A draft has no sent date.
  - Awaiting payment is sent, has a positive total and nothing paid.
  - Partially paid is strictly between nothing and the total.
  - Paid equals the total (a zero total is paid when sent).
  - Bad debt keeps a balance.
  - Void holds nothing.
- **`Invoice_status_transition_check`:** a new invoice starts as a draft. Status changes follow the table above, including deposit removal and reopening. Nothing returns to Draft, and Void is final.

## Not supported

- **Draft payments:** the API refuses payments on drafts (409); deposits can be applied to a draft instead, so the database check allows a paid amount on a draft.
- **Manual close as Paid:** Paid means settled in full in SQL. Staff instead close the invoice's **collection follow-up**, which changes no state or amount and stops automated collection reminders until reopened ([close collection follow-up](invoice-closure.md#close-collection-follow-up)).
- Deleting sent invoices. Jobs with nothing recorded can be deleted, and so can drafts that were never sent ([deleting a draft](invoice-closure.md#deleting-a-draft)).
- Archiving a job by hand. A closed job shows as Archived once no invoicing reminder is due ([job-statuses.md](job-statuses.md)).

Refunds and progress billing are covered in [refunds](refunds.md) and [progress invoicing](progress-invoicing.md).
