# Client list and profile

Open Fieldwork tracks whether a client is still a lead or has become a client, shows lead and client metrics, and gives each client a profile with a schedule, a communication history, files and media, and safe deletion rules.

## Leads and clients

A client is a **lead** until the first of:

- a job is created for them;
- an invoice to them is sent (issued or marked as sent, so `issuedAt` is set);
- one of their quotes is approved (`approvedAt` is set).

Sending a quote or drafting an invoice keeps the lead label. Client lists and details add `lead` (`apps/api/src/crm/client-lifecycle.ts`). Archived clients keep their stored history; the profile reads "Client since" for them.

## Client list

`GET /clients` (see [CRM](crm.md)) adds:

- **status:** `active` (default; not archived, leads included), `lead`, `client` (active and past the lead stage), `archived` or `all`. The status joins the other filters with AND.
- **sort:** `name` (default, ascending) or `lastActivity` (default descending).
- **order:** `asc` or `desc`.
- **Each row:** `lead` and `lastActivityAt`, the latest update to the client or any of its requests, quotes, jobs or invoices.

Paging (`limit`, `offset`, `X-Total-Count`) works the same for both sorts. Unknown status or sort values return 400.

## Metrics

`GET /clients/summary` (office users) returns `newLeads`, `newLeadsPrevious`, `newClients`, `newClientsPrevious`, `newClientsYtd` and `since`. Windows use the company time zone:

- **Recent:** the last 30 local days, including today.
- **Previous:** the 30 days before that, used for the trend.
- **Year to date:** from 1 January.

**New leads** counts clients added in the window. Every client starts as a lead, so a lead that later becomes a client stays counted.

**New clients** counts clients whose first job, sent invoice or approved quote falls in the window, so an older lead that becomes a client counts as new then.

Imported clients are not marked as imported, so an imported client counts as a lead until it has work.

## Profile

`GET /clients/:id` adds:

- `lead`.
- `lifetimeValueCents`: payments on the client's invoices plus non-voided deposits. Deposits applied to invoices are allocations, not payments, so nothing is counted twice. The current balance stays on `/clients/:id/billing`.

`GET /clients/:id/schedule` (office users; 404 for another company's client) returns:

- **upcoming:** open visits, assessments and schedule tasks that have not ended, soonest first, including one under way or an anytime visit today.
- **past:** everything else that has started, newest first.
- **unscheduled:** the number of open visits and assessments without a date.

Each item has `kind` (`VISIT`, `ASSESSMENT` or `TASK`), `title` (`Job #n · title`, `Assessment · request title` or `Task · title`), the job or request id (tasks have neither), times, `anytime`, `status` and `assignees`. Each list shows up to 20 items.

## Communication

The sidebar's **Last communication** shows the most recent email sent to the client, and opens the **Communication** tab with the full email history.

`GET /clients/:id/communications` (office users with **Client communications**; others get 403, field users 403, and an unknown or another company's client 404) returns:

- **`items`:** the latest 100 emails queued for the client, newest first, and `hasMore` when there are older ones.
- **`lastSent`:** the most recently sent one (`DELIVERED_LOCAL` or `DELIVERED`, by the time it was sent), or `null`.

Each item has `type`, `status`, `attempts`, `createdAt`, `processedAt`, `error` (the last error, only while it is `FAILED` or `NEEDS_CONFIGURATION`), `cancelReason` (why a `CANCELED` one was not sent), `reference` (`{kind, id, number, title}` of the quote, invoice, job or request; `CLIENT_PAYMENT` for a client payment receipt, and `CLIENT` with no id for a statement), `subject` (where one is stored), `recipients`, and `refused` (addresses the mail server refused while it accepted the others; see [mail-delivery.md](mail-delivery.md)).

**Which emails belong to a client** (each outbox event is resolved through what it refers to):

- quote sends and approval confirmations, and invoice sends, void notices and payment receipts, through the quote or invoice;
- client payment receipts and statements, through the payment or the client;
- signed job copies, through the signature's job;
- booking confirmations and declines, through the request;
- quote and invoice follow-ups, through the reminder's quote or invoice;
- visit and assessment reminders, through the visit's job or the assessment's request;
- automation messages, through their quote or invoice;
- form reports, only when the job or request is the client's **and** the report went to the client's or one of its contacts' addresses (a report emailed to anyone else is not a client communication);
- client hub login emails and general emails, through the client.

Staff notices are never listed: quote replies, new online requests and profit digests.

**Recipients** come from what was stored when the email was queued: the original recipients of a quote or invoice send (accepted recipients once captured), a follow-up's or appointment reminder's recipients, a form report's address, a login email's address and a general email's recipients. For other emails they come from the kept copy ([sent-emails.md](sent-emails.md)); without one the tab shows "Not recorded".

## List actions and deleting a client

The client list has row actions (edit tags, send a general email, archive, delete, open in a new tab) and bulk actions (delete selected clients, bulk edit tags).

- **Bulk tags:** `POST /clients/bulk/tags` (clients **Edit**) takes `{clientIds, add, remove}`.
  - **Limits:** 1-100 distinct clients, up to 50 tags in each list; a tag cannot be in both lists, and at least one tag is needed.
  - **Tags:** added tags must be active and the company's; inactive tags can still be removed.
  - **Unknown client:** an unknown or another company's client returns 404, and nothing changes.
  - **Result:** a client that already matches is left alone; each changed client is audited as `client.tags_updated` with what was added and removed. Returns `{clients, updated}`.
- **Deleting a client.** Open Fieldwork keeps business records instead of cascading deletes.
  - **Kept:** a client cannot be deleted while they have any request, quote, job, invoice, payment, deposit, chemical treatment record, emailed statement, emailed message, file, initial balance (standing or removed) or acceptance of the Client Hub Terms (a kept legal record; see [legal-documents.md](legal-documents.md)). Archive them instead. The database's restricting foreign keys back this up; a statement leaves only its queued email, so the route counts those.
  - **Deleted with the client:** their properties (with contact links and property custom field values), contacts, tag links, client hub links, client custom field values, internal notes (`removes.notes`) and schedule tasks (`removes.tasks`; see [schedule-tasks.md](schedule-tasks.md)). The tags themselves stay.
  - **Routes** (clients **Delete**, the Manager preset; Crew lead and Viewer get 403, field users 403, an unknown or another company's client 404):
    - `GET /clients/:id/deletion` returns `{client, deletable, blockers, message, removes: {properties, contacts, tags, portalLinks, customFieldValues, notes, tasks}}`. Blockers read like `["1 request", "1 quote"]`, and the message "This client has 1 request and 1 quote, so they cannot be deleted. Archive them instead to keep their history."
    - `DELETE /clients/:id` takes `{confirm: true}` (anything else is 400). A client with records gets 409 `{code: "CLIENT_HAS_RECORDS", blockers, message}`. Otherwise it is audited as `client.deleted` with the name and counts and returns `{id, deleted: true, name, ...removes}`.
    - `POST /clients/bulk/delete` takes `{clientIds (1-100), confirm: true}`. It deletes the chosen clients without records and keeps the rest, returning `{deleted: [{id, name}], kept: [{id, name, blockers, message}]}`. An unknown id refuses the whole request with 404.

## Client emails: login email and general email

Both go out through the configured mail mode ([mail-delivery.md](mail-delivery.md)). Local development captures them in Mailpit.

- **Login email:** `POST /clients/:id/portal-login-email` takes `{}` (any field is 400: it cannot be customized). It sends the client a link to the client hub.
  - **Who:** office users with clients **Edit** and **Client communications** (the Manager preset); clients View is 403, as are users without Client communications and field users. An unknown or another company's client is 404.
  - **Refusal:** a client without an email gets 409 `{code: "CLIENT_EMAIL_MISSING"}`.
  - **Queued:** a `portal.login_email` event with `{clientId, email}` (the client's address when staff asked), audited as `client.portal_login_email_requested`. Returns `{queued, eventId, to}`.
  - **Composed when sent:** the link is created then, so the raw token never sits in the outbox. Earlier links stop working (one active link per client) and the new one lasts 7 days. Subject "Your client hub with {company}"; the text greets the client by name, names what the hub shows, gives the link and "This link works until 24 October 2026." (the day in the company time zone).
  - **Not sent:** if the client's email was removed it needs configuration (`CLIENT_EMAIL_MISSING_OR_INVALID`); if it changed since staff asked, `CLIENT_EMAIL_CHANGED`, so the history never shows an address the email did not go to. Either way the client's current link keeps working; staff send a new one.
  - **Delivery failure after composing:** the new link already replaced the old one. Retrying composes another link, so the email that arrives always carries the working one.
  - **Requested by the client:** a client can also ask for this email on the company's public sign-in page. That event carries `requestedBy: "CLIENT"` and no sender, and its subject is "Sign in to your client hub with {company}"; see [client-hub-sign-in.md](client-hub-sign-in.md).
- **General email:** `POST /clients/:id/email` takes `{subject (1-200, one line), message (1-5,000), includeClient (default true), contactIds (up to 50)}`; text is trimmed.
  - **Who:** office users with **Client communications** (clients View is enough); others 403, field users 403, unknown or another company's client 404.
  - **Recipients:** the client's email when included, then each chosen contact's, each address once. Contacts must be the client's, active and have an email (400 otherwise). No address at all is 409 `{code: "NO_RECIPIENTS"}`.
  - **Queued:** a `client.general_email` event with `{clientId, subject, message, recipients}`, audited as `client.email_requested` with the subject and recipient count. Returns `{queued, eventId, recipients}`.
  - **Sent:** to the stored recipients, with the subject and the message as plain text followed by the company name.

## Files and media

Files on the client page are gathered into one gallery with search, filters, a detail view and downloads.

- **Client files:** a file has exactly one owner: a job, a client or a note.
  - **Database:** `Attachment` has `jobId`, `clientId` and `noteId`, and `Attachment_owner_check` requires exactly one of them. A trigger keeps the owner in the file's company (`Attachment_company_check`) and fixed after upload (`Attachment_owner_fixed`). The client foreign key restricts deletion.
  - **Upload:** `POST /clients/:id/attachments` takes `{fileName, contentType, size}` (a plain file name; no offline key). It needs office users with clients **Edit** or administrators: clients View is 403, field users 403, an unknown or another company's client 404. It returns a 5-minute private upload address; `POST /attachments/:id/complete` then checks the stored size and type (400 until the file arrives) and needs the same permission. Audited as `attachment.upload_requested` (with the client) and `attachment.uploaded`.
  - **Allowed types:** JPEG, PNG, GIF, WebP and AVIF images, PDF, Word (.doc, .docx), Excel (.xls, .xlsx), PowerPoint (.ppt, .pptx), CSV, text, MP4 video and AAC, MP3 or WAV audio, up to 500 MB. The file name must end in an extension of its type (`apps/api/src/storage/file-types.ts`; `Attachment_content_type_check`, `Attachment_size_check`).
  - **Access:** a client file opens for office users and administrators (`GET /attachments/:id/download`); field users get 403, another company 404. Job files keep their job access. Office users also need the **Files and media** permission for the gallery and for client files: "Files and media permission required" otherwise (see [permissions.md](permissions.md)).
- **Gallery:** `GET /clients/:id/files` (office users with Files and media, and administrators; field users 403, unknown or another company's client 404) returns `{items, hasMore}`: up to 500 files, newest first, and only files the user may open: files of jobs or requests need that area, and a note's file needs reading that note.
  - **What it gathers:** the client's own files; the files on the client's jobs; the images answering checklists on the client's jobs, visits and request assessments; and the files on the notes of the client and of its requests, quotes, jobs and invoices, while the note is not deleted (see [notes.md](notes.md)). A checklist image counts only while the form's latest saved answers use it, so an image replaced before saving is left out; signatures are not files. Only completed uploads appear.
  - **Each item:** `{id, kind (ATTACHMENT or CHECKLIST_IMAGE), fileName, contentType, size, addedAt, addedBy, source: {kind (CLIENT, REQUEST, QUOTE, JOB or INVOICE), id, number, title, formName, note}, property: {id, name, address} or null, downloadPath}`. The property is the record's. `note` is true for a file on a note (its source is the note's record); quotes and invoices appear only through note files.
  - **Opening:** `GET /attachments/:id/download?inline=1` shows a file in the browser instead of saving it; `GET /checklist-assets/:id/download?download=1` saves a checklist image instead of showing it. The addresses last 60 seconds. Word, Excel, PowerPoint, CSV and text files are always sent as downloads, even with `?inline=1`.
- **Downloading several files:** `POST /clients/:id/files/download` takes `{files: [{kind: ATTACHMENT or CHECKLIST_IMAGE, id}]}` and returns one ZIP (`application/zip`, `Cache-Control: private, no-store`).
  - **Limits:** 1 to 50 files, each chosen once ("Each file can be chosen once"), totalling at most 100 MB ("Choose files totalling at most 100 MB"). Every file must be in the client's gallery as listed above, among the newest 500 it lists (404 "A file is not among this client's files"): another client's file, a removed note file or a replaced checklist image is refused.
  - **Access:** as the gallery: office users with Files and media and administrators; without the permission 403, field users 403, unknown or another company's client 404.
  - **Archive:** the stored bytes unchanged (no recompression) under their names, made plain (no folders, control or reserved characters; "../" parts dropped) and unique ("roof.png", "roof (2).png"), in the order chosen. Names are UTF-8. A stored file whose size no longer matches is refused (409); unreadable storage is 503. The download is named "<client> files <date>.zip" (with an ASCII fallback) in the company's time zone.
  - **Audit:** `client.files_downloaded` with the count, the archive size and the files. Nothing is published: the files are read from private storage by the API.
- **Removing job and client files** (migration 112): a job's or client's own completed file can be removed with a reason.
  - **Routes:** `DELETE /clients/:id/attachments/:fileId` (office users with clients **Edit** and **Files and media**, and administrators) and `DELETE /jobs/:id/attachments/:fileId` (office users with jobs **Edit**, and administrators), each with `{reason}` (1 to 500 characters once trimmed). Field users and view-only users get 403. A note's file, another owner's or company's file, an unfinished upload or an unknown file is 404; a second removal is 409 `FILE_ALREADY_REMOVED`. The answer is `{id, removed, removedAt, reason}`.
  - **Kept for the record:** the file is hidden from the job's files, the client's Files and media, downloads and item-image choices, and kept with `removedAt`, `removedById` and `removalReason`; its stored object stays. It cannot be put back or given another reason (`Attachment_removed_fixed`). A removed file still counts as a kept record when deleting the client or job.
  - **Audit:** `client.file_removed` or `job.file_removed` with the file name and reason.
  - **Web:** a remove button on each file of the job's "Files & photos" and "Remove file" in the Files and media viewer for the client's and its jobs' own files; both ask for the reason.
  - **Test:** "removing job and client files with a reason" in `tests/integration/client-files.test.mjs`.
- **Deleting a client:** a client with files (including files on the client's notes), or with emails sent from the profile (general and client hub login emails), is kept, with blockers such as "1 file" and "1 emailed message".

## Web

- **Client list:** a row of figures, the status and sort selects, a Lead note under lead names and a Last activity column.
- **Profile header:** a Lead badge with "Lead added", otherwise "Client since". Lifetime value appears for users with Show pricing.
- **Client schedule card:** Upcoming and Past tabs, with links to the job or request.
- **Client list actions:** labels, import and export are under **More** beside **New client**.
  - **Selection:** users who edit or delete clients get a checkbox column with a header checkbox for the page (indeterminate when only some rows are chosen). A selection belongs to the page and filters it was made on.
  - **Bulk bar:** "2 selected" with **Edit tags** (clients Edit), **Delete** (clients Delete) and **Clear selection**.
  - **Row menu:** **Edit tags**, **Send email** (Client communications), **Archive**/**Reactivate** (administrators), **Delete** and **Open in new tab**. It is placed against the viewport so the table cannot clip it, and closes on an outside click, Escape, scrolling or resizing.
  - **Edit tags dialog:** every active tag (and inactive ones some chosen client has) with **No change**, **Add** or **Remove** (inactive: no Add) and how many chosen clients have it ("On 1 of 2", or "On this client"). The result reads "Tags updated on 2 clients." or "No change: the clients already had those tags.".
  - **Delete dialogs:** one client: "Delete “Ash Lane” permanently, with their 1 property and 2 contacts? They have no requests, quotes, jobs, invoices, payments or deposits. This cannot be undone." with the box "I understand this permanently deletes the client" ("Tick the box to confirm." otherwise), or the server's refusal with Close. Several clients: a confirmation, then "Deleted 1 client." and the kept clients with their records; Done shows the summary.
- **Profile:** View as client, Archive, Merge and **Delete** are under **More**. Delete (clients Delete) opens the same dialog and returns to the client list with "Client deleted.". Archive uses the shared dialog.
- **Communication** (users with Client communications):
  - **Tabs:** **Client information** and **Communication** above the profile's main column.
  - **Sidebar:** **Last communication** names the latest email sent and when, for example "Quote #15 sent · Oct 16, 2026 · 5:13 PM"; choosing it opens the Communication tab. Without one it reads "No emails sent yet", with a link to any waiting or failed messages.
  - **Communication card:** When, Message (for example "Invoice #12 follow-up" with its subject, linked to the record), To and Status (sent, waiting, failed with its reason, needs configuration, cancelled). The wording follows the mail mode, for example "Captured locally" in local development. Login emails read "Client hub login email"; general emails read "Email" with their subject.
- **Client emails** (Client communications):
  - **Email client dialog:** from the row menu's **Send email** or the profile's **Email** button. **To** lists the client and each active contact with an email (address and role); the client is ticked first. **Subject** and **Message** are required; "Sent as plain text, signed with your company name." The result reads "Email queued for 2 recipients", followed by what the mail mode does with it. A client and contacts without an email get an explanation and Close.
  - **Send login email:** in the profile's **Client portal** dialog (clients Edit). It opens a confirmation naming the address, that the email cannot be customized and that it replaces any earlier link for 7 days. "View as client" is the separate staff portal preview.
- **Files and media** (office users with the Files and media permission): a third profile tab. Without it, the tab and the quote line **From client files** button are hidden.
  - **Card:** "Files on this client, their jobs and their checklist images, newest first." **Add files** (clients Edit) takes several files of the allowed types up to 500 MB, checked before upload, and reports "2 files added to the client.". The type filter is Images, Videos, PDFs, Word, Excel and Other; the viewer plays video and audio, and Word, Excel, PowerPoint, CSV and text files say they are downloaded to open.
  - **Toolbar:** "All files 6" (or "2 of 6" while filtering) and a grid/list toggle.
  - **Filters:** Search files, which matches partial words of the name, job number and title, request title, form, property and who added it. Then Source (Client, Requests, Jobs), File type, Property (shown when some file has one), Added (last 7 or 30 days, last 12 months) and Clear filters.
  - **Grid:** tiles with an image thumbnail (loaded once scrolled into view) or a document icon, the name, source and date; 24 at a time with **Show more**. **List:** Name, Source, Property, Added, Added by and Size; names stay on one line and the table scrolls sideways.
  - **Viewer:** the image or an inline PDF; Client, Source (linked to the job or request), Added (with the property address), Added by and Size; previous and next arrows that wrap ("2 of 6"), **Open in new tab** and **Download**.
  - **Downloading several files:** each grid tile and list row has a checkbox ("Select roof.png"); chosen tiles are outlined. The toolbar reads "2 files · 3 KB" with **Download ZIP** and **Clear**, or, with nothing chosen, **Select shown** (the files shown, at most the first 50). Choices outside the limits are refused before sending ("Choose at most 50 files at a time.", "Choose files totalling at most 100 MB."); a file no longer listed is left out. The ZIP is saved under the server's name and the result reads "Downloading 2 files as a ZIP."; the profile then reloads, which clears the selection.
  - **Empty:** "No files yet". A filter that matches nothing reads "No files match".

- **Customize view:** each user can reorder the profile's sections. The usual order starts with the work history and the schedule, then billing, properties, contacts and notes. The order is kept in that browser (`apps/web/lib/client-layout.ts`).

## Not supported

- Text messages; Open Fieldwork sends email only.
- Quote and invoice PDFs in the gallery (only files on their notes appear).
- Archiving several clients at once, and deleting a client together with their work.
- Attachments, templates and saved replies in general emails, and emailing several clients at once.
