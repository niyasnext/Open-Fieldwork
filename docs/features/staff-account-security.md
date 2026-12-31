# Staff account security

Staff can reset a forgotten password by email, administrators can send a reset link to a team member, and anyone can turn on optional authenticator-app two-step sign-in (MFA).

## Password reset

### Asking for a link

From the sign-in page, a person uses "Forgot your password?" and enters their email address.

`POST /auth/password-reset {email}` needs no session. It always answers `202` with the same message, whether or not the address belongs to an active staff member. For an active member it:

- revokes any open request of theirs;
- opens a request that lasts 60 minutes;
- queues a `staff.password_reset` email with the payload `{resetId}` only;
- audits `auth.password_reset_requested` with no actor.

**Limits.** At most three requests per person in an hour, whoever asked. A fourth gets the same answer and sends nothing (`auth.password_reset_throttled`). Each sender gets 10 requests and 30 link checks or uses in ten minutes, then `429`.

### The email

The outbox worker composes it (`apps/api/src/communications/communications.service.ts`):

- **The token:** it makes a 256-bit token and stores only its SHA-256 hash with `tokenIssuedAt`. The database never holds a working link. A retried email gets a new link.
- **The link:** `<web origin>/reset-password#token=...`. The token is in the fragment, so it never reaches a server log or a Referer header.
- **A stale request:** if the request was used, replaced or expired, or the person was made inactive, the email is cancelled with that reason.
- **Delivery:** the email goes to the person alone, without the company's Reply-To or sender copies. It is marked `system`, so with an SMTP relay or Amazon SES it uses `MAIL_SYSTEM_FROM` when that is set, keeping account-security email apart from client email ([mail-delivery.md](mail-delivery.md)).
- **Copies:** no copy is kept with client email copies.

### The reset page

`/reset-password` reads the token from the fragment once and clears the address bar.

`POST /auth/password-reset/check {token}` answers `{valid}`. A link that is used, replaced, expired, or belongs to an inactive person shows "This link no longer works" with a way to ask again. A check that fails (for example the network) offers Try again instead.

`POST /auth/password-reset/complete {token, password}` checks the new password: 12 to 200 characters, not the email address, and not the current password. Then it:

- marks the request used, once;
- sets the new password hash;
- ends every session of the person;
- audits `auth.password_reset_completed`, with the person as actor and the number of sessions ended.

MFA enrollment is never touched by a reset.

### An administrator sends a link

On Team, "Reset password" calls `POST /users/:id/password-reset {currentPassword}` (administrators only):

- **Step-up:** the administrator confirms with their own password; five wrong tries lock it for 15 minutes.
- **Who can be reached:** an active member of the same company, never themselves (they use the sign-in page), and never someone with a higher role.
- **What happens:** the link goes to the member's own address. The administrator never sees, sets or reveals a password, and the member's current password keeps working until the link is used.
- **Audit:** `auth.password_reset_sent_by_admin`, with the administrator as actor and the member as entity.
- **Answer:** `{queued, to}`. The per-person hourly limit applies (`429`).

### Database

`PasswordReset` (migration 096):

- **Shape:** a link lives at most a day; a stored token is a SHA-256 hex hash, paired with its issue time; a request is used only after its link was made, and is used or revoked, never both.
- **People:** the person and the sender belong to the request's company, and nobody sends a link to themselves.
- **One at a time:** at most one open request per person.
- **Closing:** a used or revoked request is final, and a request keeps its person, sender and times.
- **Removal:** removing the sender keeps the request without one, and removing the person removes their requests.

The guard `tests/migrations/password-reset.mjs` checks these rules.

### Without email

If email delivery is not configured, the request still answers the same, and the email waits in the outbox. An administrator can see it on the Communications page. No route reveals or sets a password instead.

The recovery procedure without email is operational, not a bypass:

1. An administrator deactivates and recreates the account, or
2. the operator configures mail delivery and sends a reset.

## Optional TOTP MFA

Two-step sign-in with an authenticator app (RFC 6238: SHA-1, 6 digits, 30-second steps). It is optional and off for every account until that person turns it on; no administrator, role or setting turns it on for someone else. Every role may use it.

### Server key

`MFA_ENCRYPTION_KEY` is 32 random bytes in base64 (`openssl rand -base64 32`; `scripts/setup-env.mjs` makes one for a new local `.env`).

- **Unset:** two-step sign-in is unavailable. Account security says so, and turning it on answers `503`.
- **Malformed:** the API does not start.
- **Changed:** enrolled people can no longer use app codes. Their recovery codes still work, or an administrator removes two-step sign-in. Keep the key for the life of the database.

### Turning it on

The person opens **Account security** from the profile menu (bottom left; at the top right on a phone):

1. `POST /account/mfa/setup {currentPassword}` confirms their password (five wrong tries lock it for 15 minutes). It makes a 160-bit secret, stores it sealed as a pending enrollment for 10 minutes, and returns the key and an `otpauth://` link once (audit `auth.mfa_setup_started`). The screen shows the key in groups of four to type into the app.
2. `POST /account/mfa/enable {code}` checks a code from the app against the pending key. It turns two-step sign-in on and returns 10 recovery codes once (audit `auth.mfa_enabled`). The current session stays signed in.
3. The screen shows the recovery codes with Copy and Download (a text file, for browsers that block copying), and the person confirms they saved them.

`GET /account/mfa` answers `{enabled, enabledAt, recoveryCodesLeft, available}` for the signed-in person only.

**Storage.** The secret is sealed with AES-256-GCM under the server key, with the person's id as authenticated data, so a sealed secret cannot be moved to another person. Recovery codes (`xxxxx-xxxxx`, 50 bits each) are stored only as SHA-256 hashes. No code, secret or recovery code is logged.

### Signing in

With two-step sign-in on, a correct password no longer starts a session:

- `POST /auth/login` answers `{mfaRequired: true, challenge, expiresInSeconds}` with no cookie (audit `auth.mfa_challenge_started`). The challenge is a 256-bit value stored as a hash; it lasts 5 minutes.
- `POST /auth/login/mfa {challenge, code}` accepts a code from the app (the current step, one before or one after) or one unused recovery code. Then it starts the session (audit `auth.login` with `{mfa: "totp"}` or `{mfa: "recovery_code", recoveryCodesLeft}`).
- **Once only.** A time step is accepted once, and only a later one after it, so a seen code cannot be replayed. A recovery code works once. A challenge works once.
- **Limits.** Five wrong codes end a challenge, so the person signs in again. Ten wrong codes across all of a person's challenges in 15 minutes pause the code step: both sign-in routes answer `429` until the window passes. Opening new challenges with the password does not reset the count. The password limits of `POST /auth/login` still apply first.
- **Inactive.** A person made inactive cannot finish a challenge.

The sign-in page shows the code step, with "Use a recovery code instead" and "Start again".

### Changing or turning it off

Both need the person's password and a code from the app or a recovery code; five wrong passwords or five wrong codes lock them for 15 minutes:

- `POST /account/mfa/recovery-codes` replaces the recovery codes; the old ones stop working (audit `auth.mfa_recovery_codes_replaced`).
- `POST /account/mfa/disable` removes the secret, recovery codes and open challenges (audit `auth.mfa_disabled`).

### Password reset never removes it

A password reset (self-service or sent by an administrator) changes only the password and ends sessions. The next sign-in still asks for the code.

### An administrator removes it (recovery)

For a lost phone and lost recovery codes, Team shows "Remove two-step" for members who use it.

- **Route:** `POST /users/:id/mfa/remove {currentPassword}`, administrators only.
- **Rules:** the same as sending a reset link. The administrator confirms with their own password. The member must be active, in the same company, not the administrator themself (they turn their own off under Account security) and not of a higher role. `409` if the member does not use it.
- **What happens:** the member's MFA is removed and every session of theirs ends. A `staff.mfa_removed` email tells them who did it (account-security email, sent like a reset email). Audit `auth.mfa_removed_by_admin` with the number of sessions ended.
- **Answer:** `{removed, to}`.

The administrator never sees the member's secret or codes, and the password does not change.

### Database

`UserMfa`, `MfaRecoveryCode` and `MfaChallenge` (migration 097):

- **Off by default:** no row means off.
- **`UserMfa`:** one row per person, in their own company. On means a sealed secret and its time together. A pending enrollment has a sealed secret and an expiry of at most 10 minutes. Sealed values must use the `v1:` sealed format, never a plain secret. A used time step is positive and needs a turned-on secret.
- **`MfaRecoveryCode`:** SHA-256 hashes, distinct per person. A used code stays used, and a code never changes its hash or person.
- **`MfaChallenge`:** a SHA-256 hash, unique, lasting at most 10 minutes, with 0 to 5 attempts.
- **Removal:** removing a person removes all three.

The guard `tests/migrations/mfa.mjs` checks these rules.

## Verification

Password reset:

- **Unit:** `apps/api/src/auth/password-reset-policy.test.ts` covers the token, its hash and the link, the password rules, who an administrator may reach, and the email text. `apps/api/src/communications/mail-config.test.ts` covers `MAIL_SYSTEM_FROM`. `apps/web/tests/password-reset.test.cjs` covers the fragment token, the confirmation and who sees the action.
- **Integration:** `tests/integration/password-reset.test.mjs`:
  - the same answer for an unknown, inactive or valid address;
  - one email with a link whose token is not in the database;
  - password rules;
  - sessions ended, the old password refused and the new one accepted;
  - a link used once;
  - a newer request replacing the older (its email cancelled);
  - an expired link;
  - every administrator rule (office refused, another company 404, wrong own password 403, self 403, inactive 403, the same role allowed, the current password still working);
  - per-person and per-sender limits;
  - no token in the server logs.

  The authorization sweeps list the three public routes and the administrator route.

Two-step sign-in:

- **Unit:** `apps/api/src/auth/mfa-policy.test.ts` covers the RFC 6238 test vectors, the step window and replay, sealing (wrong key or person refused), the key format and recovery codes. `apps/web/tests/mfa.test.cjs` covers the challenge answer, the grouped key, code checks and the recovery-code text.
- **Integration:** `tests/integration/mfa.test.mjs` (with its own random server key):
  - off for everyone at first; turning it on needs the password and a first code, and stores only a sealed secret and hashed codes;
  - the code step: no session before the code, a wrong code, a used step, a replayed code, five wrong codes ending the step;
  - a recovery code once;
  - a password reset keeping it;
  - replacing recovery codes and turning it off with the password and a code;
  - every administrator removal rule, sessions ended and the notice email;
  - ten wrong codes across steps pausing the code step, then the window passing;
  - no secret or code in the server logs.

  The sweeps list `POST /auth/login/mfa` as public, `GET /account/mfa` as a field user read, and the removal route as administrator-only.
