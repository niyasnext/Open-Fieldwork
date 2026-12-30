# Custom automations

Administrators can define rules that act on quotes and invoices at a set time after an event, such as emailing the client, tagging them or archiving a quote. They work beside the built-in quote and invoice follow-ups ([reminders.md](reminders.md)). The data is `AutomationRule` and `AutomationRun` (migration 043).

## Routes (administrators only)

- `GET /api/v1/automations` returns:
  - `rules[]`: each rule's fields, its `label` ("30 days after quotes are sent", "The morning invoices are due") and `runs { done, skipped, failed, lastRunAt }`;
  - `options`: active tags, products, quote and invoice statuses, and the maximum days.
- `POST /automations` and `PATCH /automations/:id` take:

```ts
{ title, entity: 'QUOTE' | 'INVOICE', event: 'SENT' | 'APPROVED' (quotes) | 'DUE' | 'PAID' (invoices),
  timing: 'DAYS_AFTER' | 'MORNING' | 'EVENING', days: 1–90 | null (days after only),
  conditions: up to 6 of
    { type: 'STATUS', op: 'IS' | 'IS_NOT', value }   // quotes: AWAITING_RESPONSE, CHANGES_REQUESTED, APPROVED, CONVERTED, ARCHIVED; invoices: DUE, PAID
    { type: 'CLIENT_TAG', op: 'INCLUDES' | 'EXCLUDES', tagId }
    { type: 'LINE_ITEM', op: 'INCLUDES' | 'EXCLUDES', productId },
  action: { type: 'NOTIFY', subject (one line, ≤200), message (≤5000) } | { type: 'ADD_TAG', tagId (active) } | { type: 'ARCHIVE_QUOTE' } (quotes only) }
```

- Saving or editing sets `activatedAt` to now.
- Tags and products must be the company's. A line-item condition keeps the product's name.
- `POST /automations/:id/deactivate` and `/activate` switch a rule (409 when it is already in that state). Activating sets `activatedAt` to now.
- `GET /automations/:id/runs` returns the latest 50 runs, with the quote or invoice number and client.
- Office and field users get 403; another company's rules give 404. Changes are audited.

## Rules

1. **Event times:**
   - a quote's `sentAt` (sending again is a new event) or `approvedAt`;
   - an invoice's due date, taken as its company-local day (not for drafts and voided invoices);
   - an invoice's paid moment, once its status is Paid: its latest payment. Without a payment it is the latest applied deposit, or the moment it was issued when there was nothing to pay. Later changes of the invoice are not a new event.
2. **Trigger times:**
   - days after: 08:00 company time on the date that many days after the event's local date;
   - morning or evening: the first 08:00 or 19:00 at or after the event, so a quote sent at 21:00 gets the next evening.
   - Daylight-saving changes keep the wall-clock hour.
3. **No reaching back.** A rule acts only when a trigger time is after its `activatedAt` and has come. Editing, reactivating or re-saving therefore never catches up on triggers that already passed.
4. **Once per event.** Each rule acts at most once per record and event time, enforced by a unique key. A run is recorded as:
   - DONE (with `ALREADY_TAGGED` when the tag was there);
   - SKIPPED (`CONDITIONS_NOT_MET`, or `NOT_ARCHIVABLE` for a quote that can no longer be archived);
   - SKIPPED for a Notify rule on an invoice's due date, with `INVOICE_NOT_OPEN` (it is not issued or partly paid: paid already, or written off), `FOLLOW_UP_CLOSED` ([its collection follow-up is closed](invoice-closure.md)) or `REMINDERS_TURNED_OFF` (nobody it would go to accepts invoice reminders). All three are checked again just before sending: a queued message is then cancelled with the same reason. Paid-invoice rules and Add tag are unaffected;
   - FAILED (`TAG_ARCHIVED`).
   - Runs are append-only; only their outbox link is set once.
   - Each rule's check is one serializable transaction that writes the run, its action, its queued message and its audit entry together. Two workers checking at once therefore act once (the unique key refuses a second run, and a refused transaction leaves nothing behind). A check that fails records nothing and is tried again at the next check. Queued messages are delivered at least once by the outbox worker ([mail-delivery.md](mail-delivery.md)). Checked by the "two workers checking at once" case in `tests/integration/automations.test.mjs`.
5. **Conditions** all have to hold.
   - Invoice "Due" means issued or partly paid.
   - Client tags are the client's current tags.
   - A line item matches the product's name, ignoring case, because line items keep names, not products.
6. **Actions:**
   - **Notify:** the subject and message are queued to the record's billing recipients (`automation.notify`) and sent through the configured mail mode, with "About quote #N" or "About invoice #N from {company}" below. A due-date message goes only to those who have invoice reminders turned on, for the client and for each contact.
   - **Add tag:** tags the client.
   - **Archive:** archives the quote as staff archiving does. It cancels the quote's follow-ups, deletes its pipeline tasks, and is audited with no actor and the rule.
7. **The worker check** runs with the outbox worker every 5 minutes (`AUTOMATION_SWEEP_MS`), first one interval after start. It keeps running when the server clock moves back.

## Web

**Settings → Automations** lists each rule with its state, trigger and conditions, action and run counts, plus **Activity**, **Edit** and **Activate**/**Deactivate**.

The builder has:

- a title;
- **When this happens**: the trigger, days after or that morning or evening, and the days;
- **And only if**: up to six condition rows of type, comparison and value;
- **Then do this**: email the client with a subject and message, add a client tag, or archive the quote.

Changing the record type resets status conditions and actions that no longer apply.

## Not supported

- Text messages (Open Fieldwork sends no texts).
- Automations for jobs, visits and requests.
- Deleting rules (rules are deactivated instead).
