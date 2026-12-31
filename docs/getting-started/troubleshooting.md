# Troubleshooting

## Installation

**`pnpm` reports a different version or cannot switch to 11.25.0.**
The repository pins pnpm in `package.json`. Install it explicitly with `npm install -g pnpm@11.25.0`, or run the same
command again (recent pnpm versions download the pinned version on first use).

**`pnpm infra:up` fails with "Run pnpm setup:env first".**
`compose.yaml` needs the generated passwords in `.env`. Run `pnpm setup:env`.

**The API says that port 3100 is in use, or starts on an unexpected port.**
Your shell has its own `PORT` variable. It wins over the one in `.env`. Run `unset PORT` (PowerShell:
`Remove-Item Env:PORT`) and start again.

**A port is already in use (55432, 59000, 51025, 58025, 3100, 4100).**
Another service uses it. Stop that service or set `POSTGRES_PORT`, `STORAGE_PORT`, `MAILPIT_SMTP_PORT` or
`MAILPIT_WEB_PORT` in `.env` and update `DATABASE_URL`, `S3_ENDPOINT`/`S3_PUBLIC_ENDPOINT` and `SMTP_PORT` to match.
On a Linux server the port may be taken only by chance, for a moment. Start the containers again, and
[reserve the ports](self-hosting.md#2-get-the-images-and-start) so that it does not happen again.

**`pnpm db:migrate` cannot connect to the database.**
Check `docker compose ps` (PostgreSQL must be `healthy`) and that the password in `DATABASE_URL` matches
`POSTGRES_PASSWORD`. If you created the database volume with an older password, either restore the old `.env` or remove
the local volume (`docker compose down --volumes`, which deletes local data).

**`pnpm db:seed` says the password is too short or a placeholder.**
Set `BOOTSTRAP_ADMIN_PASSWORD` to at least 12 characters of your own; values starting with `CHANGE_ME` are refused.

## Signing in

**I do not know the administrator password.**
For a development install it is `BOOTSTRAP_ADMIN_PASSWORD` in `.env`. Seeding never changes an existing password. If
email works, use "Forgot password" on the sign-in page; another administrator can also send a reset link from Team.

**Sign-in works but every change fails with 403.**
`WEB_ORIGIN` (`DEPLOY_WEB_ORIGIN` in Docker) does not match the address in your browser. Use exactly the same scheme,
host and port.

## Files and email

**Uploads or downloads fail in the browser.**
The browser talks to storage directly with signed URLs: `S3_PUBLIC_ENDPOINT` (`DEPLOY_S3_PUBLIC_ENDPOINT`) must be
reachable from the browser, and the bucket needs the upload CORS rule (set automatically when `S3_MANAGE_BUCKET=true`).

**Emails are not arriving.**
Check `MAIL_MODE` (`DEPLOY_MAIL_MODE` for the containers) and the API log. `local` only delivers to Mailpit
(http://localhost:58025); `disabled` queues without sending; outside production `MAIL_ALLOWED_RECIPIENT_DOMAINS` limits
recipients; `MAIL_SEND_FROM` holds older queued mail. The **Communication** tab of a client shows the state of each email,
and why one failed. See [mail delivery](../features/mail-delivery.md).

## Tests

**`pnpm test:integration` fails immediately with "Start the local services".**
Run `pnpm infra:up`. The runner creates its databases in the PostgreSQL container of this project.

**Integration tests fail after API changes.**
They run the compiled API. Run `pnpm build` (or `pnpm --filter @open-fieldwork/api build`) first.

**On Windows the runner cannot find `pnpm.cmd`.**
Make sure `pnpm` is on `PATH` in the shell that runs the tests (`pnpm --version` must work).

## Still stuck?

See [getting help](../../SUPPORT.md). Report security problems privately, as described in the
[security policy](../../SECURITY.md).
