# Open Fieldwork documentation

New here? Read the [product overview](product/overview.md) to see what the software does, then follow
[local development](getting-started/local-development.md) to try it or [self-hosting](getting-started/self-hosting.md) to
run it for your company.

## Getting started

- [Product overview](product/overview.md): who it is for, what it can do, and its limits
- [Local development](getting-started/local-development.md): try the app or work on it, step by step
- [Self-hosting](getting-started/self-hosting.md): run it on your own server
- [Configuration reference](getting-started/configuration.md): every setting
- [Troubleshooting](getting-started/troubleshooting.md)

## Architecture

- [Overview](architecture/overview.md): the parts, how they fit together, and background work
- [Data model](architecture/data-model.md): the main records and how they relate, with diagrams
- [Database and migrations](architecture/database.md): rules, money, transactions
- [Security model](architecture/security.md): sign-in, permissions, files, secrets
- [Integrations](architecture/integrations.md): storage, email, maps and payments, and how to add a provider
- [PDF documents](architecture/pdf-documents.md)
- [Interface conventions](architecture/ui-conventions.md)

## Operations

- [Backups and restore](operations/backup-and-restore.md)
- [Upgrades](operations/upgrades.md)
- [Monitoring and logs](operations/monitoring-and-logs.md)
- [Security updates](operations/security-updates.md)

## Feature reference

One page per feature says exactly how it behaves: rules, permissions, API routes and limits. The pages are kept in step
with the code, and are the place to look before you change something.

- **Clients:** [Clients, contacts and properties](features/crm.md), [Client list and profile](features/client-lifecycle.md), [Client import and export](features/client-import.md), [Merging duplicate clients](features/client-merge.md), [Property deletion](features/property-deletion.md), [Custom fields](features/custom-fields.md), [Internal notes](features/notes.md), [Maps, geocoding and property pins](features/maps.md), [Chemical tracking](features/chemical-tracking.md)
- **Requests, quotes and sales:** [Online request forms](features/request-forms.md), [Online booking, approval and service areas](features/online-booking.md), [Request statuses and assessment scheduling](features/request-statuses.md), [Request activity history](features/request-activity.md), [Quote salesperson, client message, disclaimer and client view](features/quote-details.md), [Optional quote items](features/quote-options.md), [Quote states and archiving](features/quote-states.md), [Accepted quote versions and revisions](features/quote-versions.md), [Quote templates](features/quote-templates.md), [Quote approval confirmations and reply notifications](features/quote-replies.md), [Discounts](features/discounts.md), [Deposits and client credit](features/deposits.md), [Products and services catalog](features/catalog.md), [Sales pipeline](features/sales-pipeline.md)
- **Jobs and scheduling:** [Visit scheduling](features/visit-scheduling.md), [Crews](features/crews.md), [Schedule tasks and events](features/schedule-tasks.md), [Assessment and visit reminders](features/appointment-reminders.md), [Job statuses, close, reopen and create similar](features/job-statuses.md), [Job PDFs and client signatures](features/job-signatures.md), [Job costing](features/job-costing.md), [Job follow-ups](features/job-follow-ups.md), [Web checklists and forms](features/checklists.md), [Offline field work](features/offline.md)
- **Invoicing and payments:** [Invoicing reminders and plans](features/invoicing.md), [Batch invoicing (combined draft invoices)](features/batch-invoicing.md), [Progress invoicing](features/progress-invoicing.md), [Recurring billing](features/recurring-billing.md), [Direct work, standalone invoices and invoice states](features/invoice-states.md), [Batch invoice delivery](features/invoice-delivery.md), [Invoice closure: bad debt, void, draft deletion and collection follow-up](features/invoice-closure.md), [Payments for several invoices](features/client-payments.md), [Online payments](features/payments.md), [Payment terms](features/payment-terms.md), [Refunds](features/refunds.md), [Client statements](features/statements.md), [Follow-ups and invoice reminders](features/reminders.md), [Named tax rates and groups](features/taxes.md)
- **Client portal and email:** [Client hub sign-in page](features/client-hub-sign-in.md), [Client hub PDFs and receipts](features/portal-documents.md), [Staff portal preview](features/portal-preview.md), [Legal documents](features/legal-documents.md), [Email templates](features/email-templates.md), [Email recipients and "Send me a copy"](features/email-recipients.md), [Copies of client emails as sent](features/sent-emails.md), [Email feedback: bounces and complaints](features/email-feedback.md), [Mail delivery](features/mail-delivery.md), [Manual WhatsApp click-to-chat](features/whatsapp.md)
- **Team, reports and settings:** [Office permissions](features/permissions.md), [Staff account security](features/staff-account-security.md), [Time tracking](features/time-tracking.md), [Expenses, receipts and reimbursements](features/expenses.md), [Reports](features/reports.md), [Insights dashboard](features/insights.md), [Revenue goals](features/revenue-goals.md), [Home and activity log](features/home.md), [Activity feed](features/activity-feed.md), [Custom automations](features/automations.md), [Company and regional settings](features/company-settings.md), [File storage](features/storage.md), [Upload cleanup](features/upload-cleanup.md)

## Project

- [Contributing](../CONTRIBUTING.md) · [Instructions for AI agents](../AGENTS.md)
- [Roadmap](../ROADMAP.md) · [Changelog](../CHANGELOG.md)
- [Getting help](../SUPPORT.md) · [Security policy](../SECURITY.md)
- [Governance](../GOVERNANCE.md) · [Code of conduct](../CODE_OF_CONDUCT.md)
- [License: Apache-2.0](../LICENSE) · [Third-party notices](../NOTICE)
