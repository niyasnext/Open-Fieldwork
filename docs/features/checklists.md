# Web checklists and forms

Companies build reusable checklist templates (text, dropdown, checkbox, number, date, image and signature fields), attach them to visits and assessments, and have field and office staff fill them in on the web, with saved history, PDFs, email and reports. They are forms for one visit or assessment. A job's simple tick-box tasks are separate (`/jobs/:id/checklist`).

All paths below have the `/api/v1` prefix. Definitions use immutable revision snapshots, company ownership and stable field IDs.

## Template definition

```ts
type FieldType = 'SHORT_TEXT' | 'LONG_TEXT' | 'DROPDOWN' | 'CHECKBOX' | 'NUMBER' | 'IMAGE' | 'DATE' | 'SIGNATURE';
type Definition = {
  sections: {
    id: string;
    title: string;
    fields: {
      id: string;
      type: FieldType;
      label: string;
      description?: string;
      required: boolean;
      options?: string[];
    }[];
  }[];
};
type TemplateInput = Definition & {
  name: string;
  description?: string;
  active?: boolean;
  autoAttachJobs: boolean;
  autoAttachAssessments: boolean;
};
```

Section/field IDs are client-generated UUIDs or stable identifier strings (maximum 100 characters); IDs must be unique within a definition, and reserved prototype identifiers are rejected. Array order is display order. Dropdown options are distinct strings. Limits: 20 sections, 100 total fields, 100 dropdown options, names/labels up to 200 characters, descriptions up to 5000. JSON requests have a 5 MiB body limit; image bytes use direct private uploads. The company limit is 100 templates including inactive ones.

Template updates submit the full definition/settings plus `version`; omitting description clears it, and stale changes return 409. Every update creates an immutable revision. An existing field ID cannot change type across any revision. Existing attachments retain their original revision. New jobs/assessments capture active auto-attach templates; an existing job's binding governs its subsequently created visits, including recurrence. No template edit silently rewrites saved forms. Reattaching the same template to a job retains the existing binding revision. Overdue incomplete visits qualify; completed/cancelled visits do not. Authorized retries of an existing job binding or target attachment return existing data without another attachment audit, including after target completion or template retirement; this does not permit new attachments in those states.

| Route                                                                        | Input / result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /checklist-templates`                                                   | Office users. Optional `includeInactive=true`; active only by default. Array includes `{id,name,description,active,autoAttachJobs,autoAttachAssessments,version,currentRevisionId,createdAt,updatedAt}`.                                                                                                                                                                                                                                                                                                                                                               |
| `POST /checklist-templates`                                                  | Administrators. TemplateInput → full template and definition.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /checklist-templates/:id`                                               | Office users. Full template and current definition.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PATCH /checklist-templates/:id`                                             | Administrators. `{version,...TemplateInput}` → full template. Deactivate with `active:false`; retained history is not deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /jobs/:id/checklists`                                                   | `{bindings:[{id,companyId,jobId,templateId,templateRevisionId,templateName,createdAt}],instances:Instance[]}`; field users receive only the forms of their assigned visits.                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /jobs/:id/checklists`                                                  | Jobs Edit. `{templateId}` attaches the current active revision to the job's incomplete visits and to future ones; repeating it changes nothing. Completed/cancelled visits remain unchanged.                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /visits/:id/checklists`                                                 | `Instance[]`, for office users who may view the work and assigned field users.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST /visits/:id/checklists`                                                | Jobs Edit. `{templateId}` adds one form to an incomplete visit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /assessments/:id/checklists`                                            | `Instance[]`, for office users who may view the work and assigned field users.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST /assessments/:id/checklists`                                           | Requests Edit. `{templateId}` adds one form to an incomplete assessment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET /checklist-instances/:id`                                               | Complete Instance with definition, answers and permission flags.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /checklist-instances/:id/save`                                         | `{version,idempotencyKey,answers}` full answer replacement, allowing partial completion. Returns saved Instance. Version protects concurrent edits; key retries preserve the saved submission without duplicate history.                                                                                                                                                                                                                                                                                                                                               |
| `GET /checklist-instances/:id/history`                                       | `{items:[{id,version,savedAt,savedBy,answers,progress}]}` saved immutable submissions, newest first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /visits/:id/checklist-status` / `GET /assessments/:id/checklist-status` | `{complete:boolean,checklists:[{id,templateName,...progress}]}` preflight.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `PATCH /visits/:id` / `PATCH /assessments/:id`                               | Completing with missing required answers returns 409 `{code:'CHECKLIST_INCOMPLETE',message,checklists}`. Explicit `completeAnyway:true` permits completion with an audited override. No missing answers are fabricated.                                                                                                                                                                                                                                                                                                                                                |
| `GET /checklist-instances/:id/pdf`                                           | Actual PDF of latest saved submission, or 409 if never saved. Includes available saved images/signature and current company/client/property/schedule details. The company logo, when set, heads the record above the company name (fitted to 160 × 48 points; a logo that cannot be read or drawn is left out).                                                                                                                                                                                                                                                        |
| `POST /checklist-instances/:id/email`                                        | Office users with Client communications. `{recipient,emailSubject?,message?,idempotencyKey}` queues a pinned latest saved PDF for delivery; requires an existing saved submission. Company/client/property/schedule details and saver name are snapshotted in the queue transaction. Recipient at most 254 characters; subjects at most 200 without line breaks.                                                                                                                                                                                                       |
| `GET /checklist-reports?templateId=…&from=…&to=…`                            | Office users with Reports. Complete saved-instance rows filtered by scheduled target time; UTC `[from,to)`, maximum 366 days. Result `{template:{id,name},from,to,columns:[{fieldId,label,type,revisionVersion,removed}],rows:[{instanceId,submissionId,templateRevisionId,revisionVersion,targetType,visitId,assessmentId,jobId,scheduledAt,clientName,clientEmail,clientPhone,serviceAddress,lastEmail,sourceTitle,savedAt,savedBy,progress,answers}]}`. One column per question under its current label ([report columns](#report-columns-and-the-emailed-report)). |
| `GET /checklist-reports/csv`                                                 | Same filters and scope plus optional `columns` (field IDs, comma-separated); direct CSV download with image counts, signature signer names, and formula escaping ([report columns](#report-columns-and-the-emailed-report)).                                                                                                                                                                                                                                                                                                                                           |
| `POST /checklist-reports/email`                                              | Office users with Reports. `{templateId,from,to,columns?}` → 202 `{to,rows,outboxId}`. The same CSV, emailed only to the signed-in user's own address ([emailed report](#report-columns-and-the-emailed-report)). Field users get 403 here and on the CSV route before any input is read.                                                                                                                                                                                                                                                                              |

## Report columns and the emailed report

- **Columns.** One column per question (stable field ID) under its label in the current template, in the template's order. Answers saved under an earlier label stay in that column, so a renamed question appears once. A question since removed comes after the current ones, under the label of the newest revision that had it, with `removed: true`. Removed questions are listed newest revision first, then in that revision's order. The rule is `reportColumns` in `apps/api/src/checklists/checklist-policy.ts`.
- **CSV headers.** Ten appointment columns, then each question's current label: Instance, Source, Client, Client email, Client phone, Service address, Scheduled, Saved, Saved by, Last emailed ([details](#client-contacts-service-address-and-last-email)). A removed question adds " (removed)". When two headers would read the same, each adds its field ID in brackets (`Client [name]`), so the export is never ambiguous. The builder is `checklistReportCsv` in the same file.
- **Chosen questions.** `columns` on the CSV route and the email body is a comma-separated list of field IDs. The CSV keeps that order, and an unknown ID returns 400, the same as the other report CSVs (`chosenColumns`). An empty value keeps only the appointment columns; without it, every question is included. The appointment columns always stay. On the report page, Columns ticks the questions. The table, Export CSV and Email CSV to me follow the ticks; Export all columns ignores them.
- **Emailed report.** `POST /checklist-reports/email` builds the same CSV at that moment and queues one `checklist.report_email_requested` outbox event in the same transaction as the `checklist.report_emailed` audit. The audit records the range, row and question counts, bytes and outbox ID, never the report content. The recipient is always the signed-in user's own address, and the body accepts no recipient. The worker checks again that the user is still active (`USER_INACTIVE` otherwise) and sends to their address at that time, subject "Checklist report: <template>". It attaches `checklist-report-<template>.csv` as `text/csv`, and the body names the row count and the first and last appointment days in the company's time zone. A CSV over 10 MB returns 400 ("Export the CSV instead"). Delivery follows the mail mode (Mailpit locally); the page says "queued" and never "sent".

### Client contacts, service address and last email

Each report row adds:

- `clientEmail` and `clientPhone`: the client's first email and phone, now.
- `serviceAddress`: the job's or request's property, now, as "address, city, postal code", or null. The report shows current details; a checklist PDF already queued keeps the details pinned when it was queued.
- `lastEmail`: `{at,local}` for the latest email of this form that was handed over, or null. `at` is when the relay accepted it (`DELIVERED`) or Mailpit captured it (`DELIVERED_LOCAL`, `local: true`). A queued, failed or cancelled email does not count, and neither counts as delivery to the recipient.

The CSV writes `lastEmail` as the ISO time, with " (local test mailbox)" after a local capture. Contacts go through the same formula escaping as answers, so a phone number that starts with + is written with a leading apostrophe. The report page shows the address and contacts under the appointment and "Emailed <date>" or "Captured locally <date>" under Saved. Viewers of the report have full client access: the reports switch, the jobs area and the "View client name and address only" level do not go together. These columns always appear; only questions are chosen.

## Instance and answer types

```ts
type Progress = {
  requiredCount: number;
  answeredRequiredCount: number;
  missingRequired: { fieldId: string; label: string }[];
};
type Answer = null | string | number | boolean | { assetIds: string[] } | { assetId: string; signerName: string };
type Instance = {
  id: string;
  version: number;
  templateId: string;
  templateRevisionId: string;
  templateName: string;
  targetType: 'VISIT' | 'ASSESSMENT';
  jobId: string | null;
  visitId: string | null;
  assessmentId: string | null;
  definition: Definition;
  answers: Record<string, Answer>;
  savedAt: string | null;
  savedBy: { id: string; name: string } | null;
  progress: Progress;
  canEdit: boolean;
};
```

Short text maximum 500, long text maximum 10000; numbers must be finite within ±1e9; dates are real YYYY-MM-DD calendar dates. Dropdown values must match snapshot options. Required checkbox means checked `true`; null, absent, empty text, unchecked checkbox or empty image set are incomplete. Saving a partial form is allowed. Office users can correct saved forms on completed work; field users can edit only the forms of assigned, incomplete work. Earlier saved revisions remain immutable and auditable. Unknown field IDs and cross-company/instance assets are rejected.

## Who answers, and completing with missing answers

- **Who answers:** field users answer the forms of work assigned to them until it is completed. Office users answer with edit access to the work (jobs for visits, requests for assessments). An office user limited to their own schedule who may complete it ("Complete their own schedule" or "Edit their own schedule") also answers the forms of work assigned to them until it is completed. View-only users and unassigned work are refused (403).
- **Completing with answers missing:** possible only with the explicit "complete anyway" choice (409 `CHECKLIST_INCOMPLETE` otherwise). The audit entry `checklist.completion_override` appears in the [activity feed](activity-feed.md).
- **Test:** the own-schedule case in `tests/integration/own-schedule.test.mjs`.

## Image format and template revisions

- **Images are PNG or JPEG.** Image bytes are checked, and HEIC is refused with a clear message (decoding HEIC needs libheif with an HEVC decoder, with license and patent exposure). The pickers ask for PNG or JPEG, which phones that shoot HEIC are expected to convert to on upload; this has not been verified on a device.
- **Template revisions are pinned.** A form keeps the template revision it started with; editing a template does not rewrite forms already attached. Incomplete visits receive bulk attachments; past visits are unchanged.

## Private images and signatures

| Route                                  | Input / result                                                                                                                                                                                                                                                                                             |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /checklist-instances/:id/assets` | `{fieldId,fileName,contentType,size}` → `{id,uploadUrl,expiresInSeconds:300}`. Kind derives from IMAGE/SIGNATURE field.                                                                                                                                                                                    |
| `POST /checklist-assets/:id/complete`  | Verifies bytes/type/size and seals a private immutable object; returns `{id,status:'READY'}`. Existing READY retries require current read access, including an assigned field user after completion. New sealing still requires edit permission before storage access and at the transactional transition. |
| `GET /checklist-assets/:id/download`   | Authorized temporary `{url,expiresInSeconds:60}`.                                                                                                                                                                                                                                                          |

Image answers reference ready assets belonging to that exact instance and field, at most ten IMAGE files across the whole form. Signature references one PNG/JPEG asset plus signer name; the UI can capture drawing or offer keyboard-accessible file upload. Signatures are separate from the ten-image count. This stores submitted signature evidence; it is not a cryptographic signature service. Pending uploads are never accepted as answers. Completed bytes are copied to a separate sealed object so a still-valid upload URL cannot alter saved evidence. Private URLs expire and require fresh permission checks to obtain.

Supported IMAGE uploads are PNG/JPEG under 50,000,000 bytes each; SIGNATURE uploads are at most 1 MiB. Saved media is bounded to 100 MiB compressed and 25 million decoded pixels in aggregate, with each dimension at most 10,000. Actual image decoding is validated before sealing. HEIC is unsupported and rejected.

With `UPLOAD_CLEANUP=on`, unfinished checklist uploads expire after the TTL and a sealed image or signature no longer keeps its raw upload ([upload cleanup](upload-cleanup.md)).

## Email

Checklist emails use the configured mail transport ([mail delivery](mail-delivery.md)) and attach the exact saved submission selected when queued. Rendered email attachments exceeding 10 MiB fail clearly.

Email events also pin a server-created `renderContext`: company `{name,email,phone,address,timeZone,dateFormat?,timeFormat?}`, target `{type,label,scheduledAtISO,clientName,serviceAddress}`, and `savedBy` name. The worker validates this strict internal payload, then renders the scoped immutable definition, saved answers and sealed media with those queue-time details. `dateFormat` and `timeFormat` may be `null` or omitted; contexts queued without them remain valid and fall back to the default day-first 24-hour style. When `dateFormat` is set and `timeFormat` is `null` or omitted, the clock follows the date format's locale. HTTP clients cannot supply render context. Direct PDF downloads deliberately use current company/client/property/schedule details, so they may differ from an earlier queued email after those records change.

## Not supported

Questions that depend on earlier answers, public links to a form, and cryptographic signing. Forms already opened on a device can be filled in without a connection ([offline.md](offline.md)).
