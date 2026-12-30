# Client communications

- **Route:** `GET /reports/client-communications?from=&to=` returns `{from, to, timeZone, columns, truncated, summary, rows}`: every email queued for a client, newest first, by when it was requested (both dates or neither), at most the latest 5,000. The messages and their clients are the client Communication tab's (`apps/api/src/crm/client-communications.ts`): quote, invoice, receipt, statement, client hub login, general, signature copy, booking, follow-up, appointment reminder, automated and form report emails; staff notices never appear.
- **Columns:** Client name (fixed, linked), Via (always Email: Open Fieldwork sends no text messages), Sent date (when the mail channel accepted it: the local test mailbox, the SMTP relay or Amazon SES), To, Subject (the record's description and link when the email has no subject of its own), Status, Type, Requested (the instant).
  - **Status:** Sent (accepted by the mail channel, which does not prove it reached the inbox), Not sent (waiting, or "Not sent: email is not set up"), Failed, Cancelled.
- **Summary:** emails, sent, not sent and failed.
- **Not supported:** open tracking, bounces and complaints (Amazon SES feedback is shown elsewhere, see [email-feedback.md](../email-feedback.md)), and columns for the sender, CC, BCC and attachments.
- **CSV:** `GET /reports/client-communications/csv` with the same range and `columns` (`client-communications-report.csv`).
- **Web:** a **Client communications** card after Client contact info with "Sent within" ranges (This week, This month, Last 12 months, Last 30 days, Last 90 days, This calendar year, A custom range), Columns, both exports, the four totals and the table.
