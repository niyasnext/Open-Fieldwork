# Custom fields

Administrators define custom fields on clients, properties, quotes, jobs, invoices and team members; staff fill them in, selected fields transfer to later records, and chosen fields show to clients on documents.

## Data

The SQL rules are in migrations 033 and 082.

- **`CustomField`** holds one definition per company:
  - the record type it applies to (`CLIENT`, `PROPERTY`, `QUOTE`, `JOB`, `INVOICE` or `TEAM`);
  - name (unique per company and record type);
  - value type (`BOOLEAN`, `NUMBER`, `AREA`, `DROPDOWN` or `TEXT`) and drop-down options (1–50);
  - optional default, transferable flag, client-facing flag, position, and the archived date.
- **`CustomFieldValue`** holds one value per field and record (`entityType`, `entityId`) as JSON, and who last changed it.
- **Database rules** (checks and triggers):
  - definitions are well formed (`CustomField_definition_check`):
    - known types and targets;
    - options only on drop-downs;
    - only property, quote and job fields are transferable;
    - an archived field is not client-facing.
  - the record type, value type and transferable choice never change (`CustomField_fixed_check`);
  - a default fits the type (`CustomField_default_check`);
  - only an archived field can be deleted (`CustomField_delete_check`), and its values go with it;
  - a value belongs to its field's company (`CustomFieldValue_scope_check`), sits on the field's own record type or a later step it transfers to (`CustomFieldValue_target_check`), and fits the type (`CustomFieldValue_type_check`).
  - **Type rule for values:**
    - true/false;
    - a finite number;
    - text of 1–2,000 characters;
    - one of the options;
    - or an area `{length, width}`, both zero or more and nothing else.
- **Migration guard:** `tests/migrations/custom-fields.mjs`.
- **Team fields** (migration 082):
  - `TEAM` fields are never transferable or client-facing (`CustomField_definition_check`);
  - a team value sits on a user of the field's own company (`CustomFieldValue_team_check`, in the value trigger).

## API

- **Define (administrators only):**
  - `POST /custom-fields` takes `{target, name, valueType, options?, defaultValue?, transferable?}`. A duplicate name for the record type returns 409.
  - `PATCH /custom-fields/:id` takes `{name?, defaultValue? (null clears), addOptions?, clientFacing?, archived?}`. Options can be added, never removed. Archiving also turns client-facing off.
  - `POST /custom-fields/reorder` takes `{target, fieldIds}` and must list every field of that record type once.
  - `DELETE /custom-fields/:id` takes `{confirm: true}`. It is refused (409) until the field is archived, then deletes the field and every value.
  - Audit: `custom_field.created`, `.updated` and `.deleted`.
- **Read (office users):**
  - `GET /custom-fields?target=` lists the definitions.
  - `GET /custom-fields/values?entityType=&entityId=` returns the record's fields (needs View on the record's area; client and property fields use the clients area; team fields need an administrator, like Manage team; a client outside one's assigned work, for users without the client list, is 404). Each field has:
    - `value`: the stored value, or the default;
    - `isDefault`;
    - `inherited`: true for a transferable field from an earlier step.
  - Archived fields appear only where the record has a value.
- **Fill in:** `PUT /custom-fields/values` takes `{entityType, entityId, values: {fieldId: value | null}}` and needs Edit on the record's area (team fields: administrators).
  - `null` clears a value.
  - An archived field is read-only (409), and a field that does not apply returns 400.
  - Audit: `custom_field.values_updated`.
- **Field users** get 403. Other companies' records return 404.
- **On create:** `POST /clients`, `POST /clients/:id/properties`, `POST /quotes`, `POST /jobs`, `POST /invoices` and `POST /users` (team fields) take an optional `customFields: {fieldId: value}` (at most 200).
  - The values are checked like `PUT /custom-fields/values` and written in the create transaction, after any transferred values, so a value typed on the form wins over one copied from the property or quote.
  - A refused value (wrong type, a field for another record type, an unknown or archived field) refuses the whole create, so nothing is created.
  - Audit: `custom_field.values_updated` after the record's own created entry.

## Transfer

When a record is created, transferable values are **copied** onto it and are its own from then on. Values never flow backwards, and a value already on the new record is kept.

- **Quote:** gets values from its property.
- **Job:** gets values from its property and, when converted, its quote.
- **Invoice:** gets values from its property and, when it bills one job, that job's quote and the job. This covers one-off, recurring-visit, batch and standalone invoices.
- **Precedence:** later steps win (job over quote over property).

Deleting a job, client, property or draft invoice removes its custom field values in the same transaction.

A default is not copied: it shows wherever a record has no value of its own.

## Client-facing values

Fields are internal when created.

- **Who can be client-facing:** quote and invoice fields, and transferable job fields, which reach the client on invoices.
- **Where they show:** a client-facing field with a value or default shows on the quote or invoice PDF ("Details", after the service property) and in the client portal's document view.
- **What stays internal:** internal, archived, client and property fields never leave the office.

## Web

- **Settings → Custom fields** (administrators):
  - tabs per record type with counts;
  - **Add field**: record type, value type, name, drop-down options, default, transferable;
  - **Edit**: name, added options, default, client-facing;
  - move up/down and **Archive**;
  - an **Archived** list with Unarchive and **Delete**, which needs a ticked confirmation.
- **Record cards:** client, property, quote, job and invoice pages (office users) show a **Custom fields** card. Each value appears with "from property/quote/job" when inherited and "default" when it is the default.
- **Card editing:** users who may edit the record get **Edit**, which saves only the values they changed.
- **Create forms:** new client, property, quote, job and invoice forms show a **Custom fields** box with each active field of that record type, starting on its default. Only values changed from the default are sent, so an untouched default keeps applying as a default.
- **Add a field without leaving the page:** administrators get **Add field** on record cards and **Add custom field** in create forms, for that record type only. In a form, the dialog renders in the page body and keeps its submit to itself, so it never submits the form around it.
- **Team members:** Open Fieldwork has no team member page, so team fields are filled in the **Add team member** and **Edit team member** dialogs (administrators). Editing saves the account first, then the changed field values.
- **Client portal:** shows client-facing values on quotes and invoices.

## Not supported

- Team fields in reports, and a page of its own for each team member.
- Showing a field only on the PDF or only in the client hub.
