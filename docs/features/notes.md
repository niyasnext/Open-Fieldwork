# Internal notes

Staff can leave internal notes on clients, requests, quotes, jobs and invoices, attach files to them, link them to later work, mention teammates, and email a note's files. The SQL-only rules named here are in migrations 056 (notes), 057 and 059 (files), 066 (places) and 079 (mentions).

## Data

- **Owner:** a `Note` belongs to exactly one record: `jobId`, `clientId`, `requestId`, `quoteId` or `invoiceId` (`Note_owner_check`). A trigger keeps the record in the note's company (`Note_company_check`), and keeps the record, company, author and creation time fixed (`Note_owner_fixed`).
- **Text:** 1-10,000 characters after trimming (`Note_body_check`).
- **Linked** (`linked`, default true): the note also shows on the records that follow it. `linkedTo` lists the kinds of later record it shows on (see Linking); `linked` means it shows on at least one.
- **Pinned** (`pinnedAt`): client notes only, never on a deleted note.
- **Edited** (`editedAt`, `editedById`): set together when the text changes.
- **Deleted** (`deletedAt`, `deletedById`): set together. A deleted note is hidden everywhere and no longer changes or comes back (`Note_deleted_fixed`).
- **Removal:** a note's row is removed only with its record: a job with nothing recorded, a client without records, or a draft invoice that was never sent. Requests and quotes are never hard-deleted.

## Files on notes

A note can carry attachments.

- **Data:** a file (`Attachment`) belongs to exactly one owner: a job, a client or a note (`noteId`; `Attachment_owner_check`).
  - **Trigger:** keeps the note in the file's company (`Attachment_company_check`) and the owner fixed (`Attachment_owner_fixed`). A deleted note takes no new files (`Attachment_note_live`).
  - **Foreign key:** a note with files is never removed.
- **Upload:** `POST /notes/:id/attachments` takes `{fileName, contentType, size}`. Allowed types: JPEG, PNG, GIF, WebP and AVIF images, PDF, Word (.doc, .docx), Excel (.xls, .xlsx), PowerPoint (.ppt, .pptx), CSV, text, MP4 video and AAC, MP3 or WAV audio, up to 500 MB. The file name must end in an extension of its type. Files cannot be queued offline.
  - **Who:** anyone who may change the note (see Change under Routes).
  - **Refused:** field users and others who may not change the note get 403. A deleted, unknown or other company's note is 404.
  - **Limit:** a note keeps at most 10 files (409 "A note has at most 10 files"), counted when an upload completes. Completion is serializable, so two uploads finishing together cannot both take the last place.
  - **Then:** it returns a 5-minute private upload address. `POST /attachments/:id/complete` checks the stored size and type. Audited as `attachment.upload_requested` (with the note and its record) and `attachment.uploaded`.
- **Reading:** each note in `GET /notes` (own and linked), `POST`/`PATCH /notes` responses and the job page's own notes (`GET /jobs/:id`) has `attachments: [{id, fileName, contentType, size, createdAt}]`.
  - **Order:** completed uploads only, oldest first.
  - **Linked notes:** carry their files to the records that follow them. An unlinked note's files stay on its record.
- **Opening:** `GET /attachments/:id/download` (`?inline=1` shows it in the browser) follows the note.
  - **Job notes:** follow the job's access, so a field user opens the files on their own jobs' notes and gets 404 for other jobs.
  - **Other notes:** are for office users; field users get 403.
  - **Deleted notes:** the files are hidden with the note (404) and kept, and an upload to it does not complete.
  - **Files and media switch:** note files do not need it; they follow notes.
- **Elsewhere:**
  - **Client's Files and media:** lists the files on the notes of the client and of its requests, quotes, jobs and invoices, while the note is not deleted (see [client-lifecycle.md](client-lifecycle.md)).
  - **Item images:** a note image can be copied into an item image.
  - **Deletion:** files on a client's or job's notes keep that client or job from being deleted ("1 file"), like their own files.
- **Job files:** `GET /jobs/:id/attachments` lists only the job's own files.
- **Removing a file:** `DELETE /notes/:id/attachments/:fileId` takes a completed file off a note that is not deleted.
  - **Who:** anyone who may change the note.
  - **Refused:** a file of another note, an unknown one or another company's is 404; a second removal is 409; anyone who may not change the note gets 403.
  - **Kept for the record:** the file is hidden everywhere (the note, linked notes, the job page, the client's Files and media, downloads and item-image copies) and kept with `removedAt` and `removedById`; its stored object stays. It cannot be put back (`Attachment_removed_fixed`).
  - **Limit:** it no longer counts toward the 10 files, so another can be added.
  - **Deletion:** like a deleted note's files, it still counts as a kept file when deleting the client or job.
  - **Audit:** `note.file_removed` on the note, with the file name, so a request's activity reads "Removed a file from a note".
  - **Database:** `Attachment_removal_check` allows a removal only on a completed note file, with its person.
  - **Reason:** a note file is removed without a reason. A job's or client's own file can also be removed, with a required reason (see [client-lifecycle.md](client-lifecycle.md)); every removal stays fixed.

## Linking

A linked note shows on the records that follow it, as read-only "linked" notes naming their record:

| Record  | Shows linked notes from                                                                            |
| ------- | -------------------------------------------------------------------------------------------------- |
| Client  | none                                                                                               |
| Request | its client                                                                                         |
| Quote   | its client and the request it came from                                                            |
| Job     | its client, its quote and the request it came from (through the quote or directly)                 |
| Invoice | its client, the job or jobs it bills (a combined invoice bills several), their quotes and requests |

**Places:** a note shows only on the kinds of later record in its `linkedTo`, kept in record order: a client note any of `REQUEST`, `QUOTE`, `JOB`, `INVOICE`; a request note `QUOTE`, `JOB`, `INVOICE`; a quote note `JOB`, `INVOICE`; a job note `INVOICE`; an invoice note none. `POST /notes` and `PATCH /notes/:id` take `linkedTo`; `linked: true` alone means every place and `linked: false` none (the default is every place). A place the record has no later step for is 400 ("A quote note can show on jobs and invoices only"), and so is `linked` that contradicts `linkedTo`. Job notes from the job page and the client signature note show on the job's invoices. The activity record says "Shown on related work", "Shown on quotes and jobs" or "Not shown on related work". `Note_linked_to_check` allows only the places above.

`POST /jobs/:id/notes` also takes `linked` (false keeps the note off the job's invoices; it joins the offline fingerprint only when false). The job page offers "Show on this job's invoices" when adding (office users) and editing a note, and a note shown nowhere else reads "Not shown on invoices".

## Routes

These routes are for office users and administrators. Field users add notes with `POST /jobs/:id/notes` only.

- **List:** `GET /notes?entityType=CLIENT|REQUEST|QUOTE|JOB|INVOICE&entityId=` returns `{notes, linked}`.
  - **Own notes:** up to 100, pinned first (newest pin first), then newest first, without deleted ones.
  - **Linked notes:** each also has `source: {kind, id, number, title}`.
  - **Each note:** `{id, body, linked, pinnedAt, editedAt, editedBy, author, createdAt, ...}`.
  - **Access:** viewing the record is enough, plus a notes level that reads the record's notes (see [permissions.md](permissions.md)); "jobs and visits only" is 403 outside jobs and leaves non-job linked notes out. An unknown or another company's record is 404, an unknown type 400, field users 403. Without the client list, notes on a client outside one's assigned work are 404 on every route here.
- **Add:** `POST /notes` takes `{entityType, entityId, body, linked?}`. It needs editing on the record's area (clients, requests, quotes, jobs or invoices), or "view and edit all" notes on a record whose notes the user reads. Audited as `note.created`.
- **Change:** `PATCH /notes/:id` takes any of `{body, linked, pinned}` (empty is 400).
  - **Editing the text** records `editedAt` and `editedBy`; changing only the link or pin does not.
  - **Pinning** a note other than a client note is 400 "Only client notes can be pinned".
  - **Who:** "view and edit all" notes or more, "as their record permissions" with editing on the area, or the author where they may add notes. Audited as `note.updated`.
  - **Audit values:** `note.created`, `note.updated` and `note.deleted` carry `changes` with the text (`note`), `noteLinked` and `notePinned` before and after, and the note's record. A request's notes appear in its activity feed ([request-activity.md](request-activity.md)).
- **Delete:** `DELETE /notes/:id` hides the note and unpins it, audited as `note.deleted`. Who: "view, edit and delete all", "as their record permissions" with editing on the area, or the author where they may change it. A deleted note is 404 for changes and 409 for a second delete.
- **Job pages:** `GET /jobs/:id` lists the job's own notes without deleted ones, with `editedAt`.
- **Deleting a client** removes their notes with them; the deletion impact counts them as `removes.notes`.

## Web

- **Notes card:** on the client profile (Client information tab) and on request, quote and invoice pages.
  - **Files:** each file tile on one's own note (and on job notes for office users with job editing) has a small x that asks "Remove <name> from this note? It is hidden from everyone and kept in the activity record." with Keep and Remove file. **Attach files** beside Save note chooses files to send with the new note; they show as chips with a Remove button. Choosing an unsupported file, or more than 10, is refused before anything uploads. Each saved note shows its files as tiles (an image thumbnail or a PDF icon, the name and size). A tile opens a viewer with the image or PDF, **Open in new tab** and **Download**. A paperclip icon on a note attaches more files. If a file fails, the note keeps the ones that arrived and says which failed.
  - **Adding:** a "New note" box with **Link to related work**, which explains what linking does for that record (not offered on invoices), and **Save note**.
  - **Each note:** the text, a Pinned badge, the author and time, "Edited by ... <date>" and "Not linked". Icons pin or unpin (clients), stop or start showing on related work, edit (inline) and delete (with a confirmation).
  - **Linked from related work:** read-only notes from earlier records, each linked to its record.
- **Jobs:** the job page has its own notes list (with offline sync) and a **Linked notes** card, shown when there are any. The job's own notes show their files. Office users with job editing attach files to a job note with its paperclip, and edit it in place or delete it (with the same confirmation), online only; edited job notes show "Edited <date>". Field users see the files on their jobs' notes.

## Mentions

**Data:** `NoteMention` (`companyId`, `noteId`, `userId`, `viaAdmins`, `mentionedById`, `createdAt`, `readAt`), one row per note and person (`@@unique([noteId, userId])`). Its note, the person and the one who mentioned them must be the same company's (company-scoped foreign keys to `Note`, through the unique `Note_companyId_id_key`, and to `User`); deleting the note removes its mentions. `readAt` cannot be more than a minute before `createdAt` (`NoteMention_read_check`).

**Who can be mentioned:** the teammates who can read the record's notes: administrators, office users whose notes level reads that record kind ("jobs and visits only" reaches job notes only) and who can reach the client on a client note, and, on a job note, field users assigned to one of its visits. Deactivated users are left out.

- `GET /notes/mentionable?entityType=&entityId=` lists them as `{id, name, role}`, leaving out the person asking (mentioning yourself never notifies anyone). Office users need to read the record's notes. Field users may ask only about their own jobs (another kind is 403, someone else's job 404).

**Mentioning:**

- **Routes:** `POST /notes`, `PATCH /notes/:id` and `POST /jobs/:id/notes` (field users and offline sync) take `mentionUserIds` (up to 50) and `mentionAdmins`.
- **@admins** reaches every administrator who can read the note, marked `viaAdmins`.
- **Refusals:** anyone who cannot be mentioned makes the whole save 400, with "Only teammates who can see this record's notes can be mentioned" and their `userIds`; no note is saved.
- **Who is notified:** the author never is. Mentioning someone twice (or again in an edit) keeps the first mention and its read state; an edit adds mentions and never removes them.
- **Audit and receipts:** `note.created` and `note.updated` record `mentioned` (how many people were newly mentioned). Each note in `GET /notes`, the job page's own notes in `GET /jobs/:id` and a saved note carry `mentions: [{userId, name, viaAdmins, readAt}]`.

**Feed:** `GET /mentions?status=ALL|UNREAD` returns `{unread, items}` for the signed-in person, newest first, at most 50 items; `unread` counts over their 200 most recent mentions.

- **Each item:** `{id, noteId, createdAt, readAt, viaAdmins, mentionedBy, preview (up to 200 characters), record: {kind, id, label ("Client", Request "title", "Quote #7", "Job #12", "Invoice #9"), clientName}}`.
- **What drops out:** mentions on deleted notes, and on notes the person can no longer read (an office user's notes level changed, a field user no longer assigned).
- **Marking read:** `POST /mentions/read` takes `{ids}` (up to 50, only the person's own) or `{all: true}`, and returns `{read}`. An empty body is 400.
- **Field users** have the feed (it is in the authorization matrix's field reads).

**Web:**

- **Typing @** in a note box (the Notes card and the job page's Add note) lists up to six matching teammates with their role, and "@admins - Every administrator". Picking one writes "@Name " and closes the list. The note sends the people whose "@Name" is still in its text, and `mentionAdmins` when "@admins" is.
- **Receipts:** each note with mentions shows "Mentioned Asha, Ravi - Read by Asha", "Read by everyone" or "Not read yet"; hovering lists each person's state, with "(@admins)" for those reached that way.
- **The bell** in the top bar shows the unread count (99+ beyond 99). It opens the mentions panel: who mentioned you (or @admins), the record and client, the note's start and the time, unread ones highlighted, and **Mark all read**. Opening one marks it read and goes to the record. The bell checks again on each page change and every minute, and tells an open notes list to refresh its receipts.
- **Offline:** a job note written offline is plain text (no suggestions); typed "@admins" still goes with it when it syncs.

## Files in emails

When a quote or invoice is emailed, staff can attach the item's PDF (off by default) and internal note files, which then become client-facing. All attachments together are limited to 10 MB (10 × 1024 × 1024 bytes). A job's follow-up email takes note files too, without a PDF ([job-follow-ups.md](job-follow-ups.md)).

- **Offered files:** the files of the notes the person sees on that quote or invoice: its own notes and the notes linked to it from earlier records. Removed files are not offered, and people without notes access for that record get none. `GET /email-attachments?kind=QUOTE|INVOICE|JOB&id=` lists them with the PDF's current size and the limit.
- **Where:** quote **Mark as sent** (`POST /quotes/:id/transition` with `{action:'send', attachPdf?, attachmentIds?}`; also `request_reapproval`), a draft's **Issue invoice** (`POST /invoices/:id/issue` with `{attachPdf?, attachmentIds?}`), and **Email invoice** for one invoice (`attachmentIds` in the delivery body; refused for several invoices). **Send for re-approval** (an approved quote edited afterwards) offers the same message and attachments as Mark as sent.
- **Checks:** at most 10 files, each once, each offered for that record; the files and, when ticked, the PDF at most 10 MB together (the PDF alone is not limited). A refused choice changes nothing.
- **Client-facing:** queuing the email marks each chosen file `sentToClientAt` (SQL keeps the first time and allows it only on a note's completed file); the note shows "sent to the client" and the date. The activity record of the send lists the files.
- **Sending:** the outbox event carries the choice (the reminder episode keeps it); files are read when the email goes out, so one removed from its note meanwhile is left out. The local mail adapter accepts these stored files only in the allowed upload types, with names that end in their type's extension and contain no folders or control characters; generated PDFs keep their stricter rule.
- **The email says** "The quote PDF and 1 other file is attached.", "2 files are attached." and so on.
- **Uploading from the computer:** the composer keeps such a file on an internal note of the quote or invoice ("Files added for the quote email", one note per dialog while it has room, not linked to later work), uploads it the usual way and ticks it, so it follows the same checks and becomes client-facing when sent. `GET /email-attachments` says whether the person may add that note (`canAddFiles`, the notes rules); the button is not shown otherwise. An upload stays on its note if the email is then cancelled.

## Export files

A note with at least five attachments has Export files, which emails a ZIP of them to the address the user signs in with.

- **Route:** `POST /notes/:id/export` with an empty body answers 202 `{count, to, outboxId}`. Whoever may open the note's files may export them (`noteFileAccess`: office users by their notes level and the record; field users for notes on their jobs). The address is always the person's own sign-in address; no other may be given.
- **Rules:** the note has at least five files (400 otherwise). The ZIP goes by email, so it is held to 10 MB (counted as the stored ZIP's exact size); a larger set is refused with a pointer to the client's Files and media, which downloads up to 100 MB.
- **Delivery:** an outbox event `note.files_export_requested` names the note, the files on it when the export was asked for, and the person. When it is sent the files are read again: a file removed since is left out (the email says how many), a file added since is not included, and a deleted note, or one with no files left, sends nothing (`NOTE_FILES_UNAVAILABLE`). Someone deactivated before it goes out is not sent it (`USER_INACTIVE`). The ZIP stores the files without recompression, oldest first, with repeated names told apart ("photo (2).png"); its name is `note-files-<record>[-<number>].zip`. The subject and text name the record: "client <name>", "request "<title>"", or "job #34" and the like. In local mail mode the adapter checks the ZIP's signature and the same 10 MB limit.
- **Record:** `note.files_exported` in the activity record (the record, file count, bytes and outbox id). The export does not make files client-facing and is not a client communication.
- **Web:** below a note's files, "Export files" appears once the note has five or more (own and linked notes, and the job page's notes); once queued, a line under it says where the ZIP is going. On the job page it waits for a connection like other note actions. A refusal shows in the notes card; the size in it is rounded up, so a total just over 10 MB never reads as "10.0 MB" (the email attachments message shares this).

## Not supported

- Push notifications for mentions (there is no native mobile app).
- Removing a mention when "@Name" is deleted from an edited note.
- On the job page, refreshing the read receipts without a reload after a mention is opened from the bell.
- Renaming a file on a note, or putting back a removed one.
- Files on notes written offline, field users adding files to notes (they add files to the job instead), and notes with files but no text.
- More than 100 notes shown per record.
- Changing job notes on the web for a user with "view and edit all" notes who can only view jobs. The API allows it, but the job page shows its note controls only to users who can edit jobs.
