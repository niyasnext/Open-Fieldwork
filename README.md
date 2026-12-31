<p align="center">
  <img src="docs/assets/logo.svg" alt="" width="72" height="72">
</p>

<h1 align="center">Open Fieldwork</h1>

<p align="center">
  <strong>Open-source field service management software you host yourself:<br>
  scheduling, quotes, jobs, invoices and a client portal for service businesses.</strong>
</p>

<p align="center">
  <a href="https://github.com/niyasnext/Open-Fieldwork/actions/workflows/ci.yml"><img src="https://github.com/niyasnext/Open-Fieldwork/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-2e6751" alt="License: Apache-2.0"></a>
  <a href="https://github.com/niyasnext/Open-Fieldwork/releases"><img src="https://img.shields.io/github/v/release/niyasnext/Open-Fieldwork?color=2e6751" alt="Latest release"></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/contributions-welcome-2e6751" alt="Contributions welcome"></a>
</p>

![The schedule in Open Fieldwork: a week of visits with their clients and assigned team members](docs/assets/screenshots/schedule.png)

Open Fieldwork runs the working day of a company that sends people to customers: lawn care, cleaning, pest control,
plumbing, heating and cooling, property maintenance and similar trades. The office plans the work, the crew does it from
a phone, the client approves and follows it online, and the invoice is made from what was actually done.

**Status: active and young.** The first public version came out in December 2026, and the [changelog](CHANGELOG.md) says
what each version adds. Read the [current limits](#current-limits) before you rely on it.

[Quick start](#quick-start) · [Features](#features) · [Self-hosting](#self-hosting) · [Documentation](docs/README.md) ·
[Roadmap](ROADMAP.md) · [Contributing](#contributing)

## Why Open Fieldwork

- **Your data stays with you.** Clients, addresses, prices and photos live in your own PostgreSQL database and file
  storage. The app sends no telemetry and needs no outside service to run.
- **The whole job, not one part of it.** A request becomes a quote, a job, visits on the schedule, time and expenses, an
  invoice and a payment, without typing anything twice.
- **Made for people on site.** Field staff see only their own work. Their screens keep working without a signal and send
  notes, photos, checklists and time when the connection returns.
- **Careful with money.** Amounts are whole cents calculated on the server, and the database itself refuses an invoice
  whose payments do not add up.
- **Open to change.** Apache-2.0, a TypeScript API and web app, documented REST endpoints, and a written description of how
  [each feature](docs/README.md#feature-reference) behaves.

If Open Fieldwork is useful to you, please give it a star. It helps other people find the project.

## Features

| Area                     | What you can do                                                                                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Clients and leads**    | Client list with properties, contacts, tags, lead sources and custom fields; CSV import, CSV and vCard export; merging duplicates; online request forms and booking                 |
| **Quotes and estimates** | Optional items, discounts, taxes, deposits and templates; approval online with a signature; every accepted version is kept; a sales pipeline board                                  |
| **Scheduling and jobs**  | Day, week, month and list calendar with drag and drop; one-off and repeating jobs; crews, tasks and events; reminders and confirmations by email                                    |
| **Mobile field work**    | Visits, notes, photos, checklists, signatures, timers and expenses in the phone's browser, also offline                                                                             |
| **Invoicing**            | Invoices from finished work, in batches, by payment schedule or on a repeating plan; recorded payments, deposits, refunds, statements and overdue reminders; PDF for every document |
| **Client portal**        | Clients open a link, without a password, to approve quotes, see invoices and receipts, confirm appointments and ask for work                                                        |
| **Team and permissions** | Administrator, office and field roles; detailed office permissions; timesheets with approval; job costing                                                                           |
| **Reports**              | Insights dashboard and about 20 reports on invoices, work, clients, the team and taxes, with CSV export                                                                             |
| **Security**             | Two-step sign-in, an audit log, private file storage with short-lived links, containers that do not run as root ([security model](docs/architecture/security.md))                   |

<table>
  <tr>
    <td width="50%"><img src="docs/assets/screenshots/overview.png" alt="Home with the visits of today and the next days, open work and unpaid invoices"></td>
    <td width="50%"><img src="docs/assets/screenshots/quote.png" alt="A quote with products and services, discount, tax and the client's approval"></td>
  </tr>
  <tr>
    <td><img src="docs/assets/screenshots/pipeline.png" alt="Sales pipeline board with requests and quotes in stages"></td>
    <td><img src="docs/assets/screenshots/insights.png" alt="Insights dashboard with new leads, jobs, revenue and lead sources"></td>
  </tr>
</table>
<p align="center">
  <img src="docs/assets/screenshots/mobile-field.png" alt="A field worker's start page on a phone: today's visit and the next ones with their addresses" width="250">
  &nbsp;&nbsp;
  <img src="docs/assets/screenshots/mobile-portal.png" alt="The client portal on a phone: quotes, invoices and an upcoming visit to confirm" width="250">
</p>

The screenshots show the demo company that the quick start creates.

## Quick start

You need [Node.js](https://nodejs.org) 22.12 or newer, [pnpm](https://pnpm.io/installation) and
[Docker](https://docs.docker.com/get-docker/) with Compose v2, running.

```bash
git clone https://github.com/niyasnext/Open-Fieldwork.git open-fieldwork
cd open-fieldwork
pnpm quickstart
```

This installs the dependencies, starts PostgreSQL, file storage and a mail catcher in Docker, creates the database, and
starts the app with a made-up company, clients, jobs and invoices. The first run takes a few minutes, mostly downloads.
When it is ready it prints the address, http://localhost:3100, and the sign-in email and password.

No email leaves your computer: everything the app sends lands in the mail catcher at http://localhost:58025.

Prefer not to install anything? Open the repository in a [dev container](.devcontainer/devcontainer.json) and run the
same `pnpm quickstart` in its terminal. For the steps one by one, see
[local development](docs/getting-started/local-development.md).

## Self-hosting

Open Fieldwork runs on one Linux server with Docker Compose. This builds the images and starts the app, its database and
its file storage. You can also use the [ready-made images](docs/getting-started/self-hosting.md#2-get-the-images-and-start)
of a release instead of building them:

```bash
node scripts/setup-env.mjs   # writes .env with generated passwords; then edit it for your domain
docker compose -f compose.yaml -f deploy/compose.app.yaml --profile app up -d --build --wait
docker compose -f compose.yaml -f deploy/compose.app.yaml --profile bootstrap run --rm seed
```

The [self-hosting guide](docs/getting-started/self-hosting.md) covers HTTPS, email, backups and upgrades.

## Configuration

Everything is set with environment variables in one `.env` file. The generated file is enough to try the app; these are
the ones you will want to look at first:

| Variable                                                              | What it sets                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `BOOTSTRAP_COMPANY_NAME`, `BOOTSTRAP_CURRENCY`, `BOOTSTRAP_TIME_ZONE` | The company that the first start creates                            |
| `DEPLOY_WEB_ORIGIN`                                                   | The public address of your installation                             |
| `DEPLOY_MAIL_MODE`                                                    | How email is sent: any SMTP server, Amazon SES, or not at all       |
| `DEPLOY_S3_ENDPOINT`                                                  | Your own S3-compatible storage instead of the included one          |
| `DEPLOY_MAPS_MODE`                                                    | Maps and drive times with your own Google Maps keys; off by default |

The [configuration reference](docs/getting-started/configuration.md) lists every variable, and
[`.env.example`](.env.example) is an annotated template.

## Current limits

- One company per installation.
- Clients cannot pay online yet: the payment flow exists and is tested, but only with a simulated gateway. You can record
  payments made by cash, card, check or bank transfer.
- No text messages, no native mobile apps, no accounting or payroll integrations, and an English interface only.

The [product overview](docs/product/overview.md#current-limitations) has the full list. Several of these are on the
[roadmap](ROADMAP.md), and are good places to help.

## Tech stack and project structure

[NestJS](https://nestjs.com) API · [Next.js](https://nextjs.org) and React web app ·
[PostgreSQL](https://www.postgresql.org) with [Prisma](https://www.prisma.io) and versioned SQL migrations ·
S3-compatible storage · TypeScript, pnpm workspaces and Turborepo.

```text
apps/api            NestJS API: business rules, money, permissions, PDFs, email, background jobs
apps/web            Next.js web app: office and field screens, client portal, offline support
packages/database   Prisma schema, SQL migrations and the first-administrator seed
tests/integration   HTTP tests against a real database, file storage and mail server
tests/e2e           Browser tests of the main path, with Playwright
tests/migrations    Proof of the database rules and of a safe upgrade
deploy              Docker Compose overlay for self-hosting
scripts             The commands behind pnpm quickstart, dev, test and release
docs                Guides, architecture, operations and one page per feature
```

The API documents itself: with the app running, open http://localhost:4100/api/docs. The
[architecture overview](docs/architecture/overview.md) explains how the parts fit together.

## Contributing

Contributions of every size are welcome, and you do not need to know the field service trade to help.

1. Pick a [good first issue](https://github.com/niyasnext/Open-Fieldwork/issues?q=is%3Aopen+label%3A%22good+first+issue%22) or ask in
   [Discussions](https://github.com/niyasnext/Open-Fieldwork/discussions) what would help.
2. Read [CONTRIBUTING.md](CONTRIBUTING.md): set-up, checks and what a good pull request contains.
3. Run `pnpm check` before you push. It takes under a minute.

Working with an AI coding agent? [AGENTS.md](AGENTS.md) has the commands, the code map and the rules it must follow.

## Community and support

- Questions and ideas: [Discussions](https://github.com/niyasnext/Open-Fieldwork/discussions). Bugs:
  [issues](https://github.com/niyasnext/Open-Fieldwork/issues). [SUPPORT.md](SUPPORT.md) says what to expect.
- Security problems: report them privately, see [SECURITY.md](SECURITY.md).
- Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md). [GOVERNANCE.md](GOVERNANCE.md) explains who
  decides and how to become a maintainer. The lead maintainer is [@niyasnext](https://github.com/niyasnext).

## License

[Apache License 2.0](LICENSE). You may use, change and sell it, also inside closed-source work, as long as you keep the
license and notices. [NOTICE](NOTICE) lists the third-party material in this repository.
