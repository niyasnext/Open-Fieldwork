# Security model

How Open Fieldwork authenticates staff and clients, authorizes what they can do, scopes data to the company, protects files and secrets, and records what happened. Everything here describes what the code does; file paths are under `apps/api/src` unless stated otherwise. To report a vulnerability, follow the [security policy](../../SECURITY.md).

## Trust boundaries

- **Browser to web app.** Staff and clients use the Next.js web app. It holds no secrets and makes no decisions; it forwards `/api/v1/*` to the API ([overview](overview.md#web-and-api-responsibilities)).
- **Web app to API.** The API enforces authentication, authorization, validation and company scope on every request through a global guard (`auth/auth.module.ts`, `AuthGuard`).
- **API to providers.** Storage, mail, maps and payments are reached only from the API, with credentials read from the environment ([integrations](integrations.md)).

Routes that need no staff session are marked `@Public()`:

| Route prefix                                          | Who uses it                               | Protection                           |
| ----------------------------------------------------- | ----------------------------------------- | ------------------------------------ |
| `auth/login`, `auth/login/mfa`, `auth/password-reset` | Staff signing in or resetting a password  | Rate limits, below                   |
| `portal/*`                                            | Clients in the client hub                 | Client hub link token                |
| `public/client-hub/:key`                              | Client hub sign-in page                   | Per-sender and per-client limits     |
| `public/request-forms/:slug`                          | Public request forms (and online booking) | Per-sender limits                    |
| `public/job-follow-ups/:token`                        | Job follow-up surveys                     | Survey token; per-sender limits      |
| `public/legal/:key`                                   | Published legal documents                 | Read-only                            |
| `public/test-checkout/:session`                       | Simulated payment checkout                | 404 unless `PAYMENTS_MODE=simulated` |
| `webhooks/payments/:provider`, `webhooks/email/ses`   | Providers                                 | Signature checks, below              |
| `health`                                              | Health checks                             | Read-only                            |

## Staff sign-in and sessions

- **Passwords** are hashed with scrypt (Node `crypto`, 16-byte random salt, 64-byte key) and stored as `scrypt:<salt>:<hash>`; verification uses a constant-time comparison (`auth/password.ts`). An unknown email is checked against a random dummy hash so the response time does not reveal whether the account exists. New passwords need 12 to 200 characters. Administrators set a new user's first password; after that a password changes only through a reset link.
- **Sessions** are opaque: 32 random bytes sent in the `open_fieldwork_session` cookie, with only the token's SHA-256 hash stored in the `Session` table. A session lasts 12 hours from sign-in and is not extended by activity. When it ends while somebody works, the web app asks them to sign in again over the page, so nothing they typed is lost. Every request reloads the user, so an inactive user is refused at once.
- **Cookie:** `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when `NODE_ENV=production`. Production therefore needs HTTPS in front of the web app.
- **Ending sessions:** sign-out deletes the session. Every session of a user ends when an administrator changes their role or deactivates them, when they complete a password reset, and when an administrator removes their two-step sign-in. Sessions that have expired are refused at once and deleted in the background, the oldest first, up to 1000 a minute.
- **Sign-in throttle:** after 8 failed attempts for the same client address and email, each within 15 minutes of the previous one, sign-in answers 429 until 15 minutes after the last failure. An attempt counts from the moment it arrives, and a correct password clears the count (`common/attempt-limit.ts`). The counters live in API process memory: they reset when the API restarts. Each limiter keeps at most 100,000 keys: beyond that, expired entries are dropped first and then the least recently updated ones, so a burst of new keys cannot reset limits that are still running (`common/bounded-map.ts`). The per-sender limits below are kept the same way; the per-user and per-client email limits are counted in the database.

## Cross-site request protection

The guard applies these checks to every request that is not a `GET`, `HEAD` or `OPTIONS` before anything else, public routes included:

- The `Origin` header must be one of the comma-separated `WEB_ORIGIN` values, otherwise 403 "A trusted Origin header is required".
- The body must be `application/json`, otherwise 403 "Use application/json". A cross-site page cannot send that content type without a CORS preflight, and CORS allows only `WEB_ORIGIN` origins (`main.ts`).
- Provider webhooks are exempt from the `Origin` check (`@ServerToServer()`) because they carry no cookies and prove themselves with signatures. The Amazon SNS webhook alone may also send `text/plain` (`@PlainTextBody()`).

Together with the `SameSite=Lax` cookie, this is the CSRF defence; there are no CSRF tokens.

## Client addresses and `TRUSTED_PROXIES`

Rate limits and sign-in throttles key on the client's address (`common/client-address.ts`). `X-Forwarded-For` is read only through trusted proxies: loopback (the web app in local development) and the entries of `TRUSTED_PROXIES`. Starting from the direct peer, each trusted proxy hands over to the entry on its left, and the first address that is not a trusted proxy is the client (the right-most untrusted address); a malformed entry stops at the proxy that forwarded it. `TRUSTED_PROXIES` takes comma-separated IP addresses, IPv4 ranges (`a.b.c.d/n`) and host names; host names, such as the compose service name `web`, are resolved at start-up and every minute. A malformed value stops start-up. Otherwise the direct peer's address is used.

The Next.js web server keeps an `X-Forwarded-For` header it receives and adds one only when none is present. The reverse proxy in front of the web app must therefore append the address it received the request from (nginx `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`) or replace the header (Caddy does this by default); values a client sends then sit left of that address and are never used. Without such a proxy, a client could choose the address its rate limits are counted against.

## Two-step sign-in (MFA)

Optional for every user (`auth/mfa.ts`, `auth/mfa-policy.ts`; feature contract: [staff account security](../features/staff-account-security.md)).

- Authenticator-app codes per RFC 6238: HMAC-SHA1, 30-second steps, 6 digits, one step of clock drift either way. A time step is never accepted twice.
- The secret is encrypted with AES-256-GCM under `MFA_ENCRYPTION_KEY` (32 random bytes, base64), with the user's id as authenticated data so a sealed secret cannot be moved to another user. Unset: users cannot turn MFA on (503). Malformed: the API does not start. The key must not change while anyone uses MFA.
- Ten single-use recovery codes, stored as SHA-256 hashes.
- With MFA on, the password opens a five-minute code step with five attempts. Ten wrong codes across a user's code steps within 15 minutes pause the code step (429).
- Turning MFA off or replacing recovery codes needs the user's password and a current code. Five wrong passwords, or five wrong codes, lock that check for 15 minutes.
- An administrator can remove a team member's MFA for recovery, confirming with their own password. The member's sessions end and they are told by email. Administrators cannot do this for themselves or for inactive users.

## Password reset

`auth/password-reset.ts`, `auth/password-reset-policy.ts`:

- A user asks for a link from the sign-in page, or an administrator sends one, confirming with the administrator's own password. Administrators cannot send one to themselves or to inactive users.
- The link carries a 256-bit token in the URL fragment (`/reset-password#token=...`), so it never reaches server logs or `Referer` headers. Only its SHA-256 hash is stored. It works once, for one hour, and a newer link replaces an older one.
- The request answers the same way whether or not the address belongs to an active user. Limits: 3 reset emails per user per hour, and 10 requests and 30 link checks per sender per 10 minutes.
- Completing a reset sets the new password (it must differ from the current one and from the email address) and ends every session. MFA settings are unchanged.
- Reset emails come from `MAIL_SYSTEM_FROM` when set, and need mail delivery to be configured.

## Roles and permissions

Every staff user has one role (`Role` enum: `ADMIN`, `OFFICE`, `FIELD`):

- **ADMIN** has every permission: company settings, users and roles, office permissions, the audit log and administrator-only actions.
- **OFFICE** users have per-user settings that can only narrow what the office role allows: levels for clients, requests, quotes, jobs, invoices, schedule, timesheets, expenses and notes, and switches for pricing, payments, job costing, reports, client communications and files. Presets: Manager (the default), Crew lead, Senior field crew and Viewer. The full model: [office permissions](../features/permissions.md).
- **FIELD** users have a fixed scope: their assigned visits and work, their own time, and eligible expenses of their own. They receive no prices.

Enforcement (`common/access.ts`, `common/permissions.ts`, `crm/client-scope.ts`, `common/pricing.interceptor.ts`):

- Routes declare requirements with `@RequirePermission(...)`; the guard reads the user's current settings from the database on every request.
- The guard also refuses office users the routes of an area that is off, and limits users without the client list to the clients of their assigned work. Both rules match the declared route (`common/route.ts`).
- Services check roles with `office(actor)` (refuses `FIELD`) and `admin(actor)` (requires `ADMIN`), and field users' queries are limited to visits they are assigned to.
- Office users without Show pricing get every `*Cents` field and fixed deposit amount removed from JSON responses, and no email text that states amounts.
- The web app hides what a user cannot do, using the effective permissions returned by `GET /api/v1/auth/me`, but the API decides.

## Company scoping

Every business table has a `companyId`, and the API filters every query by the signed-in user's `companyId` (`req.actor.companyId`). Foreign keys a caller supplies (a client, property, user or file) are looked up within that company, and a record of another company answers 404. Many later migrations also use composite `(companyId, id)` foreign keys or triggers so the database refuses rows that link records of different companies.

An installation runs **one company**. The seed creates it ([database](database.md#seeding)), and there is no API to create a company, register a tenant or switch companies. User email addresses are unique across the whole database. Company scoping is therefore a consistent rule rather than a tested multi-tenant isolation boundary.

## Client hub (customer portal)

Clients have no passwords. Access is by link (`portal/portal-links.ts`, `portal/portal.service.ts`, `portal/client-hub-sign-in.ts`):

- A link carries a 32-byte random token in the URL fragment (`/portal#token=...`). The web app sends it in the `x-portal-token` header; only its SHA-256 hash is stored in `PortalAccess`.
- Each client has **one active link**: issuing a new one revokes the previous one. Staff with client edit access can issue a link valid for 1 to 336 hours (default 168) or revoke all of a client's links. The login email issues a fresh link when it is composed, so the raw token is never stored in the outbox.
- **Self-service sign-in:** each company has a sign-in page at `/client-hub/<key>` (a random 32-hex-character key). A client enters an email address; each client of that company with that address (up to five) is emailed a fresh 7-day link. The answer is the same whether or not the address matched. Limits: 10 sign-in requests and 60 page loads per sender per 10 minutes, and 3 self-service links per client per hour. See [client hub sign-in](../features/client-hub-sign-in.md).
- An expired or replaced link answers 401 with `code: "PORTAL_LINK_EXPIRED"` and the company's sign-in key; an unknown link reveals nothing about any company.
- A link gives access to that one client's records only. Draft, archived and changes-requested quotes, and draft and written-off invoices, are never shown. The company can require acceptance of its client hub terms before clients act ([legal documents](../features/legal-documents.md)).
- Archiving a client does not revoke its link. A request the client creates through the hub reactivates the client and records `client.reactivated` in the same transaction; a property reference to another client is refused and reactivates nothing.
- Staff can preview a client's hub (`GET /api/v1/clients/:id/portal-preview`, client view access plus Show pricing). The preview issues no link and allows no client actions ([portal preview](../features/portal-preview.md)).

## Files

All files live in a private bucket ([integrations](integrations.md#object-storage)); the browser never receives storage credentials.

- **Uploads** are two steps. The API creates a pending record and returns a signed `PUT` URL valid for 5 minutes, signed for the declared size. The browser uploads directly to storage, then asks the API to complete the upload.
- **Completion checks.** General attachments (files on jobs, clients and notes) are checked for the declared size and content type; allowed types are listed in `storage/file-types.ts` (images, PDF, Office documents, CSV, text, MP4 and common audio, up to 500 MB), and the file name must end in an extension of its type. Checklist images and signatures, expense receipts, item images, company logos and request form images are **sealed**: the API reads the bytes, checks them as a real PNG or JPEG (receipts may also be a restricted static PDF), and stores a separate copy that the upload URL cannot overwrite. Image decoding and PDF validation run in worker threads with memory, pixel and time limits.
- **Downloads** go through the API, which checks the user's current access and returns a signed `GET` URL valid for 60 seconds. The URL sets `Content-Disposition`: `attachment` for documents and other files, `inline` only for viewable types (images, PDF, video, audio) that a screen opens in the browser.
- Files are not scanned for malware. Sealing and format checks are not a substitute for antivirus scanning.
- Unfinished uploads expire when upload cleanup is on ([upload cleanup](../features/upload-cleanup.md)).

## Secrets

- Secrets come only from the environment: `DATABASE_URL`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`, `SMTP_USER` and `SMTP_PASSWORD`, `GOOGLE_MAPS_SERVER_KEY`, `MFA_ENCRYPTION_KEY`, `BOOTSTRAP_ADMIN_PASSWORD`. None is stored in the database, returned by the API or written to logs. AWS S3 and Amazon SES can use the AWS default credential chain instead of keys. `GOOGLE_MAPS_BROWSER_KEY` is sent to browsers by design and is protected by its restrictions in Google Cloud.
- `pnpm setup:env` (`scripts/setup-env.mjs`) creates the local `.env` with random database, storage and administrator passwords and a random `MFA_ENCRYPTION_KEY`, with file mode 600 where the file system supports it. `.env` is ignored by git, and the Docker build passes no credentials as build arguments.
- Configuration errors name the variable, never its value.
- Back up `MFA_ENCRYPTION_KEY` with the database: without the same key, users with MFA on cannot complete sign-in until an administrator removes their MFA.

## Audit log

`record()` (`common/prisma.ts`) writes an `AuditLog` row (company, acting user or none for automatic actions, action, entity type and id, JSON metadata) inside the same transaction as the change it describes. Recorded actions include sign-in and sign-out, MFA and password reset events, user and settings changes, payments and refunds, deletions, client hub actions and provider events. The application never updates or deletes audit rows. Administrators can read the latest 200 entries (`GET /api/v1/audit`), and parts of the log feed the activity feed, the delete log and per-record histories.

## Security headers and transport

- The API applies `helmet()` with its defaults (including a restrictive `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` and `Referrer-Policy: no-referrer`) and `Cache-Control: no-store` to every `/api/v1` response. These reach the browser on API responses through the proxy.
- The web app's pages carry `Content-Security-Policy: frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'`, `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and a `Permissions-Policy` that allows only geolocation (timers and map pins) (`apps/web/next.config.ts`, mirrored in `deploy/next.config.mjs`). Scripts are not restricted by the policy, because Next.js inlines its bootstrap scripts. Set `Strict-Transport-Security` at the TLS-terminating reverse proxy.
- The API listens on `127.0.0.1` unless `HOST` is set, and the compose overlay publishes only the web port, on loopback.
- The API and web containers run as the unprivileged `node` user with all Linux capabilities dropped and `no-new-privileges`; the API container's file system is read-only apart from `/tmp` (`deploy/compose.app.yaml`).

## Safeguards against test settings in production

- `MAPS_MODE=fake` and `PAYMENTS_MODE=simulated` are refused when `NODE_ENV=production`; the API does not start (`maps/maps-provider.ts`, `payments/payment-provider.ts`).
- Outside production, an SMTP relay or SES needs `MAIL_ALLOWED_RECIPIENT_DOMAINS`, and mail to any other domain is refused, so test mail cannot reach real people. `MAIL_MODE=local` accepts only a loopback or `mailpit` SMTP host, and `SMTP_SECURE=none` is allowed only for those hosts (`communications/mail-config.ts`).
- With an SMTP relay or SES, emails queued before `MAIL_SEND_FROM` are held, so a backlog built up with mail off is not sent by accident.
- The simulated payment gateway's test checkout routes answer 404 in every other mode.

## Browser storage

The service worker keeps copies of signed-in `GET /api/v1` answers in the browser's Cache Storage for offline use, despite the API's `no-store` header, and clears them on the next sign-in or sign-out. A session that simply expires leaves the copies on the device until then. Offline changes and files wait in the device's sync queue until they are sent. Shared devices should sign out. See [offline field work](../features/offline.md).

## Not provided

- Single sign-on, passkeys and enforced MFA policies.
- A list of active sessions, or sign-out of other devices without a password reset.
- Rate limits shared between API processes; all limits are in process memory.
- Malware scanning of uploaded files.
- A script-restricting content security policy (nonce-based) for the web app's pages.
