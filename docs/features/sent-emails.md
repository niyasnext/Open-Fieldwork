# Copies of client emails as sent

Open Fieldwork keeps a copy of each client email it sends, so staff can open the exact message from the client's Communication tab and from the Job Follow-Up Emails report.

## Data (migration 091)

`SentEmail`: one row per outbox event (`outboxId` primary key, `companyId`), with `subject`, `body`, `recipients` (the addresses it went to), `copies` (a "Send me a copy" blind copy) and `attachments` (file name, type and size; not the bytes), and `sentAt`.

- SQL keeps the copy with its company's outbox event (`SentEmail_outbox_owner_fkey` on companyId and outboxId; deleting an email that has a copy is refused), checks its shape (a subject of 1-300 characters, a message of at most 20,000, one to 120 recipients, at most five copies and twenty files) and refuses any change or deletion (`SentEmail_keep`).
- Guard: `tests/migrations/sent-email-copies.mjs`.

## Keeping a copy

Code: `apps/api/src/communications/sent-copies.ts`. After the mail adapter accepts a client email (the types the client's Communication tab lists: quotes, invoices, receipts, statements, reminders, appointment reminders, automations, the client hub login email, general emails, signed documents, booking and request emails, checklist and chemical treatment emails, deposit receipts and job follow-ups), the worker keeps one copy. Staff notices (quote replies, new online requests, follow-up feedback, team reminders, profit digests) are not kept.

- **Link codes removed.** Any run of 32 or more link characters inside a web address is replaced with "[link code removed]", so the client hub login link and the survey link in a copy cannot be used by whoever reads it; the client's own email keeps the working link.
- **Never sends twice.** The copy is written after the email is recorded as sent. If it cannot be written, the worker logs it and the email is not sent again; that email then has no copy. A retry of a copied email finds the copy kept (one per email).

## API

- `GET /clients/:id/communications` adds `hasCopy` to each email; an email whose recipients were not recorded otherwise (such as a job follow-up, worked out when it was sent) lists the recipients of its copy.
- `GET /clients/:id/communications/:eventId` (Client communications, office users and administrators): that email as in the list, with `email`: {subject, body, sentAt, recipients, copies, attachments}, or null when there is no copy. 404 for an email that is not this client's (or another company's).
- **Areas and prices** ([permissions.md](permissions.md)): both routes leave out emails about records of areas that are off (404 for one of them). Without Show pricing, quote, invoice, payment, deposit and statement emails are listed without their subject and copy, because their text states amounts.
- `GET /reports/job-follow-ups` rows add `outboxId` and `hasCopy`.

## Web

- The client's Communication tab shows **View email** under an email that has a copy. It opens the email: its subject and when it was sent, To, Blind copy (when there was one), what it was for (not for client-level emails), the message as sent, the files by name and size, and "As it was sent, except that the codes in links to the client hub or a survey are removed, so those links stay the client's."
- The Job Follow-Up Emails report shows **View email** in the Status column of a follow-up with a copy, opening the same view.
- An email without a copy says so: it has not been sent yet, or no copy was kept.

## Tests

`tests/integration/sent-emails.test.mjs` (a general email kept and opened, nothing before sending; the login email's code removed while the link still works; a follow-up's blind copy, the report row and its recipients; staff notices not kept; another client, company or a field user refused), `apps/api/src/communications/sent-copies.test.ts`.

## Not supported

- Sender, blind copy and attachment columns in the client communications report.
- Copies of text messages and of staff notices.
