# Request activity history

A request's History panel shows what changed on the request and its on-site assessment, who changed it and when, newest first, with the previous value beside the updated one for field-level changes, and filters for team member, type and date range.

## Recording

There is no separate table: the feed reads `AuditLog` rows for the request and its assessment. Those rows carry `changes: [{field, before, after}]` with only the fields that changed (`fieldChanges` in `apps/api/src/crm/request-activity.ts`).

| Action                                                                | Recorded changes                                                                                                                                                                       |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request.created`                                                     | title, property (name · address), requested service date (company-local date), status New                                                                                              |
| `request.updated`                                                     | title, description, property, requested service date                                                                                                                                   |
| `request.archive`                                                     | status → Archived; `cancelledAssessments` when an open assessment was cancelled with it                                                                                                |
| `request.converted`                                                   | status → Converted, and the new quote or job number; `target`, `targetId` and `number`                                                                                                 |
| `assessment.scheduled`                                                | schedule, team (names), instructions, request status → Assessment scheduled                                                                                                            |
| `assessment.updated`                                                  | schedule, team, instructions, assessment status and request status, before and after (rescheduling, reassigning, starting, completing, cancelling)                                     |
| `note.created`, `note.updated`, `note.deleted` (notes on the request) | the note's text (`note`), whether it shows on related work (`noteLinked`) and whether it is pinned (`notePinned`, client notes only), before and after; a deletion keeps the last text |

These entries carry no field changes, only a summary:

| Action                                                 | Shown as                                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `request.portal_created`                               | Submitted the request in the client portal (type Created)                                      |
| `request.submitted_online`                             | Submitted the request online (type Created): a public form                                     |
| `request.booked_online`                                | Booked online (type Created): a public form with online booking                                |
| `assessment.portal_confirmed`                          | Confirmed the assessment in the client portal                                                  |
| `appointment.reminder_sent`                            | Sent an assessment reminder                                                                    |
| `checklist.completion_override`                        | Completed the assessment without its required forms                                            |
| `note.file_removed`, `note.files_exported`             | Removed a file from a note; Exported a note's files                                            |
| `request.booking_accepted`, `request.booking_declined` | The last part of the action's name, such as "Booking accepted" (any other action reads so too) |

- **Snapshots:** values are stored as they read at the time (property label, team names), so later renames do not rewrite history.
- **Schedules:** `{startAt, endAt}`, or `{anytime: date}`; null when unscheduled.
- **Client and online entries:** entries made in the client hub or by an online form have no actor.
- **Entries without field values:** an update entry without `changes` in its metadata carries a note that the values were not recorded.
- **Notes:** the feed includes the entries of the request's own notes, deleted ones too (a note on the client that shows on the request as a linked note is the client's history, not the request's).

## API

`GET /requests/:id/activity?actorId=&type=created|updated|deleted&from=YYYY-MM-DD&to=YYYY-MM-DD`

- **Access:** office users with requests View; field users get 403, and another company's request returns 404.
- **Response:** `{actors, items}`:
  - `actors` lists the team members who appear in the date range, for the Team filter;
  - each item has `{id, at, action, subject (request|assessment|note), type, summary, actor|null, by, changes, notes}`, newest first (at most 500).
- **Labels:** `by` is the team member's name, "Client (client portal)" for a portal request, or "Open Fieldwork" for system entries.
- **Types:** creating the request (in the app, the client portal, a public form or an online booking), its assessment or a note is `created`; deleting a note is `deleted`; everything else is `updated`. A request or its assessment is never deleted (archiving and cancelling are updates), so `deleted` lists deleted notes.
- **Summaries for notes:** "Added a note", "Changed a note" and "Deleted a note"; the changes read Note, Related work and Pin.
- **Dates:** `from`/`to` are inclusive company-local dates. A backwards range, an unknown type, an invalid date or an unknown parameter returns 400.

## Web

- **History button:** request pages show **History** (labeled "Request activity history") beside the conversion buttons for office users.
- **Panel:** it opens an **Activity** panel on the right, a modal `<dialog>`: Escape or the close button closes it and focus returns to the button.
- **Filters:** Team (All team members and the people in the feed), Type (All types, Created, Updated, Deleted), From and To, plus Clear filters.
- **Entries:**
  - each shows the summary, type, who and when;
  - field changes show the previous value struck through (an empty one in italics as "None", "Not scheduled" or "Unassigned"), an arrow, and the new value;
  - created entries show only their first values, and a deleted note its last text.
- **Empty and error states:** "No activity yet", "No activity matches these filters", and "The start date is after the end date."

## Not supported

- Notes on the client or other records shown on the request as linked notes (they keep their own record's history).
- History for the quote or job a request became (those keep their own audit entries).
- Going back further than the newest 500 entries, except by date range.
