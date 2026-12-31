# Email templates

Administrators edit the subject and opening message of the client emails Open Fieldwork sends, using variables. Anyone sending a quote or invoice email sees the message filled for that record and may change it for that email only. The facts after the message stay fixed.

For the new quote and new invoice emails:

- **Quote:** "Quote: #N" (or Estimate), the total when the quote shows totals, the required deposit and the company's deposit text, the optional-items note, the quote's own client message, what is attached, and the portal line.
- **Invoice:** "Invoice #N from ...", the balance, what is attached, and the payment line (the invoice email's payment section is not editable).

## Data

`EmailTemplate` (migration 085) holds the company, kind, subject, body, editor and time. No row means the built-in template. SQL keeps a one-line subject of 1-200 characters and a message of 1-5000, one template per kind and company, and an editor from the same company. Migrations 086 to 089 define the other allowed kinds. Guards: `tests/migrations/email-templates.mjs`, `tests/migrations/email-template-kinds.mjs`, `tests/migrations/request-received-template.mjs` and `tests/migrations/checklist-treatment-templates.mjs`.

## Variables

Written `{{name}}`, in the style of the follow-up templates ([reminders.md](reminders.md)):

| Variable                                                                           | Quote                                                | Invoice |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------- | ------- |
| `client_name`, `company_name`                                                      | yes                                                  | yes     |
| `document_word` ("quote", "estimate" or "invoice"), `document_title` (capitalised) | yes                                                  | yes     |
| `document_number`, `document_total`                                                | yes (the total is empty when the quote hides totals) | yes     |
| `balance`, `due_date` ("Not set" without one)                                      | no                                                   | yes     |

Unknown variables, variables of the other kind and stray braces are refused when a template is saved. Money is the company currency.

**Built-in templates:**

- Subject: `{{document_title}} #{{document_number}} from {{company_name}}`.
- Quote message: "Hi {{client_name}}, Here is your {{document_word}} from {{company_name}}."
- Invoice message: "Hi {{client_name}}, Here is your invoice from {{company_name}} for {{balance}}."

## API

- `GET /email-templates` (office users and administrators): all templates, with `custom`, the defaults and the variables.
- `PUT /email-templates/{kind}` (administrators) saves `{subject, body}`; `DELETE` (administrators, `{}`) returns to the built-in template. Both are recorded (`email_template.updated`, `email_template.reset`).
- `POST /email-templates/preview` (office users with View on quotes or invoices): `{kind, documentId?, subject?, body?}` returns `{subject, body}` filled for that record, or with sample values, from the saved template or from unsaved text. Filling it from a quote or invoice also needs Show pricing.
- **Sending:** quote `send` and `request_reapproval` transitions, `POST /invoices/:id/issue` and email deliveries of one invoice take an optional `message: {subject, body}`: plain text, a one-line subject of 1-200 characters and a message of 1-5000, sent as written (no variables). It goes with the email's outbox event and is noted as `messageEdited` in the activity log. Without it, the template is filled when the email is sent. A changed message on a delivery of several invoices is refused.

## Web

- **Settings > Email templates** (administrators): one editor per email with Subject, Message, **Insert variable** (at the caret of the field last used), **Preview** with sample values, **Save template** and, for a customised one, **Use built-in**.
- **Send dialogs** (Mark as sent, Issue invoice, Email invoice for one invoice): a **Message** box filled from the template ("Changes apply to this email only. Administrators set the defaults in Settings > Email templates."). Only a changed message is sent with the request.

## Automatic client emails

Each email opens with its template, and fixed lines follow:

| Kind              | Email                                    | Variables                                                                                 | Built-in subject and opening                                                                                                                           | What follows                                                                    |
| ----------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| RECEIPT           | payment receipt (one invoice or several) | client_name, company_name, amount, payment_method, payment_date                           | "Payment of {{amount}} received by {{company_name}}"; "Hi {{client_name}}, Thank you for your payment of {{amount}}."                                  | the payment record, the invoices it paid, "This records an offline payment ..." |
| QUOTE_APPROVED    | thanks after approving in the portal     | client_name, company_name, document_word, document_title, document_number, document_total | "{{document_title}} #{{document_number}} approved: thank you"; "Thank you for approving {{document_word}} #{{document_number}} from {{company_name}}." | approval date, approved total, deposit, next step                               |
| STATEMENT         | account statement                        | client_name, company_name, statement_balance                                              | "Account statement from {{company_name}}"; "Hi {{client_name}}, Your account statement from {{company_name}} is attached."                             | closing balance, reference note, the PDF                                        |
| SIGNED_DOCUMENT   | copy of a signed job                     | client_name, company_name, document_number                                                | "Your signed job #{{document_number}} from {{company_name}}"; "Thank you for signing job #{{document_number}} with {{company_name}}."                  | "A copy of the signed job is attached."                                         |
| BOOKING_CONFIRMED | online booking confirmation              | client_name, company_name, appointment (what, when, where)                                | "Your appointment with {{company_name}} is booked"; "Hi {{client_name}}, {{company_name}} has booked {{appointment}}."                                 | who will visit, estimated total, how to change it                               |

A receipt for an online payment says it was paid online instead of "This records an offline payment", and a receipt for a payment through the simulated gateway adds that no money moved ([payments.md](payments.md)).

These emails are sent without a person in the loop, so there is no per-message editing; `POST /email-templates/preview` takes sample values for them and refuses a `documentId`. The receipt for one invoice has the same subject as the receipt for several ("Payment of ... received by ..."). Previews need View on quotes (quote kinds), jobs (signed jobs, bookings) or invoices (the rest).

`payment_date` is the company-local day of the payment (YYYY-MM-DD).

The RECEIPT template also opens the receipt sent when a deposit is recorded; the deposit as recorded follows. See [deposits.md](deposits.md).

## Request confirmation

| Kind             | Sent                                                                                                               | Variables                                | Built-in subject; message                                                                                                                               | Follows the message                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| REQUEST_RECEIVED | a request submitted through an online form (not a booking) or the client hub, when the client has an email address | client_name, company_name, request_title | "{{company_name}} received your request"; "Hi {{client_name}}, Thank you for your request. {{company_name}} has received it and will be in touch soon." | "Request: <title>" and "Received: <date>" in the company's time zone |

- **When:** queued with the request (outbox `request.received_confirmation`). A booking is not sent it: its own confirmation, or the held-for-approval flow, covers it. Requests staff record are not confirmed. A client without an email address gets nothing queued; an address removed before sending leaves the email unsent (`CLIENT_EMAIL_MISSING_OR_INVALID`). Like the booking emails it is transactional and goes whatever the marketing consent. Staff still get their own notice of a new online request.
- **Records:** the client's Communication list and the communications report call it "Request received", linked to the request.
- Preview needs View on requests. Test: `tests/integration/request-received.test.mjs`.

## Checklist and chemical treatment record emails

| Kind               | Sent                                    | Variables                                 | Built-in subject; message                                                                                                                    | Follows the message                                                                                                                                                                         |
| ------------------ | --------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CHECKLIST          | a saved checklist emailed from its form | client_name, company_name, checklist_name | "{{checklist_name}}"; "Your saved checklist is attached."                                                                                    | the PDF of the latest saved response                                                                                                                                                        |
| CHEMICAL_TREATMENT | Email record on a chemical treatment    | client_name, company_name, treatment_date | "Chemical treatment record from {{company_name}}"; "Hi {{client_name}}, Here is the record of the chemical treatment on {{treatment_date}}." | the record: date and times, client, service address, job, applicator and license, company license, targeted pest, total applied, area and rate, weather, apparatus, notes and the chemicals |

- **Per-message editing:** both forms fill the message from the template (`POST /email-templates/preview` with the checklist instance or the treatment as `documentId`) and send what the person leaves; a checklist email sent through the API without a subject or message gets the template's.
- **Email record:** `POST /chemical-treatments/:id/email` (office users with View on clients and Client communications); the recipient starts as the client's address and can be changed. Queued as `chemical_treatment.email_requested`; the record is read when the email goes out, and a treatment removed meanwhile is not sent (`TREATMENT_NOT_FOUND`). The client's communications list it as "Chemical treatment record" when it went to the client's or a contact's address, like the checklist email.
- Test: `tests/integration/job-email-templates.test.mjs`.

## Job follow-up

The `JOB_FOLLOW_UP` kind (client_name, company_name, job_number, job_title) opens the job follow-up email; the survey question and its link follow when the follow-up asks it. See [job-follow-ups.md](job-follow-ups.md).

## Email replies and notifications

For requests, quotes, jobs and invoices, replies to the client emails of that type go to the person who sent the email (the default), the company email, or a chosen team member who can view, create and edit the type. Code: `apps/api/src/communications/email-reply-to.ts`.

- **Data.** `EmailReplyTo` (companyId, itemType REQUESTS|QUOTES|JOBS|INVOICES, target COMPANY|USER, userId, updatedById, updatedAt), one row per type; no row means the sender. Checks: the type and target lists, and a person exactly when the target is USER; a same-company user for both the person and the editor (migration 090). Guard: `tests/migrations/email-reply-to.mjs`.
- **Who may be chosen.** An active administrator, or an active office user whose permissions edit (or delete) that area. Viewers, field users and other companies' users are refused (400).
- **API.** `GET /email-reply-to` (office users and administrators; `canManage` for administrators) lists each type's choice, the company email and the people who may be chosen. `PUT /email-reply-to/:itemType` (administrators) saves {target, userId?}; COMPANY needs a company email. Recorded as `company.email_reply_to_updated` with the choice before and after. The Quotes choice also sets `Company.quoteReplyUserId`, and `PATCH /settings` with `quoteReplyUserId` sets (or clears) both Quotes and Requests.
- **Each email.** Mark as sent (`replyTo` on the send and request_reapproval transitions), Issue invoice and Email invoice for one invoice (`replyTo` on the issue body and the delivery input; 400 for more than one invoice) take a choice for that email only, checked like the setting.
- **The Reply-To header.** When a client email is sent, its Reply-To is the email's own choice, else the type's, else the sender. A person who is no longer active, or a company email that was removed, falls back in turn to the sender (an active person recorded as `senderId` on the email, or the follow-up's sender), the company email and the first administrator. Emails that belong to no one type (a general client email, the client hub login link) reply to the sender, else the company email; reminders, appointment reminders and automations take their record's type. Staff notices carry no Reply-To.
- **Notices.** The type's chosen person (while still eligible), else the company email when replies go there, else every active administrator gets that type's notices: new online requests (REQUESTS), quote approvals and change requests (QUOTES) and a job follow-up answer (`job.follow_up_answered`, JOBS: "Feedback on job #N from <client>: <score>/10" with the comment). There are no notices for INVOICES: an online payment or deposit does not email staff.
- **Web.** Settings > Email replies and notifications: one select per type for administrators (saved on change), a sentence per type for others. The Mark as sent, Issue invoice and Email invoice dialogs have "Replies go to", which starts at the type's setting.
- **Tests.** `tests/integration/email-reply-to.test.mjs` (settings and eligibility, the header for default, chosen, per-email, inactive and automatic emails, notices and the quote reply setting), the quote-replies, request-forms, invoice-delivery and email-attachments suites, and `apps/web/tests/email-reply-to.test.cjs`.

## Not supported

- Templates for the other emails, such as the booking declined and invoice voided notices. Reminder messages have their own settings ([reminders.md](reminders.md), [appointment-reminders.md](appointment-reminders.md)).
- Text messages.
