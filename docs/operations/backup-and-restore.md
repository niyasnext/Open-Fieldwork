# Backups and restore

An Open Fieldwork installation has three things to protect:

| What                                                | Where (Docker self-hosting)                             | How                                       |
| --------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------- |
| Database (all business records)                     | `open-fieldwork_postgres-data` volume                   | `pg_dump` logical backups                 |
| Stored files (uploads, logos, receipts, signatures) | `open-fieldwork_storage-data` volume, or your S3 bucket | Volume archive or bucket replication/sync |
| Configuration and secrets                           | `.env`                                                  | Copy to your secret store                 |

Back up the database and the files **at the same time**: database rows reference stored objects by key. Keep backups
off the server, encrypted, and test a restore regularly. Without `MFA_ENCRYPTION_KEY` from the same `.env`, people who
enabled two-step sign-in cannot use it after a restore.

The commands below assume the repository directory on the server and the default Compose project name `open-fieldwork`.

## Database backup

```bash
mkdir -p backups
docker compose exec -T postgres pg_dump -U open_fieldwork -d open_fieldwork --format=custom --no-owner \
  > "backups/open-fieldwork-$(date -u +%Y%m%dT%H%M%SZ).dump"
```

`pg_dump` takes a consistent snapshot while the application keeps running. Check that a dump is readable:

```bash
docker compose exec -T postgres pg_restore --list < backups/<file>.dump | head
```

Schedule the backup (for example with cron or a systemd timer) and copy the files to off-site storage.

## File storage backup

With the bundled storage, archive the volume while the storage container is stopped, so the archive is consistent:

```bash
docker compose stop storage
docker run --rm -v open-fieldwork_storage-data:/data:ro -v "$PWD/backups:/backup" alpine:3 \
  tar czf "/backup/open-fieldwork-storage-$(date -u +%Y%m%dT%H%M%SZ).tar.gz" -C /data .
docker compose start storage
```

Uploads fail for the few seconds the storage is stopped. With AWS S3 or another managed store, enable versioning and
replication or a scheduled sync on the bucket instead.

## Restore

Restore into a stopped application so nobody writes while you restore.

```bash
COMPOSE="docker compose -f compose.yaml -f deploy/compose.app.yaml"
$COMPOSE --profile app stop web api

# Database: replace the current content with the backup.
docker compose exec -T postgres dropdb -U open_fieldwork --if-exists open_fieldwork_restore_old
docker compose exec -T postgres psql -U open_fieldwork -d postgres \
  -c "ALTER DATABASE open_fieldwork RENAME TO open_fieldwork_restore_old"
docker compose exec -T postgres createdb -U open_fieldwork open_fieldwork
docker compose exec -T postgres pg_restore -U open_fieldwork -d open_fieldwork --no-owner < backups/<file>.dump

# Files (bundled storage).
docker compose stop storage
docker run --rm -v open-fieldwork_storage-data:/data -v "$PWD/backups:/backup:ro" alpine:3 \
  sh -c "rm -rf /data/* && tar xzf /backup/<storage-file>.tar.gz -C /data"
docker compose start storage

# Apply any migrations newer than the backup (a backup of 0.1.0 works too), then start the application.
$COMPOSE --profile app up -d --wait
```

Sign in and spot-check recent records and a few files. When satisfied, drop the safety copy:

```bash
docker compose exec -T postgres dropdb -U open_fieldwork open_fieldwork_restore_old
```

## Local development

The same commands work against the development services started with `pnpm infra:up`. Development data lives in the
same `open-fieldwork_*` volumes; `docker compose down --volumes` deletes them.
