# Client hub sign-in page

Each company has a public client hub sign-in page. Clients enter their email address and receive a link by email, with no password. Staff can also send a login email from the client page, and the company can copy the sign-in link for its website (Settings -> Client hub).

## Design

- **The page:** each company has a public sign-in page at `/client-hub/<key>`, where `key` is 32 lowercase hex characters (`Company.clientHubKey`, migration 092; a random default per company, unique, format-checked). The key is not a secret: it goes on the company's website.
- **Settings:** `GET /settings` (and the `PATCH` response) returns `clientHubSignInUrl` instead of the key. Settings → Client hub shows it under **Sign-in link for your website** with **Copy** and **Replace**.
- **Replace (administrators):** `POST /settings/client-hub/sign-in-link {}` gives the company a new key and returns the new address. The old page stops working at once; client hub links already sent are not affected. The public addresses of the terms, privacy and data retention pages contain the same key, so they change too. Audit `settings.client_hub_sign_in_link_replaced`.

### Public API (no session)

- `GET /public/client-hub/:key` returns `{ companyName, hasLogo, brandColor }`, nothing else. An unknown or malformed key returns 404 "This sign-in page is not available".
- `GET /public/client-hub/:key/logo` returns the company logo (404 without one).
- `POST /public/client-hub/:key/sign-in { email }` returns **202** with the same `message` whatever the address: "If this email address belongs to a client of <company>, a link to your client hub is on its way. The link works for 7 days. If it does not arrive in a few minutes, check your spam folder." The address is trimmed and compared without case.
  - **Who gets an email:** every client of that company whose stored email is that address (up to 5; archived clients included, as their portal access is kept). Each gets its own `portal.login_email` outbox event with `{ clientId, email: <stored address>, requestedBy: "CLIENT" }` and the audit entry `portal.sign_in_link_requested` (no staff actor). Contacts' addresses and other companies' clients are never matched, and nothing is recorded for an address that matches no one.
  - **Delivery:** the same login email staff send, worded for a request: subject "Sign in to your client hub with <company>", the link, its end date, that earlier links no longer work, and "If you did not ask for this link, you can ignore this email." Composing it creates the link (7 days) and retires the client's earlier link, as for staff-sent login emails, so the raw token is never stored in the outbox. It appears in the client's Communication history and keeps a sent copy with the link code removed.

### Abuse limits

- **Per visitor:** 10 sign-in requests and 60 page or logo loads in 10 minutes per sender address (the web proxy forwards the visitor's address; see `TRUSTED_PROXIES` in [request-forms.md](request-forms.md#public-routes-no-session)), then 429 "Too many requests; please try again in a few minutes". This is in memory per API process, like the public request form's limit.
- **Per client:** at most 3 self-service emails per client in an hour, counted from the outbox, so it survives restarts and applies across API processes. Further requests still get the same 202 answer, send nothing and record `portal.sign_in_link_throttled` with the count. Staff-sent login emails neither count nor are limited.

### Expired or replaced links

- `GET /portal` (and every portal call) with a link that once worked but has expired or been replaced returns 401 `{ code: "PORTAL_LINK_EXPIRED", message, signIn: <key> }`.
- An unknown link, and text that is not a complete link (for example one that was cut off), returns the plain 401 "Portal link is invalid or expired. Ask the company for a new link.", so it reveals no company.
- The portal page shows **This link no longer works** with **Get a new link**, which opens that company's sign-in page.

## Web

- `/client-hub/<key>` (`apps/web/components/client-hub-sign-in.tsx`, `apps/web/lib/client-hub-sign-in.ts`): company name, logo and brand color as on public request forms; an email field; and the generic confirmation with **Use another email address**. A retired address says to use the website link or a link from an email.
- Portal: the expired-link prompt replaces the error message when the refusal carries `signIn`. A link that is refused has no **Try again**; other failures, such as a lost connection, have it.
- **Greeting:** the portal and its staff preview greet a person by first name ("Welcome, Alex.") and a company by its full name ("Welcome, Green Valley School."). A client with both is greeted as the profile shows them: by the company name when it is the primary name, else by first name. A client without a first name is greeted by the whole name (`greetingName` in `apps/web/lib/client-names.ts`).
- Another portal link opened in the same tab starts the portal again with that link. Nothing of the link before stays on the screen, also when the new link is refused.

## Limits

- **Expiry:** links expire (7 days for emailed links), and a returning client asks for a new link on the sign-in page. The link is the only check of who the visitor is.
- **Replaced links:** a request retires the client's current link once the new email is composed. Someone who knows a client's address can therefore make their open link stop working, but the client receives the new link at the same time. The per-client limit caps this at 3 an hour.
- **Timing:** an address that matches a client does a little more database work before answering. The answer text never differs, and the limits slow enumeration. A constant-time answer would need a queue in front of the lookup; it is not supported.
- **Not supported:** sign-in by phone or text message, choosing between several clients that share an address (each gets its own email), and remembering a device.

## Legal document addresses

The public pages of the company's legal documents use the same key (`/legal/<key>/<document>`), so replacing the sign-in address also changes their addresses; the Replace dialog says so ([legal-documents.md](legal-documents.md)).
