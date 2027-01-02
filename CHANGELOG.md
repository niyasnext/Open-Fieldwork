# Changelog

All notable changes to Open Fieldwork are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and version numbers follow
[Semantic Versioning](https://semver.org).

Until version 1.0, a new minor version (0.2, 0.3 …) may contain changes that need action from operators or API users. They
are marked **Breaking** and explained. Patch versions (0.1.1 …) contain only fixes.

## [Unreleased]

## [0.4.1] - 2027-01-02

This version corrects small things in 0.4.0. There is no change of the database, and no setting has to change.

### Fixed

- Empty lists of a new company say what is missing and what to do next, in plain words. Some still had slogans, and an
  empty client list suggested another filter when none was set.
- The link of a single record, such as an invoice, says in plain words when a person's role does not include it, as lists
  already did. A record that does not exist leads back to its list, and both pages have a main heading.
- On a phone a tap anywhere on a client, request, quote, job or invoice opens it, and the checkbox and the menu of a client
  are large enough for a thumb.
- The client portal greets a company by its full name instead of the first word of it. People are greeted by first name,
  and a client without a first name by the whole name. Contributed by rosh4976 (#106).

## [0.4.0] - 2027-01-01

This version makes daily work easier to find: a shorter menu, Settings by topic, and screens that fit a phone. No feature
was removed, no address changed, and there is no change of the database. Read
[From 0.3.0](docs/operations/upgrades.md#from-030) for where things are now.

### Changed

- **New navigation.** The menu has 12 entries instead of 21, in the order of the work, and fits a small laptop without
  scrolling. Pages that belong together are tabs: Requests and Pipeline; Invoices, To invoice and Payments; Insights and
  Reports. All addresses stay the same.
- Settings, Activity log, Account security and Sign out are in the profile menu at the bottom left, or at the top right on
  a phone.
- **New** in the header starts a client, request, quote, job, invoice or expense from any page.
- Phones have a bar with the most used pages at the bottom. For field workers it holds every page.
- **New Settings.** An overview with a search replaces the one page of 11,000 pixels. Each of the 19 topics has its own
  page and address, such as `/settings/taxes`, and Team is one of them. Each form saves only its own fields, and leaving a
  topic asks before typed text is lost.
- The menu can be folded to icons. The header is one line and stays in view, and the slogans, date and footer are gone, so
  every page starts about 170 pixels higher.
- **Reports** is a list with a search, and each report has its own page and address, such as `/reports/taxation`. Before,
  all 23 were on one page of 15,500 pixels. Links from Insights open the report they name, and Insights shows one subject
  at a time.
- **Home** shows the visits by day, with today's always on it, the open work, the money received and what happened, in
  plain words. The activity log reads the same way and leads to the records.
- **Records:** a job starts with its visits and a client with their work. The next step is one button, and rare actions are
  under **More**. Parts without entries take one line.
- **Phones:** lists are cards that show the status and the amount without scrolling sideways, also in the client hub.
  Buttons are 44 pixels high, and phone numbers and email addresses can be tapped.
- The buttons of a long form stay in view, and an error stays right above them.
- Schedule has one **Add** list for visits, assessments, tasks and events. Expenses and To invoice filter by date at once.
- No text is smaller than 12 pixels, and dialogs say what happens instead of slogans.
- `GET /dashboard` returns at most three late visits before the coming ones. Until now, twelve late visits hid today's.
- A list that a person may not see says so, instead of showing an error of the server.

## [0.3.0] - 2026-12-31

This version corrects problems with permissions, changes that got lost, amounts and outgoing email, so please upgrade.
No feature was removed. Read [From 0.2.0](docs/operations/upgrades.md#from-020) first.

### Changed

- **Breaking for API users:** `POST /portal/quotes/:id/approve` and `POST /portal/quotes/:id/request-changes` require
  `expectedSentAt`, the `sentAt` of the quote the client looked at. A quote that was sent again since then answers 409
  with `code: "QUOTE_UPDATED"`. A client page that was open during the upgrade needs to be reloaded once.
- **Breaking for API users:** `POST /jobs/:id/signatures` requires `expectedUpdatedAt`, the `updatedAt` of the job the
  client looked at, and `idempotencyKey`. A job that changed since then answers 409 with `code: "JOB_UPDATED"`. A job
  page that was open during the upgrade needs to be reloaded once.
- `GET /visits`, `/assessments`, `/schedule-tasks` and `/schedule-events` accept `limit` and `offset` and return the
  number of all matching entries in `X-Total-Count`.
- Large companies: the numbers above the client list, the lead conversion insight, Business reports and the Recurring
  jobs report load much faster. With 5,000 clients and 20,000 jobs, the client numbers now take less than a second
  instead of more than 20, and Business reports half a second instead of 7. All figures stay the same.
- New database indexes for invoice, job and quote lines, time entries, visit assignments and requests
  (`202612310117_lookup_indexes`). No data changes, and adding them takes less than a second for a company of that
  size.
- Expired sign-in sessions are deleted from the database, up to 1000 a minute.
- `GET /clients/:id/schedule-tasks` accepts `limit` and `offset` and returns the number of all matching tasks in
  `X-Total-Count`. Before, it stopped at 200 tasks without saying so.
- With Docker, the database, the file storage and Mailpit start again by themselves after the server restarts, like
  the API and the web app already did. This takes effect the next time you run `docker compose ... up -d`.
- Four settings for background jobs now also work in the containers: `DEPLOY_MAPS_SWEEP_INTERVAL_MS`,
  `DEPLOY_AUTOMATION_SWEEP_MS`, `DEPLOY_PROFIT_ALERT_SWEEP_MS` and `DEPLOY_PROFIT_DIGEST_HOUR`.
- API: while the database cannot be reached or restarts, every request that needs it, the health check included,
  answers 503 instead of 400.
- Updated dependencies: nodemailer 11 for email and lucide-react 1 for the icons.
- API: an entry of the dashboard's `recentActivity` has `metadata` only for a profit alert; `receivables.top` of
  `GET /insights/cashflow`, and `subject` and `body` of a reminder attempt, can be null; setting or deleting an initial
  balance returns `billing` only to users who may view invoices.

### Fixed

- Checklist PDFs follow the company's date format and its 12 or 24 hour clock. They always used British dates and 24
  hours before. Contributed by crick137 (#31).
- The self-hosting guide reserves the ports of PostgreSQL, storage and Mailpit on Linux servers. Without this, another
  program could hold one of them by chance, and the container did not start.
- The very first start of the database could stop with "Can't reach database server", because its container was reported as
  healthy a moment too early.
- One reminder that cannot be prepared no longer stops the other emails. Password resets, invoices and quotes still go
  out.
- When the mail server refuses one address of an email, the others receive it once instead of up to five times. The
  client's Communication tab names the refused address.
- Dialogs ask "Discard changes?" before they close over something you typed, whether you press Escape, click beside
  the dialog, or choose Cancel or the cross. Selecting text with the mouse and letting go outside a dialog no longer
  closes it.
- Permissions apply the same way everywhere: pages, lists, files and exports. Before, office users with limited
  permissions could reach more than they should in some places. Now:
  - The limits for areas that are switched off and for assigned clients apply to every form of an address, whatever its
    upper and lower case letters.
  - A client's emails, in the Communication tab and the client communications report, follow the areas the user may
    view. Without Show pricing, the subject and copy of emails that state amounts are left out, and so are fixed deposit
    amounts and the text of sent reminders.
  - A client's files and the ZIP download show only files the user may open, by area and notes level.
  - Users without the client list see the notes, files and custom fields of the clients of their assigned work only.
  - A job shows time entries and expenses by the user's own timesheets and expenses levels, wages only with Job costing,
    and invoice details only to people who may view invoices.
  - Recent activity on the home page leaves out entries about time, expenses and client balances the user may not see.
  - Editing or deleting approved time needs access to everyone's timesheets.
  - "View as client" and the products and services report need every area they show; a job's billing needs viewing
    invoices, and the job follow-ups report needs viewing jobs.
  - The list of clients who owe most on the Insights page needs viewing invoices and the client list.
  - After asking for changes to a quote, the client hub answers with the quote as the client sees it.
- When your session ends while you work, you can sign in again right there, and what you typed is kept. Changes saved
  offline are sent right after.
- Saving something on a client page no longer makes the page go blank for a moment, jump to the top and lose a note
  you were writing. The overview and the reports page stay in place too.
- The email of an invoice that was voided or written off, or of a quote that was archived, is no longer sent if it was
  still waiting. Retrying such an email says why it is not sent.
- Payment receipts and quote approval emails show the date in the company's time zone, and the payment method in words
  ("Bank transfer").
- Visit and assessment reminder texts with a mistyped variable, such as `{{Client_Name}}`, are refused when you save
  them. Before, clients received the text as typed.
- The client import and the products and services import read CSV files that use semicolons or tabs, and files that
  Excel on Windows saves as plain "CSV". Names such as José and Zürich keep their letters.
- Importing an exported client list no longer creates duplicates of clients without an email, and names and phone
  numbers that start with +, -, = or @ come back without an extra apostrophe.
- The client import creates a new tag only if a new client gets it.
- A visit or assessment reminder whose sending was interrupted for good shows as failed, and can be retried.
- The limits on wrong passwords and codes work the same way for signing in, confirming your password, sending reset
  links and changing two-step sign-in.
- When a quote is updated while a client has it open, the client page now shows the current version and asks the
  client to look at it before they approve it or request changes.
- When a job is changed while a client is signing it, the dialog now shows the current version and asks the client to
  sign that one.
- Saving a signature twice, for example after a lost connection, records it once and sends one copy.
- Several people or uploads that change the same record at the same moment no longer get "Concurrent update" so easily:
  the server waits a moment and tries again.
- The schedule shows every visit, assessment, task and event of a busy week or month. Before, it left out everything
  after the first 500 visits without saying so.
- Prices, quantities, discounts and tax rates in quotes, jobs, invoices, templates and visit prices keep exactly what
  you type, so a discount line such as -20.05 can be typed key by key and not only pasted.
- Quantities in quotes, jobs and invoices take three decimals (such as 1.125) everywhere, as templates and visit
  prices already did, so a document with such a quantity can be edited again.
- A price or quantity you clear is asked for before saving; it no longer turns into 0 unnoticed.
- Moving or renaming a task or event through the API keeps its instructions or details when they are not sent.
- Changing an older monthly series that started on the 31st keeps its visits on the last day of each month instead of
  skipping the shorter months.
- The Team productivity report for all time no longer fails for companies with more than about 32,000 visits.
- The client page shows the next visits of a client with more than 200 planned visits. Before, it could show only the
  visits furthest away.
- A job's repeating schedule follows the same access rules everywhere.
- A refund can be dated on the day of its payment, or today before noon. Refund dates now follow the company's time
  zone.
- An automation for paid invoices emails the client once when a deposit settled the invoice. Before, it could email
  again after each later change of the invoice.
- Automation emails about an invoice's due date go only for invoices that are still open, and only to clients and
  contacts who accept invoice reminders. Both are checked again just before sending.
- Changes made offline are kept and sent again when they meet a restart of the database, instead of being marked
  "Could not sync".
- Stopping or upgrading the server lets requests in progress finish, and always takes less than 10 seconds.
- Problems with the database appear in the API log.
- `pnpm dev` and `pnpm quickstart` stop with an error when the web app cannot start, for example because port 3100 is
  in use, instead of running on without it.
- Companies with more than 200 upcoming visits get all their visit and assessment reminders, and one reminder that
  fails no longer stops the others.
- Invoicing plans with no end date keep getting new invoicing reminders on servers with more than 500 such plans.
- WhatsApp links work for numbers written like "+44 (0)20 …". A number that has the country code but no "+" is
  explained instead of getting the code twice.
- The client balance report no longer counts a deposit that is held for a draft invoice as paid, so it matches the
  balance on the client's page.
- Saving a visit, an assessment or a task keeps its team when the list of team members could not be loaded. Changing a
  repeating schedule or later visits waits for that list.
- The schedule, checklist reports and invoices for a period also work on days that have no midnight, or two, because
  of daylight saving time.
- Due dates and other dates without a time show the right day in time zones far ahead of UTC.
- The date in the header, the greeting and the sales pipeline's "today" follow the company's time zone instead of the
  device's.
- On a phone, the week view of the schedule opens with today in view, and the hours stay in view while you scroll
  sideways.
- A new client portal link opened in the same browser tab now opens at once, and nothing of the earlier link stays on
  the screen.
- An incomplete client portal link explains that the client should ask for a new one.
- Buttons for adding or editing requests, quotes, jobs, invoices, clients, properties, contacts and invoicing
  reminders appear only for people whose permissions allow it. Team, Settings and Activity log say clearly when you
  have no access.
- The opportunity panel in the pipeline works with the keyboard: it takes the focus, Escape closes it, and you return
  to the card you came from.
- New chemical treatments start with today's date in the company's time zone, and the client communications and
  contact reports show times in it, whatever the computer's own zone is.
- Long titles, email addresses and custom values no longer push client, quote, job and invoice pages off a small
  screen, and the reminder settings fit a tablet.
- The catalog shows each description under its name, long lists of paid invoices wrap in the payments list, and the
  note about chemical tracking has room below it.
- Clearer words: "Draft invoice created." instead of "Create invoice completed.", "cancelled" spelled one way, and
  "client" instead of "customer".
- When the server cannot be reached, the app says so in plain words instead of "Failed to fetch".
- The taxation report (cash) counts returned deposit credit in the period in which it was returned, and shows it with
  the refunds. The figures for a past period no longer change when credit is returned later.
- Editing the title, instructions, line items or discount of a recurring job saves again. Its upcoming visits get the
  new line items as before.
- Changing an approved quote through the API without sending its description no longer reports that the client's
  approval would be removed.
- Closing a job can complete a visit that was started before its planned day. Before, such a visit could only be
  cancelled.
- The dashboard's monthly chart uses the months of the company's time zone.
- Quotes, invoices and jobs without a discount no longer print a line "Discount -USD 0.00" in their PDF.
- The payment history on an invoice PDF also lists refunds, so it adds up to the recorded payments.
- A receipt for a payment on a void or written-off invoice shows no balance due, as the invoice PDF does.
- A long company name no longer runs into the title of receipts and statements, and a long payment reference stays on
  the page.
- A checklist with a long name can be downloaded and emailed as a PDF.
- Job costing rounds item costs like line totals. Some costs were one cent too low.
- A client's balance is correct with more than 500 open invoices or deposits.
- The Job profitability export shows a loss as a negative amount. It lost the minus sign, so a loss looked like a
  profit. Job and client names that start with -, +, = or @ keep their first character.
- The revenue goal refuses an amount that is not clear, such as 1234,5, instead of reading it as 12,345.
- A deposit dated more than a day ahead is refused.
- An online request that cannot be sent because the connection is lost says so and keeps the answers, instead of doing
  nothing.
- When an answer on an earlier step of an online request is refused, the form goes back to that step and shows what to
  correct, instead of staying on the last step without a word.
- Adding or removing images in an online request while others are still uploading no longer loses images or brings
  removed ones back.
- Sending a refund again with the same key but another note or date is refused instead of being ignored.
- A public request form no longer mixes up two similar email addresses, such as a_b@ and a-b@. Tax and chemical names
  with "_" or "%" are compared exactly too.
- When the server is too busy it says so, instead of "Invalid record relationship".
- Clearing the due date of a draft invoice now removes it. Before, the old date stayed without a message.
- Editing a draft invoice no longer moves its due date back a day in time zones far ahead of UTC, such as New Zealand
  in summer.
- Lines and subtotals above 20,000,000.00 are refused with a clear message instead of "Request failed (500)".
- A null character in a text is refused with a clear message instead of a server error.
- The products and services import refuses a price that is not clearly written. Before, "12,50" became 1,250.00. Write
  amounts like 1250.50 or 1,250.50. The preview shows the price it read, and the item's price now when it changes.
- Updating items from a file no longer changes what the file does not have. A file with only names and prices keeps
  descriptions, categories, taxable status and availability.
- When two people edit the same client, property, request, quote, job or draft invoice, the second one is told that the
  record changed, instead of undoing the first person's work without a word. Company settings save only what you changed.
- Clients with online payments can be merged. The payments, and a payment that is still open, move to the remaining
  client.
- A merge that fills in a missing email or phone also keeps its type and whether it receives messages. Reminders and
  follow-ups that are switched off for an email address stay off after a merge.
- An archived client who sends a request or booking form becomes active again, as with a request the office adds. The
  same happens when an active client is merged into an archived one.
- A booking form that can offer no time within the booking period says so, instead of showing an empty calendar.
- The company's email, phone and address can be cleared in the settings.
- A note, photo or answer saved while an earlier change is still being sent is no longer lost when you move to another
  page.
- When your session ends, changes made on your device stay in order and wait. The app asks you to sign in and then
  sends them, instead of marking each one as "Unauthorized".
- Changes that wait on a shared device are only sent when the person who made them is signed in.
- Signing out on a shared device keeps the photos and files that other people still have waiting there.
- Signing out works when your session has already ended, and says so when it needs a connection.
- A checklist that someone else changed while you were offline can be saved after you review your answers.
- The app keeps working online when the browser's storage is full, and says when a change cannot be kept on the
  device.
- When the server is away for a moment, for example during an upgrade, pages you opened before still open.
- A page you have open stays when it cannot load its news without a connection. The first job opened on a device could
  be replaced by "Failed to fetch", together with the form you were filling in.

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

[Unreleased]: https://github.com/niyasnext/Open-Fieldwork/compare/v0.4.1...HEAD
[0.4.1]: https://github.com/niyasnext/Open-Fieldwork/releases/tag/v0.4.1
[0.4.0]: https://github.com/niyasnext/Open-Fieldwork/releases/tag/v0.4.0
[0.3.0]: https://github.com/niyasnext/Open-Fieldwork/releases/tag/v0.3.0
[0.2.0]: https://github.com/niyasnext/Open-Fieldwork/releases/tag/v0.2.0
[0.1.0]: https://github.com/niyasnext/Open-Fieldwork/releases/tag/v0.1.0
