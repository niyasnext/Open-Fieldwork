# Recurring billing

Recurring jobs can be invoiced manually, either per completed visit or per fixed billing period. Invoices are not generated automatically and cards are not charged.

## Billing bases

How often visits repeat and how they are billed are separate choices: per-visit billing uses visit prices, while fixed-period billing uses the contract price independently of visit count. Custom visit prices affect per-visit invoices but do not replace the fixed contract amount.

The job's global discount is applied once to each invoice, after preserving each source line's rounded quantity × unit price. Non-taxable value consumes the discount first.

The financial report is based on issued invoice revenue and all-time recorded costs, not on a rolling 30-day projection.

## Supported workflow

1. Create a job and its recurring visits ([visit-scheduling.md](visit-scheduling.md)).
2. Set `PATCH /api/v1/jobs/:id/billing` to `{ "basis": "PER_VISIT" }` or `{ "basis": "FIXED_PERIOD" }`. Setup is available for active and completed jobs, so a job that is already closed can still be invoiced. The response's `cadence` is always `MANUAL`. The basis cannot change after a linked invoice exists.
3. Finish visits. Each visit carries independent price, cost, taxable flag and tax-rate snapshots.
4. Inspect `GET /api/v1/jobs/:id/billing` for completed unbilled visits, invoices and previously billed fixed periods. Reading and setting up billing need viewing both jobs and invoices.
5. Create `POST /api/v1/jobs/:id/billing-invoices` with an `idempotencyKey` and either `visitIds` or both `periodStart` and `periodEnd`. Optional `dueAt` is an ISO timestamp.
6. Review the resulting draft, then issue it like any other invoice. Creating it does not close the job, send email or take a payment.

For `PER_VISIT`, explicit selections must contain completed visits belonging to the job. A date selection includes completed, unbilled visits whose scheduled `startAt` falls in `[periodStart, periodEnd)`. Individual source lines remain separate to preserve cent rounding and service-date attribution. A maximum of 52 visits and 200 invoice lines applies. Different visit tax rates require separate invoices. The job discount is applied once to the combined invoice, and it must not exceed that invoice's subtotal.

For `FIXED_PERIOD`, dates are required and the job's current contract line items are invoiced exactly once. A period can contain zero completed visits: the contract charge is independent of attendance. Periods may be adjacent but may not overlap any existing fixed-period invoice, including a draft. Completed visits in the period are associated with that invoice. Visits completed later inside an already billed fixed period are also excluded from the unbilled list. Future billing periods can be selected explicitly; the system does not infer a monthly schedule or prorate partial periods.

## Integrity and historical prices

A job can have several invoices. `job.invoices` contains the full list and `job.invoice` the latest one. A one-off job is billed once, in full, through `POST /jobs/:id/invoice`; repeating that request returns the same invoice.

Company-scoped idempotency keys and a canonical request fingerprint make exact retries return the original invoice. Reusing the key with different dates, visits, basis, job or due date returns a conflict. A visit has at most one invoice reservation. Serializable transactions, unique constraints and overlap checks protect simultaneous billings. Drafts reserve their visits and fixed periods. The amounts of a cycle invoice cannot be edited with `PATCH /invoices/:id`. Deleting a draft that was never sent, or voiding an unpaid invoice, releases its visits and period so they can be billed again ([invoice-closure.md](invoice-closure.md)).

New visits copy the current job prices and cost values. Editing a recurring job updates only scheduled visits that have not been customized. Prices on in-progress and completed visits do not change. `PATCH /api/v1/visits/:id/pricing` lets office staff customize incomplete recurring visits, including taxable flags and tax rate. The corresponding GET route is for office staff only. Responses to field users leave out prices and line items.

## Reporting

Financial revenue sums every issued, partially paid or paid invoice linked to a job, excluding drafts and voids. One-off material cost keeps its job-item basis. Recurring material cost sums completed visit snapshots once; labor uses historical hourly-cost snapshots and seconds; expenses keep their job association. Recording a material cost both as a line-item cost and an expense counts both.

Unit tests cover source-line rounding, mixed taxability, one global discount, incompatible tax rates, empty selections and adjacent and overlapping period boundaries. Integration tests cover repeated billing retries, concurrent visit reservations, field permissions, immutable and customized price snapshots, multiple invoices, report reconciliation, and fixed-period overlap, adjacency and visits completed after billing.

## Not supported

- Generating invoices automatically. Reminders prompt staff to do it ([invoicing.md](invoicing.md)).
- Charging a client's card automatically.
- Prorating a partial period.
- Billing rules other than per visit and fixed period.
