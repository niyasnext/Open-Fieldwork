# Staff portal preview

Staff can see what a client sees in the client portal, either for the whole portal or for a single quote or invoice, without logging in as the client.

A preview is a read made with the staff session. It never becomes a portal session.

## API

`GET /clients/:id/portal-preview?document=` returns `portalView(...)`, the same function the client's own portal uses, plus `preview: true`.

- **Access:** office users with **Show pricing** who may view clients, requests, quotes, jobs and invoices, because the client sees all of them with prices. Field users get 403, and another company's client returns 404.
- **Nothing changes:** no portal link is issued, rotated or revoked, and the client's own link keeps working. The only write is the audit entry `portal.previewed` (client, and the document when given).
- **No actions:** the portal's write endpoints (approve, request changes, choose optional items, confirm a visit, submit a request) need the client's `x-portal-token`. A staff session therefore cannot act through them (401), so a preview cannot approve, request or pay.
- **`document`:** the response also includes that quote or invoice when the client cannot see it yet (a draft, archived or changes-requested quote, or a draft or written-off invoice), marked `previewOnly`. Another client's document returns 404.

## Web

- **Entry points:**
  - **View as client** on a client's page.
  - **Preview as client** on quote and invoice pages.
  - Both open `/portal?preview=<clientId>[&document=<id>&back=<path>]`. `apps/web/lib/portal-preview.ts` accepts only plain ids and in-app return paths.
- **Preview page:** the portal page loads with the staff session, under a banner: "Preview of <client>'s client portal. It is read-only: … turned off. No link is created and the client's own link is not changed." with **Back to Open Fieldwork**.
- **Disabled:** Request service, Confirm appointment, Approve quote, Request changes and optional-item choices, and the page's `mutate()` refuses as well.
- **Preview as client:** opens the document. A document the client cannot see yet notes "Not visible to the client yet: drafts and written-off documents stay hidden in their portal."
- **Logo:** the company logo comes from the staff `GET /settings/logo`.

## Not supported

- Acting on the client's behalf through the portal: staff record approvals on the quote page instead.
- Previewing as a specific client contact.
