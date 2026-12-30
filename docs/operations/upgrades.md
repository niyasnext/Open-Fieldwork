# Upgrades

Open Fieldwork upgrades are forward-only: each release adds database migrations that are applied automatically before
the new API starts. Migrations are never edited after release, and none of them deletes business data without an
explicit, documented reason in the release notes.

## Before you upgrade

1. Read the release notes for every version between yours and the target, especially new or changed environment
   variables and manual steps.
2. Take a database and file backup ([backups](backup-and-restore.md)) and keep your current `.env`.
3. Ask field staff to bring their devices online so changes they recorded offline are synchronized first. Offline
   changes that have not reached the server are kept only in that browser.

## Docker self-hosting

```bash
cd open-fieldwork
git fetch --tags
git checkout <new-release-tag>
```

With the published images, set `DEPLOY_IMAGE_TAG` in `.env` to the new version (without the `v`), then:

```bash
docker compose -f compose.yaml -f deploy/compose.app.yaml --profile app --profile bootstrap pull
docker compose -f compose.yaml -f deploy/compose.app.yaml --profile app up -d --no-build --wait
```

If you build the images yourself:

```bash
docker compose -f compose.yaml -f deploy/compose.app.yaml --profile app up -d --build --wait
```

Always check out the same version as the images: the Compose files belong to it.

Compose replaces the images, runs the one-shot `migrate` container (`prisma migrate deploy`) and only then starts the
new API and web containers. If a migration fails, the API does not start, Prisma records the failed migration, and
later migrations are not applied. Check the logs:

```bash
docker compose -f compose.yaml -f deploy/compose.app.yaml logs migrate
```

The safest recovery is to restore the backup taken before the upgrade, fix the cause, and upgrade again. Do not edit
migration files to get past an error; ask in the issue tracker if a migration fails on your data.

## Without Docker

```bash
git checkout <new-release-tag>
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:migrate
pnpm build
# restart the API and web services
```

## Rolling back

Database migrations are not reversed automatically. To return to the previous version, restore the backup you took
before the upgrade, check out the previous release, set `DEPLOY_IMAGE_TAG` back if you use the published images, and start
it again.

## Checking migration status

```bash
docker compose -f compose.yaml -f deploy/compose.app.yaml run --rm migrate \
  pnpm --filter @open-fieldwork/database exec prisma migrate status
```
