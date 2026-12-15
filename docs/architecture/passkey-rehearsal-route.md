# MatPort passkey rehearsal route

This PR is preparation only. It must not be activated without a separate
operator window. The route is disabled by default and its direct entry point
is `https://matmetrics-teal.vercel.app/api/internal/passkey-rehearsal`. Both
phases use that exact origin and the RP ID `matmetrics-teal.vercel.app`.
The production `/api/auth/*` rewrite and its backend are unchanged. The page,
client script and API are dispatched through the existing `/api/[...path]`
Node function. Do not add standalone rehearsal `route.ts` files: the original
three entries exceeded the Vercel Hobby function limit.

## Before activation

- Use separate temporary Workers named `matmetrics-auth-rehearsal` and
  `matport-auth-rehearsal` on the same Cloudflare Workers subdomain, with
  independent disposable D1 databases and synthetic-only secrets, issuer
  configuration and email fixtures. Do not attach production resources,
  configure Resend, or expose the fake inbox. Seed only a verified
  `passkey-rehearsal@example.test` account with a synthetic password in
  the MatMetrics fixture. The stock MatMetrics Worker requires email
  configuration for password sign-in; use a separate fixture build with the
  email gate and sender wired exclusively to the fake adapter. Verify the
  seeded sign-in with that adapter before enabling the Vercel route. An
  unmodified production Worker is not a valid fixture. This PR adds the
  front door only; it does not build or deploy those fixtures. Keep live
  accounts, passkeys, keys and sessions out of both Workers.
- Protect both Worker hostnames with Cloudflare Access service authentication.
  Bind a dedicated short-lived service token to only those two test apps;
  verify a request without its credentials is denied on both hostnames.
  Disable alternate public routes and previews before enabling the proxy.
- Configure the temporary Workers' WebAuthn origin and RP ID above. Enable
  enrolment only on the MatMetrics fixture; do not alter live enrolment.
  Confirm the intended Worker revisions and bindings before enabling the route.
- On the Vercel server only, set `MATPORT_REHEARSAL_WORKERS_DOMAIN` to the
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
  unauthorised rehearsal API request gets 404.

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
account creation or token exchange. Rehearse recovery and prior-session
revocation in the isolated fake-email harness; do not point either operation
at live email. Do not treat this as a production cutover or a migration test.

Run the route unit tests with
`node --import tsx --test src/lib/passkey-rehearsal.server.test.ts`.
