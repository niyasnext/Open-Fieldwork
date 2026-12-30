# Visit scheduling

How visits are scheduled, moved, repeated and shown: anytime and unscheduled visits, moving and batch scheduling, repeating series, the schedule views (unscheduled drawer, map drawer, time grid, month view), bulk reschedule and reassign, team notices and reminders, and Find a time with drive time.

## Data

- **Nullable dates:** `Visit.startAt` and `endAt` are nullable; both are null for an unscheduled visit.
- **`Visit.anytime`:** default false. An anytime visit spans its local day: midnight to midnight in the company time zone, 23-25 hours across daylight-saving changes. Where a change skips midnight, the day starts at its first moment (usually 01:00).
- **`Visit.completedById`:** who completed the visit; null when that was not recorded.

SQL checks (migration 022; guard `tests/migrations/visit-scheduling.mjs`):

| Constraint                      | Rule                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `Visit_schedule_check`          | Start and end are both set or both empty. An anytime visit has a date. A dateless visit is SCHEDULED or CANCELLED. |
| `Visit_anytime_day_check`       | An anytime visit lasts 23-25 hours.                                                                                |
| `Visit_completed_by_check`      | Only completed visits name who completed them.                                                                     |
| `Visit_completed_by_scope_fkey` | The completing user belongs to the visit's company.                                                                |

A partial index `Visit_unscheduled_idx` serves the unscheduled list.

## Schedule fields

`POST /jobs/:id/visits` and `PATCH /visits/:id` accept:

| Kind        | Body                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------- |
| Timed       | `{startAt, endAt}`, optionally with `schedule: "TIMED"`. On PATCH a timed visit may change only one of the two. |
| Anytime     | `{date: "YYYY-MM-DD"}`, optionally with `schedule: "ANYTIME"`.                                                  |
| Unscheduled | `{schedule: "UNSCHEDULED"}`                                                                                     |

Mixed or missing fields give 400, for example a date together with times, an anytime visit without a date, or an unscheduled visit with a date.

Rules:

- **Conflicts:** only timed visits get the duration limit (seven days) and the team conflict checks. Anytime visits are excluded from conflict searches for timed visits and assessments.
- **Unscheduled visits:** they cannot be started or completed (409 "Schedule this visit before starting or completing it"). A visit in progress cannot be unscheduled (409).
- **Job completion:** completing a job refuses while any visit is SCHEDULED or IN_PROGRESS, which includes unscheduled placeholders.
- **Completion:** sets `completedAt` and `completedById`. Visit and job detail responses include `completedBy: {id, name}`.
- **Audit:**
  - `visit.created` records `{schedule}`.
  - On a schedule change, `visit.updated` records `from` and `to` as `{startAt, endAt}`, `{anytime: "YYYY-MM-DD"}` or `null` (unscheduled).
- **Client confirmation:** a schedule change clears it.

`DELETE /visits/:id` deletes a visit with nothing recorded against it, for people who may delete everyone's schedule. The rules are in [job-statuses.md](job-statuses.md#ending-within-30-days-key-metrics-and-deleting-a-visit).

## Several visits at once

`POST /jobs/:id/visits/batch` with `{visits: [visit fields + assignedUserIds] (1-20)}` needs the same permission as single scheduling.

- The visits may be timed, anytime or unscheduled, on any dates.
- All are created or none. An error names the visit, for example "Visit 2: An assigned team member is already scheduled at this time", with `visitIndex`.
- The response is `{visits}`.

## Moving several visits

`POST /jobs/:id/visits/move` with `{moves: [{visitId, date: 'YYYY-MM-DD'}] (1-100)}` needs schedule editing (office users only). It answers `{moved, visits}`; `moved` counts the visits whose times changed.

- **Jobs:** active one-off jobs only. A recurring job's visits are edited one at a time (409).
- **Visits:** scheduled visits of that job with a date. Started, completed, cancelled and unscheduled visits give 409; another job's visit gives 404; a visit named twice gives 400.
- **Dates:** company-local dates, today or later (400 before today).
- **Times:** a timed visit keeps its local start time and its length on the new date, also across a daylight-saving change (a skipped clock time lands just after the change). An anytime visit stays the whole of its new day. Team, instructions and checklists stay.
- **Conflicts:** new times are checked against appointments that stay where they are (visits and assessments of the same team members) and among the moved visits, so two visits can swap dates. One conflict refuses the whole move (409 with `conflictingVisitId` or `conflictingAssessmentId` and `visitId`).
- **Side effects:** as for a single reschedule, a client confirmation is cleared and appointment reminders follow the new start. Each visit records `visit.updated` with its before and after schedule and `movedWithJob: true`, and the job records `job.visits_moved` with each visit's from and to dates.

## Updating future visits

`PATCH /visits/:id` with `applyToFuture: true` also gives the job's later visits the edited visit's new time of day and team. The response adds `updatedFuture`, the number of later visits that changed.

- **Later visits** are SCHEDULED visits of the same job whose start is after the edited visit's original start. Started, completed and cancelled visits, and unscheduled placeholders, keep their own schedule and team.
- **Time of day:** each later visit keeps its own date and takes the new local start time and length, as when moving visits, including across daylight-saving changes. An anytime edit makes them anytime on their days.
- **Team:** the people chosen (and crews, see [crews.md](crews.md)) replace each later visit's team. The visit form needs the team list for this. While the list has not loaded, saving a single visit, assessment or task leaves its team as it is.
- **Refusals:** an unscheduled visit, or an edit that unschedules this one, gives 409. A request with a status change, or with nothing to carry forward, gives 400.
- **Conflicts:** a conflict on any later visit refuses the whole edit with 409 "The visit on <date>: ..." and its `visitId`.
- **Side effects:** confirmations for moved times are cleared. Each changed visit records `visit.updated` with `appliedFrom`.

`PATCH /visits/:id/pricing` (recurring jobs) accepts `applyToFuture: true` too. It gives the same items and tax to later SCHEDULED, unbilled visits of the job, each marked as custom-priced, and returns `updatedFuture`.

## Repeating schedules

Code: `apps/api/src/scheduling/repeat-rule.ts` (pure dates), `apps/api/src/scheduling/series.ts`, `apps/api/src/scheduling/recurrence.module.ts`. The series is stored in `Job.recurringRule` (JSON): `{version: 2, startDate, startTime, endTime, repeat, ends, assignedUserIds, timeZone, billingMode, changedFrom?}`.

**Pattern:**

- **Times:** `startDate` (a local date), and `startTime` and `endTime` ("HH:MM", end after start on the same day), or neither for anytime visits.
- **Repeat:** `repeat` is one of:
  - `{every: "DAY", interval}`;
  - `{every: "WEEK", interval, weekdays: [0-6]}` (weeks run Sunday to Saturday; the start's week is the first);
  - `{every: "MONTH", interval, monthDays: [1-31 | "LAST"]}`;
  - `{every: "MONTH", interval, monthWeekdays: [{week: 1-4, weekday}]}` (the 1st to 4th occurrence of a weekday);
  - `{every: "YEAR", interval}` (the start's month and day);
  - `{every: "AS_NEEDED"}`: no dates and no `ends` ("An as-needed series has no end"). The job stays recurring, with no month-end plan made, and visits are added one at a time. Changing to a pattern replaces upcoming untouched visits as any change does, and changing back to as needed removes them. Every other repeat needs `ends` ("Choose when the series ends").
  - `interval` is 1-99, and each day appears once.
- **Ends:** `ends` is `{after, unit: DAYS|WEEKS|MONTHS|YEARS}` (dates before the same date that long after the start; for example 6 months gives 26 weekly, 182 daily, 13 two-weekly or 6 monthly visits) or `{on}`.
- **First visit:** the first chosen day on or after the start.
- **Edge rules:** "Ends on" includes that date; a day a month does not have is skipped ("LAST" is the month's end); 29 February falls on the 28th in other years; a series ends within 5 years and makes at most 366 visits ("This schedule makes more than 366 visits; choose an earlier end"); a clock time that daylight saving skips or repeats fails naming the date.

**Routes** (office users with job editing and everyone's schedule, as creating a series):

- **Create:** `POST /jobs/:id/recurrence` takes the pattern with `assignedUserIds` and `crewIds`.
  - **Conditions:** the job must be active, without visits, invoices or a payment schedule.
  - **Visits:** they take the job's line items and the team; checklists attach as for any visit. The default month-end invoicing plan follows the first and last visits.
  - **Audit:** `job.recurrence_created` with `repeat`, `ends` and `visits`.
  - **Repeats and refusals:** the same series again returns it; a different one is 409. A pattern without visits is 400 "This schedule has no visits; check the start date, the days and the end".
  - **Simple body:** `frequency` WEEKLY|BIWEEKLY|MONTHLY and `occurrences` 2-52 also work. When such a series is changed later, a monthly one from the 31st continues on the last day of each month; one from the 29th or 30th keeps that day and skips a February without it.
- **Quick reference:** `POST /jobs/:id/recurrence/preview` takes the pattern (and `from` for a change) and returns `{description, visits, tooMany, first, last, replaces, kept}`, saving nothing. For a recurring job it previews a change: `from`, the visits it would make, how many it replaces and the visits it keeps with their reasons.
- **Change:** `PUT /jobs/:id/recurrence` takes the pattern, the team, `from` (a local date, today or later, today by default) and `confirmReplace`.
  - **Replaced:** visits of the job dated `from` or later that are SCHEDULED with nothing recorded on them are replaced by the pattern's dates from `from`, with the job's current line items and the given team. Changes made to them on their own (time, team, prices) are lost.
  - **Kept:** a visit that was started, completed or cancelled, or has a time entry, an appointment reminder, a client confirmation, an invoice, an answered checklist or a resolved invoicing reminder, is kept. The pattern skips its date, so a cancelled date stays skipped. Unscheduled visits are left alone.
  - **Confirmation:** replacing any visit needs `confirmReplace: true`; otherwise 409 with `code: "SERIES_REPLACES_VISITS"` and `replaces`.
  - **All or none:** a conflict refuses the whole change with 409 "<date>: An assigned team member is already scheduled at this time".
  - **Clean-up and audit:** replaced visits go as deleting them would (their unanswered checklists and open invoicing reminders with them). Audited `job.recurrence_changed` with `from`, `before` and `after` descriptions, `ends` and the counts `removed`, `created` and `kept`. The response has the rule, the counts, the kept visits and the visits.
  - **Refusals:** a job without a series or not active is 409.
  - **Invoicing plan:** a plan set under Invoicing (EXPLICIT) stays as chosen. The month-end plan made with the series (origin DEFAULT) follows the new last visit: a shorter series cancels its open, unedited month-end reminders after the new last month (`SERIES_CHANGED`); a longer one adds the months after the old end, on a new plan version when a month had been cancelled before. Past months are never added back. The response adds `invoicing` (`{endDate: {from, to}, canceled, created}` or null) and the audit adds `invoicingPlanEnd`.
- **Reading:** `GET /jobs/:id/recurrence` returns `series` (the pattern; field users get no team, here and in the job's `recurrence` and `recurringRule`) and `description` ("Weekly on Mondays and Wednesdays").

**Web:**

- **Schedule a visit:** offers **One-off | Recurring**. Recurring has Start date, Start time, End time, Anytime, **Repeats** (Daily, Weekly on <day>, Every 2 weeks on <day>, Monthly on the <nth> or "on the last day" for a month-end start, Custom schedule..., As needed – add visits yourself) and **Ends after** [6] [Months] or **Ends on**.
- **Custom schedule:** "Every [n] [Day|Week|Month|Year]" with weekday buttons, a "Day of month" grid (1-31 and Last day) or a "Day of week" grid (1st-4th rows), opening on the repeat chosen before it.
- **As needed:** hides the times and the end, says no visits are made now, and saves with **Set up recurring job**; the Visits card reads "As needed · visits added when needed".
- **Quick reference:** a line under the fields counts the visits ("26 visits · Oct 18, 2026 - Apr 11, 2027 · Weekly on Sundays") or says what is wrong.
- **Visits card:** recurring jobs describe the schedule ("Weekly on Fridays · until Dec 31, 2026 · manual invoicing") and offer **Change schedule** (from a chosen date, today by default).
- **From a visit:** a scheduled visit's Edit dialog on the job page links to "change the repeating schedule from this visit", which starts the pattern on its date and keeps the series' last date.
- **Change dialog:** a warning ("This replaces 14 upcoming visits from Nov 16, 2026. Changes made to them on their own (time, team, prices) are lost.", and the visits kept) needs **I understand** before **Update schedule**.

Tests: `apps/api/src/scheduling/repeat-rule.test.ts`, `apps/web/tests/recurrence.test.cjs`, `tests/integration/repeating-schedules.test.mjs`.

Not supported: choosing which visits to keep when a series changes.

## Lists

`GET /visits`:

- With `from`/`to`, it returns dated visits overlapping the range, including anytime visits.
- With `unscheduled=true`, it returns SCHEDULED visits without a date, oldest first. Field users see their assigned ones. Combining it with `from`/`to` gives 400.
- An answer holds at most 500 visits. The `X-Total-Count` header has the number of all matching visits; `limit` (1-500) and `offset` read the others. The schedule loads every page, so no visit is left out. `GET /assessments` works the same way.
- Job and visit lists order unscheduled visits last.

## Unscheduled drawer

The schedule shows unscheduled work in a drawer beside the calendar.

- **Opening:** an **Unscheduled** button with a count opens and closes it. It is open while anything waits, until the viewer closes it (remembered on that device). On narrow screens it sits above the calendar.
- **Contents:** job visits and, for staff, assessments without a date, each with client, date added, team (or "Unassigned"), the job's value for people who see prices, and **Schedule**.
- **Crew filter:** with a crew chosen, `GET /visits?unscheduled=true&crewId=...` (and the assessments list) returns that crew's work and everything unassigned, so unassigned work is never hidden.
- **Sort** (remembered per viewer):
  - Date added: oldest first.
  - Client name: ignoring case and accents.
  - Value: the job's total, highest first. It is offered only to people who see prices; `job.totalCents` is in unscheduled lists for staff and removed without Show pricing.
  - Manual order: the company's shared order (`Visit.queuePosition`, migration 048), with visits not yet placed following, oldest first.
- **Changing the manual order:** people who edit the schedule drag visits or use the arrow buttons.
  - `PUT /visits/unscheduled-order {visitIds}` saves it. Listed visits (at most 500) take places 0, 1, 2 ..., and other unscheduled visits leave the order. With more than 500 waiting, the drawer saves the first 500.
  - Unknown visits are 404; dated or not-SCHEDULED visits are 409. It is audited as `visit.unscheduled_reordered`.
  - While a crew filter hides some visits, the order cannot be changed (it would drop the hidden ones).
- **Leaving the order:** a visit leaves it when it gets a date, is cancelled or is completed (database trigger). The database refuses a place for any visit that is not unscheduled and SCHEDULED, or one outside 0-9999.

## Map drawer

A drawer with a map of the appointments in the current day, week or month, colored by team member, which also shows unscheduled visits while the unscheduled drawer is open. It uses the maps boundary ([maps.md](maps.md)).

- **Offered** when maps are set up (`GET /maps/config` configured): a **Map** button beside Unscheduled opens and closes it, remembered on that device. With maps off there is no button.
- **Placement:** both drawers stack in one column beside the calendar; on narrow screens they sit above it.
- **What it shows:**
  - the appointments the calendar shows (its period, crew, type and status filters apply), cancelled ones left out;
  - while the unscheduled drawer is open, the unscheduled visits too.
    Each pin is the property's (`job.property` or `request.property` in the lists, which carry `latitude`, `longitude` and `locationSource`). Appointments without a pin are counted, with a pointer to the property page.
- **Colors:** each team member in view gets one from a fixed palette in name order, by the first assignee by name. Unassigned work is grey and unscheduled visits amber, with a legend.
- **List:** under the map, each appointment's time, title and client, with its color and person. It opens the job or request; with client name and address only it does not, since those pages are closed to them. Pointing at a row, or focusing it, picks out its pin: larger and on top, the others faded.
- **Who:** everyone who sees the schedule. Field users see their own visits. A user with client name and address only sees their assigned visits, whose service address includes its pin.
- **Map:** Google Maps with the operator's browser key, or a labeled test grid in fake mode. Pins at one address stack; the list shows each one.
- **Check:** `apps/web/tests/schedule-map.test.cjs`; `tests/integration/maps.test.mjs` (appointments carry their pins, for staff and field users); the authorization sweep (the restricted visit shape).
- **Not supported:** choosing appointments from the map or from the calendar's own cards.

## Calendar drag and drop and date ranges

Web only; the moves use `PATCH /visits/:id` and the ranges use `POST /jobs/:id/visits/batch`, with their existing checks.

- **Who can drag:** people who edit the schedule can drag scheduled visits (not started, completed or cancelled ones) in the week, day and month views.
  - Drag to another day: the visit keeps its local times; an anytime visit stays anytime.
  - Drag from the unscheduled drawer onto a day: the visit starts at 9:00-10:00 that day, to adjust before saving.
  - Drag a dated visit onto the drawer: it loses its date and time.
- **Confirming:** every drop opens the visit editor with the new day (or "Schedule later") filled in and a note ("Moving this visit to Sunday, Oct 18. Check the time, then save."). Saving there is the confirmation, so conflicts, reminders and the administrator's client notice work as for any edit.
- **Highlights:** the target day or drawer shows a green dashed outline. **Edit** and **Schedule** remain for keyboards and touch.
- **Continuous range:** in Schedule a visit, **More dates** offers **Custom select** (chosen dates) or **Continuous range**. "Every day through" a last day adds one visit a day after the first visit's date through that day, 20 visits in all at most. Each visit has the same times (or anytime) and team.

**Reminders:**

- **Anytime visits:** "at the appointment time" means 08:00 of the visit's day, and reminders may send until the day ends. The `appointment_time` variable reads "any time" and `end_time` reads "the end of the day". `GET /visits/:id/reminders` includes `anytime`.
- **Unscheduled visits:** they have no reminders (409 on the detail and manual send). A queued reminder is cancelled as RESCHEDULED if its visit becomes unscheduled.

**Portal:**

- Unscheduled visits are hidden. Anytime visits carry `anytime: true`.
- A client can confirm an anytime visit until its day ends.

**Billing and checklists:**

- Per-visit and period billing, batch invoicing and invoicing reminders consider dated visits only. Unscheduled visits are never billed.
- Checklist PDFs for an unscheduled visit read "Not yet scheduled".

## Time grid

Web only, apart from `GET /auth/me` returning the company's `businessHours`.

- **Grid:** the Week and Day views show an hour scale, an **All day** row and a column per day.
  - **Hours:** they run from the earliest opening to the latest closing of the days shown (08:00-17:00 without business hours), widened to every timed appointment.
  - **Placement:** timed visits, assessments, tasks and events sit at their company-local start, as tall as they last (at least a quarter hour; an appointment past midnight stops at the day's end).
  - **Business hours:** hours outside them, and closed days, are muted.
  - **Overlaps:** overlapping appointments share the column side by side (nested layout).
  - **All day row:** anytime appointments, tasks without a time and internal invoicing reminders.
- **Moving to a time:** a visit dragged onto a time moves there on the quarter hour, keeping its length (an anytime visit takes an hour; it ends by midnight). A line shows the time while dragging.
- **All day row drops:** a visit dropped on the All day row becomes anytime on that day.
- **Resizing:** a scheduled visit's bottom edge drags to a new end on the quarter hour, at least a quarter hour after the start.
- **Keyboard resizing:** each visit's end edge is a slider named for the visit ("End time of visit Hedge trim starting 10:00 AM"); the arrow keys move the end a quarter hour, Page Up and Page Down an hour, Home to the shortest and End to midnight, Enter opens the same Edit visit confirmation as dragging, and Escape or leaving the edge puts it back.
- **Touch:** on touch screens (coarse pointer) the edge is 16 px instead of 7 px and keeps `touch-action: none`; a real finger drag is not verified.
- **Confirming:** each move or resize opens the visit editor with the new times and a note ("Changing this visit to end at 12:00. Check the time, then save."), so saving is the confirmation. Conflicts, reminders and the client notice work as for any edit.
- **Who:** people who edit everyone's schedule, not while choosing appointments for Reschedule & reassign. Only visits move or resize; assessments, tasks and events open their details.
- **Width:** on narrow screens the week scrolls sideways inside its card, with the hours always in view. It opens with today in view, and **Today** returns there. The Day view is one column.
- **Tests:** `apps/web/tests/calendar-time.test.cjs`.

**Schedule settings** (migration 080): these settings are specific to the signed-in account and do not change how teammates view the schedule. They are available to all users.

- **Data:** `User.scheduleSettings` (JSON, null = the defaults) holds `appointmentLayout` (NESTED|STACKED), `completedStyle` (GRAYED|STRIKETHROUGH), `dayOrientation` (VERTICAL|HORIZONTAL) and `showWeekends` (boolean), all four or none (`User_schedule_settings_check`).
- **Routes:** `GET /schedule-settings` returns the signed-in person's settings (the defaults until saved: nested, grayed out, vertical, weekends shown). `PUT /schedule-settings` saves all four (400 for anything else) for that person only. Every role uses them, field users included. Changes are not recorded in the activity log.
- **Web:** a **Schedule settings** button (gear) in the schedule toolbar opens the four choices.
  - **Stacked:** the Week view's overlapping appointments take the full width, each later one indented on top.
  - **Strikethrough:** completed appointments keep their colors with the title struck through, instead of graying out.
  - **Horizontal:** the Day view lays the day out as a timeline (hours across, an Anytime column, overlapping appointments in lanes), where a visit's right edge resizes it and drops follow the time across.
  - **Show weekends off:** Saturday and Sunday leave the Week and Month views and the weekdays widen; the Day and List views are unchanged.
- **Tests:** `tests/migrations/schedule-settings.mjs`, `tests/integration/schedule-settings.test.mjs`, `apps/web/tests/calendar-time.test.cjs`.

## Month view

The schedule's view switch reads **Week**, **Day**, **Month** and **List**.

- **Grid:** Month shows the whole weeks that cover the month, starting on the company's first day of the week (time settings, Monday by default): 5 or 6 rows, or 4 for a February that starts on that day. Days outside the month are greyed and today is highlighted. The heading names the month.
- **Items:** each day lists up to three items (visits, assessments, tasks and internal invoicing reminders, after the type, status and crew filters) as one-line entries with the time and title, then "+2 more".
- **Opening a day:** choosing the date or "+N more" opens that day in the Day view.
- **Navigation:** the arrows move a month at a time, landing on the first so short months never skip.
- **Drag and drop:** visits can be dragged onto a day, which opens the visit editor with the new day.
- **Phone width:** cells show how many items a day has instead of the entries.
- **Data:** the month's items come from the same visit, assessment, task and invoicing reminder lists, for the grid's date range.

## Reschedule & reassign

Staff choose several appointments on the schedule and move them to one day or to the unscheduled list and/or give them a new team, then confirm. Bulk changes never prompt a client notice.

- **Route:** `POST /schedule/reschedule-reassign`. Office users with everyone's schedule (`EDIT_ALL`) and administrators. Own-schedule users, Viewers and field users get 403; unknown or other companies' appointments 404.
- **Body:** `{visitIds, assessmentIds, date?, unschedule?, assignedUserIds?, crewIds?}`.
  - **Appointments:** 1-100 in all, each at most once.
  - **Change:** a day (YYYY-MM-DD, today or later) or `unschedule: true` (not both), and/or a team; at least one of them.
  - **Team:** people and crews (crews add their active members); the result must name at least one active person of the company.
- **What moves:**
  - **Timed:** keeps its local start time and length on the new day (daylight-saving safe).
  - **Anytime:** stays anytime.
  - **Unscheduled:** becomes anytime that day.
  - **Unscheduled list:** `unschedule` sends them there without a date. A new team replaces each appointment's team.
- **Eligible:** only scheduled appointments. A visit or assessment in progress, completed or cancelled is 409 naming it, as are archived requests' assessments and online bookings awaiting approval.
- **Conflicts:** checked with the new times and teams against appointments that stay, and among the chosen ones, as for single edits. Anytime work never conflicts.
  - **Refusal:** the first conflict is 409 naming the appointment and its current day, for example "An assigned team member is already scheduled at the new time of the visit “Hedges” (now on 2026-10-19)", with the conflicting id.
  - **All or none:** a refused request changes nothing.
- **Effects:**
  - **Confirmations:** a visit whose time changed loses its client confirmation, as for a single reschedule.
  - **Audit:** each change is audited like a single edit with `bulk: true` (visits: from/to and team; assessments: schedule and assignee changes), plus one `schedule.bulk_updated` summary.
  - **Repeats:** applying the same change again changes nothing.
  - **Response:** `{visits, assessments, unchanged}` (ids changed, and how many were already up to date).
- **Web:** **Reschedule & reassign** in the schedule toolbar (everyone's schedule) opens a panel above the calendar.
  - **Choosing:** while it is open, visit and assessment cards are buttons that select and deselect, with a check and an outline. Other appointments are faded and disabled. The schedule can still be navigated, filtered and switched between views, and the choice is kept.
  - **Panel:** shows "2 visits and 1 assessment selected", **Reschedule to** (Keep their days, A new day, Unscheduled), **Reassign to** (Replace their team with, team members) and **Confirm for N**.
  - **Before sending:** problems are named ("Choose a new day or a new team.", "Choose at least one team member.").
  - **Success:** says "Updated 2 appointments." and closes.
  - **Failure:** shows the reason with **Try again** and keeps the choice.
- **Test:** `tests/integration/bulk-schedule.test.mjs`.

## Emailing the team when assigned

The visit and assessment forms have "Email team when assigned".

- **Opt-in:** saving a visit or an assessment with `notifyTeam: true` asks for it. It works on `POST /jobs/:id/visits` (also each visit of `/visits/batch`), `PATCH /visits/:id`, `POST /requests/:id/assessment` and `PATCH /assessments/:id`.
- **Who:**
  - **New appointments:** everyone assigned, crews included.
  - **Edits:** only the people the edit adds. A time-only edit or an unchanged team emails nobody.
  - **Later visits:** visits changed by "update future visits" are not emailed.
  - **No date, no email:** an unscheduled appointment is not emailed.
- **The email:** an outbox event `team.assignment_notice` `{kind, id, userIds}`, delivered according to the mail mode ([mail-delivery.md](mail-delivery.md)).
  - **Subject:** "New visit: Job #12 Hedges, Monday, 5 March 2040 at 10:00 (Europe/London)" or "New assessment: <request title>, <time>". Anytime work says "any time that day".
  - **Body:** the client, the address (or "No address on file"), the time, the assessment's instructions and a link to the job or request.
  - **Send-time checks:** the appointment must still be scheduled and dated; the recipients are those still assigned and active. Otherwise the event stops as needing configuration (`APPOINTMENT_NOT_SCHEDULED`, `TEAM_NOTICE_RECIPIENT_MISSING`) and nobody is emailed.
- **Web:** the visit and assessment forms show **Email team when assigned**. Editing shows **Email people added to the team**. The checkbox is hidden for unscheduled work, repeating series and own-schedule (time-only) edits.
- **Not supported:** texts and push notifications, and emailing people removed from a team.
- **Test:** `tests/integration/team-notice.test.mjs`.

## Team reminders before the start

A team reminder can be none, at start, or 30 minutes, 1, 2, 5 or 24 hours before.

- **Setting:** `teamReminderMinutes` (0, 30, 60, 120, 300 or 1440; null for none) on `POST /jobs/:id/visits` (also each visit of `/visits/batch`), `PATCH /visits/:id`, `POST /requests/:id/assessment` and `PATCH /assessments/:id`. Other values are a 400 "Choose a team reminder at the start or 30 minutes, 1, 2, 5 or 24 hours before". Visits and assessments return it.
  - **Who may change it:** it belongs with the team, so changing it on an edit needs everyone's schedule (`schedule: EDIT_ALL`); field users get 403, also beside a start or completion.
  - **History:** `visit.updated` records `teamReminderMinutes {from, to}`; the request activity shows "Team reminder" (for example None to 1 hour before).
  - Repeating series and "update future visits" do not carry it; it is set per visit.
- **When it is sent:** the outbox worker looks every cycle for scheduled visits and assessments with a set time whose reminder time (the start minus the setting) has come. Each becomes an outbox event `team.reminder` `{kind, id, startAt, minutesBefore}`.
  - **Once per start:** the database allows one reminder per appointment and start time (`OutboxEvent_team_reminder_key`), so two workers queue it once. A new time gets its own reminder when that one falls due. A setting changed after the reminder was queued does not queue a second one for the same start.
  - **Booked late:** a reminder whose time has already passed is queued at once while the start is ahead. Nothing is queued more than 15 minutes after the start.
  - **Anytime and unscheduled work:** never reminded; the setting is kept and applies again once the appointment has a set time. The web forms offer it only for a set time.
- **Who gets it:** everyone assigned and active when it is sent (crews included, as their members are assigned).
- **The email:** "Reminder: Job #12 Hedges (visit), Friday, 1 June 2040 at 10:00 (Europe/London)" or "Reminder: <request title> (assessment), <time>", with the client, the address, the time, the assessment's instructions and a link, like the assignment email.
- **Send-time checks:** the reminder is cancelled (`CANCELED`, with the reason as its error) when the appointment was deleted (`APPOINTMENT_REMOVED`), is no longer scheduled (`APPOINTMENT_CLOSED`), has another time or no set time (`RESCHEDULED`), had its reminder turned off (`REMINDER_TURNED_OFF`), started more than 15 minutes ago (`TOO_LATE`), or has nobody active assigned (`NO_TEAM`). Delivery failures retry as other outbox email does.
- **Web:** the visit form (one-off visits with a set time), **Edit visit** and the assessment form show a **Team reminder** select. The assessment card shows "Team reminder: 1 hour before" for office users. Own-schedule (time-only) edits do not show it.
- **Not supported:** texts and push notifications, reminders for repeating series as a whole, and a per-person choice.
- **Tests:** `tests/integration/team-reminder.test.mjs`; migration guard `tests/migrations/team-reminders.mjs`.

## Find a time and drive time

Free times by working hours, other work, the appointment's length and drive time, and **Unavailable** or **Unfeasible** for a chosen time. It uses the maps boundary ([maps.md](maps.md)). Route optimisation is not supported.

**Who:** people who edit everyone's schedule (`schedule: EDIT_ALL`); others get 403.

**Working hours:** each member's own hours (the hours set for online booking, `User.bookingHours`), or else the company's business hours. A member with neither that day is unavailable ("no working hours"). There is one set of hours per member, so online booking and Find a time use the same hours.

**Other work:** timed visits and assessments that are scheduled or in progress, open timed schedule tasks, and timed events (which keep everyone busy, as for online booking). Anytime and unscheduled work blocks nobody. The visit being edited does not block itself (`exceptVisitId`).

**Drive time (between consecutive appointments):**

- Only from the appointment just before to this one, and from this one to the one just after, on the member's day. Never from or to a home or base at the start or end of the day.
- A neighbour without a pin (tasks and events have none), or a drive the provider could not work out, leaves that leg unknown. It is then judged by the clock alone.
- **Unfeasible:** the drive takes longer than the gap.
- The property's pin is the visit's job's property. No property or no pin means no drive time, and the answer says so.
- **Calls:** two small matrices per answer (each neighbouring place to the property, and the property to each), at most 25 places. They are driving times without live traffic. Drive times are never stored or cached, since Google's Routes policies allow caching only of place ids. Each matrix is audited (`maps.drive_times`: provider, places and elements; no coordinates).

**Routes** (strict bodies):

| Route                                                                                                                                                 | Answer                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /schedule/find-a-time {from, days 1-7, minutes 15-720, step 15/30/60 (default 30), userIds?, propertyId?, exceptVisitId?, exceptAssessmentId?}` | `{timeZone, driveTimes, days: [{date, members: [{id, name, hours}], slots: [{startAt, endAt, members: [{id, name, driveSeconds, previous, next, best}]}]}]}` |
| `POST /schedule/feasibility {startAt, endAt, userIds (1-20), propertyId?, exceptVisitId?, exceptAssessmentId?}`                                       | `{driveTimes, members: [{id, name, status, reason?, conflict?, previous, next, driveSeconds}]}`                                                              |

How the answer is built:

- **Times:** from the earliest working hour of the people considered, every `step` minutes in the company's time zone, while the length still fits. Times already past are left out. A time skipped by a daylight-saving change is left out.
- **Who:** with `userIds`, a time is offered only when all of them are free; without, when anyone is.
- **Best:** the shortest known drive that day is marked `best`.
- **`driveTimes`:**
  - `ON` or `PARTIAL` (more than 25 places);
  - `OFF` (maps not set up);
  - `NO_PROPERTY` or `NO_PIN`;
  - `UNAVAILABLE` (the provider failed; only the clock counts).
- **`status` and `reason`:**
  - `AVAILABLE`;
  - `UNAVAILABLE` with `NO_HOURS`, `OUTSIDE_HOURS` or `CONFLICT` (with the conflicting work's title);
  - `UNFEASIBLE` with `DRIVE_FROM` or `DRIVE_TO`.

**Web:** the visit editor (scheduling a visit, or editing one) and the new-visit form show, under the team:

- **The ticked people's fit for the typed time:**
  - "Omar: unfeasible, about 43 min drive from Far hedges, 15 min between them";
  - "Asha: unavailable, outside their working hours";
  - or that everyone ticked is free.
- **Find a time:** a day and a length (from the typed times, or 60 minutes). Free times are listed with who is free, the shortest drive marked and the range of drive times. Choosing one fills the start and end; when nobody is ticked, it ticks the person with the shortest drive.
- **Attribution:** "Drive times: Google Maps" with Google, and "test estimates" in fake mode.

Saving still goes through the visit routes, which refuse overlaps. An unfeasible drive is a warning, not a refusal.

**Not supported:**

- Find a time for assessments, tasks and events;
- showing free gaps on the calendar itself;
- a week view of drive-time ranges;
- online booking's drive-time limit (see [online-booking.md](online-booking.md); it would send anonymous visitors' addresses to Google).

**Check:**

- `apps/api/src/scheduling/availability-policy.test.ts`: hours, conflicts, both drive legs, unknown legs, start times, the people chosen, daylight saving.
- `apps/web/tests/availability.test.cjs`.
- `tests/integration/availability.test.mjs`, with maps off and in fake mode: hours and work, refusals and checks, drive time leaving times out, available, unavailable and unfeasible, editing a visit, and events.

## Not supported

- Choosing appointments on the map, and dragging a box to select several appointments.
- Bulk deleting appointments.
- Dragging in the list view.
- Text-message notices.

Tasks and events on the schedule are described in [schedule-tasks.md](schedule-tasks.md).
