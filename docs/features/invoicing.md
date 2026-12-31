# Invoicing reminders and plans

Staff reminders prompt the office to prepare draft invoices for finished work. They are separate from the payment and quote reminders sent to clients ([reminders.md](reminders.md)). Nothing here sends a customer message, issues an invoice, records a payment or completes a visit.

All routes use `/api/v1`, need an administrator or office user (field users get 403), and scope every relationship to the actor's company. Office users also need:

- viewing jobs for plans, and viewing invoices for the job search and the reminder queue;
- editing jobs to change a plan and to create, edit or dismiss a reminder;
- editing invoices to preview or create an invoice from reminders.

Only administrators change the company's invoicing settings. A field user may trigger a reminder by completing assigned work, but receives no billing data.

## Types and date policy

```ts
type Mode = 'NONE' | 'AFTER_VISIT' | 'ON_CLOSE' | 'MONTH_END' | 'CUSTOM';
type Custom = {
  unit: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
  interval: number;
  weekdays?: number[]; // Sunday 0 to Saturday 6; WEEK only
  monthDays?: (number | 'LAST')[]; // 1 to 31; MONTH and YEAR
  ordinalWeekdays?: { ordinal: 1 | 2 | 3 | 4; weekday: number }[]; // use instead of monthDays
  months?: number[]; // 1 to 12; YEAR only
};
type PlanInput = {
  version: number;
  mode: Mode;
  startDate?: string;
  endDate?: string;
  custom?: Custom;
  includePast?: boolean;
};
type Staff = { id: string; name: string; active: boolean; role: 'ADMIN' | 'OFFICE' | 'FIELD' };
type Ref = { id: string; version: number };
type Reminder = {
  id: string;
  version: number;
  jobId: string;
  jobNumber: number;
  jobTitle: string;
  client: { id: string; name: string };
  property: { id: string; name: string | null; address: string } | null;
  planId: string | null;
  planVersion: number | null;
  source: 'MANUAL' | 'AFTER_VISIT' | 'LATE_VISIT' | 'ON_CLOSE' | 'CALENDAR';
  dueDate: string;
  dueClass: 'FUTURE' | 'DUE' | 'OVERDUE' | null;
  companyTimeZone: string;
  coverage: 'JOB' | 'VISIT' | 'PERIOD';
  visitId: string | null;
  coverageStartDate: string | null;
  coverageEndDate: string | null;
  coverageTimeZone: string | null;
  periodStart: string | null;
  periodEnd: string | null; // UTC [start, end), never changed
  note: string | null;
  assignee: Staff | null;
  state: 'OPEN' | 'INVOICED' | 'DISMISSED' | 'CANCELED';
  manuallyEdited: boolean;
  invoiceId: string | null;
  resolutionReason: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  capabilities: { canEdit: boolean; canDismiss: boolean; canInvoice: boolean };
  reasons: string[];
};
type Plan = {
  jobId: string;
  version: number;
  origin: 'LEGACY' | 'DEFAULT' | 'EXPLICIT';
  mode: Mode;
  startDate: string | null;
  endDate: string | null;
  custom: Custom | null;
  timeZone: string;
  billingBasis: 'MANUAL' | 'PER_VISIT' | 'FIXED_PERIOD';
  reminders: Reminder[];
  capabilities: { canEdit: boolean };
};
```

**Dates and ranges**

- Business dates are real `YYYY-MM-DD` dates in the years 1900 to 2200.
- Calendar ranges are inclusive and at most five calendar years long (a leap-day anniversary moves to February 28), with at most 366 generated dates.
- Interval bounds: DAY 1–365, WEEK 1–52, MONTH 1–60, YEAR 1–5.
- WEEK requires unique `weekdays`. MONTH requires either unique `monthDays` or `ordinalWeekdays`. YEAR requires unique `months` and one of those same monthly selectors. Fields that belong to another unit are refused.

**Generation**

- Days advance from `startDate`. Weeks are Sunday-based calendar weeks anchored to the week containing `startDate`. Months and years advance from the start month or year. Dates outside the range are left out.
- A month without the numbered day is skipped. `LAST` means the month's real last day. February 29 skips non-leap years.
- Preview and save share one generator. A rule that generates no dates is refused.
- Every resulting service window must fit the billing limit of 366 elapsed days. A sparse custom rule that would leave a longer window is refused in preview and save, so no reminder is created that cannot be billed.

**MONTH_END** generates the last day of each month in the range. Its first service window starts at the explicit `startDate`, never at an inferred earlier month. Each window ends the day after its reminder date (exclusive), and the next starts there. Nothing is prorated. A range that ends mid-month gets no extra month-end date. CUSTOM dates follow the same consecutive coverage rule.

**Period bounds.** Every PERIOD reminder stores its date labels, its coverage time zone and exact UTC bounds when it is created. Bounds use the first instant of each local date; a local date that a time zone skips moves to the next real local day. Zero-length windows are refused. Changing the company's time zone changes whether a reminder reads as due or overdue, but never rewrites its coverage. Rescheduling a reminder changes `dueDate` only. A new plan revision uses the current company time zone.

## Settings and plan routes

`GET /invoicing-settings` → `{version,defaultAssignee:Staff|null,staff:Staff[],capabilities:{canEdit}}`. `staff` lists active administrators and office users. `PATCH /invoicing-settings` (administrators) takes `{version,defaultAssigneeId:string|null}` and returns the same shape. A changed default affects new reminders only. An assignee who is later deactivated or becomes a field user stays on existing reminders; new reminders are unassigned while the default assignee is not an active administrator or office user.

`GET /jobs/:id/invoicing-plan` → `Plan`. A job without a stored plan returns version 0, origin `LEGACY` and mode NONE.

`POST /jobs/:id/invoicing-plan/preview` accepts `PlanInput` and returns:

```ts
{jobId,version,mode,timeZone,dates:[{
 dueDate,coverageStartDate,coverageEndDate,periodStart,periodEnd,past:boolean
}],retainedReminderIds:string[],replacedReminderIds:string[],warnings:string[]}
```

`PATCH /jobs/:id/invoicing-plan` accepts the same input and returns `Plan`. Version 0 creates the first explicit plan; a later version must match exactly.

- MONTH_END and CUSTOM require `startDate`; `endDate` is optional (see [Plans with no end date](#plans-with-no-end-date)). The other modes refuse `endDate` and `custom`. ON_CLOSE accepts an optional `startDate` as the explicit beginning of a fixed period.
- AFTER_VISIT requires a recurring job with the PER_VISIT basis. MONTH_END and CUSTOM require a recurring job with the PER_VISIT or FIXED_PERIOD basis. ON_CLOSE and NONE work before billing is set up.
- The FIXED_PERIOD basis cannot be selected while AFTER_VISIT is active. Reminder settings never change the basis.

**Past dates.** If a generated due date is before today in the company's time zone, saving is refused unless `includePast:true`. Preview always shows such dates with a `PAST_ENROLLMENT` warning.

**Editing a plan** keeps all invoiced, dismissed and canceled reminders, OPEN reminders that are due today or overdue, and OPEN reminders that were edited by hand. Only future, unmodified OPEN calendar reminders are replaced (canceled). A canceled reminder does not reserve future coverage. New windows cannot overlap a PERIOD reminder that is kept: an earlier window that is kept shortens the start of the new schedule's coverage, and covered dates are skipped. Changing to NONE does not delete work that is already due. A newly chosen AFTER_VISIT or ON_CLOSE mode does not look back at earlier completions.

**Defaults.** New one-off jobs get a DEFAULT plan with ON_CLOSE, whether created directly or from a request or quote. Making a job recurring changes an untouched DEFAULT ON_CLOSE plan to DEFAULT MONTH_END once: coverage starts on the first visit's local date and the range ends at the end of the last visit's calendar month, so the final invoice date can follow the last visit. Explicit plans, including an explicit NONE, are kept. The recurring basis may still be MANUAL at that point; reminders then show `BILLING_NOT_CONFIGURED` until a basis is chosen. Opening a job never creates a plan.

## Queue, manual work and history

`GET /invoicing-options?search=&jobId=` returns `{jobs:[{id,number,title,status,clientId,clientName,recurring,billingBasis}],hasMore}` with at most 50 of the company's jobs. `jobId` is an exact filter combined with `search`; clear it when starting another search.

`GET /invoicing-reminders` accepts optional `jobId,clientId,assigneeId,search,state,due`, `from,to` date bounds, `limit` (default 50, maximum 100) and `offset` (default 0, maximum 1,000,000). `due` is FUTURE, DUE, OVERDUE or READY (due today or earlier) and selects OPEN reminders. Give both date bounds or neither; the interval is at most 366 days. Returns `{items:Reminder[],total,limit,offset,hasMore,totals:{open,due,overdue,invoiced,dismissed,canceled},companyTimeZone}`. Totals cover every row that matches the filters, not only the page. Rows are sorted by `dueDate`, then `id`. The schedule loads this route with date bounds and shows reminders apart from appointments, conflicts and crew assignments.

`POST /invoicing-reminders` body:

```ts
{jobId,dueDate,coverage:'JOB'|'VISIT'|'PERIOD',visitId?,
 coverageStartDate?,coverageEndDate?,assigneeId?:string|null,note?:string,idempotencyKey}
```

- **JOB** covers a one-off job, or the remaining work of a recurring PER_VISIT job. A one-off job that is already invoiced cannot get another JOB reminder.
- **VISIT** requires a completed, unreserved visit on a PER_VISIT recurring job.
- **PERIOD** requires a recurring job, both coverage dates (the end is exclusive) and a configured basis. The UTC bounds are fixed from the current company time zone. Coverage is at most 366 days. A period that overlaps another OPEN PERIOD reminder, or an existing fixed-period invoice, is refused.
- `dueDate` may be in the past.
- `idempotencyKey` has 8–150 characters and is scoped to the company. An exact repeat by the same person returns the original response, even after later edits; reuse with other input is 409.

`GET /invoicing-reminders/:id` → `Reminder`. `PATCH /invoicing-reminders/:id` takes `{version,dueDate?,assigneeId?:string|null,note?:string|null}` (note up to 2,000 characters). It updates OPEN reminders only, sets `manuallyEdited` and audits the values before and after. Coverage and source cannot change. `POST /invoicing-reminders/:id/dismiss` takes `{version,reason}` (reason 1–1,000 characters) and keeps a DISMISSED record. Nobody can mark a reminder invoiced by hand or delete it. `GET /invoicing-reminders/:id/history` → `{items:[{id,action,createdAt,actor:{id,name}|null,before:unknown|null,after:unknown|null,reason:string|null}]}`.

Job detail carries, for office users only, `invoicing:{requiresInvoicing,openCount,dueCount,nextDueDate}`. The dashboard carries `stats.requiresInvoicingJobs` and `stats.dueInvoicingReminders`. Reminders do not change a job's stored status; the shown status can become Requires invoicing ([job-statuses.md](job-statuses.md)). Hiding reminders on the schedule does not dismiss them.

## Completion triggers and invoice preparation

**AFTER_VISIT** creates at most one reminder for each newly completed unreserved visit, due on the company-local date of the actual completion. Repeated requests and canceled visits create none.

**ON_CLOSE** acts when the job is closed:

- It skips a one-off job that is already invoiced, and a recurring PER_VISIT job with no completed unreserved visits.
- For a recurring FIXED_PERIOD job it covers the plan's `startDate`, or else the earliest visit's local date, up to the day after closing. If an earlier invoice overlaps that period, the reminder cannot be billed; its preview explains the overlap, and staff can dismiss it and create a correct manual period.
- If that coverage would exceed 366 elapsed days, a JOB reminder is created instead, which asks for an explicit period; dismiss it and create a manual reminder with correct bounds.
- A job can always be closed, even when its billing setup or prices need attention.

**LATE_VISIT.** For PER_VISIT jobs only, a completed unreserved visit that is added or moved into an already INVOICED period creates one LATE_VISIT reminder. The old invoice and reminder do not change. A late visit inside a billed fixed period is already covered and costs nothing extra.

`POST /invoicing-reminders/preview-invoice` accepts `{reminders:Ref[],visitIds?:string[],periodStart?:string,periodEnd?:string}`: 1–366 distinct OPEN reminders of one job. An optional visit or period selection replaces the default selection and is validated on its own. Returns:

```ts
{jobId,kind:'ONE_OFF'|'RECURRING',eligible:boolean,reasons:string[],
 createRequest:{path:string,body:Record<string,unknown>}|null,
 totals:{subtotalCents,discountCents,taxBps,taxCents,totalCents}|null,
 lineItems:unknown[],visits:[{id,startAt,status,reserved:boolean}],
 resolutions:[{id,willResolve:boolean,reason:string|null}],previewToken:string|null}
```

**Selection.** The default PER_VISIT selection is every completed unreserved visit covered by the selected reminders; a JOB reminder covers all remaining visits. FIXED_PERIOD accepts exactly one PERIOD reminder and uses its stored bounds, so one contract charge cannot satisfy several recurring charges. The pricing, discount, tax, 52-visit and 200-line limits are those of [recurring billing](recurring-billing.md). No unfinished visit is completed automatically.

**Which reminders resolve.** A PERIOD or recurring JOB reminder stays OPEN if any covered visit that is not canceled is unfinished, or is not reserved by this or an earlier invoice. Partial invoices are allowed and return `willResolve:false`, so work completed late stays visible. A PER_VISIT preview with no work is ineligible; it does not dismiss the reminder. FIXED_PERIOD billing does not depend on attendance, and resolves a reminder only if the invoice covers its entire UTC window. Separate fixed periods are invoiced one at a time; nothing is prorated and contract charges are not combined.

**Creating.** `POST /jobs/:id/billing-invoices` takes optional `reminders:Ref[]` and `previewToken`. `POST /jobs/:id/invoice` takes an optional body `{reminders?:Ref[],previewToken?:string,idempotencyKey?:string,dueAt?:string}`; with reminder refs, `idempotencyKey` is required. Keys for billing cycles have 8–100 characters. The preview's `createRequest` holds the right path and body; the caller adds a fresh `idempotencyKey` and an optional `dueAt`, which does not affect the preview token. The token hashes the financial selection, the selected reminder versions, and each covered visit's date, status and reservation; a stale token is 409. Every create checks access, versions, coverage, prices and reservations again, even without a token. The response is an `Invoice`.

**In one transaction.** Invoice creation and reminder resolution share one serializable transaction and the billing service's pricing.

- Only selected, completely covered reminders resolve, plus any AFTER_VISIT or LATE_VISIT reminder for a visit that the invoice reserves.
- A new full draft for a one-off job resolves all OPEN JOB reminders on that job, with or without refs in the request.
- Returning an existing one-off invoice never resolves reminders later.
- An exact repeat of a request with a key returns the original invoice without using edited reminders again. A one-off invoice that existed before a new request does not count as billing new recurring coverage.
- Drafts reserve work and complete reminders. Issuing and sending are separate actions.

## Plans with no end date

A MONTH_END or CUSTOM plan may have no end date.

- **Input:** MONTH_END and CUSTOM plans need `startDate`; `endDate` is optional. Without it the plan has no end. With it, the five-year and 366-reminder limits apply.
- **First year:** preview and save generate the windows due from the start through one year after company-local today, or after the start when it is later (`openEndedThrough`, 365 days). Past enrollment, retained coverage and replacement work exactly as for a finite plan.
- **Extension:** an hourly pass (`InvoicingExtensionService`) gives every such plan on an active job the windows that have come into its year ahead. It continues from the end of the plan version's last window, so there is no gap or overlap, and keeps the rule's rhythm from `startDate` (a fortnightly rule stays on its weeks years later). Each pass's five-year and 366-date limits count from where it starts, so a plan can run for longer than five years.
- **Rows:** extension reminders are CALENDAR rows with the same source key (`plan:<id>:<version>:<due date>`), so a repeat adds nothing. They take the default assignee and have no creator (the system added them). Each extension is audited on the job as `invoicing.plan_extended` `{planId, planVersion, added, through}` with no actor.
- **Other coverage:** a window that would overlap another PERIOD reminder of the job (a manual one, or another plan version's) is left out, so nothing is billed twice.
- **Stops:** setting an end date replaces the future, unmodified reminders after it as any plan edit does. Completing or archiving the job, or choosing another mode, ends the extension. Jobs and visits keep their own recurrence: a visit series is finite (2 to 52 occurrences), and the plan can bill beyond it, for example a monthly retainer.
- **Plan view:** `openEnded` and `generatedThrough` (the last due date so far). The web plan dialog has "No end date", and the plan card says the plan runs onwards and how far reminders currently reach.
- **Database:** `JobInvoicingPlan_dates_check` (current definition in migration 099) accepts a calendar plan without `endDate` and enforces the other date rules.

## Not supported

- Automatic charges to a client's card.
- Push or email notifications to staff about invoicing reminders.

Related documents: several jobs on one invoice ([batch-invoicing.md](batch-invoicing.md)), installments ([progress-invoicing.md](progress-invoicing.md)), closing and reopening jobs and the Requires invoicing and Archived statuses ([job-statuses.md](job-statuses.md)), and how voiding an invoice reopens the reminders it resolved ([invoice-closure.md](invoice-closure.md)). A job that is reopened and closed again is reminded again (see "Closing again" in [job-statuses.md](job-statuses.md)).
