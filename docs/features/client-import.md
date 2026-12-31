# Client import and export

Administrators bring clients and their properties into Open Fieldwork from a spreadsheet (CSV, TSV or PSV), with a review step before anything is created, and export the client list as CSV or vCard.

## Flow

1. **Upload (browser):** an administrator chooses a CSV, TSV, PSV or TXT file on the client list (Import clients). An Excel workbook (.xlsx) is not read; save it as CSV first.
   - **Delimiter:** a `.csv` file may use commas, semicolons (as Excel writes where the comma is the decimal sign) or tabs; a `.tsv` file uses tabs, a `.psv` file vertical bars, and a `.txt` file any of the four. Between several, the one that makes the most headings is used.
   - **Characters:** UTF-8, with or without a byte-order mark. A file that is not valid UTF-8 is read as Windows-1252, which is what Excel's plain "CSV" is on Windows in Western Europe and America.
   - **Reading:** `apps/web/lib/client-import.ts` reads it with RFC 4180 quoting (delimiters, line breaks and doubled quotes inside quotes).
   - **Limits:** up to 2.5 MB, 5,000 rows and 100 columns.
   - **Blank rows:** they keep their place so row numbers match the spreadsheet; trailing blank rows are dropped.
2. **Match columns (browser):** headings are matched to fields automatically (synonyms, plus "anything beginning with Address" for the street). Each field is used once. Each column can be changed, ignored, or added as a client text field.
   - **Recognised but not imported:** a few headings, such as Created date from Open Fieldwork's own export, are ignored with the reason shown (`unsupported` in `apps/web/lib/client-import.ts`).
3. **Review:** `POST /client-imports/preview` returns a plan and writes nothing. The plan has:
   - per-row results: new client, same client as an earlier row, already existing, or invalid;
   - property results: new, already listed, or none;
   - errors by column, warnings, the counts, and a `previewToken`.

   Rows can be edited and checked again.

4. **Import:** `POST /client-imports` repeats the plan and requires the same `previewToken`. A changed file or changed clients return 409. Invalid rows need `skipInvalid: true`. Everything is created in one transaction (60-second limit).

Both endpoints are for administrators only.

## Row rules

Code: `apps/api/src/crm/client-import.ts`.

- **Apostrophe before a formula:** a heading or cell that starts with `'` and then `=`, `+`, `-` or `@` is read without the apostrophe, which the app's own exports put there.
- **Name:** the full name, else first plus last name, else the company name. "Is Company?" TRUE uses the company name. A row without any name is invalid.
  - **Name parts:** the first, last and company names are kept as the client's name parts when there is no full name or it is the name they make, as in Open Fieldwork's own export. "Is Company?" TRUE with a company name makes the company the primary name (commercial).
  - **Different full name:** a full name that differs is kept as a single name.
  - **Title:** a Title column (Mr., Ms., Mrs., Miss. or Dr., with or without the dot, any case) is kept with a first or last name; another value is a row error, and a title without a first or last name is dropped with a warning.
  - **Limit:** a part over 200 characters is a row error.
- **Contact details:**
  - **Email:** comma- or semicolon-separated addresses, each checked; the first is the client's email.
  - **Phone:** the first of main, mobile, home, work and other phone (at most 50 characters each).
  - **Extras:** further emails and phones are the client's other emails (type Other) and phones (typed by their column), each kept once, at most ten. A phone cell can hold several numbers separated by semicolons, and a **Fax** column types its numbers Fax. Any emails beyond ten stay in the notes.
- **Billing address:** the billing street; then city, state and postal code; then country, as lines.
- **Property:**
  - **Street:** the street creates a property, named after the street unless a property name is mapped.
  - **City:** city, state and country are joined in the city line.
  - **No street:** no property is created, with a warning.
- **Flags:** archived and the four communication settings (quote follow-ups, invoice reminders, visit and assessment reminders, and **Job follow-ups** with target `jobFollowUps`) take TRUE/FALSE, yes/no, y/n or 1/0; anything else is invalid. An empty cell keeps the default (on).
- **Tags:** comma-separated, kept once as first written. A new tag is created if a new client gets it, so not for a tag that stands only on a client's later rows or on an existing client. An inactive tag is an error.
- **Lead source:** must name an existing, active lead source.
- **Custom field columns:** values (up to 2,000 characters) go into a client text field of that name. An existing field is reused if it is text and active; a drop-down or other type is a column error (text fields only).

## Repeated and existing clients

- **Same client:** rows are the same client when the name plus the first of email, phone or billing address match, ignoring case, width and extra spaces. For a client without an email any of the phones may match, because the phone columns do not say which one is the client's first.
  - **First row's details:** the first row's details are used; a later row with different details gets a warning.
  - **Properties:** each new address becomes a property; a repeated address (street, city and postal code) is reported and not added again.
- **Existing clients:** a client already in the company with the same key is matched. Only new properties are added to it; its details, tags and custom fields are not changed.
- **Isolation:** other companies' clients are never matched.

## Records and audit

- **Records:** clients (with `archivedAt` when archived), properties, client tags, new tags, new client text fields and their values.
- **Audit:** `client.imported` for each new client, and `client_import.completed` (company) with the counts.
- **Response:** `{rows, importedRows, skippedRows, clients, existingClients, properties, duplicateProperties, tags, customFields, clientIds}`.
- **Timeout:** `PrismaService.serial` accepts a longer timeout for this transaction; the default stays 10 seconds.

## Web

Clients → **Import clients** (administrators):

- **Steps:** Upload (tips and a sample file), Match columns (heading, sample values, "Import as"), Review, Done.
- **Review:**
  - **Counts:** rows, invalid, new clients, new properties, already existing.
  - **Filters:** Invalid (by default when there are invalid rows; falls back to all rows when none remain), with notes, new clients, extra properties, already existing.
  - **Rows:** 50 per page, with errors in red, notes, and **Edit** to fix a row's cells and check again.
  - **Invalid rows:** "Import only the valid rows" skips them.
  - **Import button:** names what will be created, or reads "Nothing new to import".
- **After importing:** a toast such as "Imported 2 new clients and 3 properties." and a refreshed list.

## Account balance

The account balance column imports as the new client's initial balance (see [statements.md](statements.md), "Initial balance").

- **Column:** `accountBalance`, matched from Account balance, Balance, Opening balance, Initial balance or Balance owing; the builder lists it under Billing.
- **Reading:** `importAmount` takes up to two decimals, thousands separators (including Indian grouping such as 1,23,456.00), one sign (a minus, or parentheses) and a currency sign or code before or after the number (₹, $, €, £, Rs., INR). Anything else is an invalid row ("Use a number for the account balance, such as 1250.50.").
- **Limits:** above 1,000,000.00 is invalid (the initial balance limit). Zero sets nothing.
- **Credits:** a negative balance is a credit. It is not imported; the row warns "A credit balance is not imported; record it as a deposit on account."
- **New clients only:** each new client takes the balance of its first row. A later row of the same client with a different balance warns that the first row's is used. A client that already exists keeps its balance, and the row warns "The account balance is not imported for a client already in the system."
- **Preview and result:** `summary.openingBalances` and `summary.openingBalanceCents`, and the same counts in the import result. The preview shows an "Opening balances" figure with the amount.
- **Import:** inside the import transaction each balance becomes a `ClientInitialBalance`: details "Account balance from the client import", idempotency key `client-import:<client id>`, the importing administrator as its author. Each is audited `client.initial_balance_set` with `imported: true`. It shows on the billing card and statement like one set by hand, and can be deleted there.
- **Tests:** `apps/api/src/crm/client-import.test.ts` (amounts, credits, limits), `apps/web/tests/client-import.test.cjs` (matching), `tests/integration/client-import.test.mjs`.

## Client export

Administrators export the client list as CSV or vCard, all of it or only clients with every selected tag, including tags, property addresses, contact information and custom fields.

- **Routes** (administrators): `GET /client-exports/csv?tagIds=` and `GET /client-exports/vcard?tagIds=`. `tagIds` is comma-separated; another company's tag or any other query is 400. At most 10,000 clients; more is 400 asking for tags. Each download is audited as `client_export.downloaded` (format, tags, clients, rows).
- **Which clients:** every client of the company, archived ones included and marked, by name.
- **CSV** (`clients.csv`, UTF-8 with a byte-order mark, CRLF): the headings are ones this import matches to the same fields: Full name, Title, First name, Last name, Company name, Is company? (the name parts, empty for a client with a single name), Email (every address, comma-separated), Main phone, Mobile phone, Home phone, Work phone, Fax, Other phone (each with that type's numbers, "; " between two), Billing street (the whole billing address), Notes, Tags (sorted, comma-separated), Lead source, Archived, Quote follow-ups, Invoice reminders, Visit and assessment reminders, Job follow-ups (TRUE/FALSE), Created date (company day; the import reads it but does not import it), Property name, Street, City, Postal code and Access notes, then one column per active client custom field (as client documents print it). One row per service property, client columns repeated (a client without a property has one row), so an export imports again: into the same company every client already exists with no new property, and into another company it recreates the clients, properties, tags and text fields. Cells that could start a formula are prefixed with `'`, as in every CSV the app produces; the import takes it away again.
- **vCard** (`clients.vcf`, vCard 3.0): one card per client with FN, N (the last and first name and title from the name parts, or the last word of a single name as the family name), ORG (the company name), an EMAIL and TEL line for every email and phone with its vCard type (CELL, HOME, WORK, FAX, VOICE; email WORK or HOME), the billing address (ADR;TYPE=POSTAL) and each property address (ADR), CATEGORIES for tags and NOTE; text is escaped and lines are folded at 75 octets.
- **Web:** Clients → **Export clients** (administrators): optional tags ("Only clients with every tag chosen"), **Download CSV** and **Download vCard**.
- **Not supported:** emailed export files (one file downloads at once), additional contacts, and property custom fields. Reports have their own CSVs.
- **Tests:** `tests/integration/client-exports.test.mjs`.

## Not supported

- Updating existing clients through the import.
- Background import with progress.
- Undoing an import as a whole.
