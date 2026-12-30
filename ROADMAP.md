# Roadmap

What we would like to do next, and why. It is a direction and not a promise: there are no dates, and priorities follow
what people need and what contributors want to build. Comment on an issue or start a
[discussion](https://github.com/niyasnext/Open-Fieldwork/discussions) to influence it.

What works today is in the [product overview](docs/product/overview.md).

## Now: make it easy to run and to trust

- **Published container images.** Self-hosting builds the images on your server today, which needs about 4 GB of memory.
  Ready-made images for amd64 and arm64 would make an installation much quicker.
- **A second pair of eyes on security.** The [security model](docs/architecture/security.md) is documented and tested, but
  nobody outside the project has reviewed it yet.
- **Accessibility.** Raise the contrast of grey text, give each page its own title.
- **Browser tests** for the main path from request to payment. The API has broad integration tests; the web app has tests
  only for its helpers.

## Next: the gaps people meet first

- **Online payments.** A first real provider on the [payment boundary](docs/architecture/integrations.md#online-payments)
  that the simulated gateway already uses.
- **Text messages.** Appointment reminders and "on my way" messages through an SMS provider, with opt-out.
- **Translations.** All interface text is in the code, in English. It needs a message catalog before anyone can
  translate it.
- **Formats of your country** in every place: currency, dates and number formats still follow English conventions here and
  there.
- **Accounting export** that common bookkeeping software can import.

## Later: bigger pieces

- Two-way messages with clients, by text message and WhatsApp.
- Webhooks, so that other software can react to events.
- Route planning for a day's visits.
- API tokens for scripts and integrations. The REST API is documented, but accepts only signed-in sessions today.
- Several API servers side by side. The rate limits and most background workers assume one process.
- Packaged mobile apps with push notifications.

## Not planned

- **Hosting several companies in one installation.** One company per installation keeps the data model and the security
  model simple.
- **Payroll or tax calculation.** The rules differ in every country; exporting hours is enough.
