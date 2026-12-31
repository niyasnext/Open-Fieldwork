# Assessment and visit reminders

Open Fieldwork emails clients automatic and manual reminders before visits and assessments, lets clients confirm appointments from the client hub, and can notify them when an appointment is rescheduled.

Routes use `/api/v1` and cookie authentication. Office users read the settings, and an appointment's reminders with the client communications permission. Administrators change settings and send manual reminders. Field users get 403 and other companies' appointments are 404.

**Channel:** email, through the configured mail mode ([mail-delivery.md](mail-delivery.md)). In local development it is captured by the local test mailbox (Mailpit). Text reminders are not supported.

## Settings

`GET /appointment-reminder-settings` returns `{version, timeZone, visit:[rule,rule], assessment:[rule,rule], tokens, channel:'EMAIL', capabilities:{canEdit}}`.

A rule is `{slot:1|2, enabled, daysBefore:0-14, at:'APPOINTMENT_TIME'|'HH:mm', subject (one line, <=200), body (<=5000)}`.

Template variables are `company_name`, `client_name`, `appointment_type`, `appointment_date`, `appointment_time`, `end_time`, `property_address` (rendered as " at <address>" or empty) and `job_title`. Unknown variables are a 400, and so are braces that are not a variable, such as `{{Client_Name}}` or `{client_name}`. Settings saved before this check stay in force until they are edited.

Defaults are disabled: slot 1 is the day before at the appointment time, slot 2 is the same day at 08:00.

`PATCH /appointment-reminder-settings` (administrators) takes `{version, visit, assessment}` (strict). A stale version is a 409. Audit: `appointment_reminders.settings_updated`.

## Automatic reminders

The outbox worker calls `dispatchOnce`, which looks at every SCHEDULED visit and assessment that starts soon enough for an enabled reminder (at most 15 days ahead). Each appointment is handled in its own transaction: when one fails, it is logged and tried again at the next check, and the others are still reminded.

- **Due time:** for each enabled slot, `daysBefore` local days before the start, at the start's clock time or at `HH:mm`, resolved in the company time zone (DST-safe). A due time not before the start never applies.
- **When due:** a due slot that has no reminder for this start becomes an `AppointmentReminder`. It has recipients, rendered subject and body, the settings version, and an `appointment.reminder` outbox event.
- **Overdue at booking:** an overdue slot is sent right away. When several are overdue, only the latest is sent and older ones are stored as `SKIPPED/OLDER_MISSED_SLOT`.
- **No recipients:** stored as `SKIPPED/NO_ELIGIBLE_RECIPIENTS`.
- **Long or empty text:** the subject is cut at 200 characters and the message at 5,000. One that comes out empty, such as only `{{property_address}}` without an address, uses the built-in text.

**Recipients:** the client's primary address and active contacts covering the appointment's property (or no property), deduplicated. A client or contact with `appointmentRemindersEnabled=false` is excluded. Client and contact routes accept that field.

**Reschedules:**

- One reminder exists per appointment start and slot.
- A rescheduled appointment gets reminders for its new start, and the old one is never sent.
- Reminders are created when due, so settings changes apply at once without reconciliation.

**Delivery check:** before delivery the worker re-checks that the appointment is still SCHEDULED, has the same start and has not started, and drops recipients who have since opted out. Otherwise the reminder becomes `CANCELED` with `RESCHEDULED`, `APPOINTMENT_CLOSED`, `APPOINTMENT_STARTED` or `NO_ELIGIBLE_RECIPIENTS`, and the outbox event is cancelled. Delivery outcomes set `DELIVERED_LOCAL` (the local mailbox), `DELIVERED` (a mail provider) or `FAILED`. A reminder whose worker stopped during its last attempt becomes `FAILED` with `LEASE_EXPIRED_AFTER_MAX_ATTEMPTS`. Failed reminders can be retried through the communications retry route.

## Appointment views and manual reminders

`GET /visits/:id/reminders` and `GET /assessments/:id/reminders` return:

- `planned`: per slot, `dueAt`, `dueLocal` and state UPCOMING, DISABLED, NOT_BEFORE_START, NOT_SCHEDULED, or the stored state;
- current `recipients`;
- `history` (newest first);
- `clientConfirmedAt` (visits and assessments);
- `capabilities.canSendManual`.

`POST /visits/:id/reminders` and `POST /assessments/:id/reminders` (administrators) take `{subject?, body?}` templates, defaulting to reminder 1, and queue a manual reminder now for an upcoming scheduled appointment, in addition to automatic ones. A non-upcoming appointment, or one with no recipients, is a 409. Audit: `appointment.reminder_sent`.

## Portal confirmation

### Visits

`GET /portal` lists the client's visits with a date: up to 200 open visits that have not ended, soonest first, then up to 200 others (past, completed or cancelled), latest first.

`POST /portal/visits/:id/confirm` lets the client confirm an upcoming SCHEDULED visit of their own (other clients' visits are 404, others 409). Repeating keeps the first confirmation. Audit: `visit.portal_confirmed`. Portal visits and staff views show `clientConfirmedAt`.

A confirmation applies to the time the client saw, so `PATCH /visits/:id` with a new start or end clears `clientConfirmedAt`; a team-only change keeps it.

### Assessments

Clients can also confirm assessments. The time is kept in `RequestAssessment.clientConfirmedAt`; `RequestAssessment_confirmation_check` (migration 058) allows it on dated assessments only.

- **Client hub:** `GET /portal` adds `assessments`: the client's dated assessments of requests that are not archived (newest first, up to 200), as `{id, startAt, endAt, anytime, status, completedAt, clientConfirmedAt, title, property, awaitingApproval}`. They carry no instructions, team or internal ids. Unscheduled assessments are not shown.
- **Confirming:** `POST /portal/assessments/:id/confirm` confirms an upcoming SCHEDULED assessment of the client's own request.
  - **Repeats:** keep the first confirmation.
  - **Refused:** another client's assessment is 404. A past, cancelled, completed or unscheduled one is 409. A booking awaiting approval is 409 "This booking is waiting for the business to accept it".
  - **Audit:** `assessment.portal_confirmed` (no actor; the client and portal access in its metadata). The request's activity reads "Confirmed the assessment in the client portal" by "Client (client portal)".
- **Clearing:** a new time clears the confirmation, whether through `PATCH /assessments/:id` (including "Schedule later") or Reschedule & reassign. The `assessment.updated` audit records `clientConfirmationCleared`. A team change, instructions or cancelling keep it, as for visits.
- **Staff:**
  - **Assessment card:** shows "The client confirmed this time on <date>".
  - **Reminders dialog:** shows "The client confirmed this appointment on <date>".
  - **Rescheduling form:** says a new time clears it.
- **Client hub page:** a **Your assessments** section (when there are any) under the visits, with the date, time, request title and address, status, then **Confirmed**, **Awaiting approval** or **Confirm appointment**. A staff preview cannot confirm.

## Visit edits and the reschedule notice

`PATCH /visits/:id` (office users; FIELD only starts or completes assigned visits) changes one visit's time and team. The `visit.updated` audit keeps `from`/`to` times when the time changes, `assignedUserIds.from`/`to` when the team changes, and `clientConfirmationCleared` when a confirmation was removed.

The web **Edit visit** dialog and the **Reschedule assessment** dialog can then email a reschedule notice (administrators, new time still ahead; the assessment version goes through `POST /assessments/:id/reminders` and reads "Your assessment has been rescheduled"). Office users see "Administrators can email the client about a new time." The notice is a manual reminder through `POST /visits/:id/reminders` with a reschedule template, so it uses the same recipients, opt-outs and delivery checks. The prompt offers no text-message option or message preview.

## Database guard

The data is `appointmentRemindersEnabled` on clients and contacts (default true), `Visit.clientConfirmedAt`, `AppointmentReminderSettings` and `AppointmentReminder`. SQL-only invariants (migration 017, with the states in 095):

- **Scope keys:** company/visit, company/assessment, company/outbox and company/sender keys.
- `AppointmentReminder_record_check`:
  - the kind matches its target;
  - the state vocabulary is fixed;
  - automatic reminders use slots 1-2 with a due time and settings version; manual ones use slot 0 with a sender;
  - queued, delivered and failed reminders have an outbox event;
  - message bounds hold.
- Partial unique keys: one automatic reminder per visit or assessment, slot and start.
- `AppointmentReminder_append_only_guard`:
  - only the state and reason change, forward only (queued to delivered, failed or cancelled; failed to queued or cancelled);
  - delivered, cancelled and skipped reminders are final;
  - rows are never deleted.

## Not supported

Text reminders, a reschedule notice sent by office users who are not administrators, and a preview of the notice.
