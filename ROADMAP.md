# Roadmap

What we would like to do next, and why. It is a direction and not a promise: there are no dates, and priorities follow
what people need and what contributors want to build. Comment on an issue or start a
[discussion](https://github.com/niyasnext/Open-Fieldwork/discussions) to influence it. Small tasks for a first
contribution have the label
[good first issue](https://github.com/niyasnext/Open-Fieldwork/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).

What works today is in the [product overview](docs/product/overview.md).

## Now: make it easy to run and to trust

- **A second pair of eyes on security.** The [security model](docs/architecture/security.md) is documented and tested, but
  nobody outside the project has reviewed it yet.
- **Companies with a long history.** Lists of invoices, jobs, quotes and requests that
  [search and page on the server](https://github.com/niyasnext/Open-Fieldwork/issues/76), and forms that
  [find a client while you type](https://github.com/niyasnext/Open-Fieldwork/issues/77).
- **A full working day without a connection.** Finish a visit offline, with today's work loaded in advance
  ([issue 81](https://github.com/niyasnext/Open-Fieldwork/issues/81)).
- **Everyday comfort.** Lists that [keep their search and filters](https://github.com/niyasnext/Open-Fieldwork/issues/78)
  and [read well on a phone](https://github.com/niyasnext/Open-Fieldwork/issues/80).

## Next: the gaps people meet first

- **Online payments.** [A first real provider](https://github.com/niyasnext/Open-Fieldwork/issues/83) on the
  [payment boundary](docs/architecture/integrations.md#online-payments) that the simulated gateway already uses.
- **Text messages.** [Appointment reminders](https://github.com/niyasnext/Open-Fieldwork/issues/84) and "on my way"
  messages through an SMS provider, with opt-out.
- **Translations.** All interface text is in the code, in English. It needs
  [a message catalog](https://github.com/niyasnext/Open-Fieldwork/issues/82) before anyone can translate it.
- **Formats of your country** in every place: currency, [dates](https://github.com/niyasnext/Open-Fieldwork/issues/75)
  and number formats still follow English conventions here and there.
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
