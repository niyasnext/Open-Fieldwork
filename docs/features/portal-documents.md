# Client hub PDFs and receipts

Clients can download printable PDFs of their quotes and invoices, and receipts for their payments, from the client hub.

## Routes

These routes take the client's portal link in the `x-portal-token` header, not a staff session.

- `GET /portal/quotes/:id/pdf` and `GET /portal/invoices/:id/pdf`: the same customer-facing PDF staff download and email (`quote-<number>.pdf`, `invoice-<number>.pdf`), for a quote or invoice the portal shows that client. Drafts, archived quotes, quotes awaiting changes and written-off invoices stay hidden (404), as does another client's work.
- `GET /portal/payments/:id/receipt`: the receipt of a payment on one of the client's visible invoices (`receipt-invoice-<number>.pdf`); any other payment is 404.
- **Link:** a missing, malformed, unknown, revoked or expired link is 401, as for the rest of the portal. Responses are `Cache-Control: no-store` attachments.

## Receipt

One payment on one invoice (`apps/api/src/documents/receipt-pdf.ts`), on the statement layout (logo or company name, the company's header contact choices):

- **Title:** "Receipt", the date the payment was received and the date generated.
- **From / Received from:** the company (its address left out when private) and the client's name, billing address, email and phone (as branding allows).
- **Amount received**, and the invoice's balance ("still due" or "Paid in full"). A void or written-off invoice has a zero balance and reads "Void" or "Closed", as on its PDF.
- **Details:** payment date, method (Cash, Check, Bank transfer, Card, Other), the reference (the payment's, else the received payment's), the invoice it was applied to and when it was issued, the invoice total, paid to date and balance due; for a payment received for several invoices, the whole amount and the invoice numbers; each refund of this payment with its date.
- **Footer:** the company's tax registration when set, and a thank-you line. Recorded payments are bookkeeping, not money movement.

## Staff

`GET /payments/:id/receipt` gives staff the same receipt (office users with Show pricing, and administrators; field users 403; another company's payment 404). Invoices that are off for an office user (see [permissions.md](permissions.md)) refuse it with the other payment routes.

## Web

The portal's quote and invoice view has **Download PDF**; an invoice lists its payments (date, method, amount), each with **Receipt**. A staff preview downloads the same files through the staff routes. Downloads are fetched with the portal link and saved under the names above.

## Not supported

- Attaching the receipt PDF to the receipt email; the email gives the payment details in its text.
- Real online payments. The client hub's **Pay online** works only with the simulated test gateway ([payments.md](payments.md)).
