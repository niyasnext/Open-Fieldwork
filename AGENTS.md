# AGENTS.md

Instructions for AI coding agents, and a one-page orientation for people. Open Fieldwork is self-hosted field service
management software for one company per installation: a NestJS API, a Next.js web app and PostgreSQL, in a pnpm and
Turborepo monorepo.

## Commands

Run everything from the repository root. Node.js 22.12+ and pnpm (the version in `packageManager`) are required; rows
marked D also need Docker running.

| Task                                     | Command                                                                                                        |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Install                                  | `pnpm install`                                                                                                 |
| First-time set-up and start, demo data D | `pnpm quickstart`                                                                                              |
| Start again D                            | `pnpm infra:up && pnpm dev` (web on port 3100, API on 4100; both reload)                                       |
| Generate the database client             | `pnpm db:generate` (after installing and after changing `schema.prisma`)                                       |
| **Format, lint, types, unit tests**      | `pnpm check`                                                                                                   |
| Fix formatting and lint                  | `pnpm format && pnpm lint:fix`                                                                                 |
| Build                                    | `pnpm build`                                                                                                   |
| Integration tests D                      | `pnpm build && pnpm test:integration`                                                                          |
| Some integration tests D                 | `pnpm test:integration quotes deposits` (words in the suite's file name)                                       |
| Browser tests D                          | `pnpm build && pnpm test:e2e`; first `pnpm exec playwright install chromium`; ports 3100 and 4100 must be free |
| Migration guards D                       | `pnpm test:migrations`, or with words as above                                                                 |
| Unit tests of one API file               | `pnpm --filter @open-fieldwork/api exec tsx --test src/common/money.test.ts`                                   |
| Unit tests of one web file               | `node --test apps/web/tests/<name>.test.cjs`                                                                   |
| No existing migration was edited         | `node scripts/check-migrations.mjs --base origin/main`                                                         |

`pnpm quickstart` and `pnpm dev` keep running until stopped: start them in the background and wait for
http://localhost:3100/api/v1/health. The sign-in details are in `.env` (`BOOTSTRAP_ADMIN_EMAIL`,
`BOOTSTRAP_ADMIN_PASSWORD`).

## Code map

| Path                           | What is there                                                                                                                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/<area>/`         | One folder per area (`crm`, `work`, `scheduling`, `finance`, `portal` …): controllers and services in `*.module.ts` or `*.service.ts`, pure rules beside them, unit tests as `*.test.ts` |
| `apps/api/src/common/`         | Validation, permissions, money, transactions (`prisma.ts`), audit and outbox, CSV files, OpenAPI additions                                                                               |
| `apps/api/src/main.ts`         | Start-up, and the list of all modules                                                                                                                                                    |
| `apps/web/components/`         | Screens. `workspace.tsx` chooses the screen from the URL; `ui.tsx` has the shared controls                                                                                               |
| `apps/web/lib/`                | API client (`api.ts`) and pure helpers, tested in `apps/web/tests/*.test.cjs`                                                                                                            |
| `apps/web/public/sw.js`        | Service worker for offline work                                                                                                                                                          |
| `packages/database/prisma/`    | `schema.prisma`, `migrations/`, `seed.ts`                                                                                                                                                |
| `tests/integration/*.test.mjs` | HTTP suites against the compiled API; new files are picked up by themselves                                                                                                              |
| `tests/e2e/*.spec.mjs`         | Browser tests of the main path with Playwright, set up by `scripts/test-e2e.mjs`                                                                                                         |
| `tests/migrations/*.mjs`       | The rules inside the database, one script per area                                                                                                                                       |
| `scripts/`                     | What the `pnpm` commands run                                                                                                                                                             |
| `docs/features/*.md`           | **How each feature must behave.** Read the page before changing the feature; update it with the code                                                                                     |
| `docs/architecture/`           | Overview, data model, security model, integrations, interface conventions                                                                                                                |

## Conventions

- The API owns business rules, money, permissions and data access. The web app is presentation plus a proxy for
  `/api/v1`. Hiding a button is never the protection.
- Every query filters by the signed-in user's `companyId`, and ids received from a client are looked up within that
  company.
- Routes state what they need with `@RequirePermission(...)`. Only routes marked `@Public()` work without a session.
- Validate input with strict zod 4 schemas. Build PATCH bodies with `patchOf(schema)`, never `schema.partial()`: zod fills in
  `.default()` values there and would overwrite stored data. Use `safeRecord()` for objects whose keys come from users.
  Both are in `apps/api/src/common/validation.ts`.
- Build every CSV download with `csvFile()` (`common/csv.ts`); it protects spreadsheets from formulas.
- Money is integer cents, rates are basis points, and the server calculates every total (`common/money.ts`).
- Read-then-write workflows run in `PrismaService.serial()`. Write the audit entry (`record`) and the email event
  (`enqueue`) in the same transaction.
- Store times in UTC and work out dates in the company's time zone.
- Error messages are plain English for the user, and never contain secrets or stack traces.
- Comments say why. Match the style of the file; Prettier and ESLint settle the rest.
- Test data uses `example.invalid` or `example.test` addresses, never real people. Tests must not depend on today's date:
  calculate dates, or use one far in the future.

## Do not

- Edit, rename or delete a folder in `packages/database/prisma/migrations/`, the baseline `202612310114_baseline` included.
  Add a new one with a later number (the next is 0116), and update `schema.prisma` to match.
- Run `prisma db push`, `prisma migrate dev` or `prisma migrate reset`. Constraints and triggers that exist only in SQL
  would be lost.
- Rename the database functions and triggers that start with `fieldwork_`; every installation has them under these names.
- Raise the warning limit in the `lint` script, skip or delete a failing test, or loosen a permission to make a test pass.
- Commit `.env`, keys, database dumps or anything from a real installation.
- Send real email or use real payment or map keys. Local email goes to Mailpit at http://localhost:58025.
- Write framework code for `apps/web` from memory. It uses a recent Next.js; read `apps/web/AGENTS.md` and the guides in
  `apps/web/node_modules/next/dist/docs/` first.
- Commit, push, tag or deploy unless you were asked to.

## Verify a change

1. `pnpm check && pnpm build` must pass, with no new lint warnings.
2. API, database, storage or email changed: run the integration suites that cover it, then all of them.
3. Schema changed: `pnpm db:migrate`, `pnpm test:migrations fresh-chain`, and a guard in `tests/migrations/` if existing
   rows are affected.
4. Interface changed: open the page as an administrator and as a field user, at desktop width and at 375 pixels.
5. Behavior or settings changed: update `docs/features/`, and `.env.example` with
   `docs/getting-started/configuration.md`.
6. Report the commands you ran with their results. Say so when you could not run one.

Commits need a sign-off (`git commit -s`) by the person who takes responsibility for the change; see
[CONTRIBUTING.md](CONTRIBUTING.md).
