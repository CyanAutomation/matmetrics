# Better Auth Password and Passkey Rollout

## Current design

Better Auth is MatMetrics' sole authentication provider. It supports verified
email/password accounts and passkeys on the same account. Password signup is
disabled by default while the existing account is migrated and checked.
Preferences and plugin overrides use D1 through the signed data Worker.

The Better Auth Worker uses the existing D1 schema and canonical MatMetrics user
IDs. Existing passkey account IDs remain unchanged. First-password setup uses
Better Auth's password-reset email; the reset route creates the credential if
one does not exist, consumes the token once, and revokes active sessions.
Verification and password-reset links are sent through Resend callbacks and
Cloudflare `waitUntil`. Email-dependent auth requests return the same generic
503 if the sender configuration is missing. Transient send failures are
retried with an idempotency key and logged if all attempts fail.

## Verified production origin and authentication flow

Read-only verification on 2026-11-17 found the active frontend and browser auth
origin at `https://matmetrics-teal.vercel.app`. The Auth Worker uses that value
for Better Auth `baseURL`, JWT issuer, trusted origin, and passkey WebAuthn
origin; its RP ID is `matmetrics-teal.vercel.app` and JWT audience is
`matmetrics-api`. The browser calls `/api/auth/*` through the same-origin shared
API handler. The handler proxies to the existing Auth Worker while the
one-account gate is off. The Worker verifies password or passkey authentication and sets a
host-only Better Auth session cookie (`__Secure-better-auth.session_token` in
production; `Path=/`, `HttpOnly`, `Secure`, `SameSite=Lax`, with no `Domain`).

For application APIs, the browser obtains a Better Auth JWT with the
`matmetrics-api` audience. Next.js verifies it against the Auth Worker JWKS,
issuer, and audience. Keiko routes then send the matching session cookie and
verified bearer only to the fixed Auth Worker token-exchange endpoint. The
Worker requires an exact trusted `Origin`, `Sec-Fetch-Site: same-origin`, a
valid session, and a bearer identifying the same user before issuing a
user-scoped `keiko-dojo-api` token with a maximum five-minute lifetime. The
browser-facing cookie and JWT are never sent to Keiko. The Better Auth session
defaults to seven days with renewal after one day; the API JWT defaults to 15
minutes. A Keiko outage does not invalidate or revoke the browser session.

The Auth Worker now validates its public Better Auth URL separately from its
browser frontend origin. It accepts only exact origins, requires HTTPS in
production, permits localhost HTTP only in explicit development mode, and
supports additional origins only when listed explicitly and inside the chosen
RP ID. The active production allowlist remains the current Vercel origin; no
new origin, RP ID, issuer, cookie scope, or credential is activated by this
change. See the [Companion domain ADR](architecture/adr-companion-domain-auth.md)
and [passkey migration plan](architecture/passkey-domain-migration.md).

## Production verification

On 2026-10-11, the maintainer confirmed the deployed Worker has its Resend
configuration and secrets and verified email verification, password reset by
email, username/password sign-in, and passkey sign-in. D1 migration
`0006_retire_firebase_auth.sql` was applied after its read-only preflight passed.
Post-migration checks confirmed the canonical Better Auth identity remains,
the Firebase identity mapping and legacy registration tables are gone, and the
existing preference row is preserved.

## Required configuration

In Cloudflare, configure:

- Worker secrets `BETTER_AUTH_SECRET` and `RESEND_API_KEY`.
- `MATMETRICS_AUTH_EMAIL_FROM` as a sender on a verified Resend domain.
- `MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED=false` until launch.
- `MATMETRICS_AUTH_SIGNIN_ENABLED=true` and
  `MATMETRICS_PASSKEY_ENROLMENT_ENABLED=true`.
- `ENVIRONMENT` as `development` or `production`, the exact frontend origin,
  WebAuthn RP ID, JWT issuer, and audience.
- Optionally, `MATMETRICS_AUTH_ADDITIONAL_FRONTEND_ORIGINS` as a comma-separated
  list of exact approved HTTPS origins under the RP ID. Leave it empty until
  domain ownership, routing, CSRF, and passkey compatibility are approved.

In Vercel, configure the auth Worker URL, the same-origin JWKS URL, issuer and
audience, `NEXT_PUBLIC_BETTER_AUTH_ENABLED=true`,
`NEXT_PUBLIC_EMAIL_PASSWORD_SIGNUP_ENABLED=false`, and
`NEXT_PUBLIC_PASSKEY_ENROLMENT_ENABLED=true`. Do not copy `BETTER_AUTH_SECRET`
or `RESEND_API_KEY` into Vercel. Keep the browser signup flag aligned with the
Worker flag; the Worker is authoritative.

Use the exact frontend hostname for the WebAuthn RP ID and origin. Do not use
wildcard preview hosts. Apply D1 changes through `workers/matmetrics-data`,
which remains the migration owner. Migration `0005` backfills canonical Better
Auth identity rows and installs D1 triggers that reject conflicting mappings and
create each new Better Auth identity atomically with its user row. Migration
`0006` restricts identity providers to Better Auth and removes the retired
Firebase registration metadata. For future D1 migrations, run the read-only
preflight before applying pending migrations and the verification command
afterward.

## Existing-account migration

After deploying the auth Worker and same-origin Next.js proxy:

1. Sign in to the existing account with its passkey.
2. From account settings, request the password setup email for the account's
   verified email address.
3. Follow the link and choose a password. The existing Better Auth user ID and
   passkey remain attached to the account; preferences and session ownership
   continue to use that ID.
4. Sign in with the password, then sign out and verify passkey sign-in still
   works.
5. Request another reset, confirm a new password works, and confirm previous
   sessions were revoked. Confirm an expired or replayed reset link is
   rejected.
6. Add a second passkey from account settings and verify it can sign in.
7. Exercise protected Next.js and Go APIs and confirm the Better Auth service
   JWT identifies the same account ID.

Password reset and verification responses are generic so they do not reveal
whether an email address belongs to an account. Password sign-in is rejected
until email verification is complete. Public signup remains unavailable while
the Worker flag is false.

## Open public signup

Only after the existing account and protected API checks pass, enable
`MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED=true` in the Cloudflare environment
and `NEXT_PUBLIC_EMAIL_PASSWORD_SIGNUP_ENABLED=true` in the matching Vercel
build. The Auth Worker enforces Cloudflare rate limits for sign-in, signup,
verification, and password recovery. Requests proxied through Vercel can share
an egress IP; email password sign-in also has a hashed account bucket.

## Firebase retirement

Firebase authentication and Firestore access are absent from the application
runtime, and D1 migration `0006` restricts the live identity schema to Better
Auth. Production preference reconciliation and the remaining project-retirement
steps are recorded in the [D1 migration record](cloudflare-d1-migration.md) and
the [partial Firebase project inventory](firebase-project-retirement-inventory.md).
The maintainer confirmed the rollback window ended on 2026-10-17. The console
inventory found a Firestore document absent from the retained export. The
maintainer directed that the existing Admin SDK and API keys remain available
for possible future reuse, so do not revoke them as part of Firebase product
retirement. Reconcile the Firestore data discrepancy and confirm no current
consumers remain before retiring Firebase products.
