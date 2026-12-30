# Job costing

The job page's profit bar shows revenue, costs and margin for a job, and an optional company-wide profit alert flags one-off jobs whose margin falls below a minimum. Costs and profit are internal; clients never see them.

## Route

`GET /api/v1/jobs/:id/costing` is office-only and needs jobs VIEW plus the **Job costing** switch, which itself needs Show pricing and everyone's timesheets. Field users get 403, a Crew lead preset gets 403, and another company's job gives 404.

```ts
{ window: 'ALL_TIME' | 'LAST_30_DAYS', fromDate: string | null, toDate: string | null,
  revenueCents, lineItemCostCents, laborCostCents, expenseCents, totalCostCents, profitCents,
  marginBps: number | null, complete: boolean, runningTimers: number, visits?: number, invoiceReminders?: number,
  profitAlert: { thresholdBps: number, below: boolean, label: string | null } | null }
```

`profitAlert` is set for one-off jobs while a profit alert is on, from the live margin.

## Rules

1. **One-off jobs** are costed over their whole life.
   - **Revenue:** the job's line item totals minus the job discount, before tax.
   - **Line item cost:** Σ quantity × unit cost, rounded to cents.
   - **Labor:** stopped, payable time entries at their snapshotted hourly cost, computed with seconds.
   - **Expenses:** the job's non-deleted expenses, credits included.
2. **Recurring jobs** are costed over the last 30 days, including today, as company-local dates (`fromDate`–`toDate`).
   - **Per-visit (and not yet configured) billing:** revenue is the price of each visit starting in the window, so a custom visit price counts.
   - **Fixed-period billing:** revenue is the job price after discount × the invoicing reminders due in the window, cancelled ones excluded.
   - **Line item cost:** the cost of the visits starting in the window. Cancelled and unscheduled visits do not count.
   - **Labor:** time entries that start in the window.
   - **Expenses:** expenses dated in the window.
3. **Results.**
   - `profitCents` is revenue − costs.
   - `marginBps` is profit / revenue in basis points, and null without revenue.
   - `complete` is true once the job is no longer ACTIVE. The web card then headlines the margin; until then it shows **Costs so far**.
   - `runningTimers` counts timers that are still running and therefore not counted yet.

## Web

On jobs, staff with Job costing see a **Job costing** card:

- the headline (Profit margin or Costs so far) and the profit;
- a bar of line items, labor, expenses and profit, with a legend;
- the rows: Total price (before tax, after discounts), Line item costs, Labor (stopped timers), Expenses and Profit;
- what the figures cover ("The whole job." or "The last 30 days, including today (Sep 17 – Oct 16) · 3 visits.");
- a note about running timers.

## Profit alerts

One account-wide minimum margin for one-off jobs. The data is `Company.profitAlertBps` (1–10000, null = off), `Company.profitDigestSentAt` and `JobProfitFlag` (one per job; it is deleted with the job) (migration 040).

### Routes

- `GET /api/v1/settings/profit-alert` returns `{ thresholdBps, flaggedJobs }`.
- `PUT /api/v1/settings/profit-alert` takes `{ thresholdBps: 1–10000 | null }` and returns the same shape.
- Both are office-only and need the **Job costing** switch. Field users and staff without Job costing get 403; other keys or values give 400. The change is audited as `settings.profit_alert_updated` (from, to, flagged jobs).

### Rules

1. **Which jobs qualify.** Every one-off job with a price (revenue above zero), active and closed alike. The margin is the job costing margin (whole life). Recurring jobs are not covered.
   - An active job can trigger an alert, since costs recorded so far already show the margin falling.
   - A job without a price has no margin and is never flagged.
2. **Flags.** A job is flagged while its margin is below the alert; exactly at the alert is not below.
   - Changing the alert re-evaluates every one-off job at once, **quietly**: no activity notice per job, though the next digest lists them.
   - Turning the alert off removes every flag and cancels a digest that has not gone out (`CANCELED`, `PROFIT_ALERT_OFF`).
3. **The automatic check.** It runs every 5 minutes from the outbox worker (`PROFIT_ALERT_SWEEP_MS`), first one interval after the process starts.
   - A job **newly** below gets a flag and one audit notice `job.profit_alert` (no actor; metadata: job number, client, margin, alert).
   - A job that stays below keeps its flag and when it was raised, with its latest margin, and is not announced again.
   - A job that recovers loses its flag, so a later drop is announced again.
   - Margins far below zero are stored at a floor of −20,000,000%.
4. **The daily digest.** The check also sends the digest once per company-local day, from 08:00 (`PROFIT_DIGEST_HOUR`), while the alert is on.
   - It lists jobs flagged since the last digest; the first digest lists every flagged job.
   - It goes to every active administrator through the configured mail adapter.
   - It is built at delivery from the current flags: at most 50 jobs, then a count, and a count of jobs that have since recovered.
   - It is cancelled if the alert is off, every listed job has recovered (`PROFIT_DIGEST_JOBS_RECOVERED`), or there is no active administrator.
   - A day with no new drops sends nothing.
5. **Where it shows.**
   - The job costing response carries `profitAlert`, and the card shows a label such as "42% – 8pts below your 50% alert".
   - Reports jobs carry `profitAlert` (from the last check), and the report carries `profitAlertBps`. Staff without Job costing get neither.
   - Dashboard recent activity leaves out `job.profit_alert` for staff without Job costing, since it carries margins.

## Related reports

- The job table on the Reports page is based on invoiced revenue. Its profit alert warning and filter use the job costing margin, so the two can differ.
- The [one-off jobs report](reports/one-off-jobs.md) carries job costing columns for users with Job costing.
- Insights shows profit for the five latest one-off jobs ([insights.md](insights.md#jobs-and-profit-and-loss)).

## Not supported

- Profit alerts for recurring jobs.
- A different alert per job or service.
