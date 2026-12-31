# Email feedback: bounces and complaints

Open Fieldwork stops emailing addresses that bounced permanently or complained. It works with Amazon SES, whether email leaves through the SES API or SES's SMTP relay ([mail-delivery.md](mail-delivery.md)). SES reports bounces, complaints and deliveries to an Amazon SNS topic, and SNS posts them to Open Fieldwork. Other providers' reports are not read.

**Status: not verified against live SES and SNS.** The tests use SNS messages signed by a key they make, in place of the SNS certificate. The operator creates the SES identity, SNS topic and subscription (see [integrations](../architecture/integrations.md)).

## Setting

| Variable                  | Rule                                                                                                                                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SES_FEEDBACK_TOPIC_ARNS` | Comma-separated SNS topic ARNs (`arn:aws:sns:<region>:<account>:<topic>`, at most 10). Unset: feedback is off, and the webhook answers 503 `EMAIL_FEEDBACK_NOT_CONFIGURED`. A malformed value stops start-up, as a wrong maps or payments setting does |

No AWS credentials are needed: SNS messages prove themselves with a signature checked against SNS's public certificate.

## The webhook

`POST /api/v1/webhooks/email/ses` is public and server to server (no Origin, no cookies). It is the one route that accepts `text/plain`, because that is how SNS posts its JSON (`PlainTextBody` in `apps/api/src/auth/auth.module.ts`; every other mutation still needs `application/json` and a trusted Origin). Each message is checked in this order, and nothing is fetched until the first four pass:

1. **The envelope.** Read strictly; the `x-amz-sns-message-type` header must match its `Type`. Raw message delivery (no envelope, no signature) is refused, so the subscription must not use it. At most 256 KiB.
2. **The topic.** It must be one of `SES_FEEDBACK_TOPIC_ARNS` (403 `UNKNOWN_TOPIC` otherwise).
3. **Freshness.** `Timestamp` at most an hour old and at most five minutes ahead (the replay window).
4. **The certificate address.** `SigningCertURL` must be HTTPS on an SNS host (`sns.<region>.amazonaws.com`, or `.com.cn`), with no port or user, ending in `.pem`.
5. **The signature.** `SignatureVersion` 1 (SHA1withRSA) or 2 (SHA256withRSA) over SNS's string to sign, with the certificate's key. The certificate is fetched with a 5-second timeout, no redirects and a size limit, and kept for a day. If it cannot be fetched, the answer is 503 so SNS retries.
6. **Once only.** Each SNS `MessageId` is recorded once (`EmailFeedbackEvent`, unique by provider and id); a repeat answers `{ duplicate: true }`.

Wrong, stale or unsigned messages answer 400 `BAD_SIGNATURE`; unreadable ones 400 `BAD_WEBHOOK`.

**Subscriptions.** A `SubscriptionConfirmation` that passes the checks is confirmed by fetching its `SubscribeURL`, which must be on the topic's own regional SNS host with `Action=ConfirmSubscription` for that topic. A failed confirmation answers 503 and is not recorded, so a new confirmation can be requested from SNS. An `UnsubscribeConfirmation` is only recorded. Administrators see the latest state.

## What each report does

SES identity notifications (`notificationType`) and configuration-set event publishing (`eventType`) are both read.

| Report                                         | Recorded        | Effect                                                 |
| ---------------------------------------------- | --------------- | ------------------------------------------------------ |
| Bounce, `Permanent`                            | yes             | Each bounced recipient is suppressed (`HARD_BOUNCE`)   |
| Bounce, `Transient` or `Undetermined`          | yes             | None (a full mailbox or a temporary failure)           |
| Complaint, any feedback type except `not-spam` | yes             | Each complaining recipient is suppressed (`COMPLAINT`) |
| Complaint, `not-spam`                          | yes             | None                                                   |
| Delivery                                       | yes             | None (the receiving server accepted it)                |
| Anything else (send, open, click, reject…)     | yes, as `OTHER` | None                                                   |

- **Which email.** The report's original `Message-ID` (`mail.commonHeaders.messageId`, or the `Message-ID` header) is the one Open Fieldwork set: `<outbox-<event id>@<domain>>`. It links the report to that outbox email and its company, and the client's Communication tab shows the bounce or complaint on it.
- **Unknown emails.** A report whose email is not found is still recorded. With exactly one company in the deployment (a single-company deployment), its addresses are suppressed for that company; with more, nothing is suppressed and a warning is logged.
- **Addresses** are lower-cased; at most 50 per report are kept.
- **Audit.** Each new suppression adds `email.suppressed` (system actor) with the suppression, the feedback record and the email; the address itself stays out of the audit metadata.

## Suppressions

- **Sending.** Before each email is sent (client, staff and account-security email alike), suppressed addresses are removed from its recipients and blind copies. If nobody is left, the email becomes `NEEDS_CONFIGURATION` with `RECIPIENT_SUPPRESSED` and is not sent. Otherwise it goes to the others, and the accepted recipients, the kept copy and reminder records name only them.
- **Allowing an address again.** Administrators only: `GET /api/v1/email-deliverability` (setup state, suppressions in force and the last 100 allowed again, the last 100 bounce, complaint and delivery reports) and `POST /api/v1/email-deliverability/suppressions/:id/lift` with `{ reason }` (1–500 characters; audited `email.suppression_lifted`; 409 `ALREADY_LIFTED` the second time). The lifted row is kept; a new bounce or complaint suppresses the address again.
- **Retrying.** The client's Communication tab offers Retry on failed or held emails (`POST /communications/:id/retry`), which is how an email held for a suppressed address goes out once it is allowed again.
- **Screens.** Settings → Email replies and delivery (administrators) lists the suppressed addresses with Allow again, the addresses allowed again, recent reports and whether feedback is set up. The Communication tab words `RECIPIENT_SUPPRESSED` and shows bounces and complaints on each email.

## Database (migration 113)

Guard: `tests/migrations/email-feedback.mjs`. Two tables:

- `EmailFeedbackEvent`: provider `ses`, the SNS message id (unique per provider), kind, detail, recipients (lower-case, at most 50), the company and outbox email when known, when it happened and was received, and the SHA-256 of the message. A trigger keeps each record as received: it is never deleted or changed, except that deleting its outbox email clears the link. A record that names an email belongs to that email's company; subscription records belong to no company.
- `EmailSuppression`: company, address (lower-case), reason, the bounce or complaint it came from, and when, by whom and why it was lifted. At most one suppression in force per address (a partial unique index). A trigger requires a matching bounce or complaint of the same company naming the address, lets a suppression change only by being lifted once by an administrator of its company, and never deletes one.

## Not supported

- **Setting up SES and SNS from the application.** Creating the SES configuration set or identity notifications, the SNS topic and the HTTPS subscription is an operator step in the AWS account.
- **The SES account-level suppression list.** SES keeps its own list; Open Fieldwork's list is what the application uses. Neither is copied into the other.
- **A limit on certificate fetches.** A message that passes the topic, freshness and address checks makes the API fetch its certificate from an SNS host (cached for a day, at most 20 addresses). Someone who knows the topic ARN could make it fetch nonexistent SNS addresses, one per request; the per-request cost is one outbound HTTPS request with a 5-second timeout. A rate limit is a possible hardening step.
- **Malware or content scanning of reports.** Reports carry no files; nothing is stored beyond the fields above and the message's hash.

## Tests

- **Unit:** `apps/api/src/communications/email-feedback-policy.test.ts` (the setting, the strict envelope, both signature versions, topic, freshness, certificate and confirmation addresses, and the reading of bounces, complaints, deliveries and other events).
- **Integration:** `tests/integration/email-feedback.test.mjs` (every HTTP refusal, each checked first to fail before any certificate fetch; 503 when off; a permanent bounce suppressing once with its audit; the Communication tab; held, partial and retried sends; soft bounces, `not-spam`, deliveries and unknown emails; another company's email; forged signatures, an unreachable certificate and subscription confirmation; the administrator overview, permissions, lifting and suppressing again). The authorization matrices list the new routes.
- **Migration:** the guard above.
