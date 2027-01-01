# Office permissions

Administrators can narrow what each office user may see and do, per area, using presets or custom settings. Field users keep a fixed field-crew scope; administrators always have everything.

## Model

- **Roles:**
  - `ADMIN` always has every permission.
  - `FIELD` has a fixed field-crew scope (assigned work, no prices), enforced by route checks.
  - `OFFICE` users have settings that can only narrow what the office role allows.

  Other feature docs say "office users" for `OFFICE` and `ADMIN` together. An `OFFICE` user also needs the permission in the table under [Enforcement](#enforcement).

- **Storage:** `User.permissions` (JSONB) holds the office settings. NULL means the Manager preset.
- **Settings:**
  - `clients`, `requests`, `quotes`, `jobs`, `invoices`: `VIEW`, `EDIT` or `DELETE`; the four work areas (requests, quotes, jobs, invoices) can also be `NONE` (Off); `clients` can also be `NAME_ADDRESS` ("View client name and address only", see below);
  - `schedule`: their own (`VIEW_OWN`, `COMPLETE_OWN`, `EDIT_OWN`) or everyone's (`VIEW_ALL`, `EDIT_ALL`, `DELETE_ALL`, "Edit and delete everyone's schedule");
  - `timesheets`: `OWN`, `TIMERS` (start and stop their own timers only) or `ALL`; `ALL` also manages time tracking settings and activity labels;
  - `expenses`: `NONE`, `OWN` or `ALL`;
  - `notes` and `menu`: see "Notes levels and the menu";
  - switches: `showPricing`, `payments`, `jobCosting`, `reports`, `clientCommunications`, and `filesAndMedia` (on for Manager, Crew lead and Senior field crew, off for Viewer; a request that leaves it out turns it off).
- **Presets:**
  - `MANAGER`: everything.
  - `CREW_LEAD`: edit levels, everyone's schedule and time, pricing, payments and client communications; no reports or job costing.
  - `SENIOR_FIELD`: edit levels, their own schedule (`EDIT_OWN`) and own time, pricing and payments; no one else's schedule, reports, job costing or client communications.
  - `VIEWER`: view levels, own time, pricing only.
  - Anything else reads as `CUSTOM`.

## Dependencies

| Permission                                                                                                                                                                                               | Requires                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Editing quotes; editing invoices                                                                                                                                                                         | Show pricing                                                                      |
| Editing jobs                                                                                                                                                                                             | Editing at least their own schedule                                               |
| Payments                                                                                                                                                                                                 | Show pricing, client editing, and quote or invoice editing                        |
| Job costing                                                                                                                                                                                              | Show pricing, everyone's timesheets, viewing jobs and everyone's expenses         |
| Reports                                                                                                                                                                                                  | Show pricing                                                                      |
| Viewing requests, quotes, jobs or invoices; the client list on the menu; Show pricing; client communications; files and media; everyone's schedule, timesheets or expenses; notes beyond jobs and visits | View full client and property info: any client level except name and address only |

## Routes

### `GET /users/:id/permissions` (ADMIN)

Returns:

- `user`;
- `editable` (office users only);
- effective `permissions`;
- `preset`;
- `presets`;
- `dependencies` (labels).

### `PUT /users/:id/permissions` (ADMIN)

The body is `{preset}` or `{permissions}` (strict).

- Administrators and field users return 409.
- Removing a prerequisite turns its dependants off. The result lists them in `turnedOff`, e.g. turning off pricing lowers quotes and invoices to `VIEW` and turns off payments, job costing and reports.
- Newly enabling a permission whose prerequisites are missing returns 400, naming them (e.g. "Payments needs Edit clients and Edit quotes or invoices"), and nothing changes.
- Audit: `user.permissions_updated` with from/to presets, changed keys, before/after values and `turnedOff`.
- Changes apply on the user's next request. The user stays signed in.

### Other routes

- `PATCH /users/:id` with a role other than `OFFICE` clears stored settings. A user who returns to office starts from the Manager preset.
- `GET /users` adds `permissionPreset` for office users; stored settings are not listed.
- `GET /auth/me` adds effective `permissions` and `permissionPreset`.

## Enforcement

The auth guard reads the user row on every request. Route requirements (`@RequirePermission`) and body-dependent checks (`requirePermission`) apply to office users and return 403 with a named message, e.g. "Edit quotes permission required".

| Area                                                                                                                                                                         | Requirement                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clients, properties, contacts, portal links; client tags and lead sources                                                                                                    | `clients` EDIT                                                                                                                                                                                                      |
| Requests: create, update, convert                                                                                                                                            | `requests` EDIT; archiving needs DELETE; converting also needs EDIT on the target (quotes or jobs)                                                                                                                  |
| Quotes: create, update, send/approve/changes/re-approval                                                                                                                     | `quotes` EDIT; archive needs DELETE; converting also needs `jobs` EDIT                                                                                                                                              |
| Jobs: create, update, complete, checklist items, notes, attachment uploads, attaching and answering visit forms, billing setup, visit pricing, invoicing plans and reminders | `jobs` EDIT (field users keep notes, uploads and form answers on their assigned work). Creating jobs, billing setup and visit pricing also need Show pricing, and so do updates that change items, tax or discount. |
| Invoices: create from jobs, batches, create, update, issue, mark sent, reopen, email/delivery, preview drafts                                                                | `invoices` EDIT; void and bad debt need DELETE                                                                                                                                                                      |
| Payments and deposits (record, apply, remove, void)                                                                                                                          | Payments                                                                                                                                                                                                            |
| Visits: create, change the team, cancel, carry changes to later visits; assessments: schedule, reassign, change instructions, cancel, restore; recurrence; crews; pipeline   | Everyone's schedule (`EDIT_ALL`; recurrence also needs `jobs` EDIT)                                                                                                                                                 |
| Visit and assessment date and time                                                                                                                                           | Everyone's schedule, or `EDIT_OWN` on work the user is assigned to                                                                                                                                                  |
| Visit start/complete; assessment start/complete; attaching and answering assessment forms                                                                                    | `jobs` EDIT; `requests` EDIT. Users limited to their own schedule instead need `COMPLETE_OWN` or `EDIT_OWN` and the assignment.                                                                                     |
| Products and services catalog changes                                                                                                                                        | Show pricing **and** `quotes`, `jobs` or `invoices` EDIT (so the Viewer preset cannot change prices)                                                                                                                |
| Timesheet approval; other people's time entries                                                                                                                              | Everyone's timesheets. With own time only, lists are limited to the user's entries and others' entries are not found.                                                                                               |
| Business, expense and checklist reports and CSVs                                                                                                                             | Reports. Without Job costing, `GET /reports` returns `jobCostingHidden: true`, an empty `jobs` list and no labor, material or profit totals.                                                                        |
| Outbox, communications retry, quote/invoice and appointment reminder history, reminder send/cancel, emailing a checklist report                                              | Client communications                                                                                                                                                                                               |
| Quote, quote-version, invoice and job PDFs; receipts; printed delivery invoices; the payments list                                                                           | Show pricing                                                                                                                                                                                                        |
| Client Files and media: the gallery, adding, completing and opening client files, and copying a client file into an item image                                               | Files and media (adding also needs `clients` EDIT). Job files and checklist images keep their job or form access.                                                                                                   |

**Without Show pricing:** a global interceptor removes every key ending in `Cents` from JSON responses (plain objects and arrays only), and the value of a deposit or installment that is a fixed amount (a percentage stays). Text that states amounts is left out too: the subject and copy of quote, invoice, payment, deposit and statement emails, and the message of a sent reminder. Filling an email template from a quote or invoice needs Show pricing. Stored amounts never change.

**Capabilities:** invoicing plan and reminder views include the permissions, so the UI offers only allowed actions.

**Own schedule:** office users with `VIEW_OWN`, `COMPLETE_OWN` or `EDIT_OWN` work like field users on the schedule:

- **What they see:** `GET /visits` and `GET /assessments` (dated and unscheduled), the client schedule card and the dashboard's upcoming visits list only what they are assigned to; unassigned work is not theirs.
- **Others' work:** a visit or assessment assigned to someone else is 404 for their changes.
- **What they may do:** `VIEW_OWN` cannot start or complete work. `EDIT_OWN` may change the date and time of their assigned visits and assessments, but not the team, instructions, cancellation or later visits.
- **Messages:** "Edit own schedule permission required" and "Complete own schedule permission required". Actions that need everyone's schedule answer "Edit schedule permission required".
- **Elsewhere:** job pages still list every visit of a job the user can view (the jobs level decides), and opportunity tasks are limited to their owner without pipeline access.

**Time and expenses on a job:** `GET /jobs/:id` lists the time entries and expenses the user may see by their timesheets and expenses levels (everyone's, their own or none), and hourly wages only with Job costing.

**Empty edits:** `PATCH /visits/:id` and `PATCH /assessments/:id` with nothing to change return 400 "Nothing to change". Nothing is recorded.

**Portal:** portal writes refuse a missing or malformed link (401) before validating the body.

## Authorization sweep

`tests/integration/authorization-matrix.test.mjs` reads the OpenAPI document and calls every operation:

- **Without a session:** only the public routes answer; every other operation, including the portal routes without a link, is 401. The test's `publicRoutes` set lists them: `GET /health`, password reset, the second sign-in step, the client hub sign-in page, published request forms and their image uploads, follow-up surveys, published legal documents, the payment and email webhooks (refused without a valid signature) and the simulated gateway's test checkout (404 unless `PAYMENTS_MODE=simulated`). `POST /auth/login` is public too; the sweep leaves it out.
- **As another company's administrator with this company's ids:** no operation succeeds, and reads are 403/404. Writes with an empty body are refused by validation (400) before ownership, so they are only weakly checked; per-feature suites cover write ownership.
- **As a field user:** exactly the expected set of reads succeeds (session, dashboard, team, assigned jobs and their visits/attachments/forms, assessments, time and own expenses). None carries prices, except the company tax rate in the session and the totals of the user's own expenses. Unassigned jobs, visits and assessments are 403/404, uploads and notes work only on assigned jobs.
- **As three limited office users** (work areas off, clients off the menu, name and address only): each refusal is the same for every form of an address.
- **As an office user on the Viewer preset:** no write succeeds. Valid bodies for labels, catalog, uploads, visit and assessment edits, notes, form attachments and checklist email are refused with 403.

## Notes levels and the menu

- **Settings:** `notes` is `JOBS` ("view notes on jobs and visits only"), `VIEW_ALL`, `EDIT_ALL` or `DELETE_ALL`, or `RECORDS` ("as their record permissions": notes readable where the record's area can be viewed, and written or deleted where it can be edited). `menu` is `{clients, requests, quotes, jobs, invoices}`, each true or false: whether the area shows on the side navigation.
  - **Presets:** Manager, Crew lead and Senior field crew have "view, edit and delete all"; Viewer has "view all"; every area is on the menu. Field users count as "jobs and visits only" and add notes through `POST /jobs/:id/notes`. Administrators have everything.
  - **Left out of a request:** `notes` follows the record levels (every area edited: delete all; none: view all; some: as their record permissions); `menu` puts every area on the menu. Unknown levels, menu areas or non-boolean values are 400.
- **Notes (API, office users):** a note's record must be readable: "jobs and visits only" reads job notes alone (other lists are 403, and linked notes from clients, requests and quotes are left out of a job's list); "as their record permissions" reads the notes of every area the user can view; the other levels read all notes.
  - **Adding** (`POST /notes`, `POST /jobs/:id/notes`): "view and edit all" or more, or editing the record's area (field crew add notes on their jobs).
  - **Changing** (text, link, pin, files): "view and edit all" or more; "as their record permissions" where the record can be edited; otherwise authors on their own notes where they may add notes.
  - **Deleting:** "view, edit and delete all"; "as their record permissions" where the record can be edited; otherwise authors on their own notes where they may change them.
  - **Refusal:** 403 "Notes permission required".
- **Menu (web):** areas switched off leave the side navigation; their pages stay reachable from links and records (the menu is not a permission). For clients the menu is the client list; see "Clients of assigned work".
  - A page that a person cannot use, also the page of a single record, answers "You do not have access to this page" and asks the server for nothing (`mayOpen` in `apps/web/lib/navigation.ts`). Where the API refuses a record all the same, the page shows the same answer, and a missing record says "not found" (`apps/web/lib/record-problem.ts`).
- **Buttons (web):** adding and editing is offered only where the user's level allows it: new requests, quotes, jobs and invoices (`canCreate` in `lib/permissions.ts`; the last three also need Show pricing), clients, properties, contacts and invoicing reminders. Team, Settings and Activity log opened by address say that the user has no access to the page.

## Areas that are off

- **Setting:** requests, quotes, jobs and invoices take `NONE` (Off) as well as View, View and edit, and View, edit and delete. Clients cannot be off, because every other record belongs to a client. Every preset has every area on.
- **Routes:** a table (`areaRoutes` in `apps/api/src/common/permissions.ts`, checked by the auth guard after a route's own rules) gives the areas each route shows: the area's own routes, its documents (PDFs), forms of its work, its reports (the clients and products reports need quotes, jobs and invoices; the lead source report every area; the business report jobs and invoices), the pipeline (requests and quotes), a client's billing, statements and payments (invoices), a job's billing and payment schedule (jobs and invoices), the client hub preview (every area) and the bulk schedule (jobs). An office user missing one is 403 "View <area> permission required", for every method. The job access helper and the form access helper apply the same rule to jobs' files, forms and visits.
- **Inside other views:** a client's page leaves out the work of areas that are off and the money received (invoices off); a client's schedule card leaves out visits (jobs off) or assessments (requests off); a client's emails, in the Communication tab and the client communications report, leave out those about records of areas that are off; a client's files leave out the files of jobs and requests that are off; the follow-up list leaves out quotes or invoices; a job without the invoices area names the invoice it is billed on by number only; the dashboard leaves out the counts, upcoming visits, money and recent activity of those areas. The dashboard's recent activity also leaves out time and expense entries unless the user sees everyone's. The web hides their menu items, the client's "Create …" links for areas they cannot edit, the billing card without invoices, the work history tabs, and the schedule's visits or assessments.
- **Named records:** a record still names the one it comes from or belongs to, by number and title: a job its quote, a quote or invoice its job, a time entry or expense its job. Invoicing names the jobs to invoice.
- **Totals:** Insights and revenue goals show company totals with the Reports switch alone. The clients who owe most, on the Cashflow card, also need viewing invoices and clients on the menu.
- **Dependencies:** job costing needs viewing jobs, so turning jobs off turns job costing off and says so; payments need editing quotes or invoices, which an area that is off is not. Notes: with "jobs and visits only" or "as their record permissions", notes follow the areas the user can view; "view all notes" and above still read every note, regardless of which areas the user may view.
- **Tests:** the authorization sweep calls every operation the table maps as an office user with every area off: all are 403. `tests/integration/access-rules.test.mjs` seeds one piece of work (request, quote, job and invoice) and reads every documented `GET` as four users, each with one area off: no answer may hold the title, line items or notes of a record of that area. The test lists the few routes that name such a record. A new route that shows more fails it until it is added to `areaRoutes` or filters in its handler. The same file reads every `GET` without Show pricing and looks for the amounts.

## Clients of assigned work

Every Clients and Properties level applies "for their assigned jobs" when the client list is off the user's menu.

- **Rule:** an office user with clients off the menu reaches only the clients of work assigned to them: a visit of one of the client's jobs, or the assessment of one of the client's requests (`apps/api/src/crm/client-scope.ts`). Everyone else, and every user with clients on the menu (the default), reaches every client.
- **Enforcement:** the client list and its summary hold those clients only; any `/clients/:id…` or `/properties/:id…` route for another client is 404 (checked by the auth guard), and so are that client's notes, files and custom fields; its notes are left out of the linked notes of other records, and nobody can mention a person on a note of a client that person does not reach; the client list's own features are 403 "Show clients on the menu permission required": reports that list the client base (clients, client contact info, property list, client re-engagement, client balances, client communications, lead sources), bulk actions, imports and creating a client.
- **Other areas:** their records still name their client (a quote shows its client).
- **Creating clients:** clients are created from the client list only, and a client nobody is assigned to would be unreachable, so creating clients goes with the list.

## Expenses, timers only and deleting from the schedule

- **Expenses:** `NONE` refuses every expense route (`/expenses`, `/expense-receipts`, `/expense-reports`, `/expense-options`, `/expense-codes`) with 403 "Expenses permission required", and job pages show none. With jobs off, no job is offered for an expense. `OWN` ("View, record, and edit their own") scopes expenses like field users: the ones they recorded and are reimbursed for (or that reimburse nobody), history limited to them, and reimbursement to themselves only (403 "Everyone's expenses permission required"). `ALL` is the full office level. Job costing needs `ALL`.
- **Timers only:** `TIMERS` ("Start and stop their own timers") keeps their own timers and own-time list, but entering, changing or deleting time by hand is 403 "Track and edit their own time permission required", and their entries show `canEdit`/`canDelete` false.
- **Deleting from the schedule:** `DELETE_ALL` ("Edit and delete everyone's schedule") includes everything `EDIT_ALL` does. Deleting a visit, cancelling a visit or an assessment, and closing a job that cancels its remaining visits need `DELETE_ALL` (403 "Edit and delete everyone's schedule permission required"); rescheduling and team changes stay `EDIT_ALL`.
- **Left out of a request:** a request without `expenses` sets it to `ALL`.
- **Presets:** Manager and Crew lead have `DELETE_ALL`, every preset has `expenses: ALL`, and Senior field crew has `OWN` time. An administrator can choose other levels per user (for example own expenses, timers only, or no schedule deletion).
- **Not covered:** dismissing an invoicing reminder needs job editing, not a schedule level. Administrators and field users are not affected by these levels.

## Client name and address only

`clients: NAME_ADDRESS` gives a user the client name and service address of their assigned visits and nothing else of any client: no rest of the client record, unrelated clients, prices, invoices or payments, confidential notes, restricted contact details, unauthorized files, reports or exports. It is enforced field by field in the API and tested with direct calls.

- **Setting:** `clients: NAME_ADDRESS`, below View. It ranks with Off, so no area check it meets passes.
- **What it turns off:** every rule in the dependency table that needs full client info: the four work areas go to Off, the client list leaves the menu, Show pricing, client communications and files and media go off, everyone's schedule becomes their own (view, or edit for the edit levels), everyone's timesheets and expenses become their own, and notes become "jobs and visits only" (with jobs off, no notes). Payments, job costing and reports follow from their own prerequisites. Choosing it reports what it turned off; turning one of those back on is refused, naming "View full client and property info". The update rule tracks rules by label, since several rules can concern one key (viewing and editing jobs).
- **Routes refused:** every client record route (`/clients…`, `/properties…`, client imports and exports, chemical treatments and the client-base reports) is 403 "View full client and property info permission required"; tax routes are 403 "Show pricing permission required"; the four work areas are 403 as Off.
- **Their own schedule:** `GET /visits` (their assigned visits only) and `PATCH /visits/:id` stay open with jobs off, under their schedule level (start and complete; change the time with "edit their own schedule"); every other visit and job route stays off. Each visit carries only the work (id, number, title, status, booked online), the client's id and name, and the property's id, name, address, city and postal code (`nameAndAddressVisit` in `apps/api/src/common/access.ts`): no prices, no client phone or email, no access notes or tax. The unscheduled list leaves out job values.
- **Elsewhere:** the dashboard is the field crew's (their scheduled visits, in the same shape; no client count or activity); timers run on their assigned visits only, without the jobs area; expense options offer no job, so their expenses are their own and general; schedule tasks list their own tasks with the client's name only, and a task they add or change names no client. `/invoicing-options` (the job search for new invoices) belongs to the invoices area. On the web, the schedule does not load invoicing reminders or pipeline tasks for areas that are off, "To invoice" leaves the menu with invoices off, "New request" needs request editing, and the timer offers job and assessment time only with those areas.
- **Web:** the Permissions dialog offers "Client name and address only" and disables every choice the API would refuse, with the reason. Such a user's menu is Home, Schedule, Time tracking and Expenses; a visit on their schedule opens a small dialog (the work, client name, service address, time, team; Start and Complete) instead of the job page; their home links visits to the schedule.
- **Tests:** the authorization sweep reads every documented route as such a user and checks the exact set they read, that no response holds another client's name, any client's email, phone, notes, billing address or access notes, another property's address or the titles of quotes, invoices, requests and unassigned jobs, and that no money appears; it then checks their visit, dashboard, timer, expense options, tasks and direct calls for their own client's records (all 403), and that no change completes with an empty body. `User_permissions_check` refuses each combination the level rules out.
- **Not supported:** checklists on their visits (they need the jobs area; completing a visit with missing required answers records the exception), assessments (requests are off), and "On my way" text messages (automated SMS is not supported).

## Database guard

`User_permissions_check` guards `User.permissions`. Its current definition is in the [baseline](../architecture/database.md#the-baseline); a change to the keys or levels needs a new migration that replaces the check. It enforces:

- settings on office users only;
- an object with exactly the defined permission keys;
- valid values and boolean switches;
- every dependency above.

## Not supported

- Custom settings for field users. To give a crew member more, make them an office user with the `SENIOR_FIELD` preset or custom settings.
- Custom roles or saved presets beyond the four built in.
- A separate permission for the sales pipeline (it needs everyone's schedule), or for email templates and reply-to settings (administrators only).
- Hiding single fields, apart from prices, job costing and what "Client name and address only" removes.
