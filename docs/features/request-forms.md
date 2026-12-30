# Online request forms

Administrators publish public request forms; visitors submit them without signing in and each submission becomes a new request with a client and property. A form is a `RequestForm`; its requests set `formId`, `answers`, `consentGiven` and `submissionKey`, which are empty on requests that staff or clients in the client hub create.

Assessment and job booking forms, approval and the service area extend these forms; see [online-booking.md](online-booking.md).

## Staff routes (administrators only)

- `GET /api/v1/request-forms` returns:
  - `forms[]`, default first, then oldest first; each has `requestCount`;
  - `starter`: the sections a new form starts with (Service details with a long answer and a preferred date).
- `GET /request-forms/:id` returns one form.
- `POST /request-forms` and `PATCH /request-forms/:id` take:

```ts
{ title (1–120), description? (≤1000), pages: boolean, active: boolean, isDefault: boolean,
  sections: up to 10 of { id, title (1–80), questions: up to 30 of
    { id, type, label (1–200), help? (≤300), required: boolean, options? } },
  confirmationTitle? (≤120), confirmationMessage? (≤1000), confirmationUrl? (https only, ≤500) }
```

- **Keys:** section and question `id`s are 4–24 lowercase letters or digits and unique within the form. Answers and the stored snapshot are keyed by them.
- **Types:**
  - `SHORT` and `LONG` text;
  - `SELECT` and `RADIO` (one choice); `MULTISELECT` and `CHECKBOXES` (several choices);
  - `NUMBER`; `AREA` (length × width with a unit); `YES_NO`; `DATE`;
  - `LEAD_SOURCE`: the company's active lead sources, at most once per form.
- **Options:** choice types need 2–20 options that differ ignoring case. Other types have none.
- **Default:** saving a form as the default clears the previous one, so there is one default at most. A partial unique index enforces it. The default is only a label; no other screen uses it.
- **Slug:** each form gets a random 16-character lowercase slug when it is created. The slug never changes.
- `DELETE /request-forms/:id` removes the form and takes its link down. Requests it created keep their answers; their `formId` becomes null.
- **Access:** office and field users get 403; another company's form gives 404.
- **Audit:** `request_form.created`, `request_form.updated` and `request_form.deleted`, each with the title and its published and default flags.

## Public routes (no session)

`GET /api/v1/public/request-forms/:slug`:

- returns `{ slug, title, description, pages, sections, company: { name }, leadSources }`;
- `leadSources` lists the active sources only when the form asks for one;
- unpublished, deleted, unknown or malformed slugs give 404 "This form is not available";
- responses are `Cache-Control: no-store`.

`POST /api/v1/public/request-forms/:slug/submissions` takes:

```ts
{ contact: { firstName, lastName, companyName, email, phone, address, city, postalCode },
  consent: boolean, answers: { [questionId]: value }, idempotencyKey: uuid, website?: string }
```

1. **Contact (built in, cannot be removed).** It needs:
   - a first and last name, or a company name;
   - the service address;
   - an email or a phone number.
     An email or phone that is given must be valid.
2. **Answers.**
   - Unknown question keys are refused. Required questions must be answered.
   - Each type keeps its shape:
     - short text up to 200 characters, long text up to 5000;
     - choices must be listed options; several choices are stored in the form's option order;
     - numbers must be finite with an absolute value up to 1e9;
     - areas need a length and a width above zero (up to 1e6) and a unit of up to 20 characters;
     - yes/no takes booleans; dates must be valid `YYYY-MM-DD`;
     - a lead source must be one of the active ones; its name is stored.
3. **Errors.** Problems give 400 `{ message: "Check the highlighted answers", contact: { field: message }, answers: { questionId: message } }`. Nothing is created.
4. **Honeypot.** When the hidden `website` field is filled, the response is the normal confirmation and nothing is created.
5. **Rate limit.** Each sender may send 10 submissions per form in 10 minutes; the next gets 429.
   - The sender is the forwarded address when the request comes from a trusted proxy: loopback (the local web server) or an entry of `TRUSTED_PROXIES`, which container deployments set to the web server ([configuration](../getting-started/configuration.md)). Otherwise it is the direct peer (`apps/api/src/common/client-address.ts`).
   - The limit is held in memory per API process.
6. **Idempotency.** The same `idempotencyKey` (compared lowercase) on the same form returns the confirmation again and creates nothing. A partial unique index on `(formId, submissionKey)` backs this.
7. **Client.** The submission matches the company's client with the same email, ignoring case. Unarchived clients come first, then the oldest. Otherwise it creates a client:
   - the name is the company name or first and last name;
   - the first, last and company names are kept as its name parts, and a company is the primary name;
   - email and phone come from the form;
   - the lead source comes from the answer.
     A matched client keeps its own details and lead source. An archived one is reactivated, with a `client.reactivated` audit entry.
8. **Property.** The submission reuses the client's property with the same address, ignoring case (and the same postal code when one is given). Otherwise it adds a property named "Service address".
9. **Request.** The request is created with:
   - status NEW and the form's title;
   - `formId`, `fromPortal: false`, and no requested service date (staff set one);
   - `answers`: a snapshot of `{ questionId, section, label, type, value }` for every answered question, kept even if the form changes later;
   - `consentGiven`: the consent checkbox.
10. **Audit and notification.**
    - The audit entry is `request.submitted_online` with no actor; its metadata holds the form, `newClient`, `newProperty` and `consentGiven`.
    - The outbox event `request.form_submitted` emails the person or address chosen for request replies or, failing that, every active administrator ([email-templates.md](email-templates.md#email-replies-and-notifications)).
    - The subject is "New request from <client>: <title>". The body has the contact lines, "Agreed to emails and texts: yes/no", every answer and a link to the request.
11. **Response.** The response is `{ companyName, title, message, url, booking }` (`booking` is null for a request form; see [online-booking.md](online-booking.md)):
    - `title` defaults to "Thank you";
    - `message` defaults to "<company> has your request and will be in touch.";
    - `url` is the form's https confirmation link or null.

## Logo and brand color

The company logo shows on the form, and the main brand color is the form's button color.

- **API:** `GET /public/request-forms/:slug` adds `company.logo` (whether the company has a current logo) and `company.brandColor` (#RRGGBB or null). `GET /public/request-forms/:slug/logo` serves the current logo (PNG or JPEG, `Cache-Control: no-store`) for a published form; an unpublished, unknown or malformed form, or a company without a logo, is 404.
- **Web:** the public request and booking form shows the logo above the company name, and its buttons take the main brand color, with white or dark text, whichever reads (WCAG contrast, `readableOn` in `apps/web/lib/branding.ts`).
- **Test:** `tests/integration/form-branding.test.mjs`.

## Link tags

A request or booking link can end in UTM tags (`?utm_source=facebook`); leads from it get that lead source automatically, and the clients report can show the UTM source, medium, campaign and content.

- **Web:** the public form (`/request/<slug>`, request and booking forms alike) reads `utm_source`, `utm_medium`, `utm_campaign`, `utm_term` and `utm_content` from its own address (a plain `source=` is read when there is no `utm_source`), trimmed and cut to 200 characters, and sends them as `tracking`.
- **API:** the submission takes `tracking: {source?, medium?, campaign?, term?, content?}` (strings up to 200 characters; blank ones are dropped; anything else is 400).
- **New client:** it keeps the five tags (`Client.utmSource` … `utmContent`, migration 072, `Client_utm_check`: trimmed, 1–200 characters). Its lead source is the company's lead source named like utm_source (ignoring case and width), or a new lead source of that name (at most 100 characters) when none exists.
- **Precedence:** an answered "How did you hear about us?" question wins over the link (the tags are still kept); an inactive lead source of that name is not used (the client gets none); a client matched by email keeps its own lead source and first tags, and no lead source is created for it. Two submissions creating the same new source end with one.
- **Audit:** `request.submitted_online` (or `request.booked_online`) records `tracking` and `leadSourceFromLink` ({leadSourceId, created}).
- **Clients report:** optional UTM source, UTM medium, UTM campaign and UTM content columns (the term is kept but not listed), in the table and the CSV ([clients report](reports/clients.md)).
- **Merge:** a primary client without tags takes the secondary's, together.
- **Tests:** guard `tests/migrations/link-tracking.mjs`; `tests/integration/link-tracking.test.mjs`.
- **Not supported:** a link builder in the settings, and analytics on the form pages.

## Database rules (migration 044, SQL only)

- `RequestForm_company_id_key` and `RequestForm_author_scope_fkey` keep the author inside the form's company.
- `RequestForm_one_default_key`: one default form per company.
- `RequestForm_content_check`:
  - a trimmed title of 1–120 characters;
  - a slug of 10–32 lowercase letters or digits;
  - sections stored as a JSON array of at most 10;
  - optional texts within their lengths (no empty strings);
  - an https confirmation link of up to 500 characters when there is one.
- `ServiceRequest_form_scope_fkey`: a request's form belongs to the same company. Deleting the form sets only `formId` to null (`ON DELETE SET NULL ("formId")`).
- `ServiceRequest_form_answers_check`:
  - answers are a JSON array or empty;
  - answers and the consent choice are set together;
  - a submission key needs answers and is a lowercase UUID.
    `formId` may be empty while the answers stay, after the form is deleted.
- `ServiceRequest_form_submission_key`: one request per form and submission key.

## Web

- **Settings → Requests and bookings** (administrators):
  - the forms list, with Copy link, Open, Edit and Delete;
  - a builder with sections and questions that move up and down, and Required switches;
  - Published, "Show each section as its own page" and Default switches;
  - the confirmation fields.
- **`/request/<slug>`:** the public form.
  - The contact section comes first, then the custom sections, one per step when `pages` is on.
  - Each question is the label of its field. Questions with several controls (checkboxes, radio buttons, yes or no, area, images) are a group with the question as its name. The help text and the error are announced with the field (`questionIds` in `apps/web/lib/request-forms.ts`).
  - A hidden honeypot field is included.
  - Required answers are checked before each step. When the server refuses an answer, the form goes back to the first step with an error and shows each one on its field.
  - Without a connection the form says so and keeps the answers, so the visitor can send it again.
  - One idempotency key is made per visit and sent with every try, so a double click or a retry after a lost response creates one request.
  - The confirmation shows the message, or a notice that the visitor is leaving for the company's link.
- **Request page:** the "Online request" card shows the consent choice and the answers by section.

## Images

- **Question:** type `IMAGE` (the builder's "Image upload"), optionally required. It takes up to 10 PNG or JPEG images of at most 10 MiB each. HEIC is not read (the same limit as checklist images).
- **Upload, by the browser:**
  - `POST /public/request-forms/:slug/images` `{questionId, fileName, contentType, size}` → `{id, token, uploadUrl, expiresInSeconds: 300}`. The browser then PUTs the file to `uploadUrl`. More images can be added or removed while others upload.
  - `POST /public/request-forms/:slug/images/:id/complete` `{token}` reads the bytes and checks them as a PNG or JPEG: decoded, at most 10,000 pixels a side and 25 million in all. It keeps a sealed copy and returns `{id, status: "READY", width, height}`. The raw upload is removed when `UPLOAD_CLEANUP` is on.
  - A wrong token, or another form, answers 404, so ids cannot be probed. Only the token's SHA-256 is stored.
  - The routes need the web origin, like every public POST.
- **Limits:** 30 upload starts and 30 completions per sender and form in ten minutes, beside the 10 submissions. At most 200 images not yet sent with a request per form in a day (429), which bounds what anyone can store through a published form.
- **Submission:** an image answer is `[{id, token}]`, 1 to 10 distinct images. Inside the submission's transaction each must be a sealed image of this form and question, with its token, not yet sent. Otherwise the question shows "An image was not found; add it again", "An image has not finished uploading; wait for it or remove it" or "An image was already sent with a request; add it again", and nothing is created.
  - The request claims its images in the same transaction; a race with another submission is refused (409).
  - The answer snapshot keeps `{images: [{id, fileName}]}`, and notifications and the requests report read "2 images".
  - The audit `request.submitted_online` counts `images`.
- **Staff:** `GET /requests/:id/form-images/:imageId` → `{url, expiresInSeconds: 60}`, a one-minute link for office users with the requests area and administrators (field users 403, another company 404). The request page shows each image as a thumbnail that opens it.
- **Not kept forever unsent:** the upload sweep ([upload-cleanup.md](upload-cleanup.md)) removes an image still unfinished, or sealed but never sent with a request, after the TTL, with its bytes. A claimed image stays with its request.
- **Database (migration 109, `RequestFormImage`):**
  - Shape checks (type, size, name, key, token hash, the sealed fields together).
  - The trigger `fieldwork_request_form_image_guard`:
    - an image starts unclaimed for a form of its company, and what was uploaded never changes;
    - a sealed image is immutable, and its form can only be cleared (form deleted);
    - it is claimed once, only when sealed, by a request submitted through its own form, at most ten per question;
    - only unclaimed images can be deleted.
  - Guard: `tests/migrations/request-form-images.mjs`.
- **Not supported:** HEIC, malware scanning, copying the images into the client's files and media, and images on the client hub's own request form.

## Legal links

The published form (`GET /public/request-forms/:slug`, online booking included) has `legal`: the company's legal documents in effect, `[{kind, title, version, effectiveDate, url}]`, shown as links above the form's buttons. Nothing shows until the company publishes a document ([legal-documents.md](legal-documents.md)).

## Not supported

- Payment methods on forms, and products on forms that do not take job bookings.
- Embedding code for other websites, and form analytics.
- Using the default form for **New request** in the client hub.
