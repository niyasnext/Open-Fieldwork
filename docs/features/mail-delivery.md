# Mail delivery

Open Fieldwork sends client email through an operator-chosen channel: a local test mailbox, any SMTP relay, or the Amazon SES API. Nothing is sent to a real person until the operator configures a sending mode. The design is provider-neutral; see [integrations](../architecture/integrations.md).

## Modes

`MAIL_MODE` selects one of four modes:

| `MAIL_MODE`                        | Where email goes                                                                                                       | Outbox outcome                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| unset, `disabled` or anything else | Nowhere; emails wait in the outbox as PENDING                                                                          | none                                           |
| `local` (or `sandbox`)             | The local Mailpit sandbox only: a `[Local sandbox]` subject, a footer and a fixed `open-fieldwork.invalid` sender      | `DELIVERED_LOCAL`                              |
| `smtp`                             | The configured SMTP relay (any service that offers one, for example Postmark, Amazon SES SMTP or SendGrid), as written | `DELIVERED` once the relay accepts a recipient |
| `ses`                              | The Amazon SES API (SESv2 `SendEmail`, raw message) with the AWS default credential chain, as written                  | `DELIVERED` once SES accepts the message       |

## SMTP relay settings

All settings come from the server's environment, never the database or the repository. A missing or invalid setting turns the relay off. The outbox list then shows a reason that never repeats a secret, and emails keep waiting.

| Variable                         | Rule                                                                                                                                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SMTP_HOST`, `SMTP_PORT`         | The relay; port 587 by default                                                                                                                                                                                                              |
| `SMTP_SECURE`                    | `starttls` (default: encryption is required before anything is sent), `tls` (encrypted from the start, usually 465), or `none`. `none` is accepted only for a relay on this machine (localhost or the bundled Mailpit), which the tests use |
| `SMTP_USER`, `SMTP_PASSWORD`     | Both or neither (some relays trust the server's address)                                                                                                                                                                                    |
| `MAIL_FROM`                      | The verified sender, `Name <address>` or an address. It is also the domain of each Message-ID (`<outbox-<event id>@<domain>>`, stable across retries)                                                                                       |
| `MAIL_SYSTEM_FROM`               | Optional: the sender of account-security email such as password resets, kept apart from client email. Empty uses `MAIL_FROM`; an invalid value turns the relay off                                                                          |
| `MAIL_ALLOWED_RECIPIENT_DOMAINS` | Comma-separated domains. Outside production (`NODE_ENV` other than `production`) it is required, so test mail reaches only these domains. In production it is optional; when set, it still applies                                          |
| `MAIL_SEND_FROM`                 | An ISO date and time. Emails queued before it stay PENDING ("held"), so a backlog that built up while mail was off is reviewed before the first real send. Move it earlier to release them                                                  |

## Behavior

- **The same message.** The relay sends the same text and, when the company has a logo, the same HTML part and inline logo as the local sandbox, with the same attachment rules: generated PDFs, stored note files and made ZIPs, 10 MiB in all.
- **Reply-To and copies.** Reply-To follows the company's reply setting. A sender's blind copy goes out too, and blind copies count against the allowlist like every other recipient.
- **Recipients outside the allowlist.** Nothing is sent, and the email becomes `NEEDS_CONFIGURATION` with `RECIPIENT_NOT_ALLOWED`. Staff can retry it after changing the setting.
- **Refused addresses.** When the relay refuses some addresses and accepts others, the email is `DELIVERED` and never sent again, because the others already have it. The refused addresses are kept with the email (`refusedRecipients`), left out of its recipients and of later follow-ups to it, and named in the client's Communication tab. They are not tried again on their own: correct the address, then send the document again. When only the sender's blind copy is accepted, the email becomes `NEEDS_CONFIGURATION` with `RELAY_RECIPIENT_NOT_ACCEPTED`.
- **Relay failures.** When the relay refuses every address or cannot be reached, the attempt fails and is retried with the existing lease and attempt limits. There is no automatic failover to another provider.
- **Closed quotes and invoices.** The worker checks the document again just before sending. The email of an archived quote, or of an invoice that was voided or written off, is `CANCELED` with `QUOTE_ARCHIVED`, `INVOICE_VOIDED` or `INVOICE_WRITTEN_OFF`. Retrying a failed one cancels it too and answers 409 with the reason. A paid invoice is still sent.
- **Steps that fail.** Each worker cycle first queues reminders, alerts and automation messages, then sends what is queued. A step that fails is logged and tried again in the next cycle, and the queued emails (password resets too) still go out. A quote or invoice reminder that cannot be queued waits a minute, so it does not hold up the others.
- **What "delivered" means.** `DELIVERED` counts as sent everywhere `DELIVERED_LOCAL` does:
  - the client's Communication tab and its report ("Sent");
  - the Invoices report's last-sent dates;
  - quote and invoice follow-up episodes (the accepted recipients are captured);
  - reminders and appointment reminders (their state and attempt result become `DELIVERED`; a delivered reminder is final);
  - the reminder lists and their filters.
- **Database.** The reminder occurrence, reminder attempt and appointment reminder states allow both `DELIVERED_LOCAL` and `DELIVERED` (migration 095; guard: `tests/migrations/relay-delivery-state.mjs`). The outbox status column has no constraint.
- **Outbox screen.** `GET /outbox` reports `adapter.mode` `SMTP_RELAY`, the allowed domains and `heldBefore`, and the retry guarantee `AT_LEAST_ONCE`: a crash right after the relay accepts an email can send it again, and the stable Message-ID identifies the repeat.
- **Reminder settings.** They show the relay mode and say that messages are sent to clients.

## Screens and the mail mode

The session (`POST /auth/login`, `GET /auth/me`) carries `mailDelivery`, worked out by `mailDeliveryMode(mailConfig())`:

- `LOCAL_MAILPIT` is the local test mailbox;
- `SMTP_RELAY` is the relay (also used for SES);
- `DISABLED` means mail is off, or a relay that is not completely set up.

It is the mode only: no host, sender or credentials. Field users get it too, since it is not sensitive.

The web keeps it with the session and words every email message from it, using the helpers in `apps/web/lib/mail-delivery.ts`. Use those helpers instead of writing "local test mailbox" in a screen. For example, a queued email reads:

- local mode: "queued for the local test mailbox";
- a provider: "queued to send";
- mail off: "queued; email is not set up yet".

"Captured in the local test mailbox" and "Captured locally" label messages with the status `DELIVERED_LOCAL`.

## Amazon SES API mode

Set `MAIL_MODE=ses` to send through the SES API with no SMTP credentials, for example from an EC2 instance whose role allows sending. The SMTP relay and the local sandbox stay available for other environments.

| Variable                                                                            | Rule                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAIL_MODE`                                                                         | `ses`                                                                                                                                                                                                                                                                                   |
| `SES_REGION`                                                                        | The region of the verified identity, for example `ap-south-1`; required. The API connects to `email.<region>.amazonaws.com` over HTTPS                                                                                                                                                  |
| `MAIL_FROM`, `MAIL_SYSTEM_FROM`, `MAIL_ALLOWED_RECIPIENT_DOMAINS`, `MAIL_SEND_FROM` | Exactly as for `smtp` (shared code: `senderSettings`)                                                                                                                                                                                                                                   |
| credentials                                                                         | None in the environment: the AWS SDK's default credential chain (for example an instance role through IMDSv2, refreshed automatically, or the standard AWS environment variables or profile). The identity needs `ses:SendEmail` and `ses:SendRawEmail` on the verified sender identity |

Behavior:

- **The same message.** nodemailer builds the same MIME message as for the relay (text, HTML with the inline logo, attachments, Reply-To) and its SES transport submits it raw, with Open Fieldwork's `Message-ID: <outbox-<event id>@<sender domain>>` as written. SES reports that submitted header back in bounce and complaint notifications (`mail.commonHeaders.messageId`), which is how [email-feedback.md](email-feedback.md) finds the email. Blind copies are envelope recipients only, never a header.
- **Allowlist and hold.** Recipients outside `MAIL_ALLOWED_RECIPIENT_DOMAINS` (blind copies included) never reach SES (`NEEDS_CONFIGURATION`, `RECIPIENT_NOT_ALLOWED`); emails queued before `MAIL_SEND_FROM` stay held.
- **One answer per message.** SES accepts the whole message or refuses it. An accepted message is `DELIVERED` and the outbox never sends it again.
- **Failures.** Errors become short codes `SES_<NAME>` (no addresses or secrets). Permanent refusals (`MessageRejected`, an unverified MAIL FROM domain, a suspended or paused account, a missing identity, invalid input, denied access or invalid credentials) make the email `NEEDS_CONFIGURATION`: it is not resent until someone fixes the cause and retries it. Anything else (throttling, `LimitExceeded`, timeouts, network errors, temporarily unavailable credentials) is retried with the outbox's lease, back-off and attempt limit. The SDK sends one request per outbox attempt (`maxAttempts: 1`) with a 10-second connection and 25-second request deadline that really fails the call (`throwOnRequestTimeout`), so a hung connection ends well inside the 60-second lease. There is no endless retry loop.
- **Delivery guarantee.** `AT_LEAST_ONCE`, as for the relay: SES has no idempotency key, so a crash, or a timeout after SES accepted the message but before its answer arrived, can send it again on the next attempt. The stable Message-ID identifies the repeat. The outbox lease means two workers never send the same email at once.
- **Accepted but not recorded (all providers).** If recording the result fails after the provider (or the local sandbox) accepted an email, it is never rescheduled: it becomes `NEEDS_CONFIGURATION` with `DELIVERED_NOT_RECORDED`, and the Communication tab says it was sent but not recorded, so a person decides before any retry.
- **Screens.** `GET /outbox` reports `adapter.mode` `SES_API` and says the server's AWS identity sends. The session's `mailDelivery` is `SMTP_RELAY` ("an email provider"), so every screen uses the same wording as for the relay; reminders count it as sending.

## Limitations

- **Bounces, complaints and delivery events** are handled only for Amazon SES through Amazon SNS; see [email-feedback.md](email-feedback.md). Other providers' webhooks are not built.
- **Text messages** are not part of mail delivery and need a separate provider.

## Verification

- **Unit:** `apps/api/src/communications/mail-config.test.ts`:
  - the local sandbox behavior;
  - every refused relay setting, and the reasons never include the password;
  - the production rule;
  - the From parser and the allowlist;
  - the adapter, with a recording transport: the relay sends as written, refuses recipients outside the allowlist (blind copies included), and the sandbox keeps its marks;
  - the SES raw message through a recording SES client, and error classification.
- **Integration:**
  - `tests/integration/smtp-relay.test.mjs` uses the real SMTP conversation with Mailpit as the relay: a quote email arrives from `MAIL_FROM` without sandbox marks and with the sender domain's Message-ID, and is recorded `DELIVERED`; the quote's follow-up episode captures its recipient, and the client's Communication tab lists it; an outside recipient gets nothing and the email needs configuration; a backlog email stays held, and the outbox list shows the relay mode, allowlist and cut-off; an incomplete setting sends nothing.
  - `tests/integration/ses-api.test.mjs` runs the outbox worker with the real adapter and a fake SES client: one send recorded `DELIVERED` with the follow-up episode and Communication tab, no resend; the allowlist; the held backlog and the outbox mode; a rejected message needs attention; throttling retried, then delivered once. No test reaches AWS, so SES mode is not verified against the live service.
