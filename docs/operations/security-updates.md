# Security updates

How Open Fieldwork keeps its dependencies and container images patched, and how an operator or contributor applies an update safely. To report a vulnerability in Open Fieldwork itself, follow the [security policy](../../SECURITY.md).

## What is pinned

| Layer            | How it is controlled                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Package manager  | `packageManager: pnpm@11.25.0` in the root `package.json`, activated through Corepack in the Docker image; CI installs the same version.                                                                                                                                                                                                                                                                                   |
| Node.js          | `engines.node` is `>=22.12.0`. The Docker images build from `node:24.21.0-bookworm-slim` (the `NODE_IMAGE` build argument) and CI uses a current release of the major version in `.nvmrc` (24).                                                                                                                                                                                                                            |
| Dependency tree  | `pnpm-lock.yaml`. The Docker build and CI install with `pnpm install --frozen-lockfile`, so an install never changes resolved versions.                                                                                                                                                                                                                                                                                    |
| Exact versions   | Libraries that parse untrusted input or produce documents and email are pinned exactly: `nodemailer`, `pdf-lib`, `jpeg-js`, `pdfkit`, `fontkit`, `zod`, `@aws-sdk/client-sesv2`, `next`, and the Prisma CLI with `@prisma/client`. Other dependencies use caret ranges resolved by the lockfile.                                                                                                                           |
| Transitive fixes | `overrides` in `pnpm-workspace.yaml`, scoped to one parent package (below).                                                                                                                                                                                                                                                                                                                                                |
| Release age      | pnpm's minimum release age check holds back package versions published very recently. An urgent fix can be let through by listing its exact version under `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`; none is listed today.                                                                                                                                                                                       |
| Install scripts  | `allowBuilds` in `pnpm-workspace.yaml` names the dependencies allowed to run install scripts (`@nestjs/core`, `@prisma/client`, `@prisma/engines`, `prisma`, `esbuild`, `sharp`, `unrs-resolver`) and blocks `@scarf/scarf`.                                                                                                                                                                                               |
| Images           | The `Dockerfile` base stage runs `apt-get upgrade` before installing `openssl` and `ca-certificates`, so every image (`api`, `web`, `tools`) picks up Debian security fixes published after the Node image was built. Runtime images run as the `node` user. `compose.yaml` pins exact versions of SeaweedFS and Mailpit, and Dependabot proposes newer ones; `postgres:17-alpine` follows the latest PostgreSQL 17 image. |

### Scoped overrides

| Dependency path                 | Forced version | Reason                                                                              |
| ------------------------------- | -------------- | ----------------------------------------------------------------------------------- |
| `@prisma/config > deepmerge-ts` | 8.0.0          | A patched version for a recursive-merge advisory, without changing other consumers. |
| `@nestjs/swagger > js-yaml`     | 5.4.2          | A patched version for a YAML advisory, limited to Swagger.                          |
| `body-parser` 2.0 to 2.3        | 2.4.0          | Patched ahead of the framework release that includes it.                            |
| `multer` 2.0 to 2.4             | 2.5.0          | As above.                                                                           |
| `qs` 6.7 to 6.16.0              | 6.16.2         | As above.                                                                           |
| `@prisma/config > effect`       | 3.22.1         | Patched ahead of the Prisma release that includes it.                               |
| `semver` 7.0 to 7.8.5           | 7.8.6          | Patched ahead of the `sharp` release that includes it.                              |

Remove an override once the parent package's own dependency range includes the fix.

## Libraries that handle untrusted files

Uploaded images and PDF receipts are parsed in disposable worker threads with memory, size, pixel and time limits ([security](../architecture/security.md#files)):

- PNG and JPEG images are checked and decoded with the API's own PNG reader (Node's `zlib` with an output limit) and `jpeg-js`.
- Expense receipt PDFs are checked against a restricted static subset with `pdf-lib`: active content, forms, encryption, embedded files and unsupported encodings are refused. The validator depends on the parser shape of the pinned `pdf-lib` version, so upgrading `pdf-lib` needs the receipt tests to pass again.

These checks reduce risk; they are not malware scanning.

## Checking for advisories

```sh
pnpm audit --prod
```

checks the production dependency tree against the npm advisory database; drop `--prod` to include development tools. An advisory in the tree does not by itself mean the vulnerable code is reachable in Open Fieldwork, but patch it rather than rely on that.

Check container images with your registry's or any image scanner after building them, and rebuild regularly: a rebuild without code changes still picks up new Debian security fixes through `apt-get upgrade`.

CI runs `pnpm audit --prod --audit-level high`. If an advisory must be accepted temporarily, list it under
`auditConfig.ignoreGhsas` in `pnpm-workspace.yaml` with its reason and a tracking issue; there are no exceptions today.

## Updating a dependency

1. Update the version in the relevant `package.json` (`apps/api`, `apps/web`, `packages/database` or the root) and run `pnpm install` to refresh `pnpm-lock.yaml`. For a transitive fix, add or adjust a scoped override instead.
2. If pnpm refuses a version as too new, wait until it is old enough or, for an urgent security fix, add that exact version to `minimumReleaseAgeExclude`. Remove the entry later.
3. If a new dependency needs an install script, decide explicitly whether to allow it in `allowBuilds`.
4. Keep the Prisma CLI (`prisma`) and `@prisma/client` on the same version.
5. Verify:
   - `pnpm db:generate`, `pnpm build`, `pnpm typecheck`, `pnpm test`;
   - `pnpm test:integration` (needs `pnpm infra:up`; uses real PostgreSQL, storage, Mailpit, PDF rendering and Swagger start-up);
   - the migration guard scripts when the Prisma version changes ([database](../architecture/database.md#migration-guard-tests));
   - `docker compose -f compose.yaml -f deploy/compose.app.yaml --profile app build`, then start the containers and check `http://localhost:3100/api/v1/health`.
6. Run `pnpm audit --prod` again and commit the manifest and lockfile changes together.

CI (`.github/workflows/ci.yml`) runs the same checks, the migration guards and a build of the containers on every pull request. [Dependabot](../../.github/dependabot.yml) proposes updates every week, a dependency review reports new packages with known problems or unsuitable licenses, and CodeQL scans the code.

## Updating the base images

- **Node.js:** change the `NODE_IMAGE` default in the `Dockerfile` to a newer release of the same major version, rebuild and run the checks above. CI and `nvm` follow the major version in `.nvmrc` by themselves. Moving to a new Node.js major version, in both files, is a separate, tested change.
- **Debian packages:** rebuild the images; the base stage upgrades them.
- **Local services:** bump the tags in `compose.yaml`. For PostgreSQL, a new minor release is a drop-in image update; a new major version needs a dump and restore ([backup and restore](backup-and-restore.md)).

## Applying updates to an installation

Operators update by deploying a newer Open Fieldwork release: back up, pull or build the new images, apply migrations, and restart the containers. The full procedure is in [upgrades](upgrades.md). Watch the repository's releases and security advisories to know when to update.
