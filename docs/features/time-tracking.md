# Time tracking

Employees record work time with running timers or manual entries, tagged by activity and linked to jobs, visits or assessments. Office users review and approve time, administrators mark it as paid, and the recorded wage feeds job costing.

Code: `apps/api/src/time/`. The SQL rules are in migration 005.

## Persistence and concurrency

Each entry owns a company, employee, category snapshot, hourly wage snapshot, UTC timestamps, optional job/visit/assessment links, review state and version. Running timers have `endedAt: null`, source `TIMER`, and zero stored duration. Server time derives `elapsedSeconds`; stopping persists whole seconds and the historical wage. A partial database unique index permits at most one undeleted running timer per company/employee. The timer survives browser reload and API restart.

Start, switch, stop and manual writes run in serializable transactions with bounded conflict retries. A switch closes the expected existing timer and opens its replacement at one server timestamp. `expectedActiveId` protects against accidentally stopping another device's newer activity. Stop addresses a specific entry, so retrying an older stopped ID cannot stop a replacement timer. Stopping does not revalidate an old work assignment, category activation, or employee activation: an authorized owner or supervisor can always close an existing timer. Zero-second timers are valid and cost zero; stopping has no maximum-duration rule.

Idempotency keys are company-scoped and fingerprint the actor, operation, resource and validated body. A different payload or actor cannot reuse a key. Entry mutations replay the **current state of the originally affected entry**, without repeating the transition; replaying a start after its original timer has stopped never starts it again. Review mutations replay their original result counts. Keys have no automatic expiry.

Persisted duration fields are integer-valued double precision numbers, checked by PostgreSQL; this keeps JavaScript/JSON numeric compatibility and avoids the 32-bit integer duration limit. Durations are elapsed time rounded down to whole seconds. A stored duration changes only when the start or end changes, not when the employee or notes do. Costs use stopped payable duration only.

## Routes and payloads

All routes are under `/api/v1`; authentication and trusted mutation Origin requirements apply. Swagger `/api/docs` contains request and response schemas. Timestamp fields accept ISO timestamps with an offset. Version conflicts and overlap conflicts return 409. Invalid activity combinations return 400, inaccessible entries return 404, and unauthorized editing/deletion returns 403.

| Route                                                     | Payload / result                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /time-categories`                                    | All company categories, including disabled: `{id,code,name,payable,builtIn,active,description,icon,version}` plus persistence timestamps/company ownership. Missing built-ins initialize idempotently.                                                                                            |
| `POST /time-categories`                                   | Administrators, and office users with everyone's timesheets. `{name,description?,icon?}`. Maximum six custom categories, including disabled ones.                                                                                                                                                 |
| `PATCH /time-categories/:id`                              | Administrators, and office users with everyone's timesheets. `{version,name?,active?,description?,icon?}`; description and icon on custom categories only (400 otherwise).                                                                                                                        |
| `GET /time-settings`                                      | `{weekStartsOn,displayFormat,recordTimerLocation,timeZone,version}`. Initial unsaved settings have version 0.                                                                                                                                                                                     |
| `PATCH /time-settings`                                    | Administrators, and office users with everyone's timesheets. `{version,weekStartsOn?,displayFormat?,recordTimerLocation?}`. Sunday=0 through Saturday=6; formats `HOURS_MINUTES` or `DECIMAL`. Only administrators change `recordTimerLocation` (403 otherwise; sending it unchanged is allowed). |
| `GET /timers/active?userId=…`                             | `{serverNow,entry:null\|TimeEntry}`; omitted employee means self.                                                                                                                                                                                                                                 |
| `POST /timers/start`                                      | `{idempotencyKey,expectedActiveId:null\|id,userId?,categoryId?,jobId?,visitId?,assessmentId?,note?,clientAt?,breakMinutes?,location?}` → `{serverNow,entry,stoppedEntry:null\|TimeEntry}`. `location` is described in Timer locations below.                                                      |
| `POST /timers/:id/stop`                                   | `{idempotencyKey,clientAt?,location?}` → `{serverNow,entry}`.                                                                                                                                                                                                                                     |
| `GET /time-entries`                                       | Array; optional `userId,jobId,from,to,includeDeleted,limit,offset`. Default limit 100, maximum 500. `X-Total-Count`, `X-Result-Limit`, `X-Result-Offset` expose pagination. `includeDeleted=true` is for office users only.                                                                       |
| `POST /time-entries`                                      | `{startedAt,endedAt,userId?,categoryId?,jobId?,visitId?,assessmentId?,note?,idempotencyKey?}`.                                                                                                                                                                                                    |
| `PATCH /time-entries/:id`                                 | `{version,userId?,categoryId?,jobId?:id\|null,visitId?:id\|null,assessmentId?:id\|null,startedAt?,endedAt?,note?}`. Running entries accept only start time/notes.                                                                                                                                 |
| `POST /time-entries/:id/delete`                           | `{version,idempotencyKey}`; audited soft deletion. Running timers cannot be deleted.                                                                                                                                                                                                              |
| `GET /time-entries/:id/history`                           | `{items:[{id,action,createdAt,actor,before,after}]}`; retained after soft deletion.                                                                                                                                                                                                               |
| `GET /timesheets?date=YYYY-MM-DD&view=day\|week&userId=…` | Full bounded day/week result; no pagination or truncated totals. See Calendar totals.                                                                                                                                                                                                             |
| `POST /timesheets/approve`                                | Office users with everyone's timesheets. `{userIds,throughDate,idempotencyKey}` → `{updatedCount,throughDate,userIds}`.                                                                                                                                                                           |
| `POST /timesheets/confirm-payroll`                        | Administrators only. Same body and result; records that the time was paid outside Open Fieldwork, and approves entries that were not yet approved. No funds move.                                                                                                                                 |

An entry returns user `{id,name}`, optional job `{id,number,title}`, optional assessment `{id,request:{id,title}}`, raw identifiers and timestamps, `categoryCode/categoryName/payable`, `source`, `status`, `durationSeconds/durationMinutes`, `elapsedSeconds`, `version`, `deletedAt/approvedAt/paidAt`, and server-owned `isRunning/canEdit/canDelete/canStop` flags. Office users also receive `hourlyCostCents` and the computed `costCents`; responses and history for field users omit both. Category labels and payable status are visible to their owner; wage data is not.

## Activities and historical identity

Built-ins are `JOB`, `VISIT`, `ASSESSMENT`, `GENERAL`, `DRIVING`, `OFFICE`, `SUPPLIES`, and `BREAK`. Selecting a visit derives its job; a supplied job must match. Assessment time is separate from job/visit time. General, driving, office, supplies, custom and break activity has no work reference. If category is omitted, work references choose the corresponding category or General.

Job, Visit, Assessment and General stay active. Driving, Office, Supplies, Break and custom categories may be disabled. Only Office, Supplies and custom names can change. Category name and payable snapshots on existing entries stay unchanged by settings changes. All categories except Break are payable; custom categories are payable and cannot change that classification. Names are 1–80 characters.

**Custom activity details and who manages settings:**

- **Who:** the three setting writes (create category, update category, update time settings) need everyone's timesheets (`timesheets: ALL`), so office users on presets with it (Manager, Crew lead) and administrators change them. Own-time and timers-only users get 403. Confirm payroll stays with administrators.
- **Details:** a custom label may have a description (1–200 characters after trimming; blank or null clears it) and an icon from a fixed set (`briefcase`, `wrench`, `truck`, `package`, `phone`, `clipboard`, `leaf`, `hammer`, `coffee`, `users`, `droplets`, `sprout`). Built-in activities have neither (400, and migration 093's `TimeCategory_details_check`).
- **Web:** the Activities tab shows the icon and description. The editor for custom labels adds Description and an Icon row (None plus the twelve icons, each labeled), and choosing an activity for a timer or entry shows its description before the pay note.

A break cannot be entered by hand; it is recorded with a timer. Existing stopped breaks can be edited. Manual entries must be 1 second through 24 hours and end no more than 60 seconds ahead of server time (small clock allowance). Timer entries can exceed 24 hours.

## Permissions, review and corrections

**Who works with which entries:**

- **Field users** manage only their own entries, and link time only to jobs, visits and assessments assigned to them. They can always stop their own timer, even after losing the assignment.
- **Office users** follow the timesheets level in [permissions.md](permissions.md): timers only, their own time, or everyone's.
- **With everyone's timesheets,** a user can record time for another employee against any company work, assigned or not. Another company's identifiers are refused. The employee must be active for a new entry or a change of employee; inactive employees stay visible in periods where they have entries.

**Changing entries:**

- An edit keeps the entry's hourly wage. Changing the employee takes that employee's current wage.
- Editing or deleting an approved entry needs everyone's timesheets: field users, and office users with only their own time, cannot. After an edit the entry stays approved, its version goes up, and the history keeps the values before and after.
- Paid entries cannot be edited. Only an administrator can delete one to correct it, and then add a replacement. A paid entry cannot be marked unpaid.
- Deleted entries keep their history but leave the day and week totals and job costing. Job labour also excludes running timers and unpaid breaks. General and assessment time is not counted on any job.

**Approving and confirming payroll:**

- Both apply to stopped entries of the chosen employees that end at or before the midnight after the cutoff date, in the company time zone. An entry ending exactly at that midnight is included. Running timers are left out.
- Confirming payroll records that the time was paid elsewhere, and approves it if needed.
- Every edit, approval, payroll confirmation and deletion raises the version and is recorded in the audit log with the actor, time, and values before and after.

Edits and reviews run as serializable transactions and edits name the version they change, so a worker's edit that races an approval either lands first (the approval then approves the edited entry and its audit entry shows it) or is refused (409 stale version, or 403 once approved). This is checked in `tests/integration/time-tracking.test.mjs` ("a worker's edit racing an approval"). Custom permissions are checked in `tests/integration/permissions.test.mjs`: approving needs everyone's timesheets, and own-timer users cannot enter or change time. `tests/integration/access-rules.test.mjs` checks who may change approved entries.

## Calendar totals

Timesheets return `{serverNow,timeZone,from,to,days,entries,users,totals,settings}`. `from/to` are UTC bounds derived from local calendar dates. Week grouping uses the saved start weekday (default Monday); actual local midnight accounts for 23/25-hour DST days. `users` contains `{id,name,days:[{date,...totals}],...totals}`, including inactive employees with records. Each totals object contains `totalSeconds,payableSeconds,unpaidSeconds,runningSeconds`. Stopped total equals payable plus unpaid; running is separate, preventing provisional time from becoming recorded cost.

Intervals clip across local midnights and the selected period. An entry that crosses midnight is split so that its daily parts add up exactly to its stored duration. Running entries are measured against one response timestamp. Totals include every matching entry in the requested bounded day/week, independent of the paginated listing endpoint. Date inputs are validated calendar dates between 1900 and 2200.

## Break reminders

When starting a break, the worker picks how long it is, or no reminder. The web app reminds when two minutes are left; the timer shows the break in blue, and in red once it runs over.

- **Length:** `POST /timers/start` takes `breakMinutes`, 1 to 240, or `null` for no reminder. It is accepted only when the activity is Break (400 "A reminder length is only for breaks" otherwise). It is stored on the entry (`TimeEntry.breakMinutes`, migration 103), returned with it and kept in its audit snapshot. A repeated start with the same key, such as an offline retry, is the same break.
- **Database:** breaks only, 1 to 240 minutes (`TimeEntry_break_minutes_check`; guard `tests/migrations/break-reminders.mjs`). Changing a break into another activity clears its length.
- **Web:**
  - Choosing Break in Start timer or Switch activity shows **Remind me after**: No reminder, 10, 15 (the default), 20, 30 or 45 minutes, or 1 hour.
  - The running break counts down ("12 min left") on a blue card.
  - At two minutes left, a notice appears once: "Your break ends in 2 min."
  - Once over, the card turns red: "Over by 3 min".
  - Breaks started offline carry their length in the sync queue.
- **Browser notifications:** with the person's permission (the button "Also remind me with a browser notification"), the reminder is also a browser notification through the offline service worker. It needs the app open in a tab; nothing is sent from a server.
- **Not supported:** reminders while the app is closed.
- **Tests:** `apps/web/tests/break-reminder.test.cjs`; `apps/web/tests/sync-queue.test.cjs` (the length offline); `tests/integration/break-reminders.test.mjs`; `tests/migrations/break-reminders.mjs`.

## Timer locations

The web app can record one browser location at the moment a person starts, switches or stops their own timer.

- **Setting:** `TimeSettings.recordTimerLocation`, off by default (migration 104). Only an administrator turns it on or off (403 "Only administrators can change whether timer locations are recorded"), and the change is audited. Once enabled, the browser asks each person for permission.
- **Capture:** with the setting on, the web app asks the browser for one position when the person starts, switches or stops their own timer. It asks for high accuracy, waits up to 8 seconds, and accepts a position up to a minute old. It sends it as `location: {latitude,longitude,accuracyMeters,capturedAt}`. If the person declines, or nothing comes in time, the timer goes ahead without one. Nothing is tracked between start and stop, and nothing in the background.
- **Rules (API):**
  - A location is refused when the setting is off (400 "This company does not record timer locations").
  - It is also refused for a timer started or stopped for someone else (400 "A location is recorded only with your own timer").
  - Latitude runs from −90 to 90 and longitude from −180 to 180. Accuracy must be above 0 and at most 100 km.
  - `capturedAt` follows the offline-time rules (not ahead of the server, at most seven days old) and is stored no later than the server time.
  - Coordinates are stored to six decimals (about 0.1 m), and accuracy to 0.1 m.
- **Switch:** one location is both the stop of the previous activity and the start of the new one. A repeated request with the same key (an offline retry) adds nothing, and so does stopping an already stopped timer.
- **Storage:** `TimeWaypoint` (`START` or `STOP`, one of each per entry).
  - The database refuses manual entries, another company's entries, a stop of a running timer, a second start or stop, and out-of-range values.
  - It also refuses any change or deletion. An entry with locations cannot be hard-deleted; soft deletion keeps them.
  - Guard: `tests/migrations/timer-waypoints.mjs`.
- **Who sees them:** entries carry `waypoints` wherever the entry is shown. The person sees their own, and office users with everyone's timesheets see everyone's. Audit snapshots and the entry history keep no locations. Turning the setting off keeps the locations already recorded.
- **Web:**
  - Time tracking settings → Display → Timer locations: administrators can change it; other office users can see it.
  - Start timer and Switch say that the company records locations.
  - Entries with a location have a map pin that opens Timer locations. It shows where the timer started and stopped, the browser's accuracy, the time captured, and an Open in Google Maps link (no key; the person chooses to open it).
- **Not supported:** tracking location in the background or between start and stop.
- **Tests:** `apps/web/tests/timer-location.test.cjs`, `tests/integration/timer-waypoints.test.mjs`, `tests/migrations/timer-waypoints.mjs`.

## Not supported

Overtime rules, payroll integration, reimbursing expenses with payroll, and starting timers for a whole crew at once.
