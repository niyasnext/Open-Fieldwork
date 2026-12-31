# Named tax rates and groups

Companies define named tax rates and groups of rates, choose a default, and optionally give individual properties their own tax. Documents store a snapshot of the tax they were created with, and clients see the breakdown.

- Tax rates have a name and a rate.
- A tax group bundles several rates (for example GST and PST); its rate is the sum, and each component is shown so clients see the breakdown.
- There is one default, which can be a group, for future quotes and invoices.
- Properties follow the default or have a custom tax that overrides it for that client's documents.
- Documents can change their tax.

## Data

The SQL rules are in migration 025.

- **`Tax`:** `name`, `kind` RATE or GROUP, `rateBps` for rates only, `archived`.
- **`TaxGroupMember`:** `groupId`, `rateId`, `position`.
- **`Company.defaultTaxId`:** the default named tax. `Company.taxBps` mirrors its rate.
- **`Property.taxId`:** a custom tax; null follows the default.
- **Snapshot:** `taxName` and `taxComponents` (`[{name, rateBps}]`) on quotes, jobs and invoices. The components add up to the document's `taxBps`.

SQL invariants:

- Every reference stays in the company (scope keys).
- A rate has a percentage (0–100%) and a group has none; a tax never changes kind.
- Names are trimmed, 1–60 characters, and unique among active taxes regardless of case.
- Groups hold active rates only.
- Archived taxes cannot be newly chosen as the default or for a property.
- A tax that is the default, used by a property, or in an active group cannot be archived.
- Document snapshots are valid component lists whose rates sum to `taxBps`, and a name comes with components.
- The quote acceptance guard freezes an accepted named tax.

## API

| Route                                              | Behavior                                                                                                                                                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /taxes?status=active\|archived\|all` (office) | `{defaultTaxId, companyRateBps, items}`. Each item has the effective rate (a group's sum), components, members, `isDefault` and `propertyCount`.                                                                                                        |
| `POST /taxes` (administrators)                     | `{name, rateBps}` creates a rate; `{name, memberIds}` creates a group of 2–10 active rates. A duplicate active name is 409.                                                                                                                             |
| `PATCH /taxes/:id` (administrators)                | `{name?, rateBps? (rates), memberIds? (groups), archived?}`. Existing documents keep their snapshots. `Company.taxBps` follows the default after any change. Archiving the default, a property tax or a rate in an active group is 409 with the reason. |
| `GET /taxes/default?propertyId=` (office)          | What a new document starts with: the property's custom tax, else the company default, else the company rate. Returns `{taxId, source, taxBps, taxName, taxComponents}`.                                                                                 |
| `PATCH /settings`                                  | `defaultTaxId` sets the default (and `taxBps`). Sending `taxBps` instead clears it; both together is 400.                                                                                                                                               |
| Properties                                         | `taxId` on create and edit; it must be an active tax of the company.                                                                                                                                                                                    |

**Documents** (`/quotes`, `/jobs` and `/invoices`, POST and PATCH):

- `taxId` names a tax, and the document stores its snapshot; `taxBps` is ignored.
- Without `taxId`, `taxBps` is a custom rate (no name).
- A job PATCH that sends neither keeps the current snapshot.
- Quote conversion and one-off job invoices copy the snapshot. Recurring cycle invoices copy it when the cycle is taxed at the job's rate. A combined batch invoice stores the named tax its jobs share; jobs with different taxes become separate invoices ([batch-invoicing.md](batch-invoicing.md)).
- On approved quotes, the named tax is an accepted term: the same rate as a custom rate changes the terms.

## Output

PDFs, staff pages and the portal show one row per component, for example "CGST (9%)" and "SGST (9%)". The cents are allocated by largest remainder so they add up to the rounded tax exactly (`taxLines`). A custom rate shows "Tax (x%)".

## Taxation report

- **Route:** `GET /reports/taxation?from=YYYY-MM-DD&to=YYYY-MM-DD`. Office users with the Reports permission, and administrators.
  - **Range:** company-local inclusive dates, at most 366 days. A reversed, too long or invalid range is 400.
  - **Refused:** viewers and field users get 403.
  - **Reads:** one repeatable-read snapshot.
- **Response:** `{from, to, timeZone, currency, accrual, cash}`.
  - **Each row:** `{key, label, taxName, taxBps, count, taxableCents, nonTaxableCents, taxCents, totalCents, components: [{name, rateBps, cents}]}`.
  - **Grouping:** rows group by the invoice's stored tax snapshot. Labels read "GST (18%)", "Tax (8.25%)" for a custom rate, or "No tax" for 0%.
  - **Order:** highest rate first, named before custom, "No tax" last.
  - **Components:** split each row's tax by largest remainder, as documents do.
- **Taxable value** (`apps/api/src/finance/taxation.ts`): recomputed from the invoice's lines.
  - **Rule:** positive taxable lines, less what the discount and discount lines leave after using up the non-taxable value.
  - **Combined invoices:** charge by charge.
  - **Progress installments:** from each line's due share.
  - **Non-taxable:** subtotal − discount − taxable.
  - **No rate:** nothing is taxable.
- **Accrual:** invoices issued or marked as sent in the range.
  - **`accrual.rows`/`totals`:** ISSUED, PARTIALLY_PAID and PAID invoices.
  - **`accrual.badDebt`:** BAD_DEBT invoices, with `writtenOffCents`.
  - **Left out:** voided and draft invoices.
- **Cash:** money received in the range, as the payments list counts it.
  - **Counted:** payments (by `createdAt`), less refunds of payments and of deposit credit (by `refundedAt`), plus non-voided deposits (by `receivedAt`).
  - **Splitting:** each amount is split in the proportions of its invoice (half up; the parts add up exactly). A deposit is split by the invoices it is applied to now.
  - **`unallocatedCents`:** the part of the deposits that is not applied, less the deposit credit returned in the range. It is negative when more credit was returned than received.
  - **Totals:** `collectedCents` = rows total + unallocated, and `received` = `{paymentsCents, refundsCents, depositsCents, entries}`.
- **CSV:** `GET /reports/taxation/csv?from=&to=&basis=ACCRUAL|CASH` (same access) returns UTF-8 with a BOM and CRLF line endings.
  - **Title line:** the basis, range and time zone.
  - **Columns:** Section, Tax, Rate %, Invoices or Entries, Taxable, Non-taxable, Tax, Total, Currency.
  - **Rows:** each row; each component of a group as "GST (18%): CGST" with its tax; totals; written off (accrual) or unallocated and total collected (cash).
  - **Amounts:** decimal, cells escaped like other CSVs. Plain negative numbers are not prefixed (see [invoices report](reports/invoices.md#csv)).
- **Web:** a **Taxation** card on Business reports.
  - **Controls:** Accrual | Cash; Export CSV; a Period select (this or last month, quarter or year, or a custom From and To checked before asking).
  - **Table:** tax, invoices (accrual), taxable, non-taxable, tax and total, with component rows and totals.
  - **Bad debt:** a section with the amount written off.
  - **Cash rows:** unallocated credit and total collected rows, and how the money was counted.
- **Test:** `tests/integration/taxation-report.test.mjs`.

## Not supported

- Marking a client as tax-exempt. Choose a 0% rate for their properties, or mark items as not taxable.
- Compound (tax-on-tax) rates.
- A different rate per line. Each line item only has a taxable flag.
- Deleting a tax. Archive it instead.

Companies in Australia with a tax ID get invoices titled "Tax Invoice" ([company settings](company-settings.md)).
