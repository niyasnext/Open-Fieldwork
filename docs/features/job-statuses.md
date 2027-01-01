# Job statuses, close, reopen and create similar

Jobs show a derived status that tells staff what needs attention (late, today, upcoming, unscheduled, action required, requires invoicing, archived). This document covers that status, closing and reopening jobs, create similar, deleting jobs and visits, key metrics and list sorting.

## Displayed status

Job lists and details add `displayStatus` (`apps/api/src/work/job-status.ts`), derived in the company time zone.

| displayStatus        | When                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------- |
| `LATE`               | Active, and an open visit's scheduled date has passed (from the next local day).        |
| `TODAY`              | Active, and an open visit's days include today, including one that ended earlier today. |
| `UPCOMING`           | Active, and an open visit starts on a later day.                                        |
| `UNSCHEDULED`        | Active, and its only open visits have no date.                                          |
| `ACTION_REQUIRED`    | Active with no upcoming, today or unscheduled visits: schedule more or close.           |
| `REQUIRES_INVOICING` | Closed, with an open invoicing reminder due today or earlier.                           |
| `ARCHIVED`           | Closed, with nothing left to invoice.                                                   |

The badge picks the first that applies (Late before Today before Upcoming before Unscheduled). An active job that needs invoicing keeps its work status; the list adds `requiresInvoicing` and the detail keeps `invoicing.requiresInvoicing` for the separate "Requires invoicing" flag.

`GET /jobs?status=` (office) takes `ACTIVE`, any displayStatus, `ENDING_SOON`, and `type=ONE_OFF|RECURRING`. Filters overlap: a late job with a future visit is also Upcoming, and Active covers every open job. A unit test checks the filters against the displayed status. Unknown values return 400.

## Close job

`POST /jobs/:id/complete` (jobs Edit) takes `{dueVisits?: "COMPLETE" | "CANCEL", laterVisits?: "CANCEL"}`.

- **Due** open visits have started, or are scheduled today or earlier; **later** ones are scheduled after today or have no date.
- If either group exists without a choice, the response is 409 `{code: "JOB_HAS_OPEN_VISITS", dueVisits, laterVisits}`.
- **Due visits:** completing them records the closer and time (a missing required checklist is recorded as an override) and runs per-visit invoicing; cancelling them is allowed too.
- **Later visits** are cancelled, which keeps them in the history. Cancelling visits, due or later, needs the schedule level "Edit and delete everyone's schedule" (`DELETE_ALL`).
- The job audit lists completed and cancelled visit ids. Closing again returns the closed job.
- The close creates an invoicing reminder, so the job shows Requires invoicing until it is invoiced, then Archived.

## Reopen job

`POST /jobs/:id/reopen` (jobs Edit): a closed job becomes active (completion time cleared, audited `job.reopened`); repeating on an active job changes nothing. Visits, invoices and invoicing reminders stay as they are, so a reminder from the close still prompts invoicing the work done so far.

**Closing again.** Each close follows the close rule (the invoicing plan still decides whether a reminder is needed, so a one-off job with an invoice gets none):

- **An earlier close reminder is still open:** it keeps prompting, and the close adds nothing.
- **Otherwise:** the first close's reminder has the key "job-close", and a later close's is keyed `job-close:<close time>`. So closing the same closed job twice adds nothing, while each close after a reopen can be reminded, even if the earlier reminder was dismissed.

Test: `tests/integration/job-statuses.test.mjs` covers close, dismiss (archived), reopen, more work, close (Requires invoicing again, a second reminder), close again (nothing added), reopen with that reminder open, close (no third reminder), invoice (archived), then reopen and close (an invoiced one-off job stays archived).

## Create similar job

`POST /jobs/:id/similar` (jobs Edit and Show pricing) takes `{clientId?, propertyId?}`.

- **Copied** into a new active job: title, line items with prices and costs, tax snapshot, discount, salesperson and attached checklists (active templates, current revision), plus the company's automatic checklists and the default invoicing plan.
- **Not copied:** the description (instructions), visits, times, invoices and the recurrence. A recurring source needs its new schedule set again.
- **Client:** defaults to the same client and property. Choosing another client clears the property unless one of that client's properties is given.
- Audited as `job.created` with `similarTo`.

## Delete job

Open Fieldwork keeps financial, labour, communication and field records. So a job can be deleted only while nothing is recorded against it; otherwise it is closed instead.

`DELETE /jobs/:id` (body `{}`; jobs Delete level, office users and administrators):

- **Refused** with 409 `{code: "JOB_HAS_RECORDS", blockers, message}` when the job has any of the following. The message lists them, for example "This job has 1 invoice and 1 started or completed visit, so it cannot be deleted. Close it instead to keep its records."
  - invoices (voided ones included);
  - time entries, or expenses;
  - started or completed visits;
  - appointment reminders, or client-confirmed visits;
  - files, including files on the job's notes;
  - completed checklists (submitted, with images or signatures, or emailed) and completed task items;
  - client signatures, chemical treatment records, or job follow-up emails.
- **Otherwise removed in one transaction:** the job and its line items; its scheduled, unscheduled and cancelled visits with their teams and prices; notes; unanswered forms and form bindings; custom field values; the invoicing plan and open invoicing reminders.
- **Kept:** a source quote stays Converted (its page notes that the job was deleted), and a source request stays Converted (converting it again returns 409 "The job created from this request was deleted").
- **Audit:** `job.deleted` with the number, title, client, quote, total, type and the counts removed.
- **Response:** `{id, number, deleted: true}`; a second delete returns 404.

The job page offers **Delete** to users with the jobs Delete level. The dialog says what is removed and which jobs must be closed instead, shows the server refusal, and on success returns to Jobs with "Job #n deleted.".

## Job type

A job is one-off or recurring. It becomes recurring only through `POST /jobs/:id/recurrence`, while it has no visits and no invoices, and it cannot become one-off again.

- A one-off job with visits cannot become recurring (409 "Create recurring schedules before adding individual visits").
- An invoiced job cannot become recurring (409).
- Creating a different series on a recurring job gets 409 "This job already has a different recurrence series". Change the series with `PUT /jobs/:id/recurrence` ([visit-scheduling.md](visit-scheduling.md#repeating-schedules)).
- `GET /jobs?type=` lists each job under one type. `tests/integration/similar-quotes.test.mjs` covers all of this.

## Ending within 30 days, key metrics and deleting a visit

- **Ending within 30 days:**
  - **Which jobs:** an active job whose open visits all have dates, with the last of them ending between today and 30 days from today (company time zone).
  - **Not ending:** a job with only late visits is Late, and one with a placeholder still has undated work.
  - **Where it shows:** `GET /jobs` rows carry `endingSoon`, and `GET /jobs?status=ENDING_SOON` filters by it. It is a filter, not a displayed status.
- **Key metrics:** `GET /jobs/metrics` (office users; field users get 403) returns:
  - `overview`: job counts for Active, Ending within 30 days, Late, Today, Upcoming, Unscheduled, Action required and Requires invoicing. They overlap like the list filters, so one job can be both Late and Action required.
  - `recentVisits`: visits dated in the 30 days before today that were not cancelled, as `{count, valueCents}`.
  - `scheduledVisits`: open visits dated from today through the next 29 days, as `{count, valueCents}`.
  - `windowDays`.
  - **A visit's value**, before tax and discounts:
    - a job billed per visit uses the visit's own priced lines;
    - any other job spreads its line total evenly over its visits that are not cancelled (the first visits take leftover cents), so a job adds up to its total once.
  - Values are removed for office users without Show pricing.
- **Delete a visit:**
  - **Route and access:** `DELETE /visits/:id`, for administrators and office users with "Edit and delete everyone's schedule".
  - **Policy, as for jobs:** a visit with nothing recorded against it is deleted with its team, prices, unanswered forms and open invoicing reminders. The job and its other visits are unchanged, and the deletion is audited as `visit.deleted`.
  - **Refused:** otherwise 409 `VISIT_HAS_RECORDS` names what blocks it ("This visit has 1 appointment reminder, so it cannot be deleted. Cancel it instead to keep its records."). Blockers are a start or completion, time entries, appointment reminders, a client confirmation, invoices, completed checklists and resolved invoicing reminders.

## Web

- The jobs list shows status badges.
- Office users also see the key metrics above the list:
  - a row of status counts, which filter the list (pressed while chosen);
  - Recent visits (last 30 days) and Visits scheduled (next 30 days), each a value with its visit count, or the count alone without Show pricing.
  - The status filter lists Active, Ending within 30 days, Late, Today, Upcoming, Unscheduled, Action required, Requires invoicing and Archived.
- The visit editor has **Delete visit**, which asks first ("Delete this visit?") and shows the server's refusal if the visit has records.
- The job page shows the visits first, except for the address and the way to reach the client. It offers Close job (with a dialog listing open visits and the completed/cancelled choice), Reopen job for closed jobs, and under **More** Create similar (client and property choice) and Delete.

## Sorting the list

The jobs list loads up to 500 jobs and sorts them in the browser (`apps/web/lib/job-status.ts` `sortJobs`):

- **Newest first** (the default).
- **Client (A–Z):** case-insensitive.
- **Job number:** high to low, or low to high.
- **Next visit:** the soonest open visit that has not ended, including one under way. Jobs with none come last.
- **Status:** Late, Today, Upcoming, Unscheduled, Action required, Requires invoicing, Archived.
- **Total (high to low):** offered only with Show pricing.

Ties keep the newest first, and the sort applies after the status filter and search.

## Related

- Job signatures and the signed job PDF: [job-signatures.md](job-signatures.md).
- Follow-up emails: [job-follow-ups.md](job-follow-ups.md).
- Job costs: [job-costing.md](job-costing.md).
