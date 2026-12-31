# Company and regional settings

Company settings control how the business presents itself to clients: contact details, business hours, tax registration, date and time formats, country and currency, branding, and the layout of client documents (quote, invoice, job and statement PDFs).

## Data

Columns on `Company` (migration 023, with the numeric date styles in 067):

| Field                                          | Meaning                                                                                                                                                                                                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `website`                                      | http(s) address, 8–300 characters, no spaces                                                                                                                                                                                                        |
| `keepAddressPrivate`                           | Default false. Hides the address from what clients receive.                                                                                                                                                                                         |
| `businessHours`                                | JSON with exactly `mon`…`sun`, each `null` (closed) or `{open, close}` as `HH:MM` with open before close. Checked by `fieldwork_business_hours_valid`.                                                                                              |
| `showBusinessHours`                            | Default false. Only allowed when hours are set.                                                                                                                                                                                                     |
| `taxRegistrationName`, `taxRegistrationNumber` | 1–40 and 1–60 characters, both or neither (for example GSTIN, VAT or EIN).                                                                                                                                                                          |
| `dateFormat`                                   | `MDY`, `DMY`, `MDY_NUMERIC` (01/31/2026), `DMY_NUMERIC` (31/01/2026) or `YMD` (2026-01-31); null means automatic. The numeric styles (migration 067) print full dates in those digits; other styles take the format's locale (en-US, en-GB, en-CA). |
| `timeFormat`                                   | `12` or `24`; null means automatic.                                                                                                                                                                                                                 |

By default there is no website, the address is shown, no hours are set and formats are automatic.

## Settings API

`GET /settings` (office users) and `PATCH /settings` (administrators) carry the fields above.

- Texts are trimmed, and empty means none.
- The website must be a full http(s) address.
- Business hours must list all seven days.
- Validation errors are 400. Two of them check the stored settings merged with the request: "Enter both the tax registration type and its number, or neither" and "Set business hours before showing them to clients".
- `GET /auth/me` returns the company `dateFormat` and `timeFormat` for the web.

The first day of the week stays in `GET/PATCH /time-settings` (`weekStartsOn`). The company settings form edits it, and it starts both the schedule week and timesheet weeks.

## Where the settings apply

| Output                      | Effect                                                                                                                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Quote and invoice PDFs      | The company block adds the website and leaves out a private address. Dates follow `dateFormat` (default day-first). Invoices print "<type>: <number>" at the bottom. Accepted-version PDFs follow the same rules.                                                              |
| Statements (JSON and PDF)   | Website, no private address, `dateFormat`.                                                                                                                                                                                                                                     |
| Checklist PDFs              | No private address. Dates follow `dateFormat` (default day-first) and times follow `timeFormat` (when only `dateFormat` is set, the clock follows that format's locale; when neither is set, day-first 24-hour style). `dateFormat` and `timeFormat` may be `null` or omitted. |
| Portal (`GET /portal`)      | `company` has `website`, the address (null when private), `businessHours` (only when shown), `dateFormat` and `timeFormat`. The flags themselves are not sent.                                                                                                                 |
| Appointment reminder emails | Dates follow `dateFormat` (default month-first) and times follow `timeFormat`.                                                                                                                                                                                                 |
| Web app and portal          | Date and time helpers use the company formats; unset formats follow the browser.                                                                                                                                                                                               |

## Branding

**Data** (migration 030):

- **Company colors:** `brandColor`, `accentColor` and `documentHeaderColor`, each null or upper-case `#RRGGBB`. The header color falls back to the brand color, then to the default ink.
- **PDF choices:** `logoSize` (`SMALL`, `MEDIUM` or `LARGE`) and `pdfShowCompanyPhone`, `pdfShowCompanyEmail`, `pdfShowWebsite` and `pdfShowClientPhone` (all shown by default).
- **Logo:** `logoId` points at the current logo.
- **`CompanyLogo` history:** PNG or JPEG, up to 5 MB. A pending upload becomes ready once, with its sealed key, SHA-256 and pixel size. Sealed logos never change and no sealed row is deleted (`CompanyLogo_append_only`). The upload cleanup may delete a logo upload that was never completed; sealed logos stay ([upload cleanup](upload-cleanup.md)). The current logo must be a sealed logo of the same company (`Company_logo_check`).

**API:**

- `PATCH /settings` (administrators) accepts the colors (HEX with or without `#`, any case), `logoSize` and the four header choices. `GET /settings` returns them with a `logo` summary (id, file name, type, pixel size).
- `POST /settings/logo` `{fileName, contentType, size}` (administrators) returns a five-minute signed upload URL. `POST /settings/logo/:id/complete` `{}` checks the stored bytes against the declared size and type, decodes the image as a real PNG or JPEG in a bounded worker, seals a private copy and makes it the current logo. A file that is not a real PNG or JPEG gets 400 and the current logo stays.
- `DELETE /settings/logo` `{}` (administrators) clears the current logo; the history stays.
- `GET /settings/logo` serves the current logo to any signed-in user (404 without one).
- `GET /portal/logo` serves it to a valid portal link. The portal overview adds `hasLogo` and the brand colors.
- Audit actions: `settings.logo_requested`, `settings.logo_updated` and `settings.logo_removed`.

**Documents:** quote, invoice, accepted-version and statement PDFs (downloads, emailed attachments and batch print) are branded:

- **Header:** the logo top-left, fitted to the chosen size, or the company name in the header color when there is no logo. The document number, status and date sit on the right.
- **Header color:** fills the item header row and the total box, with white or dark text chosen for contrast.
- **Contact choices:** the company phone, email and website and the client phone follow the header choices.
- **Fallback:** if the stored logo cannot be read, the PDF is still produced with the company name and the failure is logged.
- **Checklist PDFs:** saved checklist PDFs (downloads and emailed copies) carry the logo above the company name. Every PDF produced for clients shows the logo (quotes, invoices, accepted versions, statements, receipts, signed jobs and checklists).

**Web:** a Branding card in Settings (administrators) offers Add, Replace and Remove logo with a preview, color pickers with HEX fields, the logo size and the header checkboxes. The portal header shows the logo on a light chip. Request and booking forms show the logo and use the main brand color for their buttons (see [request-forms.md](request-forms.md)).

**Emails:**

- **Which emails:** every email sent for a company with a logo gets an HTML part as well as its text, with the logo at the top. Code: `apps/api/src/communications/email-html.ts`, the mail adapter and `DocumentsService.emailBrand`.
- **The HTML part:** the same words, escaped, line by line, with web links made clickable (trailing punctuation left outside the link). It contains no script, no event handlers and no remote images; the logo travels inside the email as an inline image (`cid:company-logo@open-fieldwork.invalid`), not as a file to open, and its alt text is the company name.
- **What stays the same:** the text part stays the message of record, so sent copies, the history and recipients are unchanged. Companies without a logo keep text-only emails.
- **Checks:** only a checked PNG or JPEG of at most 5 MB is used, and the adapter refuses anything else.
- **Failure:** if the stored logo cannot be read, the email goes out as text and a warning is logged; a logo never stops an email.
- Brand colors are not applied to emails; a neutral layout is used.

## Client document settings

The SQL rules are in migration 051.

- **Settings** (`PATCH /settings`, administrators; `GET /settings` for office users):
  - **Quotes:** `quoteAsEstimate`, the quote client-view defaults (`quoteShowQuantities`, `quoteShowUnitPrices`, `quoteShowLineTotals`, `quoteShowTotals`, `quoteShowSignatureLine`) and `quoteDepositText` (trimmed, 1–1,000 characters, empty clears it; `Company_quote_deposit_text_check`).
  - **Jobs:** `jobShowSignatureLine`.
  - **Invoices:** the client-view defaults (`invoiceShowQuantities`, `invoiceShowUnitPrices`, `invoiceShowLineTotals`, `invoiceShowLateStamp`, `invoiceShowAccountBalance`) and `invoiceShowPaidDate`.
- **Defaults, not links:** new quotes start from the quote defaults: created directly or from a request, unless the request body says otherwise. New invoices start from the invoice defaults, on every path that creates one: direct, from a job, visit cycles, combined batches and progress installments. Changing a default never updates existing documents.
- **Each document's own view:**
  - **Quotes:** `showSignatureLine` sits beside the quote's other client-view fields, on quote create and update.
  - **Invoices:** `showQuantities`, `showUnitPrices`, `showLineTotals`, `showLateStamp` and `showAccountBalance` change through `PATCH /invoices/:id/client-view` (invoices **Edit**; at least one field). This is presentation only, so it works on any invoice except a void one (409), and is audited as `invoice.client_view_updated`.
- **Where they apply:**
  - **Estimate wording:** quote PDFs read "Estimate #0018" and "Estimate total" (and the PDF title). The client hub uses "Estimate", "Estimates" and "Approve estimate" throughout. The quote email ("Estimate #18 from …", "An estimate from … is ready"), the approval confirmation, automation messages and statement deposit lines use it too. Staff screens keep "Quote".
  - **Deposit language:** printed under a quote's required deposit, shown in the client hub, and added to the quote email after the required deposit.
  - **Signature lines:** a "Client signature" block with Signature and Date lines, on quote PDFs whose view asks for it and on job PDFs when the company asks and no signature was captured.
  - **Invoice client view:** the PDF drops the hidden columns. A progress invoice keeps its "Item total" and "Due this invoice" columns, because they explain the amount to pay. The client hub withholds hidden quantities, unit prices and line totals from the client's data (`clientView` travels with the invoice, as for quotes).
  - **Late stamp:** "PAST DUE" across the first page of an issued or partly paid invoice whose due day (company time zone) has passed with a balance.
  - **Account balance:** the client's open invoice balances less unapplied credit, under the balance due.
  - **Paid date:** "Paid on <date>" for paid invoices, from the latest payment.
- **Web:**
  - **Settings card:** a **Client document settings** card in Settings (administrators) with Quotes, Invoices and Jobs tabs and the deposit language; it confirms "Document settings updated.".
  - **New quotes:** start from the defaults (the new-quote form loads them).
  - **Quote editor:** the client view adds **Client signature line (PDF)**.
  - **Invoices:** each invoice page has a **Client view** card (Quantities, Unit prices, Line item totals, Late stamp when overdue, Account balance) with **Save client view**.

## Document layout

The defaults are Basic, Clean and a small footer, with neither option on. `Company_document_layout_check` (migration 053) allows only the values below.

- **Settings** (`PATCH /settings`, administrators): `documentHeaderLayout` (`BASIC`, `COMPACT`, `ENVELOPE_SINGLE`, `ENVELOPE_DUAL`), `documentHeaderStyle` (`CLEAN`, `MODERN`), `documentFooterSize` (`SMALL`, `MEDIUM`, `LARGE`), `pdfShowClientCustomFields` and `invoicePaymentStub`. Other values are 400.
- **Header layouts** (quote, invoice and job PDFs):
  - **Basic:** the logo or company name, the number, status and date, then From and Prepared for.
  - **Compact:** a shorter header (logo at 80%, a 16 pt number, status and date on one line) and tighter parties.
  - **#10 envelope:** for a page folded in three. The client's name and mailing address print where the window shows them: 7/8 in from the left, 2 1/8 in from the top, 4 × 1 in. The mailing address is the billing address, else the service property's. The company's details print beside the window.
    - **Single window:** the company name and address sit beside the window too.
    - **Dual window:** the logo, company name and address print in the return window instead: 1/2 in from the left, 5/8 in from the top, 3 1/4 × 7/8 in.
    - **Below the header:** the client's email, phone and custom fields follow under Client details. The envelope layout applies to the first page only; later pages use the Basic header.
- **Header styles:** **Clean** is white with a thin rule. **Modern** fills the header band with the header color: the number and status take the contrasting text color, and the logo sits on a white tile. The band stays above the envelope's recipient window.
- **Footer size:** the page footer is 7, 8 or 9 pt, and the contract/disclaimer one point larger.
- **Client custom fields:** when on, every active client field with a value (or default) is listed under the client as "Name: value". Client fields cannot otherwise be client-facing, so the company chooses this for all its documents.
- **Return payment stub:** on invoices with a balance (not drafts, void, closed or paid ones).
  - **Placement:** the bottom 3 1/2 in of the last page, which fits a #8 remittance envelope. When the content reaches that area, the stub takes the bottom of a new last page.
  - **Contents:** a dashed tear line with "Detach and return this portion with your payment", then **PAYMENT STUB** with the client, invoice number, due date and balance due, and an "Amount enclosed" line. The company's name and address print under "Remit to", where a #8 window envelope shows them, followed by "Please write invoice #0012 on your payment."
  - **Page fit:** Compact usually fits a short invoice and its stub on one page; Basic and the envelope layouts often need a second page.
- Without a logo, the company name in the header starts at the left margin and shrinks to fit.
- **Web:** the **Branding** card adds Header layout, Header style and Footer text size selects and a **Client custom fields** header choice. The **Client document settings** Invoices tab adds **Include a return payment stub**.

## Live preview

The settings form draws a sample PDF with the settings being edited, before they are saved.

- **Route:** `POST /settings/document-preview` (administrators; office 403, field 403, signed out 401) takes `{kind: QUOTE | INVOICE | JOB, branding?, documents?}`. `branding` takes the Branding fields and `documents` the client document settings, each as `PATCH /settings` validates them (400 otherwise); only the fields given replace the saved ones.
- **Response:** the PDF inline (`quote-preview.pdf`), `Cache-Control: private, no-store`. Nothing is stored or audited.
- **The sample:** the company's saved name, address (unless private), website, formats, logo and default tax; the client "Sample Client" (`client@example.invalid`) at a sample property; three lines, one not taxable; number #0000 and the status "SAMPLE PREVIEW".
  - **Quote:** a required deposit of a fifth of the total, so the deposit language shows; the company's default contract or disclaimer; the quote client-view settings.
  - **Invoice:** issued 45 days ago, due 15 days ago, with a part payment, so the late stamp, the account balance and the payment stub can show. It is not paid, so the paid date never shows in the preview.
  - **Job:** the lines and the job signature line setting.
  - **Header client fields:** when shown, the company's client custom fields (up to six) with the value "Sample".
- **Same drawing as saving:** the preview uses the same renderer as the saved documents.
- **Page layout:** the renderer keeps each section heading with its first line; a heading moves only when it would otherwise end a page, so page counts do not change.
- **Web:** **Show preview** under the **Branding** card (with a Quote, Invoice or Job choice) and under **Client document settings** (following the tab). It draws again 0.6 s after each change, reads "A sample with your unsaved changes. Save to use them on new PDFs." and shows a color the preview cannot use yet as an error. Closed by default, so the settings page does not draw PDFs until asked.
- Tests: `tests/integration/document-preview.test.mjs`, `apps/api/src/documents/document-preview.test.ts`, `apps/web/tests/document-preview.test.cjs`.

## Legal links

Legal documents (Privacy Policy, Client Hub Terms, Data Retention and Deletion Policy) are versioned and published by the company, and linked at the bottom of request forms, online booking and the client hub; see [legal-documents.md](legal-documents.md).

## Country

- **Setting:** `country` is an ISO 3166-1 alpha-2 code from `apps/api/src/operations/countries.ts`, which pairs each country with its everyday currency; an unknown code is 400. A company has no country until an administrator chooses one.
- **Currency:** choosing a country sets `currency` to its currency. Beside a country, a different `currency` is 400 "The currency follows the country". The currency cannot change once quotes, jobs or invoices exist (409), so a country with another currency is refused then. Amounts are never converted.
- **Amounts:** hundredths are kept for every currency. On screen, a currency without hundredths shows a whole amount without decimals ("¥165"), and every other currency shows two decimals, also one with thousandths ("KWD 165.00"). PDFs always print two decimals ("JPY 165.00").
- **Tax Invoice:** an Australian company with a tax ID number prints "Tax Invoice" as the invoice PDF's title and heading, and the portal calls its invoices "Tax Invoice" (`company.taxInvoice` in `GET /portal`).
- **Web:** Company settings has **Country** (Australia, Canada, the United Kingdom and the United States first, then all by name; "Not chosen" until set) and shows the currency it sets. Without a country, the currency is chosen from a list.

## Time zone

`timeZone` is an IANA name such as `America/New_York`; dates, the schedule and reminders are worked out in it. The API refuses a name it does not know. Choose it before you plan work: existing visits keep their moment in time, so after a change they show another time, and a visit without a time can show on the day before or after.

- **Web:** Company settings has **Company time zone**, a text field with the zones the browser knows and UTC as suggestions; typing a part of the name searches them. A stored zone that the browser does not list stays in the field and in the list (`apps/web/lib/time-zones.ts`). The schedule uses the new zone as soon as the settings are saved.

## Not supported

- Links to social media profiles.
- A paid date on an invoice paid only by deposits.
- The header layout and style on statement PDFs, which keep their own.
- Several companies in one sign-in, or more than one set of branding.
