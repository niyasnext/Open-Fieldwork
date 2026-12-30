# Revenue goals

Administrators set one annual revenue goal per calendar year, and anyone with the Reports switch sees progress toward it on the business reports page.

- **One goal per year:** one annual goal per calendar year (January 1–December 31), greater than zero.
- **Who:** administrators set, edit and remove goals; office users with the Reports switch see progress.
- **Which years:** this year and next, never past years.
- **Revenue:** the total of sent invoices, paid or not, after discounts and before tax.
- **Progress view:** progress as a percentage and the annual target; reference lines at the goal ÷ 52 (weekly) and ÷ 12 (monthly); the previous year's revenue while setting a goal; no on-track indicator.

## Data

`RevenueGoal` (migration 035):

- **Columns:** company, `year`, `amountCents`, who created and last changed it.
- **Rules:** unique per company and year; `RevenueGoal_amount_check` requires an amount above zero and a year from 2000 to 2200.

## API

Code: `apps/api/src/operations/revenue-goals.ts`.

- `GET /revenue-goals?year=` (office users with the **Reports** switch; default: the company's current year) returns:
  - `{year, years: {current, next}, timeZone, goal: {amountCents, updatedAt} | null}`;
  - `revenueCents` and `previousYearRevenueCents`;
  - `progressBps` (10000 = 100%, not capped), `monthlyTargetCents` (goal ÷ 12) and `weeklyTargetCents` (goal ÷ 52);
  - `months` with each month's revenue and running total;
  - `canManage` (an administrator, and the current or next year).
- `PUT /revenue-goals/:year {amountCents}` and `DELETE /revenue-goals/:year {}` are for **administrators**, for the current and next year in the company's time zone only.
  - **Errors:** another year returns 400 "Revenue goals can be set for <this year> and <next year> only". Amounts must be whole cents from 1 to 2,000,000,000. Removing a missing goal returns 404.
  - **Audit:** `revenue_goal.set` (`year`, `before`, `after`) and `revenue_goal.removed`.
- **Revenue:** invoices that are not drafts or voided (issued, partly paid, paid or written off), by the company-local month of `issuedAt`. Each counts its subtotal minus discount, before tax (the same rule as job revenue in the reports).

## Web

Business reports opens with a **Revenue goal** card:

- **Header:** the year, "Sent invoices after discounts, before tax.", a this-year/next-year switch, and **Set goal** / **Manage goal** for administrators.
- **With a goal:** revenue "of" the goal with the percentage, a progress bar, monthly and weekly targets, and a month-by-month bar chart with a dashed **Monthly target** line.
- **Without a goal:** "No revenue goal for <year>." with the previous year's revenue.
- **Dialog:** the amount (thousands separators allowed; a comma anywhere else, as in 1234,5, is refused), the previous year's revenue as a hint, and **Remove this goal** with a confirmation.

## Not supported

- Weekly chart views.
- Progress outside the reports page.
- On-track indicators.
