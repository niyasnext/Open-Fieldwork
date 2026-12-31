# Product overview

**Open Fieldwork** is open-source field service management software for a single service business: manage customers,
requests, quotes, jobs, scheduling, field work, invoices, payments and your team in one self-hosted web application.

It is built for businesses that send people to customers' properties (cleaning, landscaping, pest control, HVAC,
plumbing, maintenance and similar trades) and is used by four kinds of people:

| Who                | What they do in Open Fieldwork                                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Administrators** | Everything, including company settings, team members and permissions, templates, automations and reports.                          |
| **Office staff**   | Day-to-day work within the permissions an administrator gives them: clients, requests, quotes, scheduling, invoicing, payments.    |
| **Field staff**    | Their assigned visits: schedule, job details, checklists, notes and photos, time tracking, expenses; works offline in the browser. |
| **Clients**        | The client hub (customer portal): approve quotes, view and download invoices and receipts, confirm appointments, send requests.    |

One installation serves one company. Multi-company (SaaS) hosting is not part of the product today.

## Capabilities

Each item links to its detailed behavior contract in [`docs/features/`](../features/).

### Clients and properties

- Client list and profile with contacts, tags, lead sources, archive and lifecycle (lead → client)
  ([client lifecycle](../features/client-lifecycle.md), [CRM](../features/crm.md)).
- Service properties with history, recent pricing, map location and protected deletion
  ([property deletion](../features/property-deletion.md), [maps](../features/maps.md)).
- Client import (CSV), export (CSV, vCard) and merging duplicate clients
  ([client import](../features/client-import.md), [client merge](../features/client-merge.md)).
- Custom fields on clients, properties, work and team members ([custom fields](../features/custom-fields.md)).

### Requests, quotes and sales

- Requests and online request forms with assessments, statuses and an activity timeline
  ([request forms](../features/request-forms.md), [request statuses](../features/request-statuses.md),
  [request activity](../features/request-activity.md)).
- Online booking of bookable services ([online booking](../features/online-booking.md)).
- Quotes with optional items, discounts, taxes, templates, deposits, versions after approval, client replies and
  approval with signature ([quote details](../features/quote-details.md), [quote options](../features/quote-options.md),
  [quote states](../features/quote-states.md), [quote versions](../features/quote-versions.md),
  [quote templates](../features/quote-templates.md), [quote replies](../features/quote-replies.md),
  [deposits](../features/deposits.md), [discounts](../features/discounts.md), [taxes](../features/taxes.md)).
- Sales pipeline board and opportunity tasks ([sales pipeline](../features/sales-pipeline.md)).
- Products and services catalog with images ([catalog](../features/catalog.md)).

### Jobs, scheduling and field work

- One-off and recurring jobs, job statuses, follow-ups, signatures and job costing
  ([job statuses](../features/job-statuses.md), [job follow-ups](../features/job-follow-ups.md),
  [job signatures](../features/job-signatures.md), [job costing](../features/job-costing.md)).
- Schedule with day, week and month views, time grid, drag-and-drop, unscheduled visits, crews, tasks and events,
  map view ([visit scheduling](../features/visit-scheduling.md), [crews](../features/crews.md),
  [schedule tasks](../features/schedule-tasks.md)).
- Appointment confirmations and reminders to clients and team reminders
  ([appointment reminders](../features/appointment-reminders.md)).
- Checklists (forms) with photos and signatures, PDFs and reports ([checklists](../features/checklists.md)).
- Notes with files, mentions and links ([notes](../features/notes.md)).
- Chemical treatment records ([chemical tracking](../features/chemical-tracking.md)).
- Offline field work in the browser: cached screens, queued notes, files, checklists and timers
  ([offline](../features/offline.md)).

### Invoicing and payments

- Invoices from jobs and visits, batch (combined) invoicing, progress invoicing from payment schedules, recurring
  billing ([invoicing](../features/invoicing.md), [batch invoicing](../features/batch-invoicing.md),
  [progress invoicing](../features/progress-invoicing.md), [recurring billing](../features/recurring-billing.md)).
- Invoice states, delivery (email and print), voiding, bad debt and collection follow-up
  ([invoice states](../features/invoice-states.md), [invoice delivery](../features/invoice-delivery.md),
  [invoice closure](../features/invoice-closure.md)).
- Recorded payments, payments across several invoices, deposits, refunds, payment terms, client statements and
  initial balances ([client payments](../features/client-payments.md), [refunds](../features/refunds.md),
  [payment terms](../features/payment-terms.md), [statements](../features/statements.md)).
- Online payment framework with a simulated test gateway ([payments](../features/payments.md)).
- Quote follow-ups and invoice payment reminders ([reminders](../features/reminders.md)).

### Team

- Roles and granular office permissions ([permissions](../features/permissions.md)).
- Time tracking with timers, breaks, timesheets, approval and payroll confirmation
  ([time tracking](../features/time-tracking.md)).
- Expenses with receipts and reimbursement ([expenses](../features/expenses.md)).
- Password reset and optional authenticator-app two-step sign-in
  ([staff account security](../features/staff-account-security.md)).

### Client communication

- Email templates, recipients, attachments, sent-email copies and delivery problems
  ([email templates](../features/email-templates.md), [email recipients](../features/email-recipients.md),
  [sent emails](../features/sent-emails.md), [email feedback](../features/email-feedback.md),
  [mail delivery](../features/mail-delivery.md)).
- Client hub with sign-in links, documents, PDFs and receipts, and a staff preview
  ([client hub sign-in](../features/client-hub-sign-in.md), [portal documents](../features/portal-documents.md),
  [portal preview](../features/portal-preview.md)).
- WhatsApp click-to-chat (opens WhatsApp with a prepared message) ([WhatsApp](../features/whatsapp.md)).
- Versioned legal documents for the client hub ([legal documents](../features/legal-documents.md)).

### Reports and automation

- Financial, work, client, lead-source, team and tax reports with CSV export
  ([reports](../features/reports.md), [taxes](../features/taxes.md)).
- Insights dashboard and revenue goals ([insights](../features/insights.md), [revenue goals](../features/revenue-goals.md)).
- Activity feed ([activity feed](../features/activity-feed.md)).
- Rule-based automations ([automations](../features/automations.md)).

### Company settings

- Company profile, branding and logo, country, currency, regional formats, business hours, client document settings
  and PDF layout ([company settings](../features/company-settings.md), [PDF documents](../architecture/pdf-documents.md)).

## Current limitations

- **Single company per installation.** There is no multi-tenant hosting, subscription or platform administration.
- **No real online payment provider.** The payment framework and a simulated gateway exist; no provider adapter
  (for example a card processor) is included, so clients cannot pay real money online yet.
- **No automated text messages.** There is no SMS and no automated WhatsApp; WhatsApp is click-to-chat only.
- **No native mobile apps.** Field staff use the responsive web app, which works offline in the browser. Background GPS,
  push notifications and native capture are not available.
- **No accounting, payroll or marketplace integrations.** Payroll confirmation records payments made elsewhere; recorded
  payments are bookkeeping entries, not money movement.
- **Maps are optional** and need your own Google Maps Platform keys. Route optimization is not included.
- **No AI features.**
- **English only** user interface.
- **PDFs print Latin, Greek, Cyrillic, Devanagari and Tamil text only.** A document with other characters, such as
  Arabic, Chinese or emoji, cannot be downloaded or attached as a PDF. See
  [PDF documents](../architecture/pdf-documents.md).

See the [roadmap](../../ROADMAP.md) for what may come next.
