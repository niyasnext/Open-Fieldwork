# Architecture overview

Open Fieldwork is field service management software for one company per installation: clients, requests, quotes, jobs, scheduling, time, expenses, invoicing and payments. It is a TypeScript monorepo with a Next.js web app, a NestJS REST API and a PostgreSQL database accessed through Prisma.

Related documents: [data model](data-model.md), [database](database.md), [security](security.md),
[integrations](integrations.md), [PDF documents](pdf-documents.md) and [interface conventions](ui-conventions.md). Each
feature has its own page in [docs/features](../README.md#feature-reference).

## Repository layout

| Path                | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`          | `@open-fieldwork/api`, the NestJS API. Source in `src/`, unit tests beside the code (`*.test.ts`, run with `tsx --test`), bundled PDF fonts in `assets/fonts`.                                                                                                                                                                                                                                                                                                  |
| `apps/web`          | `@open-fieldwork/web`, the Next.js web app: `app/`, `components/`, `lib/`, `public/sw.js`, and helper tests in `tests/`.                                                                                                                                                                                                                                                                                                                                        |
| `packages/database` | `@open-fieldwork/database`: `prisma/schema.prisma`, versioned SQL migrations in `prisma/migrations/`, `migrate.mjs` that applies them, and the seed script `prisma/seed.ts`. See [database](database.md).                                                                                                                                                                                                                                                       |
| `scripts`           | What the root `pnpm` commands run: `quickstart.mjs`, `setup-env.mjs` (writes `.env` with random credentials), `dev.mjs` and `api-dev.mjs` (development servers), `database.mjs` (migrate, seed), `seed-demo.mjs` (demo records through the REST API), `test-integration.mjs`, `test-e2e.mjs`, `test-migrations.mjs`, `check-migrations.mjs`, `check-dco.mjs`, `release-notes.mjs` and `pdf-specimens.mjs` (sample PDFs, see [PDF documents](pdf-documents.md)). |
| `tests/integration` | HTTP suites run by `pnpm test:integration` against the compiled API, real PostgreSQL databases (`open_fieldwork_test_<n>`), object storage and Mailpit.                                                                                                                                                                                                                                                                                                         |
| `tests/e2e`         | Browser tests run by `pnpm test:e2e` with Playwright against the built web app and API, with the database `open_fieldwork_e2e`.                                                                                                                                                                                                                                                                                                                                 |
| `tests/migrations`  | Guard scripts for the database rules and the upgrade from 0.1.0; see [database](database.md#migration-guard-tests).                                                                                                                                                                                                                                                                                                                                             |
| `deploy/`           | `compose.app.yaml` (an overlay that adds the `migrate`, `api`, `web` and `seed` containers to the root `compose.yaml`), `next.config.mjs` (the plain-JavaScript copy of the web config used in the web image) and `copy-prisma-client.mjs` (copies the generated Prisma client into the deployed API package during the image build). Running it yourself: [self-hosting](../getting-started/self-hosting.md).                                                  |
| `compose.yaml`      | Local services (Compose project `open-fieldwork`) on loopback-only ports: PostgreSQL 17, SeaweedFS (S3-compatible storage) and Mailpit.                                                                                                                                                                                                                                                                                                                         |
| `Dockerfile`        | Multi-stage build of the `api`, `web` and `tools` images. `tools` runs migrations and the seed.                                                                                                                                                                                                                                                                                                                                                                 |

The workspace uses pnpm workspaces (`pnpm-workspace.yaml`) and Turborepo (`turbo.json`) for `build`, `typecheck` and `test`. Node 22.12 or later is required; the Docker images use Node 24.21.0 and CI a current release of Node 24 (`.nvmrc`), and pnpm 11.25.0 is pinned through `packageManager` and Corepack.

## Web and API responsibilities

```mermaid
flowchart LR
  subgraph people [People]
    office[Office and field staff]
    client[Clients]
  end
  subgraph installation [One installation]
    web["Web app<br/>Next.js, port 3100"]
    api["API<br/>NestJS, port 4100"]
    db[("PostgreSQL")]
    files[("S3-compatible<br/>file storage")]
  end
  mail["SMTP server or<br/>Amazon SES"]
  maps["Google Maps<br/>(optional)"]

  office -->|pages| web
  client -->|portal, forms| web
  web -->|/api/v1| api
  api --> db
  api --> files
  api -->|email| mail
  api -->|addresses| maps
  office -.->|signed links| files
```

**The web app is presentation plus the `/api/v1` proxy.** It renders screens, keeps view state, runs the offline service worker and sync queue, and calls `/api/v1/...` on its own origin with the session cookie (`apps/web/lib/api.ts`). `next.config.ts` rewrites `/api/v1/:path*` to `API_INTERNAL_URL` (default `http://127.0.0.1:4100`; `http://api:4100` in the web image). The rewrite is a transport proxy with Next.js's default 30-second proxy timeout. It reuses connections, so the API keeps an idle one open for 65 seconds, longer than the web app does. The web app holds no business rules, credentials or database access, and every figure it shows comes from the API.

**The API owns everything else:** input validation (strict zod schemas), authentication and authorization, money calculations, workflows and state transitions, all data access, file storage and signed storage URLs, PDF rendering, email, provider calls, background work and the audit log. Hiding a control in the web app is a convenience only; the API enforces every rule itself. For example, office users without the Show pricing permission receive JSON responses with every `*Cents` field removed (`apps/api/src/common/pricing.interceptor.ts`).

## API

### Request pipeline

`apps/api/src/main.ts` builds one Nest application:

1. **Configuration checks before start-up.** A malformed `MFA_ENCRYPTION_KEY`, `MAPS_MODE` (or `google` without valid keys), `PAYMENTS_MODE` (or `simulated` in production), `SES_FEEDBACK_TOPIC_ARNS`, `TRUSTED_PROXIES` or storage combination stops the API. The upload cleanup module also refuses a wrong `UPLOAD_CLEANUP` or `UPLOAD_PENDING_TTL_HOURS` when it starts. Settings that are simply unset leave the feature off.
2. **Middleware:** `helmet()` security headers, `cookie-parser`, JSON bodies up to 5 MB (the raw body is kept for webhook signature checks), `text/plain` bodies up to 256 kB (accepted only on routes marked as plain-text webhooks), and `Cache-Control: no-store` on every `/api/v1` response.
3. **Global prefix** `/api/v1` and CORS for the comma-separated `WEB_ORIGIN` list, with credentials.
4. **Global `AuthGuard`** (`apps/api/src/auth/auth.module.ts`): trusted `Origin` and JSON content type on mutations, the session cookie, route permission requirements, office area access and client reachability. See [security](security.md).
5. **Global `PricingInterceptor`** (money redaction, above) and **`ApiExceptionFilter`** (`apps/api/src/common/errors.ts`).
6. **Listen** on `HOST` (default `127.0.0.1`) and `PORT` (default `4100`). The API image sets `HOST=0.0.0.0`.

### Module map

Each directory under `apps/api/src` is one or more Nest modules registered in `main.ts`:

| Directory        | Responsibility                                                                                                                                                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth`           | Sign-in, sessions, the global guard, two-step sign-in (MFA), password reset.                                                                                                                                                                                                                    |
| `common`         | Prisma service and serializable-transaction helper, audit (`record`) and outbox (`enqueue`) helpers, role and permission checks, money and validation helpers, OpenAPI contract additions, client address and trusted proxies, the error filter, the pricing interceptor, offline-sync helpers. |
| `crm`            | Clients, properties, contacts, requests, notes and mentions, client import, export, merge and deletion, CRM reports.                                                                                                                                                                            |
| `work`           | Quotes (details, optional items, versions, templates, payment schedules), jobs (status, follow-up surveys, metrics), quote and job reports.                                                                                                                                                     |
| `scheduling`     | Visits, recurrence, assessments, schedule events and tasks, availability, bulk scheduling, team notices and reminders.                                                                                                                                                                          |
| `teams`          | Crews.                                                                                                                                                                                                                                                                                          |
| `time`           | Time tracking, timers and timesheets.                                                                                                                                                                                                                                                           |
| `expenses`       | Expenses, expense codes, receipts and reimbursement batches.                                                                                                                                                                                                                                    |
| `checklists`     | Checklist templates and revisions, instances, image and signature uploads, PDFs and reports.                                                                                                                                                                                                    |
| `chemicals`      | Chemical tracking and treatment records.                                                                                                                                                                                                                                                        |
| `finance`        | Invoices (issue, void, delete, close, bad debt), payments, refunds, deposits, client payments, taxes, payment terms, statements, batch invoicing, invoice delivery, progress invoicing, financial reports.                                                                                      |
| `invoicing`      | Job invoicing plans, staff invoicing reminders and the extension of open-ended plans.                                                                                                                                                                                                           |
| `reminders`      | Quote and invoice follow-up reminders, appointment reminders.                                                                                                                                                                                                                                   |
| `communications` | The outbox worker, the mail adapter and settings, email templates, Reply-To and recipient rules, kept copies, bounce and complaint feedback, WhatsApp click-to-chat.                                                                                                                            |
| `documents`      | PDF rendering, company logo and branding, item images, job signatures, email attachments.                                                                                                                                                                                                       |
| `portal`         | Client hub (customer portal) links, client hub sign-in and client actions.                                                                                                                                                                                                                      |
| `payments`       | Online payment provider boundary, the simulated gateway, payment webhooks and reconciliation.                                                                                                                                                                                                   |
| `intake`         | Public request forms and online booking.                                                                                                                                                                                                                                                        |
| `legal`          | Legal documents, client acknowledgments and public legal pages.                                                                                                                                                                                                                                 |
| `maps`           | Maps provider boundary, property locations and the lookup sweep.                                                                                                                                                                                                                                |
| `sales`          | Sales pipeline and opportunity tasks.                                                                                                                                                                                                                                                           |
| `automations`    | Custom automation rules and their sweep.                                                                                                                                                                                                                                                        |
| `operations`     | Company settings, users and office permissions, catalog, custom fields, activity feed, insights, job costing, profit alerts, revenue goals, delete log and the audit log view.                                                                                                                  |
| `storage`        | S3 storage service, file attachments, allowed file types, upload cleanup, ZIP downloads.                                                                                                                                                                                                        |

### Shared conventions

- **Company scope.** Every business record carries `companyId`, and services filter every read and write by the signed-in user's `companyId`. Foreign keys supplied by a caller are checked against the same company. See [security](security.md#company-scoping).
- **Transactions.** `PrismaService.serial()` (`apps/api/src/common/prisma.ts`) runs a serializable transaction and retries serialization failures, deadlocks and unique conflicts up to six attempts, with a short pause in between; an exhausted retry answers 409 "Concurrent update; retry the request". Audit entries and outbox events are written in the same transaction as the change they describe. See [database](database.md).
- **Errors.** HTTP errors return `{ "message": ... }`, sometimes with a `code`; validation failures return 400 with `{ "message": "Validation failed", "errors": ... }`. Prisma "record not found" maps to 404, unique violations to 409 and missing related records to 400. A database that is busy, out of reach or restarting answers 503 and is logged; the offline queue sends a change again after a 503. Other known Prisma request errors answer 400 and are logged with their code. Anything unexpected is logged with its stack and answered with 500 `{ "message": "Unexpected server error" }`.
- **Two people, one record.** An edit of a client, property, request, quote, job or draft invoice may carry `expectedUpdatedAt`, the `updatedAt` of the record as the form showed it. If the record changed since, the API saves nothing and answers 409 with the code `STALE_RECORD` (`apps/api/src/common/stale.ts`). The web app always sends it. The company settings form sends only the fields that were changed.
- **Idempotency.** Creates that a device may retry (offline sync, timers, expenses, reminders, invoicing, uploads, online payments) accept an `idempotencyKey`; a repeat returns the first result.

### OpenAPI and Swagger

The API serves Swagger UI at `/api/docs` and the JSON document at `/api/docs-json`. The document is generated from the controllers by `@nestjs/swagger` and extended with hand-written request and response contracts from `common/openapi.ts`, `time/time-openapi.ts`, `checklists/checklist-openapi.ts`, `expenses/expense-openapi.ts`, `reminders/reminder-openapi.ts` and `invoicing/invoicing-openapi.ts`. Authentication is described as the `open_fieldwork_session` cookie.

`/api/docs` is outside `/api/v1`, so the web app does not proxy it: open it on the API server itself (locally `http://127.0.0.1:4100/api/docs`). It needs no sign-in. The compose overlay does not publish the API port.

### Health

`GET /api/v1/health` needs no sign-in. It runs `SELECT 1` against the database and returns `{"status":"ok","service":"open-fieldwork-api"}`; without the database it answers 503. The `api` image's health check calls it directly; the `web` image's health check calls it through the web proxy, so it checks both. The service worker never caches it.

### Stopping

After `SIGTERM` or `SIGINT` the workers finish their current pass, the HTTP server stops accepting connections and requests in progress get their answer; the database connection closes last (`common/shutdown.ts`, `common/prisma.ts`). Answers sent meanwhile close their connection, so connections that the web app keeps open do not delay the end. Whatever is not finished after 8 seconds is given up, because Docker ends a container after 10: an open transaction is rolled back, and the outbox sends an interrupted email again.

### Logging

The API uses Nest's built-in `Logger`, writing to standard output and standard error. There is no request or access log and no log-level setting. Database errors that a request did not cause and unexpected errors are logged with their stack trace under the `API` context. Background workers log one warning when a pass fails and try again on their next pass; storage and mail configuration problems are logged with a reason that never includes credentials, endpoints or object names.

## Background processing

All background work runs inside the API process on `setInterval` timers started when the API starts. There is no separate worker service, queue server or cron. Timers do not keep the process alive, and on shutdown (`enableShutdownHooks`) each worker stops its timer and waits for a running pass to finish.

| Worker                           | Code                                                                        | Cadence                                                                                                               | Switch                                                                                                                                                                                                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outbox worker                    | `communications/communications.service.ts`                                  | Every 2 s; up to 10 outbox events per cycle                                                                           | Delivers only when `MAIL_MODE` has a usable configuration; otherwise events wait as `PENDING`.                                                                                                                                                                               |
| ↳ Quote and invoice reminders    | `reminders/reminders.service.ts`                                            | Each outbox cycle                                                                                                     | Reconciliation after settings changes always runs; queuing due reminders needs mail on.                                                                                                                                                                                      |
| ↳ Appointment and team reminders | `reminders/appointment-reminders.service.ts`, `scheduling/team-reminder.ts` | Each outbox cycle                                                                                                     | Need mail on.                                                                                                                                                                                                                                                                |
| ↳ Profit alerts                  | `operations/profit-alerts.module.ts`                                        | Every `PROFIT_ALERT_SWEEP_MS` (default 300000); daily digest from `PROFIT_DIGEST_HOUR` company-local time (default 8) | Runs for companies with a profit alert set.                                                                                                                                                                                                                                  |
| ↳ Automations                    | `automations/automations.module.ts`                                         | Every `AUTOMATION_SWEEP_MS` (default 300000)                                                                          | Runs active automation rules.                                                                                                                                                                                                                                                |
| ↳ Expired sessions               | `auth/expired-sessions.ts`                                                  | Every minute; up to 1000 sessions per pass                                                                            | Always on.                                                                                                                                                                                                                                                                   |
| Upload cleanup                   | `storage/upload-cleanup.ts`                                                 | Checked every minute, runs at most hourly                                                                             | Off unless `UPLOAD_CLEANUP=on`; `UPLOAD_PENDING_TTL_HOURS` (1–720, default 168). See [upload cleanup](../features/upload-cleanup.md).                                                                                                                                        |
| Maps sweep                       | `maps/maps.service.ts`                                                      | Every `MAPS_SWEEP_INTERVAL_MS` (default 60000, minimum 5000)                                                          | Looks up 20 properties per pass when a maps provider is configured, pausing after provider failures. Hourly, it deletes provider results older than 30 days even when maps are off. `0` turns the whole sweep off, including that deletion. See [maps](../features/maps.md). |
| Online payment reconciliation    | `payments/online-payments.service.ts`                                       | Every 5 minutes; pending payments older than 10 minutes, 200 per pass                                                 | Only with a payment provider (`PAYMENTS_MODE` not `off`); `PAYMENTS_RECONCILE=off` turns it off. Administrators can run it for their company with `POST /api/v1/online-payments/reconcile`.                                                                                  |
| Invoicing plan extension         | `invoicing/invoicing-extension.ts`                                          | Checked every minute, runs hourly                                                                                     | Always on. Extends open-ended calendar invoicing plans on active jobs.                                                                                                                                                                                                       |
| Trusted proxy names              | `common/client-address.ts`                                                  | Every minute                                                                                                          | Only when `TRUSTED_PROXIES` lists host names; resolves them again.                                                                                                                                                                                                           |

The outbox is durable: business changes insert `OutboxEvent` rows in their own transaction, and the worker claims one event at a time with a 60-second database lease (`FOR UPDATE SKIP LOCKED`). A failed delivery is retried after 5 seconds, doubling up to 15 minutes, for at most 5 attempts. Delivery is at least once; a stable Message-ID identifies retries. Staff with client communications access can list events (`GET /api/v1/communications`) and retry failed or unconfigured ones (`POST /api/v1/communications/:id/retry`). Mail modes and outcomes: [mail delivery](../features/mail-delivery.md).

Every API process runs every worker. The outbox lease keeps two processes from delivering the same event at once, but the other workers keep their timing in process memory, as do the sign-in rate limits. The compose overlay runs one API container.

## Web app

- **One route.** `apps/web/app/[[...route]]/page.tsx` is an optional catch-all that renders `components/workspace.tsx`, a client component that chooses the screen from the URL path. `app/layout.tsx` is the root layout. Pages that work without a staff session use the same route: `/portal` (client hub), `/client-hub/<key>` (client hub sign-in), `/request` (public request forms), `/feedback` (job follow-up surveys), `/forgot-password`, `/reset-password`, `/legal` and `/test-checkout/<session>` (simulated payments only).
- **`components/`** holds screens and dialogs, grouped in subfolders for larger areas (`checklists`, `expenses`, `invoicing`, `legal`, `reminders`, `time-tracking`).
- **`lib/`** holds the API client (`api.ts`), shared types, and pure presentation and calculation helpers for display, tested by `apps/web/tests/*.test.cjs`.
- **Offline.** `public/sw.js` is a network-first service worker. It keeps copies of the app shell and of `GET /api/v1/*` answers, except sign-in and sign-out, `public/`, `portal/` and `health`, and serves the last copy when the network fails. Kept data is cleared on sign-in and sign-out. Changes made offline (timers, job notes and files, checklist answers, images and signatures) wait in the device's sync queue (`lib/sync-store.ts`, `lib/sync-queue.ts`, `lib/offline-files.ts`) and are sent in order, with idempotency keys, when the connection returns. The client hub and public forms work online only. See [offline field work](../features/offline.md).
- Styling uses Tailwind CSS 4. Next.js telemetry is disabled in the Docker images and CI; set `NEXT_TELEMETRY_DISABLED=1` for host runs too.

## Domain at a glance

```mermaid
flowchart LR
  request[Request] --> assessment[Assessment]
  request --> quote[Quote]
  assessment --> quote
  quote -->|client approves| job[Job]
  request --> job
  job --> visit[Visits]
  visit --> work["Time, expenses,<br/>checklists, photos"]
  visit --> invoice[Invoice]
  job --> invoice
  invoice --> payment[Payments]
  quote -.->|deposit| invoice
```

Each step can also be created on its own when the user's permissions allow it. A link between the records prevents
converting the same one twice. The [data model](data-model.md) shows the tables behind this.

- Money is stored and calculated on the server in integer minor units, with tax rates and percentages in basis points; see [database](database.md#money).
- Timestamps are stored in UTC. Calendar dates, date ranges, reminders and reports use the company's time zone.
- Each company has one base currency; there is no multi-currency accounting.
- Payments staff record (`CASH`, `CHECK`, `BANK_TRANSFER`, `CARD`, `OTHER`) are bookkeeping entries, never card charges. Online payments are recorded only when a payment provider confirms them ([payments](../features/payments.md)).
- Client approval in the client hub is explicit and attributed to the client; staff approval is recorded separately.

Feature contracts: [docs/features](../features/), for example [time tracking](../features/time-tracking.md), [checklists](../features/checklists.md), [expenses](../features/expenses.md), [invoicing](../features/invoicing.md) and [reminders](../features/reminders.md).

## Limitations

- One company per installation; there is no tenant registration, company switching, subscription billing or platform administration.
- No native mobile app; offline work is through the browser's service worker.
- No real payment provider adapter is included; online payments run only against the simulated gateway ([integrations](integrations.md)).
- No SMS and no automated WhatsApp; WhatsApp is manual click-to-chat.
- No accounting or payroll integrations; reports and exports are CSV.
- Drawn signatures are stored with quotes, jobs and checklists; Open Fieldwork makes no claim that they are legally equivalent to a qualified electronic signature.
