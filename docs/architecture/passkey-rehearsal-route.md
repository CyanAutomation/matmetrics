# MatPort passkey rehearsal route

This PR and its companion fixture changes are preparation only. They must not
be merged, deployed, or activated without separate approval. The route is
disabled by default and its direct entry point
is `https://matmetrics-teal.vercel.app/api/internal/passkey-rehearsal`. Both
phases use that exact origin and the RP ID `matmetrics-teal.vercel.app`.
The production `/api/auth/*` rewrite and its backend are unchanged. The route
requires the seeded canonical ID as `MATPORT_REHEARSAL_ACCOUNT_ID`; it returns
an account ID only when the fixed email, `user.id`, `session.userId`, and that
configured ID all match. Authenticated wrong-account or split-session
responses are rejected without returning identity data.

The rehearsal page, client script and API dispatcher remain registered through
the existing `src/app/api/[...path]/route.ts` handler. The merged #1003 fix
removed standalone rehearsal route entries after #1002 exceeded Vercel Hobby's
12-function limit. Do not add a new `route.ts` under this namespace.

## Before activation

- Use the separate configs `workers/matmetrics-auth/wrangler.rehearsal.jsonc`
  and MatPort's `wrangler.rehearsal.jsonc`. They name separate Workers and
  disposable D1 databases, pin the same origin/RP ID, and carry no production
  bindings. Replace the placeholder D1 UUIDs with the IDs returned when those
  databases are created. The MatMetrics fixture build aliases Resend to a
  fixture-only sink that makes no network call and verifies only the fixed
  synthetic address. The MatPort fixture email sink never sends or stores
  email. The stock Worker entry points, production email checks, keys, D1s,
  and the normal auth rewrite are unchanged. The MatMetrics fixture closes
  `__internal/keiko-token`.
- Seed only the verified
  `passkey-rehearsal@example.test` account in the MatMetrics fixture with a
  test-only password. The one canonical account ID is pinned as
  `MATPORT_REHEARSAL_ACCOUNT_ID` on the Vercel server. Do not change the
  fixed email in code or access a real mailbox. Use no real account,
  production secret, issuer configuration, or data.
- The MatPort operator transfer reads only the synthetic MatMetrics user,
  matching `auth_identities` mapping, and one public passkey row. It refuses
  mismatched, unverified, multi-passkey, or non-empty-target state and omits
  passwords, account credential rows, sessions, tokens, and signing material.
  The transfer logic is exercised with local SQLite fixtures before any
  hosted transfer is considered.
- Protect only the exact MatMetrics and MatPort `workers.dev` hostnames with
  two hostname-based self-hosted Access applications. Give each application
  one `Service Auth` policy that includes only the dedicated short-lived
  service token. Create and test both exact-host applications before deploying;
  do not use wildcard domains, custom hostnames, routes, or Preview URLs.
  Verify that each direct request without the token receives `401` or `403`,
  and that a request with the token succeeds. Revoke the token and delete both
  applications after the window.
- Configure the temporary Workers' WebAuthn origin and RP ID above. Enable
  enrolment only on the MatMetrics fixture; do not alter live enrolment.
  Confirm the intended Worker revisions and bindings before enabling the route.
- On the Vercel server only, set `MATPORT_REHEARSAL_ACCOUNT_ID` to the exact
  seeded synthetic user ID, then set `MATPORT_REHEARSAL_WORKERS_DOMAIN` to the
  exact `<account>.workers.dev` suffix, then set
  `MATPORT_REHEARSAL_ACCESS_CLIENT_ID` and
  `MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET` for the dedicated token.
  Set `MATPORT_REHEARSAL_OPERATOR_TOKEN` to a random URL-safe token of at
  least 43 characters. Deliver it to the operator through the agreed secure
  channel, not in a URL or chat.
- Record the active Vercel deployment and rollback target. Set
  `MATPORT_REHEARSAL_EXPIRES_AT` to an ISO UTC time no more than 30 minutes
  away and enable `MATPORT_REHEARSAL_ENABLED=true` for the approved window.
  Do not update `CLOUDFLARE_AUTH_WORKER_URL`, production bindings or keys.
  Verify normal sign-in still resolves to the existing backend and an
  unauthorised rehearsal API request gets 404. An authenticated response for
  any different email, account ID, or session user ID returns a generic 403.

Read-only production baseline rechecked 16 December 2026: `matmetrics-teal.vercel.app`
serves READY deployment `dpl_7bzUCsNY1bapNqyw3nyUMXrxp5XZ`, commit
`6d09783a943bcbafb522953c670f3610c2313bdc` (#1003). For a rehearsal deployment
that needs rollback, restore this exact pre-test #1003 deployment. #997
(`dpl_GtxVnRb81mvT3kePGiaCZD5UYzEh`, commit
`9273d9b49d240c5ce56aaf4204410d9db5228fad`) is the earlier READY deployment
before #1003 and is historical only. Reconfirm the live alias and rollback
target before each approved hosted window. Vercel environment changes apply to new deployments;
activation or shutdown through environment changes therefore requires a
separately approved deployment and production alias action. Neither is part
of this preparation.

## One real-device check and rollback

1. Open the rehearsal in iPhone Safari with the normal site signed out or in a
   private tab. Sign in to the synthetic MatMetrics account, enrol a passkey,
   and sign out and back in with that same passkey to establish the baseline.
2. Using the same public-record transfer contract as the local test, seed only
   the synthetic account identity and public passkey row into the MatPort
   fixture. No password hash, signing key, session, or credential private key.
   Keep the tab open so it retains the expected account ID only in memory.
3. Use the MatPort step and the original passkey without enrolling again.
   The page must report the same synthetic account ID and verify sign-out.
   Record device/browser version and pass/fail, not session or credential
   material. Missing browser support, mismatched account, unexpected routing
   or unknown isolation is a stop, not a passing result.
4. Disable the rehearsal immediately at completion or failure and verify the
   page and APIs return 404 and normal authentication routing is unchanged.
   Remove the temporary deployment configuration, Access token and isolated
   resources, and remove the synthetic passkey from the device. If disabling
   fails, restore the recorded Vercel deployment with rehearsal off. An expiry
   independently closes the route; do not rely on it alone for cleanup.

This slice checks handoff and sign-out. It does not expose password recovery,
account creation or Keiko token exchange. Rehearse recovery, session
revocation, and final-passkey deletion in the isolated fake-email browser
regressions; do not point those operations at live email. Keep MatTrakker
separate. Do not treat this as a production cutover or a migration test.

Run the route unit tests with
`node --import tsx --test src/lib/passkey-rehearsal.server.test.ts`.
