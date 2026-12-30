# Changelog

All notable changes to Open Fieldwork are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and version numbers follow
[Semantic Versioning](https://semver.org).

Until version 1.0, a new minor version (0.2, 0.3 …) may contain changes that need action from operators or API users. They
are marked **Breaking** and explained. Patch versions (0.1.1 …) contain only fixes.

## [Unreleased]

### Fixed

- One reminder that cannot be prepared no longer stops the other emails. Password resets, invoices and quotes still go
  out.
- When the mail server refuses one address of an email, the others receive it once instead of up to five times. The
  client's Communication tab names the refused address.
- The email of an invoice that was voided or written off, or of a quote that was archived, is no longer sent if it was
  still waiting. Retrying such an email says why it is not sent.
- Payment receipts and quote approval emails show the date in the company's time zone, and the payment method in words
  ("Bank transfer").
- Visit and assessment reminder texts with a mistyped variable, such as `{{Client_Name}}`, are refused when you save
  them. Before, clients received the text as typed.
- A visit or assessment reminder whose sending was interrupted for good shows as failed, and can be retried.
- The limits on wrong passwords and codes work the same way for signing in, confirming your password, sending reset
  links and changing two-step sign-in.
- Several people or uploads that change the same record at the same moment no longer get "Concurrent update" so easily:
  the server waits a moment and tries again.
- When the server is too busy it says so, instead of "Invalid record relationship".
- A null character in a text is refused with a clear message instead of a server error.
- When two people edit the same client, property, request, quote, job or draft invoice, the second one is told that the
  record changed, instead of undoing the first person's work without a word. Company settings save only what you changed.
- The company's email, phone and address can be cleared in the settings.

## [0.2.0] - 2026-12-31

### Added

- Each release publishes container images for amd64 and arm64, so a server no longer has to build them. See
  [self-hosting](docs/getting-started/self-hosting.md). Two new optional settings choose them: `DEPLOY_IMAGE_TAG` and
  `DEPLOY_IMAGE_PREFIX`.
- The company settings offer a searchable list of time zones.
- The delete log also lists deleted tasks, events and payment terms.
- Every page has its own browser tab title.

### Changed

- A single baseline replaces the 113 database migrations of 0.1.0. A complete 0.1.0 installation upgrades
  with the usual command and keeps all its data:
  1. Back up the database and the files ([how](docs/operations/backup-and-restore.md)), and keep a copy of `.env`.
  2. Upgrade as always ([steps](docs/operations/upgrades.md#from-010)). The migration step recognizes 0.1.0 and only
     records the baseline.
  3. A database with only some of the 113 migrations, or with one that failed, is refused before anything changes.
     Upgrade it to 0.1.0 first.
- Grey and colored text has more contrast on every screen.
- Table headers and the questions of public request forms are connected to their cells and fields for screen readers.
- The history of a request from a public form says "Submitted online".
- Images built on your own server are now named `ghcr.io/niyasnext/open-fieldwork-*:local`. After the upgrade you can
  remove the old `open-fieldwork-*:local` images.
- Updated dependencies, SeaweedFS and Mailpit.

### Fixed

- Field workers could not complete their visits on the job page, because the button was missing.
- An action could fail with "Request failed (500)" when the web app reused a connection that the API was just closing.
- The business report listed an invoice as overdue from the afternoon of its due day instead of the day after.
- The text of the "Bad debt" card on the reports page touched its border.

## [0.1.0] - 2026-12-30

The first public release.

### Added

- Clients with properties, contacts, tags, lead sources and custom fields; import, export and merging of duplicates.
- Requests, online request forms, online booking and assessments.
- Quotes with optional items, discounts, taxes, deposits, templates, kept versions and online approval; a sales pipeline.
- One-off and repeating jobs, a calendar with drag and drop, crews, tasks, events, checklists, job costing and signatures.
- Field screens that work offline, timers, timesheets with approval, and expenses with receipts.
- Invoices, batch and progress invoicing, repeating plans, recorded payments, refunds, statements and reminders.
- A client portal with links instead of passwords.
- Roles, detailed office permissions, two-step sign-in and an audit log.
- Reports with CSV export, an insights dashboard, revenue goals and automation rules.
- Docker Compose set-up for self-hosting, and `pnpm quickstart` for a local copy with demo data.

### Known limitations

- Online payments work only with the simulated gateway. No real payment provider is included.
- See the [product overview](docs/product/overview.md#current-limitations) for the rest.

[Unreleased]: https://github.com/niyasnext/Open-Fieldwork/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/niyasnext/Open-Fieldwork/releases/tag/v0.2.0
[0.1.0]: https://github.com/niyasnext/Open-Fieldwork/releases/tag/v0.1.0
