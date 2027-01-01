# Home and activity log

Home answers what is next and what waits. The activity log says who did what.

## Home

`GET /dashboard` gives office users with the menu entry the figures of the company, and field users their own visits.

- **Visits:** by day, with the time, client, address and team. **Late** comes first: visits that should have ended before today and are still open, at most three, the oldest first. Then today, also when it is free, and the days after it. The API returns up to twelve visits from today on, by the company's time zone, so late visits never hide today's. The page shows all of today's visits and the next five after today.
- **Open work:** requests, quotes that wait for an answer, active jobs, jobs to invoice and unpaid invoices. Each opens its list, filtered.
- **Money received:** by month, for people who may see invoices and prices.
- **Recent activity:** the last changes in plain words, for office users. Signing in and out is not listed here.

People see only what their [permissions](permissions.md) allow; users limited to their own schedule see their own visits.

## Activity log

Administrators open it from the profile menu (`/audit`). It lists what was recorded in plain words ("Invoice sent"), with the person and the time, and leads to the record while that has a page. It has a search and shows 40 entries at a time.

The stored names of the actions do not change. `apps/web/lib/activity.ts` turns them into sentences: "client.created" reads "Client created", and names that do not read well have a sentence of their own. The feed behind the bell is a different list, see [activity feed](activity-feed.md).

## Tests

`tests/integration/own-schedule.test.mjs`, `apps/web/tests/home.test.cjs`, `apps/web/tests/activity.test.cjs`, `tests/e2e/daily-screens.spec.mjs`.
