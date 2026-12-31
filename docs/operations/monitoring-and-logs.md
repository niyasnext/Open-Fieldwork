# Monitoring and logs

## Health checks

| Check | Address                                                            | Healthy response                                     |
| ----- | ------------------------------------------------------------------ | ---------------------------------------------------- |
| API   | `GET /api/v1/health` on the API (port 4100) or through the web app | `200 {"status":"ok","service":"open-fieldwork-api"}` |
| Web   | `GET /` on port 3100                                               | `200`                                                |

The Docker images define container health checks against these endpoints; `docker compose ps` shows the state. Point
your uptime monitor at `https://<your-domain>/api/v1/health`, which exercises the reverse proxy, web app and API.

The health endpoint also asks the database a question. While the database cannot be reached it answers `503`, and so does
every other request that needs data; devices with offline changes keep them and send them again later. Storage and mail
problems do not change the health answer. They show in the API log and in the screens that use them: a client's
**Communication** tab lists the emails that failed or wait, and **Settings → Email replies and delivery** the addresses that
are blocked after a bounce or a spam complaint.

## Logs

The API logs to standard output in NestJS format: problems with the database, unexpected errors, and background work such
as email delivery, reminders, automations, upload cleanup and map lookups. It does not log every request; your reverse
proxy can. The web app logs Next.js server output.

```bash
docker compose -f compose.yaml -f deploy/compose.app.yaml logs -f api
docker compose -f compose.yaml -f deploy/compose.app.yaml logs --since 1h web
```

Configure Docker log rotation (for example the `local` logging driver or `max-size`/`max-file` options) or ship logs to
your log platform. Logs can contain email addresses and record identifiers; treat them as personal data.

## What to watch

- API restarts or failing health checks.
- Disk space of the PostgreSQL and storage volumes, and of backups.
- Addresses blocked after a bounce or a spam complaint, in **Settings → Email replies and delivery**.
- Age of the most recent successful backup.
- Security advisories for Open Fieldwork and its base images ([security updates](security-updates.md)).

## Audit trail

Business changes (who changed what and when) are recorded in the database audit log and shown in the activity feed and
record histories inside the application; see [activity feed](../features/activity-feed.md).
