# Visits report

- **Route:** `GET /reports/visits?dateMode=START|UNSCHEDULED&from=&to=&clientId=&item=&completed=ALL|YES|NO&assignedTo=` returns `{…filters, timeZone, currency, columns, totals, rows}`, in start order, at most 5,000.
  - **Start within:** visits starting in the range (all time: every dated visit). **Unscheduled:** visits without a date; dates are then refused (400). Cancelled visits are never listed and do not count towards a one-off job's scheduled visits.
  - **Line item:** visits with a line of that name (ignoring case and spaces); the web offers the catalog's items.
  - **Completed:** completed visits, or the others. **Assigned to:** a team member, or `UNASSIGNED` for visits with nobody.
- **Columns:** Job # (fixed, linked), then Date ("(anytime)" for anytime visits, "Unscheduled" without one), Visit title (the job title; visits have no title of their own), Client name, email and phone, Service street, city and postal code, Visit completed, Assigned to, Line items (the visit's own priced lines), One-off job, Visit based, Scheduled duration (hours as a decimal; none for anytime visits), Time tracked (finished, undeleted time entries on the visit, as HH:mm), Job type (One-off or Recurring), and each job custom field.
  - **One-off job:** the job's value divided over its scheduled visits, in whole cents that add up to the job's value; an unscheduled visit shows none.
  - **Visit based:** for recurring jobs billed per visit, the visit's own price (its lines). Fixed-period recurring jobs show neither.
- **Totals:** one-off jobs (each job with a listed visit once, at its whole value), recurring jobs (the per-visit prices) and their sum, with the number of visits. The client filter narrows the rows but not the totals; every other filter changes both.
- **CSV:** `GET /reports/visits/csv` with the same filters and `columns` (`visits-report.csv`), ending with a Totals line.
- **Web:** a **Visits** card after Requests: "Start within | Unscheduled", the range (start within only), client, line item, "All visits | Completed | Not completed" and "Anyone | Unassigned | <member>" filters, Columns, both exports, four totals and the table.
