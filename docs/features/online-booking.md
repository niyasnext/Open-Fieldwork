# Online booking, approval and service areas

Clients can book an assessment or a job directly from a public request form. Administrators set a postal-code service area and member booking hours; staff can hold assessment bookings for approval.

Request forms themselves are described in [request-forms.md](request-forms.md).

## Settings (administrators)

- `GET /api/v1/booking/settings` returns:
  - `timeZone`;
  - `businessHours`: Settings → Region and hours, null when no day is open;
  - `serviceArea`: the postal codes;
  - `areaForms`: forms that accept only clients in the area;
  - active `members` with their own `hours` (null follows the business hours).
- `PUT /booking/service-area { codes }` replaces the service area.
  - Codes are stored upper case without spaces; repeats and blanks are dropped; the list is sorted.
  - Each code is 2-12 letters, digits or dashes, optionally ending in `*`, which covers every code that starts with the rest. At most 500 codes.
  - Emptying the area while a form requires it gives 409 `SERVICE_AREA_IN_USE`, naming the forms.
- `PUT /booking/members/:id/hours { hours }` sets when a member can be booked.
  - `hours` uses the business-hours shape: `{ mon..sun: { open, close } | null }`. Null follows the business hours.
  - A week of closed days means the member is never bookable.
- **Access:** office and field users get 403; another company's member gives 404.
- **Audit:** `booking.service_area_updated` (counts and up to 50 added and removed codes) and `booking.member_hours_updated`.

## Booking forms

`POST /request-forms` and `PATCH /request-forms/:id` also take:

```ts
serviceAreaOnly?: boolean   // default false
booking?: null
  | { kind: 'ASSESSMENT', minutes: 15-720 (whole quarter hours), interval: 30 | 60 | 120 | 180 | 240,
      earliestDays: 0-30, buffer: 0 | 30 | 60, approval: boolean, memberIds: 1-50 distinct ids }
  | { kind: 'JOB', interval, earliestDays, buffer, memberIds,           // no duration and no approval
      services: 1-100 of { productId?: catalog item | null, name (1-200), description? (<=2000), minutes: 15-720 (quarter hours),
                            unitPriceCents: 0-100000000, unitCostCents?, taxable?, allowQuantity?, minQuantity?, maxQuantity? } }
```

- **Job booking services:**
  - Each is a copy of a catalog item, or typed in. Its duration and price can differ from the catalog.
  - With `allowQuantity` clients choose 1-99 within `minQuantity`-`maxQuantity`; otherwise the quantity is exactly 1.
  - A catalog item appears at most once per form and must be the company's.
  - Saving replaces the list in the given order.
  - Deleting the catalog item keeps the copy bookable and clears its `productId`.
- `serviceAreaOnly` needs a non-empty service area (409 `SERVICE_AREA_MISSING`).
- A booking needs open business hours (409 `BUSINESS_HOURS_MISSING`) and active members of the company (400).
- Forms return `serviceAreaOnly` and `booking` with `memberIds`. A job booking form returns its `services` (with ids); it has no `minutes` or `approval`.
- Deleting a form drops its bookable members and keeps its bookings.

## Offered times

- **Window:** times start when the business opens and repeat every `interval` while the whole duration fits the business hours.
- **Duration:** an assessment form has its own length. A job booking lasts the sum of each picked service's duration times its quantity, at most 12 hours.
- **Members:** a time is offered when at least one bookable, active member:
  - works then: their own hours, or the business hours;
  - has no timed visit or assessment that is scheduled or in progress within `buffer` minutes of it. Bookings awaiting approval count as busy.
- **What does not block:** anytime and unscheduled work, which has no times.
- **First day:** the first day is `earliestDays` open business days after today; 0 allows today, but only times still ahead. Times are offered up to 60 days ahead.
- **Daylight saving:** a time a daylight-saving change skips is left out.
- **Time zone:** times are local to the company time zone and shown with it, not the visitor's device zone.
- **Assignment:** the free member with the fewest booked minutes that local day gets the booking; ties go by name.

## Public routes (no session)

- `GET /public/request-forms/:slug` adds `serviceAreaOnly` and:

```ts
booking: null | { kind, minutes, approval, available: boolean,
                  timeZone?, earliest?, last?, openDays?,     // the last four only while available
                  currency?, services? }                       // job forms: id, name, description, minutes, unitPriceCents, quantity range
```

`available` is false without open business hours, active bookable members or (job forms) services, and when the notice ends after the last bookable day (30 open days with one open day a week, for example). Costs, tax flags and catalog links stay private.

- `GET /public/request-forms/:slug/availability?from=YYYY-MM-DD&days=1-14[&minutes=15-720]` returns `{ timeZone, earliest, last, days: [{ date, weekday, times: ['HH:MM'] }] }`.
  - The days start at `from` (or the earliest day) and stay within the bookable window.
  - Request forms answer 404.
  - A job booking form needs `minutes`, the length of the services being chosen (400 without it).
- `POST /public/request-forms/:slug/service-area { postalCode }` returns `{ inArea }`. It is always true when the form is not area-only.
- **Rate limit:** the two lookups share a limit of 120 per sender and form in 10 minutes (429 beyond).

## Submitting a booking

The submission ([request-forms.md](request-forms.md)) takes `booking: { date, time, services? }`. A job booking form needs `services: [{ id, quantity }]`; an assessment form refuses them.

1. **Area check.** An area-only form needs the postal code, and it must be in the area. Otherwise there is a 400 contact error `postalCode`: "<company> does not take online requests in this area. Contact them by phone or email instead."
2. **Booking presence.** A booking form without `booking`, or a request form with one, gives a 400 `booking` error. On a job booking form the picked services must be the form's, each once, within its quantity range, and at most 12 hours in total; otherwise the 400 `booking` error names the problem ("Choose at least one service", "Book 1-4 of Lawn mowing", "Hedge trim is booked one at a time", "That service is no longer offered").
3. **Re-check.** Inside the serializable transaction the picked time is checked again:
   - a time no longer offered gives 409 `SLOT_TAKEN`;
   - a form that cannot take bookings gives 409 `BOOKING_UNAVAILABLE`.
     In both cases nothing is created, so two clients never take the same member's time.
4. **What is created.**
   - The request is created as NEW with `bookedAt`.
   - A timed assessment is created for the member, and checklists marked for assessments are attached (audited with no actor).
   - The request becomes ASSESSMENT. With approval on, `approvalPending` is true.
   - **Job booking:** the request is converted (CONVERTED, `convertedJobId`) into a one-off job.
     - Its title is the service names ("Lawn mowing, Hedge trim" or "Lawn mowing and 3 more"), its description is 'Booked online through "<form>".', and `bookedAt` is set.
     - Its lines are the picked services at the form's prices, in the form's order, with the property's or company's default tax.
     - One timed visit at the booked time is created for the member, with the job's lines.
     - New-job checklists, custom fields and the On close invoicing default apply. The audit entries `job.created` and `visit.created` name no actor.
     - Job bookings are never held for approval.
5. **Audit and email.**
   - The audit entry is `request.booked_online`, with no actor; it holds the assessment, member, times and approval.
   - The office email `request.form_submitted` names the time and member:
     - with approval: "Booking needs approval: <client>, <time>";
     - without: "New booking from <client>: <time>".
   - For a job booking, the office email adds "Job #N booked for <time> with <member>: <services>." and the total. The client confirmation lists the services ("Lawn mowing × 2, Hedge trim") and the estimated total. A confirmation is not sent if the job is no longer active or its visit is no longer scheduled.
   - Without approval, a client with an email is sent `request.booking_confirmed` at once.
6. **Confirmation.** The response adds `booking: { label, pending }`, where `label` is, for example, "Monday, 19 October 2026 at 09:00 (Europe/London)". Unless the form sets its own:
   - the title is "Request sent" (pending) or "You're booked";
   - the message names the time.
     A repeated submission key returns the same booking.

## Approval

- **While a booking awaits approval:**
  - the request shows **Needs approval** (`displayStatus` NEEDS_APPROVAL, filter `status=NEEDS_APPROVAL`);
  - it sits in the pipeline's New column and is counted on the dashboard (`stats.requestsNeedingApproval`);
  - the schedule shows its assessment as an outlined "Awaiting approval" block.
- **What a held booking refuses (409 `BOOKING_PENDING`):**
  - editing, starting, completing or cancelling its assessment;
  - converting the request;
  - tracking time on the assessment.
    Its client gets no appointment reminders.
- **`POST /requests/:id/booking/accept`** (office users with request edit):
  - clears the hold and records `approvedAt` and `approvedById`;
  - emails the client a booking confirmation when they have an email;
  - audits `request.booking_accepted`.
    Accepting again returns the same result without a second email. A request that was not booked gives 409 `NOT_BOOKED`.
- **`POST /requests/:id/booking/decline { message?, notify }`:**
  - cancels the assessment, which frees the time, and completes open sales tasks;
  - archives the request as lost with the reason "Booking declined";
  - emails the client the staff-edited `message` when `notify` is set and they have an email;
  - audits `request.booking_declined`.
    Declining again changes nothing; declining an accepted booking gives 409 `NOT_PENDING`.
- **Other ways a hold ends:** archiving the request, or Mark as lost in the pipeline, also cancels the assessment and releases the hold, without a note to the client.
- **Stale confirmations:** a confirmation queued before the booking was declined, archived or moved is not sent. Its outbox event ends NEEDS_CONFIGURATION with `BOOKING_NOT_CONFIRMED`.
- **Consent:** booking confirmations and decline notes are transactional, so they go whatever the marketing consent.

## Database rules (migrations 045 and 046, SQL only)

- `Company_service_area_check`: the codes' format, at most 500, no nulls.
- `User_booking_hours_check`: booking hours are an object or null.
- `RequestForm_booking_check`: a request form has no booking settings; an assessment form has a duration and may require approval; a job form has neither; every booking form sets its interval, earliest day and buffer within their choices.
- Company-scoped keys:
  - `RequestFormBookable_form_scope_fkey` and `RequestFormBookable_user_scope_fkey` keep bookable members in the form's company;
  - `ServiceRequest_approver_scope_fkey` keeps the approver in the request's company.
- `ServiceRequest_booking_check`:
  - only online submissions are booked;
  - a pending booking is an ASSESSMENT request without an approval;
  - an approval names its approver.
- `ServiceRequest_pending_idx` indexes the held bookings.
- `RequestFormService_form_scope_fkey` and `RequestFormService_product_scope_fkey` keep services with their form and catalog item in one company. Deleting the item sets only `productId` to null (`Product_company_id_key` backs the scoped key).
- `RequestFormService_content_check`: a trimmed name, an optional non-empty description, quarter-hour durations up to 12 hours, prices and costs within line-item limits, positions 0-99, and a 1-99 quantity range only when clients may choose (otherwise exactly 1). `RequestFormService_formId_productId_key`: one copy per catalog item and form.

## Web

- **Settings, Requests and bookings:**
  - each form's booking summary and "service area only";
  - an Availability block with the business-hours summary, the service-area list and each member's online-booking hours (Edit).
- **Form builder:** "Booking and service area" with the request, assessment booking or job booking choice, the booking settings, the bookable members and the area switch. A job booking lists its **Bookable services** (duration, price kept as typed, "Clients choose a quantity" with a range, a client description) with "Choose a product or service…" and **Add service**.
- **Public job form:** "Choose your services" with each service's duration and price (and "each" when a quantity can be chosen), a Quantity select, the running length and price ("3 h 30 min · £480.00 before tax"), then the times for that length and **Confirm booking**.
- **Jobs and schedule:** a job booked online shows a "Booked online" badge, and its schedule cards read "Job visit · booked online".
- **Public form:**
  - checks the postal code on step 1;
  - ends with "Choose a date and time": a week of days (Closed, Full, or the number of times), the times, and the choice;
  - after a taken time it reloads the times and asks for another.
- **Request page:** a "Needs approval" banner with Accept and schedule and Decline (a note dialog), or "Booked online" / "Booking declined". Create quote and Create job are hidden while a booking is held.
- **Lists:** the requests summary and dashboard count bookings awaiting approval, and `/requests?status=NEEDS_APPROVAL` opens filtered.

## Not supported

- Drive-time limits in booking forms: staff Find a time counts drive time with the Google Maps provider ([visit-scheduling.md](visit-scheduling.md)), but booking forms do not, since that would send every visitor's address to the maps provider before they book.
- Showing a price for an assessment.
- Booking from inside the client hub.
- A service area drawn as a radius on a map; service areas are postal codes.
