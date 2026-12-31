# Configuration reference

Open Fieldwork is configured with environment variables. For local development `pnpm setup:env` writes a `.env` file in
the repository root with generated secrets; the root scripts load it with `node --env-file=.env`. For Docker
self-hosting the same `.env` feeds `compose.yaml` and `deploy/compose.app.yaml`, where settings that differ inside the
containers carry a `DEPLOY_` prefix (see [self-hosting](self-hosting.md)). [`.env.example`](../../.env.example) is the
annotated template.

Secrets (passwords, keys) belong only in `.env` or your secret manager. Never commit them.

## Required

| Variable                                                   | Example                                                                      | Purpose                                                                                                                                                                     |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                             | `postgresql://open_fieldwork:…@127.0.0.1:55432/open_fieldwork?schema=public` | PostgreSQL 17 connection used by the API, migrations and seed.                                                                                                              |
| `POSTGRES_PASSWORD`                                        | generated                                                                    | Password of the bundled PostgreSQL container; must match `DATABASE_URL`.                                                                                                    |
| `WEB_ORIGIN`                                               | `http://localhost:3100`                                                      | Public origin of the web app. The API refuses state-changing requests from other origins and builds links in emails with it. In Docker: `DEPLOY_WEB_ORIGIN`.                |
| `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION` | `open-fieldwork`, generated                                                  | Object storage for uploads, logos, receipts and PDFs. Keys may be empty on AWS to use the default credential chain.                                                         |
| `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`                        | `http://127.0.0.1:59000`                                                     | Storage endpoint for the API and the browser-reachable endpoint for signed URLs. Leave both empty for AWS S3. In Docker: `DEPLOY_S3_ENDPOINT`, `DEPLOY_S3_PUBLIC_ENDPOINT`. |

## First administrator (seed)

Used only by `pnpm db:seed` (or the `seed` container). Existing records are never changed.

| Variable                   | Default                      | Purpose                                                                                      |
| -------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------- |
| `BOOTSTRAP_ADMIN_PASSWORD` | — (required)                 | At least 12 characters; placeholder values are refused.                                      |
| `BOOTSTRAP_ADMIN_EMAIL`    | `admin@open-fieldwork.local` | Sign-in email of the first administrator.                                                    |
| `BOOTSTRAP_COMPANY_NAME`   | `My Company`                 | Company name; editable later in Settings.                                                    |
| `BOOTSTRAP_CURRENCY`       | `USD`                        | ISO 4217 code. Settings can change the country and currency until financial documents exist. |
| `BOOTSTRAP_TIME_ZONE`      | `UTC`                        | IANA time zone for schedules, dates and reminders.                                           |

## Application

| Variable             | Default                                                      | Purpose                                                                                                                                   |
| -------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`           | —                                                            | `production` enables production safeguards (test-only providers refused, mail allowlist optional).                                        |
| `PORT`, `HOST`       | `4100`, `127.0.0.1`                                          | API listen address (`0.0.0.0` in the container).                                                                                          |
| `API_INTERNAL_URL`   | `http://127.0.0.1:4100` locally, `http://api:4100` in Docker | Where the web app proxies `/api/v1`. Captured at web build time.                                                                          |
| `TRUSTED_PROXIES`    | empty                                                        | Comma-separated IPs/CIDRs or host names allowed to set `X-Forwarded-For` for rate limiting (loopback is always trusted; `web` in Docker). |
| `MFA_ENCRYPTION_KEY` | unset                                                        | 32 random bytes, base64. Enables optional authenticator-app two-step sign-in. Keep it for the life of the database.                       |

## Storage options

| Variable                   | Default                       | Purpose                                                                                                                 |
| -------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `S3_MANAGE_BUCKET`         | `true`                        | The API creates a missing bucket and sets its upload CORS rule. `false` if you manage the bucket and CORS yourself.     |
| `S3_KEY_PREFIX`            | empty                         | Store every object under one prefix of a shared bucket (for example `open-fieldwork/`); needs `S3_MANAGE_BUCKET=false`. |
| `UPLOAD_CLEANUP`           | `off` locally, `on` in Docker | Removes uploads never completed and raw copies of sealed files ([upload cleanup](../features/upload-cleanup.md)).       |
| `UPLOAD_PENDING_TTL_HOURS` | `168`                         | How long an unfinished upload may wait before cleanup.                                                                  |

Details: [storage](../features/storage.md).

## Email

| Variable                                    | Default     | Purpose                                                                                                         |
| ------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------- |
| `MAIL_MODE`                                 | `disabled`  | `local` (Mailpit only), `smtp` (any SMTP relay), `ses` (Amazon SES API) or `disabled` (queue without sending).  |
| `SMTP_HOST`, `SMTP_PORT`                    | —           | Mailpit locally (`127.0.0.1:51025`) or your relay.                                                              |
| `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` | `starttls`  | Relay security and credentials (`smtp` mode).                                                                   |
| `SES_REGION`                                | —           | Region of the verified SES identity (`ses` mode, default AWS credential chain).                                 |
| `MAIL_FROM`                                 | —           | Sender for client email, for example `Your Company <billing@your-company.example>` (required for `smtp`/`ses`). |
| `MAIL_SYSTEM_FROM`                          | `MAIL_FROM` | Optional sender for account-security email (password resets).                                                   |
| `MAIL_ALLOWED_RECIPIENT_DOMAINS`            | —           | Required outside production: only these domains receive real email.                                             |
| `MAIL_SEND_FROM`                            | —           | ISO timestamp; email queued earlier stays held (protects against sending an old backlog).                       |
| `SES_FEEDBACK_TOPIC_ARNS`                   | unset       | Accepted Amazon SNS topics for bounce and complaint reports ([email feedback](../features/email-feedback.md)).  |

Details: [mail delivery](../features/mail-delivery.md).

## Maps and payments (optional)

| Variable                                                                  | Default | Purpose                                                                                                                 |
| ------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------- |
| `MAPS_MODE`                                                               | `off`   | `google` (needs both keys) or `fake` (made-up locations for development; refused in production).                        |
| `GOOGLE_MAPS_SERVER_KEY`, `GOOGLE_MAPS_BROWSER_KEY`, `GOOGLE_MAPS_MAP_ID` | unset   | Your Google Maps Platform keys (server: Geocoding and Routes APIs; browser: Maps JavaScript API).                       |
| `MAPS_SWEEP_INTERVAL_MS`                                                  | `60000` | Background address geocoding interval; `0` turns it off.                                                                |
| `PAYMENTS_MODE`                                                           | `off`   | `simulated` is a test gateway that never moves money (refused in production). No real provider adapter is included yet. |
| `PAYMENTS_SIMULATED_WEBHOOKS`, `PAYMENTS_RECONCILE`                       | `on`    | Simulated webhook delivery and background reconciliation of online payments.                                            |

Details: [maps](../features/maps.md), [payments](../features/payments.md), [integrations](../architecture/integrations.md).

## Background job tuning (advanced)

| Variable                | Default  | Purpose                                               |
| ----------------------- | -------- | ----------------------------------------------------- |
| `AUTOMATION_SWEEP_MS`   | `300000` | How often automation rules are evaluated.             |
| `PROFIT_ALERT_SWEEP_MS` | `300000` | How often job profit alerts are evaluated.            |
| `PROFIT_DIGEST_HOUR`    | `8`      | Company-local hour of the daily profit alert summary. |

## Local service ports (compose.yaml)

| Variable                                | Default          | Service          |
| --------------------------------------- | ---------------- | ---------------- |
| `POSTGRES_PORT`                         | `55432`          | PostgreSQL       |
| `STORAGE_PORT`                          | `59000`          | SeaweedFS S3 API |
| `MAILPIT_SMTP_PORT`, `MAILPIT_WEB_PORT` | `51025`, `58025` | Mailpit          |

If you change these, update `DATABASE_URL`, `S3_ENDPOINT`/`S3_PUBLIC_ENDPOINT` and `SMTP_PORT` to match. The integration
tests expect the default storage port.

## Docker self-hosting (deploy/compose.app.yaml)

The containers read the same `.env`, but take the settings that differ from local development from variables with a
`DEPLOY_` prefix. That way one file serves both.

| Variable                                                                                                           | Default in the containers                   | Sets                                                                            |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------- |
| `DEPLOY_WEB_ORIGIN`                                                                                                | `http://localhost:3100`                     | `WEB_ORIGIN`: the public address of the web app                                 |
| `DEPLOY_WEB_PORT`                                                                                                  | `3100`                                      | The loopback port on the server that your reverse proxy forwards to             |
| `DEPLOY_IMAGE_TAG`                                                                                                 | `local`                                     | The version of the images, for example `0.3.0`; `local` is the one you build    |
| `DEPLOY_IMAGE_PREFIX`                                                                                              | `ghcr.io/niyasnext/open-fieldwork`          | The registry and start of the image names; change it for images of your own     |
| `DEPLOY_TRUSTED_PROXIES`                                                                                           | `web`                                       | `TRUSTED_PROXIES`                                                               |
| `DEPLOY_S3_ENDPOINT`                                                                                               | `http://storage:8333`                       | `S3_ENDPOINT`                                                                   |
| `DEPLOY_S3_PUBLIC_ENDPOINT`                                                                                        | `http://localhost:59000`                    | `S3_PUBLIC_ENDPOINT`: the storage address that browsers reach                   |
| `DEPLOY_S3_MANAGE_BUCKET`, `DEPLOY_S3_KEY_PREFIX`                                                                  | `true`, empty                               | `S3_MANAGE_BUCKET`, `S3_KEY_PREFIX`                                             |
| `DEPLOY_UPLOAD_CLEANUP`, `DEPLOY_UPLOAD_PENDING_TTL_HOURS`                                                         | `on`, `168`                                 | `UPLOAD_CLEANUP`, `UPLOAD_PENDING_TTL_HOURS`                                    |
| `DEPLOY_MAIL_MODE`                                                                                                 | `disabled`                                  | `MAIL_MODE`                                                                     |
| `DEPLOY_SMTP_HOST`, `DEPLOY_SMTP_PORT`, `DEPLOY_SMTP_SECURE`, `DEPLOY_SMTP_USER`, `DEPLOY_SMTP_PASSWORD`           | `mailpit`, `1025`, `starttls`, empty, empty | The `SMTP_*` settings                                                           |
| `DEPLOY_SES_REGION`, `DEPLOY_SES_FEEDBACK_TOPIC_ARNS`                                                              | empty                                       | `SES_REGION`, `SES_FEEDBACK_TOPIC_ARNS`                                         |
| `DEPLOY_MAIL_FROM`, `DEPLOY_MAIL_SYSTEM_FROM`, `DEPLOY_MAIL_ALLOWED_RECIPIENT_DOMAINS`, `DEPLOY_MAIL_SEND_FROM`    | empty                                       | The `MAIL_*` settings of the same name                                          |
| `DEPLOY_MAPS_MODE`, `DEPLOY_GOOGLE_MAPS_SERVER_KEY`, `DEPLOY_GOOGLE_MAPS_BROWSER_KEY`, `DEPLOY_GOOGLE_MAPS_MAP_ID` | `off`, empty                                | `MAPS_MODE` and the `GOOGLE_MAPS_*` keys                                        |
| `DEPLOY_PAYMENTS_MODE`                                                                                             | `off`                                       | `PAYMENTS_MODE`                                                                 |
| `DEPLOY_MAPS_SWEEP_INTERVAL_MS`, `DEPLOY_AUTOMATION_SWEEP_MS`, `DEPLOY_PROFIT_ALERT_SWEEP_MS`                      | `60000`, `300000`, `300000`                 | The settings of the same name: how often each background job runs               |
| `DEPLOY_PROFIT_DIGEST_HOUR`                                                                                        | `8`                                         | `PROFIT_DIGEST_HOUR`                                                            |
| `DEPLOY_MFA_ENCRYPTION_KEY`                                                                                        | `MFA_ENCRYPTION_KEY`                        | `MFA_ENCRYPTION_KEY`; set it only to use a different key than local development |

These have no prefix, because both use the same value: `POSTGRES_PASSWORD`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`,
`S3_REGION` and the `BOOTSTRAP_*` settings. `PAYMENTS_SIMULATED_WEBHOOKS` and `PAYMENTS_RECONCILE` do not reach the
containers: they only matter for the test gateway, which is refused in production.

## Tests and demo data

| Variable                   | Default                        | Purpose                                                          |
| -------------------------- | ------------------------------ | ---------------------------------------------------------------- |
| `INTEGRATION_PARTS`        | up to 4, by processor count    | Groups of integration suites that run at the same time (1 to 16) |
| `INTEGRATION_SET`          | `full`                         | `essential` runs only the security-critical suites               |
| `MIGRATION_PARTS`          | up to 4, by processor count    | Migration guards that run at the same time (1 to 16)             |
| `MIGRATION_TEST_CONTAINER` | the `postgres` service         | Another PostgreSQL container for the guards                      |
| `DEMO_API_URL`             | `http://127.0.0.1:4100/api/v1` | The API that `pnpm demo:seed` fills                              |
