# Clients report

- **Route:** `GET /reports/clients?status=ALL|ACTIVE|LEAD&leadSource=ALL|WITH|WITHOUT&from=&to=` returns `{…filters, timeZone, currency, columns, summary, rows}`, by client name, at most 5,000. Archived clients are left out.
  - **Status:** leads, active clients, or both. A client is a lead until a job is created for them, an invoice is sent to them or one of their quotes is approved (the client list's rule, `apps/api/src/crm/client-lifecycle.ts`).
  - **Lead source:** with one, without one, or either. **Created:** when the client was added, in the company time zone.
- **Columns:** Client (fixed, linked), Status and Created date, Lead source, optional UTM source, medium, campaign and content (from the tags of the request or booking link that created the client; see [request-forms.md](../request-forms.md)), Sent quotes and their value (quotes ever sent; drafts not), Jobs and their value (every job, at its total), Sent invoices and their value (issued or marked as sent, bad debt included; drafts and voided invoices not), Conversion rate (the share of the client's sent quotes that became jobs, one decimal; none without a sent quote).
- **Summary:** clients listed and how many are leads, and the sent quotes, jobs and sent invoices values.
- **CSV:** `GET /reports/clients/csv` with the same filters and `columns` (`clients-report.csv`).
- **Web:** a **Clients** card after Recurring jobs: "Leads and active | Active | Leads", "With or without lead source | With lead source | Without lead source", the created range, Columns, both exports, the summary and the table.
