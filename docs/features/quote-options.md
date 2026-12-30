# Optional quote items

Quotes can mark line items as optional. The client chooses which optional items to include, and the quote total follows their choice.

Routes use `/api/v1`. Staff routes use cookie authentication and the quotes levels in [permissions.md](permissions.md); field users get 403 and other companies' quotes are 404. Client hub routes need the `x-portal-token` header.

## Quote items

`POST /quotes` and `PATCH /quotes/:id` accept the usual line fields plus two optional booleans:

- `optional` (default false): the client may include or leave out the item.
- `selected` (default true): only meaningful for an optional item. An optional item is preselected unless `selected: false`. A required item with `selected: false` is a 400.

Jobs and invoices reject both fields. Staff can edit DRAFT, CHANGES_REQUESTED and APPROVED quotes; changing an approved quote's items supersedes the client's approval ([quote-versions.md](quote-versions.md)).

Quote `subtotalCents`, `taxCents` and `totalCents` count required items and selected optional items only, using the same money rules: the fixed discount consumes included tax-exempt value first, and tax rounds half up. A percentage discount or deposit follows the included subtotal or total. Every item keeps its own `totalCents`, so an excluded item still shows its price. A discount larger than the included value is a 400. Quote responses, portal quotes and the PDF include `optional` and `selected` on each item.

## Client selection

`POST /portal/quotes/:id/selection` takes `{selectedItemIds: string[]}`, the complete list of optional items to include (strict, at most 200, no duplicates).

- It is allowed only while the quote is AWAITING_RESPONSE; otherwise 409. Drafts, archived quotes and other clients' quotes are 404.
- An id that is not one of the quote's optional items, including a required item, is a 400.
- The quote is recalculated from its stored prices, tax rate and discount and returned in the portal shape (no internal costs).
- A changed selection is audited as `quote.portal_selection_changed` with `{portalAccessId, clientId, selectedItemIds, previousTotalCents, totalCents}`. An unchanged selection records nothing.
- A selection whose included value is below the fixed discount is a 409, and nothing changes.

`POST /portal/quotes/:id/approve` takes `{expectedSentAt, name?, signature?, selectedItemIds?}`; [quote-replies.md](quote-replies.md) says when a name is required, and [quote-versions.md](quote-versions.md) explains `expectedSentAt`. When `selectedItemIds` is present, that selection is applied with the approval in one serializable transaction, so the approval covers exactly what the client saw. The `quote.portal_approved` audit then adds `selectionChanged`. The approval snapshot includes each item's `optional` and `selected`. Without `selectedItemIds`, the saved selection is approved. An approval with no included item is a 409.

Staff `POST /quotes/:id/transition {action: "approve"}` records approval of the current selection and is also 409 when no item is included.

## Conversion

`POST /quotes/:id/convert` copies only included items to the job, renumbered from position 0, as regular job items with their price, quantity, cost and taxability. The job keeps the quote's totals. The `quote.converted` audit adds `excludedItemIds`. Repeating returns the same job.

## Documents and email

- The quote PDF labels optional items OPTIONAL or NOT INCLUDED in the amount column. Items left out are greyed, and a note says they are not part of the quote total.
- The quote email states how many optional items the client can include or leave out.
- The staff detail and portal grey excluded rows. The portal offers a checkbox per optional item while the quote awaits a response, and a disabled checkbox afterwards.

## Database guard

`QuoteLineItem.optional` defaults to false and `selected` to true. SQL-only invariants (migration 014, with the item guard replaced in 016 and the totals guard in 029):

- `QuoteLineItem_optional_selection_check`: only an optional item can be unselected.
- `QuoteLineItem_locked_guard` (`QuoteLineItem_locked_check`, SQLSTATE 55000):
  - items change freely only on DRAFT and CHANGES_REQUESTED quotes, and on APPROVED quotes whose acceptance is superseded;
  - while AWAITING_RESPONSE, only an optional item's `selected` may change;
  - CONVERTED and ARCHIVED items are final;
  - items never move between quotes;
  - cascading deletion of a quote is not blocked.
- Deferred `Quote_selected_totals_guard` (`Quote_selected_totals_check`, SQLSTATE 23514): a committed quote's subtotal equals its selected items, and its tax equals the half-up tax on the included taxable value after the exempt-first discount. `Quote_money_check` bounds the discount and the total arithmetic. Only written rows are checked.

## Not supported

- Staff changing the client's selection on a quote that is awaiting a response.
- Sending quotes by text message.
