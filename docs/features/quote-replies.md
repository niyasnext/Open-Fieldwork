# Quote approval confirmations and reply notifications

When a client approves a quote or asks for changes in the client hub, Open Fieldwork notifies the company, and confirms an approval to the client. Messages are queued in the outbox and leave through the configured mail mode ([mail-delivery.md](mail-delivery.md)). This document also covers the client hub settings that control approval, signatures and change requests.

## Portal approval

`POST /portal/quotes/:id/approve` records the acceptance (see [quote-versions.md](quote-versions.md)). It also queues:

- **`quote.approval_confirmation`:** to the client's billing addresses for the quote's property. The subject is "Quote #N approved: thank you"; the message gives the approval date, the approved total, any required deposit and the next step (the company will contact them to schedule the work). It leaves out the internal quote title, and the approved total when the quote's client view hides totals ([quote-details.md](quote-details.md)).
- **`quote.reply_notification` with `kind: APPROVED`:** to the quote-reply recipient. The subject is "Quote #N approved by <client>"; the message gives the total and a link to the quote.

Staff-recorded approvals (`POST /quotes/:id/transition {action: "approve"}`) send neither message.

## Portal change request

`POST /portal/quotes/:id/request-changes` stores the message in `Quote.changeRequest` and sets `changesRequestedAt`. It cancels the quote's pending follow-ups and queues `quote.reply_notification` with `kind: CHANGES_REQUESTED`. That message quotes the client's words, says the quote is hidden from the portal until it is sent again, and links to the quote.

**Visibility:** quotes with status `CHANGES_REQUESTED` are left out of the portal. Sending the quote again (`send` transition) shows it in the portal again. Staff quote reads include `changeRequest` and `changesRequestedAt`; the web shows them while the status is Changes requested.

## Reply recipient

Administrators choose who receives quote replies under Settings → Email replies and notifications, in the Quotes row ([email-templates.md](email-templates.md)). The choice can be a person, the company email address or, by default, every active administrator.

- **At delivery:** messages go to the chosen person while they are active and may edit quotes. Otherwise they go to every active administrator. With nobody to send to, the event needs configuration.
- **`quoteReplyUserId`:** `GET /settings` and `PATCH /settings` (administrators) also carry the chosen person as `quoteReplyUserId`: an active administrator or office user of the company, or `null`. Anything else is 400. Setting it here changes both the Quotes and the Requests choice.
- **Client emails** carry a Reply-To, the sender by default.

## Database guard

SQL-only rules (migration 020):

- `Company_quote_reply_user_fkey`: `Company.quoteReplyUserId` is a user of the same company;
- `Quote_change_request_check`: `Quote.changeRequest` and `Quote.changesRequestedAt` come together, and the message is 1–2000 characters.

## Client hub settings and signatures

Clients can draw or type their name to approve a quote. Four settings control the client hub: Menu visibility, Require client signatures, Clients can request changes and Show scheduled time for appointments.

- **Settings** (`PATCH /settings`, administrators; all on by default): `portalQuotesInvoicesMenu`, `portalRequireSignature`, `portalChangeRequests`, `portalAppointmentTimes`. `GET /portal` returns them in `company`.
- **Approve** (`POST /portal/quotes/:id/approve`): `name` is required while signatures are required (400 "Type your name to approve"); `signature` is an optional drawn signature, a PNG data URL of at most 1 MiB, given with `name` (400 otherwise, and for a broken image or another format). Without required signatures, leaving both out approves without signing (`PORTAL_APPROVED`); a name may still be typed. `expectedSentAt` is always needed ([quote-versions.md](quote-versions.md)).
- **Stored:** the accepted version keeps the typed name and the drawn PNG (`QuoteVersion.signatureImage`); the accepted-version PDF ends with the signature; the audit records `DRAWN_SIGNATURE`, `TYPED_NAME_ACKNOWLEDGEMENT` or `APPROVED_WITHOUT_SIGNATURE`.
- **Change requests off:** `POST /portal/quotes/:id/request-changes` is 403 "Change requests are not taken in this client hub; contact your service provider".
- **Web:** Settings → Client hub (four switches). The portal hides the Quotes and Invoices tabs (records stay reachable from their links), the Request changes button and appointment times when those are off; approving offers "Type your name" or "Draw your signature" while signatures are required.
- **Where the signature lives:** the signature stays with the accepted version (shown on the quote and in its PDF), not on a note, because notes need a staff author.

## Not supported

Push notifications and text messages. Approvals and change requests also appear in the activity feed ([activity-feed.md](activity-feed.md)).
