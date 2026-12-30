# PDF documents

The API renders every PDF Open Fieldwork produces (quotes, invoices, jobs, receipts, statements, checklists and print files) on the server from stored values, so a document always matches what the database holds and never depends on the browser. Rendering uses PDFKit with bundled fonts and makes no network calls.

## Documents and routes

All routes are under `/api/v1`. Responses are `application/pdf` with `Cache-Control: private, no-store` (`no-store` in the client hub) and an `attachment` file name such as `quote-1042.pdf` or `invoice-2078.pdf`.

| Route                                                                                            | Document                                                                                                                                  | Who may download                                                                         |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /quotes/:id/pdf`                                                                            | The current quote                                                                                                                         | Office users with Show pricing, and administrators                                       |
| `GET /quotes/:id/versions/:versionId/pdf`                                                        | An accepted quote version, rendered from the stored snapshot of the terms the client accepted, with the drawn signature when there is one | Office users with Show pricing, and administrators                                       |
| `GET /invoices/:id/pdf`                                                                          | The current invoice                                                                                                                       | Office users with Show pricing, and administrators                                       |
| `GET /jobs/:id/pdf`                                                                              | A job: its work and prices (the job title stays internal)                                                                                 | Office users with job view access and Show pricing, and administrators                   |
| `GET /jobs/:id/signatures/:signatureId/pdf`                                                      | A job as the client signed it                                                                                                             | As above                                                                                 |
| `GET /payments/:id/receipt`                                                                      | Receipt for a payment on an invoice                                                                                                       | Office users with Show pricing, and administrators                                       |
| `GET /clients/:id/statement/pdf`                                                                 | Client statement ([statements](../features/statements.md))                                                                                | Office users with Show pricing, and administrators                                       |
| `GET /invoice-deliveries/:id/print/invoices`                                                     | The printed invoices of a batch print delivery, merged into one PDF                                                                       | Office users with Show pricing, and administrators                                       |
| `GET /invoice-deliveries/:id/print/labels`                                                       | Mailing labels (Avery 5160 on US Letter or Avery 7160 on A4) or #10 envelopes for that delivery                                           | Office users and administrators                                                          |
| `GET /checklist-instances/:id/pdf`                                                               | The last saved checklist submission ([checklists](../features/checklists.md))                                                             | Anyone who can open the checklist, including assigned field users                        |
| `POST /settings/document-preview`                                                                | A sample quote, invoice or job using unsaved branding and document settings; nothing is stored; opens `inline`                            | Administrators                                                                           |
| `GET /portal/quotes/:id/pdf`, `GET /portal/invoices/:id/pdf`, `GET /portal/payments/:id/receipt` | The same quote, invoice and receipt PDFs, for documents the client can see in the client hub                                              | The client, with a client hub link ([portal documents](../features/portal-documents.md)) |

Field users receive 403 from the office-only routes. A document outside the user's company answers 404. Draft and void documents can be downloaded by staff; the client hub never shows draft, archived or changes-requested quotes, or draft and written-off invoices.

Quote and invoice emails can attach the PDF (off by default) together with files from the record's notes, up to 10 MB in total ([mail delivery](../features/mail-delivery.md)). The web app downloads PDFs through the authenticated same-origin API and a temporary Blob URL.

## Content

The renderer receives a client-facing projection built by `DocumentsService.companyModel` (`apps/api/src/documents/documents.service.ts`), not the database records themselves:

- **Included:** company name, contact details, website and tax registration; the client's name, email, phone and billing address; the service property; the document number, status and dates; line item names, quantities, unit prices, taxable flags, totals and service dates; subtotal, discount, named taxes and total; client-facing custom fields; a quote's message, disclaimer, deposit and payment schedule; an invoice's payments and their refunds (amount, method, date), applied deposits, balance due, and optionally the client's account balance, the late stamp and the paid date.
- **Excluded:** internal titles, line descriptions, unit costs, notes, property access instructions, staff details, the salesperson and payment references. The company address is left out when the company keeps it private.
- **Stored values only.** Amounts are printed as stored and never recalculated; invalid money data fails without returning a PDF. Quote, invoice and job PDFs reflect the record's current state; only accepted quote versions and signed jobs are rendered from what the client accepted or signed.
- **Status wording.** A void invoice and a written-off (bad debt) invoice show a zero balance, and a written-off invoice reads "Closed" without naming the write-off. A receipt for a payment on such an invoice follows the same rule. Quotes can read "Estimate", and invoices read "Tax Invoice" when the company's country is Australia and a tax ID number is set.

Company document settings (logo, header color and layout including window-envelope layouts, payment stub, which columns and totals to show, signature line, custom fields in the header) are described in [company settings](../features/company-settings.md).

## Layout and fonts

- A4 pages with a repeated item table heading, wrapped long item names, page numbers in the footer and an explicit currency code. Without a logo, the company name heads the page on one line that shrinks to fit beside the title. A word longer than its line, such as a payment reference, breaks between characters. Label sheets and envelopes use their own page sizes.
- Fonts are embedded from `apps/api/assets/fonts` (Noto Sans regular and bold, Noto Sans Devanagari, Noto Sans Tamil; SIL Open Font License, see `OFL.txt`). Each grapheme cluster is set in the first font that covers it.
- Supported scripts: Latin, Greek, Cyrillic, Devanagari and Tamil. Any other character makes the request fail with **422**, naming the unsupported code points, instead of printing an incomplete PDF. An address too long for a label or envelope also answers 422; addresses are never truncated.
- Text extracted from a PDF may show Devanagari in glyph order rather than typed order, because of shaping.

## Not supported

- Other scripts, including right-to-left scripts.
- Tagged PDF (PDF/UA) accessibility.
- Digital (cryptographic) signatures in PDFs. Drawn signatures are images.
- An immutable archive of every issued quote or invoice; apart from accepted quote versions and signed jobs, a PDF is rendered from the current record each time.

## Tests and specimens

- Unit tests: `apps/api/src/documents/documents.test.ts` (fonts and unsupported glyphs, pagination, optional items, discount lines, branding, deposits, field-user denial and company scoping, preserved stored values, client view settings, custom fields, progress invoices and payment schedules, job and signed job PDFs, header layouts and payment stubs), plus `receipt-pdf.test.ts`, `print-outputs.test.ts` and `document-preview.test.ts`.
- Integration suites in `tests/integration` download PDFs over HTTP and check the bytes, content type, cache headers and 401, 403 and 404 answers.
- `node scripts/pdf-specimens.mjs`, after `pnpm --filter @open-fieldwork/api build`, writes `output/pdf/quote-specimen.pdf` (one page) and `output/pdf/invoice-specimen.pdf` (32 items with a long wrapped name, taxable and exempt rows, service dates and two payments, over several pages) from fictional `.example.test` data with Latin, Devanagari and Tamil text, for visual checks.
