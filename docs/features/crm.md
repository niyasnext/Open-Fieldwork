# Clients, contacts and properties

Open Fieldwork keeps clients with additional named contacts, billing recipients, role labels, lead sources, tags, typed phones and emails, and per-property work history. Contacts may belong to several properties.

Only administrators archive clients, once their open work is resolved. Archiving keeps history, reporting and portal access; creating more work reactivates the client.

Not supported: deleting clients that have records, and inviting contacts to the client hub automatically.

Related contracts: [client-lifecycle.md](client-lifecycle.md) (list, profile, deletion, files), [client-merge.md](client-merge.md), [custom-fields.md](custom-fields.md) and [property-deletion.md](property-deletion.md).

## Client records and filtering

Create/patch on `/clients` accept `leadSourceId` (nullable to clear it) and `tagIds` (replaces the set, maximum 50 distinct IDs). Responses add `leadSource`, flat `tags` and `contacts` arrays. The primary name/email/phone fields remain the main contact. Additional contacts have one email and phone each; the client's own typed phones and emails are described in "Phone numbers and email addresses" below.

`GET /clients` returns an array and accepts `search`, `status=active|lead|client|archived|all` (default active; active includes leads), `sort=name|lastActivity` with `order=asc|desc`, comma-separated `tagIds`, `tagMode=any|all` (default any), `leadSourceId`, `limit` (1-500, default 100) and `offset`. Other filters combine with AND. Search covers client and active contact names/email/phone and property names/addresses. `X-Total-Count`, `X-Result-Limit` and `X-Result-Offset` provide pagination information. Single-record history stays accessible for archived clients. Rows add `lead` and `lastActivityAt`; `GET /clients/summary`, lifetime value and `GET /clients/:id/schedule` are described in [client-lifecycle.md](client-lifecycle.md).

`GET/POST /tags` and `/lead-sources`, plus `PATCH /tags/:id` and `/lead-sources/:id`, manage company-owned labels. Creation requires `name`; patch supports `name` and `active`. Lists accept `status=active|inactive|all` and optional `search`. Names use Unicode compatibility normalization and case folding for uniqueness. Inactive labels cannot be newly assigned, but existing links and history remain. Assignment removal uses the client tag set or null lead source, not deletion. The seed supplies eight conventional lead sources without replacing later edits.

## Primary contact name details

- **Data** (migration 075 on `Client`):
  - `title`: one of MR, MS, MRS, MISS or DR.
  - `firstName`, `lastName` and `companyName`: trimmed, 1-200 characters each.
  - `companyNamePrimary`: the company name is the shown name and the client is commercial.
  - `name` stays the name every list, document and email shows. With any part, it must be the name the parts make: the company name when it is primary, else the first and last name, else the company name. `Client_name_parts_check` enforces this, along with a known title, a title only with a first or last name, and a company name whenever it is primary.
  - A client can also have only a name and no parts, for example a row imported with a different full name.
  - Guard: `tests/migrations/client-name-details.mjs`.
- **API:** `POST /clients` takes `name` or the parts (`title`, `firstName`, `lastName`, `companyName`, `companyNamePrimary`), never both. `PATCH /clients/:id` merges the parts given with the current ones (`null` clears one) and recomputes `name`.
  - A single `name` renames only a client without parts. Otherwise it is 400: "change those instead".
  - Parts also turn a single-name client into one with parts.
  - **Refusals (400):**
    - no first, last or company name;
    - the company as the primary name without one;
    - a title alone;
    - an unknown title;
    - a part over 200 characters;
    - a name and parts together.
- **Elsewhere:**
  - **Request forms:** submissions create clients with their first, last and company name; a company makes it the primary name.
  - **Import and export:** the client import and export carry the parts ([client-import.md](client-import.md)).
  - **Insights:** payment time splits commercial clients from residential ones ([insights.md](insights.md)).
- **Web:** the client form's **Primary contact** has Title, First name, Last name, Company name, **Use the company name as the primary name** (enabled once a company name is typed) and a live "Shown as ..." line.
  - A single-name client also shows its Name with "This client has a single name. Fill in a first, last or company name to replace it."
  - The profile shows the person (with title) or the company under the name when they differ from it.
- **Not supported:** different default payment terms for residential and commercial clients.

## Phone numbers and email addresses

Phones are Main, Work, Mobile, Home, Fax or Other with "Receives messages"; emails are Main, Work, Personal or Other.

- **Data** (migration 076 on `Client`):
  - The first phone and email stay in `phone` and `email`, which every document, reminder and recipient rule reads. `phoneType`, `phoneReceivesMessages` and `emailType` describe them.
  - The others are kept in order in `otherPhones` (`[{number, type, receivesMessages}]`) and `otherEmails` (`[{address, type}]`), at most ten each.
  - `Client_contact_methods_check` checks the types and the entry shape, and allows no extras and no messages flag without a first phone or email (empty strings count as none).
  - Guard: `tests/migrations/client-contact-methods.mjs`.
- **API:** `POST`/`PATCH /clients` take `phoneType`, `phoneReceivesMessages`, `emailType`, `otherPhones` and `otherEmails` (each list replaces the old one).
  - **Unchanged values:** a change without any of them keeps them.
  - **Clearing the first:** clearing the first phone or email moves the next one up.
  - **Duplicates:** a phone listed twice (compared by digits) or an email listed twice (ignoring case) is 400, as are unknown types, bad addresses and more than ten others.
  - **Messages:** "Receives messages" is stored only; Open Fieldwork sends no text messages.
- **Elsewhere:**
  - **Search:** the client list search matches the other phones and emails.
  - **Import and export:** they carry them ([client-import.md](client-import.md)).
  - **Merge:** the secondary's new ones join the primary's ([client-merge.md](client-merge.md)).
  - **Sending:** quotes, invoices, reminders and statements go to the first email and billing contacts. The quote, invoice and job follow-up send dialogs also offer the client's other addresses, unticked, beside the usual recipients, and accept any other address for that email ([email-recipients.md](email-recipients.md)).
- **Web:**
  - **Form:** the client form's **Communication** lists phone rows (number, Type, Receives messages, remove) with **Add phone number**, and email rows (address, Type, remove) with **Add email address**. A note says "The first phone and email are the ones quotes, invoices and reminders use. Open Fieldwork sends no text messages; "Receives messages" is kept for your records."
  - **Profile:** "Contact information" lists each with its type, such as "Mobile phone - receives messages".

## Contacts and billing recipients

`POST /clients/:id/contacts` accepts `{name,role?,email?,phone?,isBillingContact?,propertyIds?}`. `PATCH /clients/:id/contacts/:contactId` accepts a partial body and `active`. Responses expose `propertyIds`. All property IDs must belong to the same company and client. Empty property lists mean a general client contact. Deactivation removes eligibility for billing messages while preserving the record.

`GET /clients/:id/billing-recipients?propertyId=...` returns `{recipients:[{name,email,source,contactId?}]}`. The recipient policy includes a valid primary email and active billing contacts. Property contacts apply only to their assigned service property; general contacts apply across the client. Addresses are deduplicated case-insensitively. A billing flag does not give the contact a client hub link or a sign-in.

## Properties and history

`POST /clients/:id/properties` creates a property. `PATCH /properties/:id` edits name, address, city, postal code and access instructions. It cannot transfer ownership or reassign an existing job to another property. `GET /properties/:id` returns associated contacts, requests, quotes, jobs, invoices, visits and assessments, without the areas that are off for the user. These detail histories are unpaginated. Updating an address updates the shared property record displayed on linked screens; immutable historical address snapshots are not kept.

## Property page

The property page's Work Overview has a **Treatments** tab, and the page shows the **pricing most recently used** at the property.

- `GET /properties/:id` adds `recentPricing`: each product or service on the property's quotes, jobs and single-property invoices once, at the price it last had there, newest first, up to twenty, each with its quantity, when and the document it came from (`apps/api/src/crm/property-pricing.ts`). Items match by name ignoring case and spaces; archived quotes, quote options the client left out and void invoices do not count; a quote counts from when it was sent (else created), an invoice from when it was issued (else created), a job from when it was created. It is `null` for people without Show pricing.
- `GET /chemical-treatments?propertyId=` lists the treatments recorded at that address ([chemical-tracking.md](chemical-tracking.md)).
- Web: a "Recent pricing" card after the property contacts ("The price each product or service last had at this property": name, price, the quote, job or invoice with its number as a link, and the date), and a "Treatments" tab with its count after Invoices while chemical tracking is on or treatments exist; each treatment opens its record.
- Tests: `tests/integration/property-page.test.mjs`, `apps/api/src/crm/property-pricing.test.ts`.

## Archive and reactivation

`PATCH /clients/:id {archived:true}` is for administrators and rejects clients with requests outside converted/archived, quotes outside converted/archived, active jobs, or invoices outside paid/void. The conflict response includes counts in `activeWork`. All mutations and archive decisions run in transactions; new-work transactions serialize against archiving. No work is cancelled as an archive side effect.

`{archived:false}` explicitly reactivates the record. Creating a request, quote, job or invoice reactivates its archived client with a `client.reactivated` audit entry in the same transaction. Read-only validation and editing contacts/properties do not reactivate clients. Property creation requires an active client. Portal access remains subject to token expiry and revocation; archiving alone does not revoke access. A portal request, a submitted request form, an online booking, and a merge with a client who is not archived ([client-merge.md](client-merge.md)) reactivate the client too. Several clients cannot be archived at once.
