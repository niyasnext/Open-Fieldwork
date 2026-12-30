# Local development

How to run Open Fieldwork on your own computer, to try it or to work on it. For a server that people rely on, see
[self-hosting](self-hosting.md).

## What you need

| Tool    | Version                                         | Notes                                                                                                         |
| ------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Node.js | 22.12 or newer                                  | CI uses the version in `.nvmrc`                                                                               |
| pnpm    | 11                                              | `npm install --global pnpm`. The exact version is pinned in `package.json`, and pnpm switches to it by itself |
| Docker  | Docker Desktop, or Docker Engine with Compose 2 | Runs PostgreSQL 17, SeaweedFS (S3-compatible storage) and Mailpit (a mail catcher)                            |
| Git     | any recent version                              |                                                                                                               |

About 8 GB of memory and 5 GB of free disk space are comfortable. The commands are the same on macOS, Linux and Windows
(PowerShell); day-to-day development happens on macOS and Linux, so please report anything that fails on Windows.

## In one command

```bash
git clone https://github.com/niyasnext/Open-Fieldwork.git open-fieldwork
cd open-fieldwork
pnpm quickstart
```

When it is ready it prints where to go and how to sign in:

| What                       | Address                                               |
| -------------------------- | ----------------------------------------------------- |
| Web app                    | http://localhost:3100                                 |
| Every email the app sent   | http://localhost:58025                                |
| API reference (Swagger UI) | http://localhost:4100/api/docs                        |
| PostgreSQL                 | `127.0.0.1:55432`, database and user `open_fieldwork` |
| File storage (S3 protocol) | `http://127.0.0.1:59000`, bucket `open-fieldwork`     |

Sign in as `admin@open-fieldwork.local` with the password it shows, which is `BOOTSTRAP_ADMIN_PASSWORD` in your `.env`. It
is random: there is no default password.

The demo company, "Evergreen Property Care", has an office user and three field workers. They share the administrator's
password, so you can see the app as they do: sign in as `dana@example.invalid` (office) or `marcus@example.invalid`
(field). For an empty company, run `pnpm quickstart --no-demo` instead.

Press Ctrl+C to stop the app. The next time, `pnpm dev` is enough. The services in Docker keep running until
`pnpm infra:down`; your data stays.

## Step by step

`pnpm quickstart` runs these commands, and you can run them yourself:

```bash
pnpm install       # dependencies
pnpm setup:env     # writes .env with random passwords; an existing file is kept
pnpm infra:up      # starts PostgreSQL, file storage and Mailpit, and waits until they are healthy
pnpm db:generate   # generates the Prisma client
pnpm db:migrate    # applies every migration
pnpm db:seed       # creates the company and the first administrator
pnpm dev           # starts the API and the web app; both reload when you save a file
```

Then, in a second terminal, while the app runs:

```bash
pnpm demo:seed     # adds the demo records to an empty company
```

### In a dev container

The repository has a [dev container](../../.devcontainer/devcontainer.json) with Node.js, pnpm and Docker inside. In
Visual Studio Code choose **Dev Containers: Reopen in Container**, wait for the set-up to finish, and run
`pnpm quickstart` in its terminal.

The app must be opened as http://localhost:3100, because the API accepts changes only from the address in `WEB_ORIGIN`.
Browser-based environments such as GitHub Codespaces use another address; there, set `WEB_ORIGIN` in `.env` to the
forwarded address of port 3100, and `S3_PUBLIC_ENDPOINT` to that of port 59000. This has not been tested.

## Everyday commands

| Command                            | What it does                                                          |
| ---------------------------------- | --------------------------------------------------------------------- |
| `pnpm dev`                         | API and web app with automatic reload                                 |
| `pnpm check`                       | Formatting, lint, types and unit tests; run it before you push        |
| `pnpm format`, `pnpm lint:fix`     | Repair formatting and most lint complaints                            |
| `pnpm build`                       | Production build of every package                                     |
| `pnpm typecheck`, `pnpm test`      | Only the types, or only the unit tests                                |
| `pnpm test:integration`            | The API against a real database, file storage and mail server (below) |
| `pnpm test:e2e`                    | The main path through the screens, in a real browser (below)          |
| `pnpm test:migrations`             | The rules inside the database and the upgrade from 0.1.0 (below)      |
| `pnpm db:migrate`                  | Applies new migrations, for example after pulling changes             |
| `pnpm infra:up`, `pnpm infra:down` | Starts or stops the services in Docker                                |

## Tests

**Unit tests** need nothing but Node.js. API tests are beside the code (`*.test.ts`), web tests in `apps/web/tests`. One
file at a time:

```bash
pnpm --filter @open-fieldwork/api exec tsx --test src/common/money.test.ts
node --test apps/web/tests/calendar-time.test.cjs
```

A web test loads the file it tests with `load('calendar-time')` from `apps/web/tests/helpers/load.cjs`. The helper compiles
the file from `apps/web/lib` with its imports from the same folder; a second argument adds globals, such as a fake `fetch`.

**Integration tests** call the API over HTTP. They use the compiled code, so build first:

```bash
pnpm build
pnpm test:integration                  # every suite
pnpm test:integration quotes deposits  # only suites with one of these words in their name
```

The runner starts the compiled API, applies the migrations to separate databases (`open_fieldwork_test_1` and so on) and
runs up to four groups of suites at the same time. Your development database is never touched. `INTEGRATION_PARTS=1`
runs them one after another, and the full output is in `test-results/`.

**Browser tests** use the built web app and API with Playwright, from a new client to a recorded payment. Stop
`pnpm dev` first, because they need its ports:

```bash
pnpm exec playwright install chromium  # once
pnpm build
pnpm test:e2e
```

They use the database `open_fieldwork_e2e`, which is emptied at the start of each run. A failed test leaves a trace, a
screenshot and the logs of both servers in `test-results/`.

**Migration guards** apply every migration to a new database, add data and check what the database refuses. Two of them
compare the baseline with the 113 migrations of 0.1.0 and run the upgrade from 0.1.0; they need the git tag `v0.1.0`:

```bash
pnpm test:migrations
pnpm test:migrations time-tracking expenses
```

## Changing the database

Add a folder in `packages/database/prisma/migrations/` named like the last one with the next number, write the SQL, and
make the same change in `schema.prisma`. Then:

```bash
pnpm db:generate && pnpm db:migrate
pnpm test:migrations fresh-chain       # schema.prisma and the migrations agree
```

Do not use `prisma db push`, `prisma migrate dev` or `prisma migrate reset`: they would drop constraints and triggers that
exist only in the SQL. [Database and migrations](../architecture/database.md) explains why.

## Starting again from nothing

```bash
docker compose down --volumes   # deletes the local database, stored files and captured email of this project
pnpm quickstart
```

## More

[Configuration](configuration.md) · [Troubleshooting](troubleshooting.md) ·
[Architecture](../architecture/overview.md) · [Contributing](../../CONTRIBUTING.md)
