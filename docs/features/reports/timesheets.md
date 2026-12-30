# Timesheets report

Office users with Reports and everyone's timesheets, and administrators.

- **Route:** `GET /reports/timesheets?from=&to=&groupBy=day|week` (both dates or neither) returns `{from, to, timeZone, columns, summary: {entries, hours, people: [{userId, name, seconds, hours}]}, rows, chart}`: finished, undeleted time entries started in the range (local dates), by person, then start; at most 5,000. A running timer has no end yet and appears once stopped. Rows include `approved`.
- **Columns:** Name (fixed), Date, Start time and End time (local HH:mm), Hours (two decimals), Working on (the category and the job or request it was for, linked: "Visit: Job #12 — Hedges"; otherwise the category), Note, Client name (through the job, visit or assessment; hidden until chosen).
- **Chart (Growth and Cumulative):** `chart: {groupBy, regrouped, omitted, points: [{start, createdHours, approvedHours, cumulativeCreatedHours, cumulativeApprovedHours}]}`; `groupBy` is `day` (default) or `week`, anything else is 400.
  - Created is the hours of every finished entry on the company-local day it started. Approved counts only the entries approved or paid, on the same day.
  - Every day or week of the range is a point. With all time, the points run from the first entry to the last.
  - Weeks start on the company's week start (time settings, Monday by default) and are labeled by their first day.
  - A range of more than 400 days by day is shown by week (`regrouped`). Beyond 520 weeks, only the latest are shown (`omitted`); the earlier ones still count in the running totals.
  - The CSV ignores `groupBy`.
  - **Web:** the card has **List**, **Growth** and **Cumulative**, and Day and Week for the charts. The SVG line chart shows both series with a legend, a rounded hours axis, spaced date labels, a tooltip per point (created and approved hours) and a description for screen readers.
  - **Tests:** `apps/api/src/time/timesheet-chart.test.ts`, `apps/web/tests/timesheet-chart.test.cjs`, and the timesheets scenario in `tests/integration/invoices-report.test.mjs`.
- **CSV:** `GET /reports/timesheets/csv` with the same range and `columns` (`timesheets-report.csv`).
- **Web:** a **Timesheets** card after Salesperson performance with the same ranges as Client communications (default This week), per-person and total hours, Columns, both exports and the table.
