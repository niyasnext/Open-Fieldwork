# Team productivity

Office users with Reports, everyone's timesheets and viewing jobs (Reports already needs Show pricing), and administrators.

- **Route:** `GET /reports/team-productivity?from=&to=` (by visit date; both or neither) returns `{from, to, timeZone, currency, columns, summary, rows}`: one row per active team member, plus deactivated members with work in the range, by name.
- **Visits:** the member's assigned visits starting in the range. Cancelled visits never count.
- **Job revenue,** for visits in the range:
  - a one-off job's value with its **last** visit, when that visit is in the range (the value is the job's line items after its discount, before tax: the job costing revenue);
  - each visit of a recurring per-visit job at its own price;
  - any other visit whose priced lines differ from the job's (a customized visit price), at its own price.
  - **Split:** among the visit's assignees by the finished time each tracked on that visit; equally when none of them tracked any; an assignee who tracked nothing while another did gets nothing. Time from someone not assigned does not count. Whole cents that add up (largest remainder). Revenue on a visit nobody was assigned to is shown in the summary as not attributed.
- **Time:** finished, undeleted time entries started in the range. **Time tracked on jobs:** entries on a job or visit; **General time tracked:** the rest (including assessment time); **Total time tracked**; all as HH:mm.
- **Job productivity:** revenue per hour of job time; **Overall productivity:** revenue per hour of all time; none without time.
- **CSV:** `GET /reports/team-productivity/csv` with the same range and `columns` (`team-productivity-report.csv`).
- **Web:** a **Team productivity** card after Clients with ranges (Last week, Last 30 days, Last month, This year, Last 12 months, All time, Custom range), Columns, Export CSV, four totals (Visits, Job revenue, Not attributed, Time tracked) and the table.
