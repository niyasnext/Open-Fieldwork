# Quote salesperson, client message, disclaimer and client view

Quotes carry a salesperson, a message to the client and a contract/disclaimer, and staff choose which amounts the client sees. This document covers those fields, how they carry over to jobs and invoices, how they appear on the quote PDF and in the client portal, and how to create a similar quote.

## Data

The SQL rules are in migration 021.

- **`Company.quoteDisclaimer`:** the default contract/disclaimer for new quotes (1–5000 characters or NULL).
- **`Quote` fields:** `salespersonId`, `clientMessage` (1–4000), `disclaimer` (1–5000), and the client view settings `showQuantities`, `showUnitPrices`, `showLineTotals`, `showTotals` and `showSignatureLine` (a client signature line on the PDF).
- **`Job.salespersonId` and `Invoice.salespersonId`:** the salesperson carried from the quote.
- **Company scope:** `(companyId, salespersonId)` foreign keys keep every salesperson inside the document's company.
- **Acceptance guard:** the trigger function `fieldwork_quote_acceptance_guard` freezes the client message and disclaimer while a client acceptance stands.

## Quote create and update

`POST /quotes` and `PATCH /quotes/:id` accept these fields in addition to the document fields:

| Field                                                                                   | Rules                                                                                                                                                 |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `salespersonId`                                                                         | An active user of the company, or null. A deactivated salesperson already on the quote may stay. Other users or companies give 400.                   |
| `clientMessage`                                                                         | Trimmed; at most 4000 characters. Empty or null clears it.                                                                                            |
| `disclaimer`                                                                            | Trimmed; at most 5000 characters. Empty or null clears it. On create, when omitted, it is the company default.                                        |
| `showQuantities`, `showUnitPrices`, `showLineTotals`, `showTotals`, `showSignatureLine` | Booleans. When omitted on create, the company's client view defaults apply ([company-settings.md](company-settings.md)).                              |
| `applyDisclaimerToFutureQuotes`                                                         | Administrators only (403 otherwise; nothing is saved). The quote's disclaimer becomes the company default. Audit `settings.quote_disclaimer_updated`. |

General rules:

- On update, an omitted field keeps its current value.
- The client message and disclaimer must use characters the quote PDF can print; otherwise the request gets 400.
- A quote has 1–100 line items.
- The quote, job and invoice detail responses include `salesperson: {id, name}`.

Audit:

- `quote.created` records `salespersonId` when one is set.
- `quote.updated` and `quote.revised_after_approval` record `salespersonFrom` and `salespersonTo` when the salesperson changes.

**Approved quotes** (see [quote states](quote-states.md)):

- The client message and disclaimer are accepted terms. Changing either needs `acknowledgeApprovalChange: true`, which supersedes the acceptance; the accepted snapshot keeps the old text.
- Changing the salesperson or the client view keeps the approval.

## Settings

`GET /settings` returns `quoteDisclaimer`. `PATCH /settings` (administrators) accepts `quoteDisclaimer`: it is trimmed, empty means none, and it is at most 5000 characters.

## Carry-over

- Converting a quote copies `salespersonId` to the job.
- A single-job invoice, whether created from the job, per visit or per period, copies the job's salesperson.
- A combined batch invoice keeps the salesperson only when every source job has the same one, and none otherwise.

## Client view

**Quote PDF** (`GET /quotes/:id/pdf`):

- Hidden quantity, unit price or line total columns are left blank without headings.
- With totals hidden, the subtotal, discount, tax and quote total are left out; a required deposit is still stated.
- The client message ("Message") and the contract/disclaimer follow the items. The disclaimer is in smaller type at the left and continues on later pages when long.
- The accepted-version PDF is an internal record: it shows every amount and the accepted message and disclaimer.

**Client portal:**

- Each quote carries `clientView`, `clientMessage` and `disclaimer`.
- Hidden values are returned as null: `lineItems[].quantity`, `unitPriceCents` and `totalCents`, and the `subtotalCents`, `discountCents`, `taxCents` and `totalCents` of the quote. The same applies to the selection and approval responses.
- `depositCents` is always returned.

**Client emails:**

- The quote email leaves out the total when totals are hidden and adds the client message.
- The approval confirmation leaves out the approved total when totals are hidden, and never names the internal title.
- Staff notifications keep the total.

## Create similar quote

`POST /quotes/:id/similar` (quotes Edit and Show pricing; office users only) takes `{clientId?, propertyId?}` and works from a quote in any status.

- **Result:** a new draft quote with a new number.
- **Copied:** the title; line items with their optional and selected choices and costs; client message; disclaimer; the client view settings; deposit requirement (amount recalculated); discount (fixed or percentage); tax snapshot; and the payment schedule. The property's transferable custom fields fill in the new quote's, as on every new quote.
- **Not copied:** the description, salesperson, due date, approval and versions, recorded deposits, follow-ups, change requests and conversion. The source quote is unchanged.
- **Client:** defaults to the same client and property. Another client gets no property unless one of theirs is given. A property of a different client is refused.
- **Audit:** recorded as `quote.created` with `similarTo`.

The quote page offers **Create similar** next to Archive. Its dialog chooses the client and property and says what is copied; the new quote opens with "Quote #n created from quote #m.".

## Not supported

- A separate client-facing title.
- Changing the salesperson on a job or invoice; they keep the quote's salesperson.

Custom fields on quotes are described in [custom-fields.md](custom-fields.md), and the salesperson performance report in [salesperson-performance.md](reports/salesperson-performance.md).
