# Accepted quote versions and revisions

Each client approval of a quote is stored as an immutable version, and staff can revise an approved quote afterwards, which supersedes the acceptance until the client approves again.

Routes use `/api/v1` and cookie authentication, with the quotes levels in [permissions.md](permissions.md); field users get 403 and other companies' quotes are 404. Client hub routes use `x-portal-token`.

## Accepted versions

Every approval stores a `QuoteVersion`:

- version number;
- the terms snapshot: number, title, description, client message, disclaimer, property, totals, discount, tax (rate, name and components), deposit requirement, payment schedule, and each item with quantity, price, cost, taxability, optional and selected flags and image;
- `acceptedAt` and `acceptanceMethod`.

Methods:

- `PORTAL_TYPED_NAME`: typed name and portal access id, with the drawn signature if there is one, from `POST /portal/quotes/:id/approve`. The client's optional-item selection is applied first.
- `PORTAL_APPROVED`: the same route without a name, when the company does not require client signatures ([quote-replies.md](quote-replies.md)).
- `STAFF_RECORDED`: the staff user, from `POST /quotes/:id/transition {action:'approve'}`.
- `RECORDED_BEFORE_VERSIONING`: a quote approved before versions were stored. Only an upgrade from before migration 016 wrote it.

**Which version the client answers.** `POST /portal/quotes/:id/approve` and `.../request-changes` need `expectedSentAt`: the `sentAt` of the quote as `GET /portal` returned it (null only for a quote without one). Every send renews `sentAt`, and a quote awaiting a response cannot be edited, so the value names one version. If the quote was sent again since, the answer is 409 `{code: "QUOTE_UPDATED", message}` and nothing is stored. The client hub then opens the current version and asks the client to look at it before answering.

`GET /quotes/:id` adds `versions` (newest first, without snapshots), `acceptance` (the standing version or null) and `acceptanceRemoved` (APPROVED with no standing acceptance). Portal quotes carry `versions` holding only the standing acceptance.

`GET /quotes/:id/versions/:versionId/pdf` (office only) renders the version's own snapshot as an internal PDF labeled `ACCEPTED V<n>`, so it shows exactly what was accepted.

## Revising an approved quote

`PATCH /quotes/:id` accepts DRAFT, CHANGES_REQUESTED and APPROVED quotes; any other status is 409.

- **Terms unchanged.** When the accepted terms are unchanged (items, discount, tax, deposit requirement, description, client message and disclaimer all match the standing version), only other fields such as the title, due date, property, salesperson and client view are written, and the acceptance stands. A description left out of the request stays as it is.
- **Terms changed.** This needs `acknowledgeApprovalChange: true`; without it the route returns 409 with "Editing the accepted terms removes the client's approval. Confirm to continue."
  - The standing version is superseded (`supersededAt`, `supersededById`, audit `quote.acceptance_superseded`) and the quote is updated.
  - The status stays APPROVED.
  - Audit `quote.revised_after_approval` records `{supersededVersion, totalBefore, totalAfter}`.
- **Limits:**
  - the client cannot change (409);
  - the total cannot fall below non-voided deposits recorded for the quote (409);
  - a refused edit leaves the acceptance standing.
- **No standing acceptance** (already revised): edits need no acknowledgement.

`POST /quotes/:id/transition {action:'request_reapproval'}` moves an APPROVED quote whose acceptance was superseded to AWAITING_RESPONSE. It updates `sentAt` and queues the quote email with a new reminder episode. It returns 409 while an acceptance stands. The client's next approval becomes the next version.

Converting an approved quote without a standing acceptance is allowed (its status is Approved); the staff confirmation warns that the client has not approved those terms. The portal notes that an edited approved quote will be sent for approval again.

## Database guard

SQL-only invariants (migration 016; `fieldwork_quote_acceptance_guard` is replaced by later migrations as accepted terms are added):

- **Scope keys:** a version's quote, staff users and portal access belong to its company.
- `QuoteVersion_record_check`: method-specific fields, positive version, object snapshot.
- Partial unique `QuoteVersion_active_key`: one standing acceptance per quote.
- `QuoteVersion_append_only_guard`:
  - a version is created only for an APPROVED or CONVERTED quote (`QuoteVersion_quote_check`);
  - it starts active and is superseded once;
  - it is never edited or deleted.
- `fieldwork_quote_line_guard`: an approved quote's items change only once its acceptance is superseded. The other item rules are in [quote-options.md](quote-options.md#database-guard).
- `Quote_acceptance_locked_guard`, while an acceptance stands:
  - amounts, discount, tax, deposit requirement, description, client message, disclaimer, payment schedule link and client are frozen;
  - APPROVED → AWAITING_RESPONSE is refused.

## Not supported

- Revising converted quotes.
- Changing a quote's number.
- Telling the client automatically that a quote was edited. Staff send it for re-approval.
