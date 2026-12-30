# Shared app D1 rehearsal

The isolated legacy Auth Worker and Data Worker share only the disposable app
D1. The Data Worker owns its migration history: apply its migrations once, then
the rehearsal-only `shared-migrations/0007_rehearsal_protected_identity.sql`.
The three legacy auth migration files duplicate Data migrations 0003–0005;
applying both sets independently fails. Never apply the rehearsal migration to
production. The protected identity row is seeded with the same server-owned ID
as the MatPort identity and app mapping. The legacy canary has its own user,
credential, session and preferences.

Install the root, auth Worker and Data Worker dependencies with `npm ci` using
Node 26. Run `npm run test:rehearsal` and `npm test` in the auth Worker directory.
The first test uses local Wrangler D1 to check migration bookkeeping and a
second application; the topology test exercises signed Data Worker requests
against the same schema. The integration test runs the actual legacy Worker
against local D1, including canary sign-in and rejection of an old pilot reset.

`npm run rehearsal:build -- --shared-app` builds a separate legacy fixture with
the fake mail adapter. It accepts only the exact isolated Worker origin,
isolated frontend, fixed canary and a window of at most 30 minutes. Set
`MATPORT_REHEARSAL_EXPIRES_AT`, the gate mode and canonical ID only in the
isolated Worker. Keep passkey routes off. The bundle is for the named legacy
Worker only; bind it to the same exact app D1 as the Data Worker.

For the named Vercel Preview frontend, also set both non-secret scope values
`MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME` and
`MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG` on the isolated Worker. Pin
`MATMETRICS_AUTH_FRONTEND_ORIGIN` to that Preview deployment's immutable
generated URL, and set the Worker-only operator marker `VERCEL_ENV=preview`
in its Wrangler `vars` or isolated Cloudflare environment. Cloudflare does
not inject Vercel metadata; this marker does not prove the deployment target.
Do not set these rehearsal values on the production Worker. MatPort's verified
deployment readback and empty-alias check remain authoritative. Details and
the matching Vercel-side checks are in the
[Preview-origin contract](../../../docs/architecture/legacy-history-preview-origin.md).

For Access, configure Service Auth policies for the four exact Worker origins,
with no wildcard or bypass policy. Use separate tokens for the Vercel server,
Keiko JWKS reader and Mac mini operator. Limit the Keiko token to the two auth
origins. Set the following server-only values in the isolated Vercel project;
set the corresponding Keiko token and two origins as Worker secrets/variables:

- `MATPORT_REHEARSAL_ACCESS_ORIGINS`: comma separated exact HTTPS Worker origins
- `MATPORT_REHEARSAL_ACCESS_CLIENT_ID` and `MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET`:
  the narrowly scoped Access service token
- `MATPORT_REHEARSAL_ACCESS_EXPIRES_AT`: the end of the approved window

MatMetrics sends the token to the listed origins for auth, JWKS, signed data
and Keiko requests without following redirects. Keiko sends it only to the
listed auth JWKS paths. No public environment variable or browser request
contains the service token. The operator uses a separate scoped credential
from the Mac mini for direct checks; use Vercel Authentication for the exact
isolated UI. Confirm actual protected and authorized responses before migration.
The browser uses only the same-origin application facade.

For a fresh named window, set both `MATPORT_REHEARSAL_RUN_ID` (the approved
`YYYYMMDD-HHMM` suffix) and `MATPORT_REHEARSAL_WORKERS_SUBDOMAIN` (the approved
Workers account subdomain) on the isolated Workers and in the Preview server
environment. Origins must match the exact role, run and account. Supplying only
one setting fails closed. Without either setting, the original fixed
`20261224` rehearsal names remain supported. Set the same pair on the isolated
Keiko Worker to enable its expiring history diagnostics.

Use independent staging secrets for Better Auth, handoff signing, Data Worker
HMAC, the MatPort inbox and Access. Keep signing keys and inbox material private;
the inbox credential expires within ten minutes. Revoke the Access token, remove
the four policies and resources, and verify exact deletion at the end of the
approved window or first failure. See MatPort's hosted package for the full
inventory, mapping preflight, rollback and teardown gates. No hosted resources
are created by these tests.
