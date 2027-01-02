# Upgrades

Open Fieldwork upgrades are forward-only: each release adds database migrations that are applied automatically before
the new API starts. Migrations are never edited after release, and none of them deletes business data without an
explicit, documented reason in the release notes.

Read [From 0.4.0](#from-040), [From 0.3.0](#from-030), [From 0.2.0](#from-020) or [From 0.1.0](#from-010) as well,
depending on the version you have now.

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

Compose replaces the images, runs the one-shot `migrate` container and only then starts the
new API and web containers. If a migration fails, the API does not start, Prisma records the failed migration, and
later migrations are not applied. Check the logs:

```bash
docker compose -f compose.yaml -f deploy/compose.app.yaml logs migrate
```

The safest recovery is to restore the backup taken before the upgrade, fix the cause, and upgrade again. Do not edit
migration files to get past an error; ask in the issue tracker if a migration fails on your data.

## From 0.4.0

Upgrade as described above. No setting has to change, and the database stays as it is. Reload pages that were open during
the upgrade once.

## From 0.3.0

Upgrade as described above. No setting has to change, and the database stays as it is. All addresses still work, but some
pages are in another place, so tell your team:

| Page                                               | Where it is now                                                             |
| -------------------------------------------------- | --------------------------------------------------------------------------- |
| Settings, Activity log, Account security, Sign out | The menu with your name: at the bottom left, or at the top right on a phone |
| Team                                               | Settings                                                                    |
| Pipeline                                           | A tab of Requests                                                           |
| To invoice and Payments                            | Tabs of Invoices                                                            |
| Insights                                           | A tab of Reports                                                            |

- **Pages that were open during the upgrade:** reload the page once.
- **Programs that use the API:** `GET /dashboard` returns at most three late visits before the coming ones. Use
  `GET /visits` for a complete list.

## From 0.2.0

Upgrade as described above. No setting has to change.

- **Pages that were open during the upgrade:** reload the page once. Signing a job, and answering a quote in the client
  portal, are refused from a page of the old version.
- **After a restart of the server** the containers now start again by themselves, if Docker does. This applies from the
  next `up -d`.
- **On a Linux server, reserve the ports of the containers** once, as
  [step 2 of the self-hosting guide](../getting-started/self-hosting.md#2-get-the-images-and-start) shows. Without it, a
  container can fail to start because another program holds its port by chance.
- **Programs that use the API:** three calls need one or two more fields. See the entries marked "Breaking" in the
  [changelog](../../CHANGELOG.md).
- **Database:** three small migrations change no existing rows. The last one adds indexes to six tables. A table cannot be
  changed while its index is built, but that is short: with 20,000 jobs, 60,000 invoice lines and 100,000 time entries, all
  six took less than a second together.

## From 0.1.0

Version 0.2.0 replaces the 113 database migrations of 0.1.0 with a single one, the baseline. Nothing in your
database changes, and you upgrade with the same commands as always:

1. **Back up** the database and the files ([backups](backup-and-restore.md)), and keep a copy of `.env`.
2. Upgrade as described above, or below without Docker. The `migrate` step finds the 113 migrations, records the baseline
   as applied without running it, and says so:

   ```text
   All 113 migrations of Open Fieldwork 0.1.0 are applied; recording 202612310114_baseline without running it.
   ```

3. Sign in and check a few recent records. Running the upgrade again changes nothing.

If your database has only some of the 113 migrations, for example because it comes from a copy of the code from before
the release, or if one of them failed, the `migrate` step stops before it changes anything:

```text
This database cannot be upgraded yet. Nothing was changed.
```

Upgrade to 0.1.0 first, then to the new version. Version 0.1.0 has no published images, so build them:

```bash
git checkout v0.1.0
docker compose -f compose.yaml -f deploy/compose.app.yaml --profile app up -d --build --wait
```

Without Docker, check out `v0.1.0` and run `pnpm install --frozen-lockfile`, `pnpm db:generate` and `pnpm db:migrate`. If a
migration of 0.1.0 itself fails, restore your last backup and [ask for help](../../SUPPORT.md).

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
