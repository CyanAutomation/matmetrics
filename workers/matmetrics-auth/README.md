# MatMetrics Auth Worker

This Cloudflare Worker hosts Better Auth for email/password and passkey sign-in.
It binds directly to the existing D1 auth tables. The data Worker remains the
owner of D1 migration history. Preferences and plugin overrides are stored in
D1 through the signed data Worker.

The Next.js app exposes the Worker through a same-origin `/api/auth/*` rewrite.
The browser keeps a host-only Better Auth session cookie on the MatMetrics
origin. Configure the exact browser frontend origin separately from the Auth
Worker's public Better Auth URL. Local development uses `http://localhost:9002`
and RP ID `localhost`; production origins require HTTPS. Do not use wildcard
origins.

The production `workers.dev` endpoint is intentionally enabled because Vercel
uses it for the auth rewrite and the server-side Keiko token exchange. It is
publicly reachable, so the Worker must remain the security boundary: keep its
trusted frontend origin exact, rate limits bound, signup disabled until
launch, and the Keiko token endpoint gated by both the user session and
verified MatMetrics bearer token. Do not rely on Vercel-only controls or
browser `Origin` checks to protect direct requests.

## Local setup

Apply the existing additive auth schema using the data Worker migration owner:

```bash
cd workers/matmetrics-data
npm run migrate:local
```

Install the repository dependencies, then run the auth Worker tests and type
check:

```bash
npm ci
npm --prefix workers/matmetrics-auth ci
npm --prefix workers/matmetrics-auth test
npm --prefix workers/matmetrics-auth run typecheck
```

The Vitest suite uses Cloudflare's Worker runtime and D1, loads the real data
Worker migrations, and invokes the Worker entrypoint. Resend requests are
mocked; the suite does not send real email or add a production authentication
bypass.

## Configuration

Set these non-secret values in `workers/matmetrics-auth/wrangler.jsonc` or the
matching Cloudflare environment:

- `MATMETRICS_AUTH_PUBLIC_URL`: public origin used for Better Auth links and
  cookies. It may be a separate stable auth-service origin.
- `MATMETRICS_AUTH_FRONTEND_ORIGIN`: exact trusted browser origin.
- `MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME` and
  `MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG`: optional, non-secret scope for the
  synthetic legacy-history Preview. Set both only on the isolated Preview
  project and its isolated legacy Auth Worker. The Worker also requires
  `MATMETRICS_AUTH_FRONTEND_ORIGIN` to pin the exact immutable Preview URL;
  empty or mismatched scope values fail closed. See the
  [Preview-origin contract](../../docs/architecture/legacy-history-preview-origin.md).
- `VERCEL_ENV=preview`: a non-secret, operator-supplied marker required for the
  named Preview path on the isolated legacy Auth Worker. Cloudflare does not
  inject this Vercel variable. The rehearsal template sets it in `vars`; do
  not set it on the production Worker. It is not proof of Vercel target.
- `MATMETRICS_AUTH_ADDITIONAL_FRONTEND_ORIGINS`: optional comma-separated list
  of additional exact first-party browser origins. Every origin must use HTTPS
  in production and be within the configured passkey RP ID. Keep this unset
  until ownership, routing, and passkey compatibility are approved.
- `MATMETRICS_AUTH_RP_ID`: frontend hostname or controlled parent domain.
- `ENVIRONMENT`: explicit `development` or `production`; localhost HTTP is
  accepted only in development.
- `MATMETRICS_AUTH_ISSUER` and `MATMETRICS_AUTH_AUDIENCE`: service JWT claims.
- `MATMETRICS_AUTH_EMAIL_FROM`: verified Resend sender, such as
  `MatMetrics <auth@scheimann.xyz>`.
- `MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED`: keep `false` until public
  account creation is intentionally launched.
- `MATMETRICS_AUTH_SIGNIN_ENABLED`: allows passkey sign-in and service JWT
  issuance from a Better Auth session.
- `MATMETRICS_PASSKEY_ENROLMENT_ENABLED`: allows authenticated users to add
  passkeys in account settings.

Set these Worker secrets with Wrangler in every deployed environment:

- `BETTER_AUTH_SECRET`: random server-only Better Auth secret of at least 32
  characters.
- `RESEND_API_KEY`: Resend API key with permission to send from the verified
  sender configured above.

For example:

```bash
cd workers/matmetrics-auth
npx wrangler secret put BETTER_AUTH_SECRET --env production
npx wrangler secret put RESEND_API_KEY --env production
```

Keep both secrets only in Cloudflare. Next.js needs
`CLOUDFLARE_AUTH_WORKER_URL`, the exact non-secret
`CLOUDFLARE_AUTH_WORKER_HOST` hostname, `MATMETRICS_AUTH_JWKS_URL`,
`MATMETRICS_AUTH_ISSUER`, and `MATMETRICS_AUTH_AUDIENCE`. In the browser, set
`NEXT_PUBLIC_BETTER_AUTH_ENABLED=true` when the Worker and same-origin rewrite
are ready. Signup visibility is controlled by
`NEXT_PUBLIC_EMAIL_PASSWORD_SIGNUP_ENABLED`; the Worker flag is authoritative.
Keep the browser flag and Worker signup flag `false` until launch.

The auth Worker uses Resend's Cloudflare-compatible SDK from Better Auth's
verification and password-reset callbacks. Email-dependent auth requests fail
with the same generic HTTP 503 when the Resend key or sender is missing;
transient Resend errors are retried up to three times with the same idempotency
key and final failures are logged. Delivery runs under Cloudflare `waitUntil`;
links expire after one hour. Signup and recovery endpoints are rate limited by
Cloudflare bindings. Password sign-in uses both the Cloudflare connection IP
and a hashed, normalized account key, which limits distributed password
guessing without storing email addresses in limiter keys. Requests proxied
through Vercel may share egress IP, so the IP bucket remains a coarse shared
limit. Forwarded client-IP headers are not trusted by the Worker, and
rate-limit binding failures return HTTP 503.

## Deployment and account migration

The existing D1 schema already contains Better Auth user, account, session,
verification, and passkey tables. Migration `0005` adds SQLite triggers that
reject conflicting identity mappings, create the canonical MatMetrics identity
in the same transaction as each new Better Auth user, and backfill any missing
mappings. Run the auth migration preflight, apply D1 changes through
`workers/matmetrics-data`, then verify the identity invariant before deploying
the auth Worker:

```bash
cd workers/matmetrics-data
npm run auth:migration:preflight
npm run migrate:remote
npm run auth:migration:verify
cd ../matmetrics-auth
npm ci
npx wrangler deploy --env production
```

The maintainer confirmed the deployed Worker has its Resend configuration and
secrets, and verified email verification, password reset by email,
username/password sign-in, and passkey sign-in. D1 migration
`0006_retire_firebase_auth.sql` has also been applied and verified. Production
preference reconciliation is recorded in
[`../../docs/cloudflare-d1-migration.md`](../../docs/cloudflare-d1-migration.md);
the existing D1 value is newer than the exported preference and remains
authoritative. Retire Firebase project resources and credentials only after
checking for other consumers in the provider console. The maintainer confirmed
the rollback window ended on 2026-10-17; project-side retirement is not yet
verified.

See [`../../docs/better-auth-passkey-migration.md`](../../docs/better-auth-passkey-migration.md)
for the deployment and post-deploy checklist.

## Browser passkey continuity fixture

The browser fixture exercises the checked-in MatMetrics sign-in UI, same-origin
`/api/auth/*` rewrite, and Auth Worker handlers with Chromium's virtual
WebAuthn authenticator. It uses the configured RP ID
`matmetrics-teal.vercel.app` and browser origin
`https://matmetrics-teal.vercel.app`. Playwright intercepts every browser
request and fulfills that exact origin from a temporary local Next.js build;
all other browser hosts are blocked, and Chromium DNS resolution is disabled.
Playwright only routes the original request in an HTTP redirect chain, so the
fixture checks that each Worker document redirect stays on the configured
origin and adapts it to a same-origin meta refresh. The real Worker response
still determines the redirect target. The Auth Worker runs locally against a
fresh D1 database under a temporary directory.
Its Resend SDK is replaced only in the test bundle by an in-memory fake inbox;
the fixture blocks Worker fetches except to that local inbox.

From a fresh checkout with Node 26 and npm 11, run:

```bash
npm ci
npm --prefix workers/matmetrics-auth ci
npx playwright install chromium
npm run test:auth:browser
```

The same command runs in the `auth-worker` job in pull request CI. The test
creates a synthetic account, verifies its email through the fake inbox, enrolls
and reuses two passkeys across fresh browser contexts, completes password
recovery, and checks session revocation and the host-only session cookie. A
separate browser check confirms Chromium rejects a deliberately wrong RP ID.
The runner suppresses server output and does not print passkey material,
cookies, reset links, or tokens.

This is an isolated compatibility baseline. It does not inspect production D1
rows or credentials, use a production email service or secret, or prove
hardware authenticator, deployed Cloudflare, or live Vercel behavior.
