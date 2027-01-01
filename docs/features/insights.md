# Insights dashboard

Insights shows how the business is doing at a glance: leads, revenue, cashflow, jobs and profit. Each widget uses the same rule as the report it opens, so the two always agree.

Sections: Overview, Revenue (revenue, revenue by lead source, revenue heatmap), Cashflow (receivables, projected income, invoice payment time, payment methods), Lead conversion (conversion time, quote approval time, lead funnel), Profit and loss, and Jobs.

## Who

Office users with the **Reports** switch, and administrators. The clients who owe most (Cashflow) and Profit and loss need more, as described below. The menu entry **Reports** opens it for the same people, with **Insights** and **Reports** as tabs. Field users, viewers and anyone without Reports get 403; signed-out callers get 401. Every figure is for the caller's company only. Each widget reads one snapshot (`RepeatableRead`).

## Rules

All days are company-local, and "the last 30 days" and "the last 90 days" include today.

- **Periods:** `period=MONTH_TO_DATE | LAST_MONTH | YEAR_TO_DATE | LAST_30_DAYS`, resolved against the company's today. Custom dates use `from` and `to` together (inclusive, at most ten years). A period and dates together, only one date, or a start after the end is 400.
- **Overview** (`GET /insights/overview`, month to date by default). Five counts, each compared with the same dates a year earlier (29 February becomes 28 February). The trend is in basis points, and is null when the earlier count is 0.
  - _New leads:_ clients added. Every client starts as a lead.
  - _New requests._
  - _Converted quotes:_ jobs created from a quote.
  - _New one-off jobs_ and _new recurring jobs:_ by whether the job has a recurrence.
- **Revenue** (`GET /insights/revenue?range=`). Revenue means sent invoices that are not drafts or voided: subtotal less discount, before tax, by the local day each was sent. This is the revenue goals rule ([revenue-goals.md](revenue-goals.md)).
  - **Ranges:**
    - `LAST_12_WEEKS`: weeks from the company's first weekday (time settings).
    - `THIS_YEAR`: twelve months, with last year's months and both years to date.
    - `LAST_12_MONTHS`.
    - `LAST_YEAR_TO_DATE`, `LAST_2_YEARS_TO_DATE` and `LAST_3_YEARS_TO_DATE`: calendar months from 1 January of that year through this month.
  - **Year-to-date comparison:** runs through today and through the same day last year.
- **Revenue by lead source** (`GET /insights/revenue-by-lead-source`). This is the lead source report ([lead source report](reports/lead-sources.md)) for leads created in the last 90 days: each lead's first sent invoice, by source. The amount is that report's invoice value, which is the invoice total, so the widget matches the report it opens.
  - Sources without invoice value are left out. "No lead source" comes last.
- **Cashflow** (`GET /insights/cashflow`; the period applies to payment methods only, last 30 days by default).
  - **Receivables:** the client balance summary over all time gives the clients owing and their total. It also lists the three clients who owe most, with the balance of their past-due invoices; this list (`receivables.top`) is null for users who may not view invoices or have clients off the menu ([permissions.md](permissions.md#clients-of-assigned-work)).
  - **Projected income:** the projected income report's "due within 7 days" (today and the next six days).
  - **Invoice payment time:** the average whole days from sent to paid in full, for invoices fully paid in the last 30 days, against the 30 days before. Paid in full means the latest payment or applied deposit of a paid invoice, as in the invoices report.
    - **Residential and commercial:** `paymentTime.residential` and `paymentTime.commercial` split the same figures. Commercial clients have the company name as their primary name.
  - **Payment methods:** payments and deposits (not voided) received in the period, by method, with each method's share. Refunds are not taken off.
- **Lead conversion** (`GET /insights/lead-conversion`).
  - **Conversion time:** the average time from a lead's creation to becoming a client, rounded to whole days. A lead becomes a client at its first approved quote, job or sent invoice. It covers clients converted in the last 30 days, against the 30 days before.
  - **Quote approval time:** runs from sending (or from creating, if the quote was never sent) to approval, or to the quote's job when it was converted without an approval. It covers the last 30 days, against the 30 days before.
  - **Lead funnel:** leads created in the last 90 days, how many have a sent quote, and how many have a job.

## Web

The **Insights** page starts with the overview. Below it, tabs show one subject at a time: Revenue, Profit (with Job costing), Cashflow, Lead conversion and Jobs.

- **Overview:** Month to date, Last month, Year to date or Custom. Custom dates must both be chosen. The metric cards show the trend chip and last year's value.
- **Revenue:**
  - A range selector and a bar chart. _This year_ adds last year's bars and the year-to-date comparison. On phones, every other date label shows.
  - The lead source shares.
- **Cashflow:** four cards, plus a period switch on payment methods.
- **Lead conversion:** three cards. For times, a fall is shown as good news.

Each card links to the report it names.

## Jobs, and Profit and loss

Work is valued before tax and discounts:

- **One-off job:** its line items split over its scheduled visits, as the visits report does.
- **Per-visit recurring job:** a visit is worth its own line items.
- **Fixed-price recurring job:** its contract line items count on each open or invoiced invoicing reminder date ([batch-invoicing.md](batch-invoicing.md)).
- **Recurring job without a billing setup:** counts nothing.
- **Cancelled visits:** never count.

Routes need the Reports switch:

- **`GET /insights/scheduled-value?range=NEXT_14_DAYS|NEXT_4_WEEKS|NEXT_4_MONTHS`** (4 weeks by default): days or weeks from the start of this week, or months from this month, with each bucket's value and the total. It compares with the average week of the four weeks before this week.
- **`GET /insights/jobs`:**
  - **Recurring vs one-off:** the visits that started in the last 30 days, counted and valued, with the recurring share.
  - **Average job value:** one-off jobs whose single visit started in the last 30 days, and recurring jobs with a visit or invoicing reminder in them. Each job counts once at its line-item value; a recurring job counts at its contract value. Each has a trend against the 30 days before.
  - **Monthly recurring job value:** recurring work completed in the last calendar month (completed per-visit visits and fixed-price reminders) against the month before.
  - **Top performing team members:** the team productivity report for the last 30 days: the three with the highest visit value and their visit counts. Shown only with at least three active users.
- **`GET /insights/profit?view=COMPLETED|ACTIVE`:** needs Job costing too (403 without it). Recent one-off jobs are the five latest from the last year, from the one-off jobs report.
  - **Completed:** revenue, cost, profit and profit percentage. With a profit margin alert ([job-costing.md](job-costing.md)), each row is marked below it or not.
  - **Active:** costs so far, without a percentage.

**Web:** Insights has the subject **Profit** for users with Job costing, with a Completed / Active switch. Rows below the alert are tinted and give the alert text, and a note says "Set a profit margin alert in job costing to highlight jobs below it." when none is set. The subject **Jobs**:

- Scheduled job value with a range menu, bars and "average week (last 4 weeks)". On phones, every other day label shows.
- Recurring vs one-off shares.
- Average job value with trend chips.
- Monthly recurring job value with a trend.
- Top performing team members, or "Shown once the account has at least three active users.".

## Revenue heatmap

Sent invoice value by the postal area of the invoice's service address, last month by default, shaded on a map. Built on the maps boundary ([maps.md](maps.md)).

- **Route:** `GET /insights/revenue-heatmap?period=LAST_MONTH|MONTH_TO_DATE|YEAR_TO_DATE|LAST_30_DAYS` (last month by default) or `?from=&to=`, with the Insights date rules and the same permission (Reports).
- **Answer:** `{period, from, to, today, timeZone, country, totalCents, areas: [{area, invoices, totalCents, latitude, longitude, pins}], unplaced: {invoices, totalCents}}`.
- **Revenue:** the Insights rule. Sent invoices that are not drafts or voided, subtotal less discount, before tax, by the day each was sent.
- **Postal area:** the company's country decides which rule applies.
  - United States: the five-digit ZIP;
  - Canada: the first three characters;
  - United Kingdom: the outward code, which is everything before the last three characters (`M1 1AE` gives `M1`);
  - other countries: the whole postal code, spaces and punctuation ignored.
- **Place:** each area is drawn as a circle at the middle of its invoices' property pins, sized by value (its area follows the value), rather than shading postal boundaries, which are not available everywhere. An area with no pin is listed without a place.
- **Apart:** invoices without a single service address (combined invoices, or none) or without a usable postal code. They are counted and listed below the map.
- **Web:** a **Revenue heatmap** card in the subject Revenue with the four periods, the map (Google Maps, the labeled test grid, or none with maps off), and a table of areas with invoices, value and share. Pointing at a row picks out its circle.

## Not supported

- Payouts from a payment provider ([payments.md](payments.md)).
- Choosing or rearranging the widgets.

## Tests

- `apps/api/src/operations/insights.test.ts`: periods, year-earlier dates, trends, buckets, whole days and payment days.
- `apps/api/src/operations/insights-jobs.test.ts`, `apps/api/src/operations/insights-heatmap.test.ts`.
- `apps/web/tests/insights.test.cjs`, `apps/web/tests/insights-jobs.test.cjs` and `apps/web/tests/insights-heatmap.test.cjs`: queries, trend chips, bar scale, axis labels and the funnel.
- `tests/integration/insights.test.mjs`, `tests/integration/insights-jobs.test.mjs` and `tests/integration/revenue-heatmap.test.mjs`: each widget against seeded records, its agreement with the lead source and client balance reports, and permissions and isolation.
