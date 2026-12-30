# Legacy history Preview-origin contract

The synthetic legacy-history rehearsal accepts a named Vercel Preview only
when the application and the legacy Auth Worker are pinned to the same
configured project and team. This keeps the rehearsal fixture away from normal
accounts and production origins.

## Non-secret Preview configuration

Set both variables in the isolated Vercel project's **Preview** environment
and in the isolated legacy Auth Worker environment:

```dotenv
MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME=matport-gate-20261230-1810
MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG=cyanautomations-projects
```

These values are public identifiers, not credentials. Leave them unset in
normal development and production environments. The synthetic fixture still
requires its existing explicit enable flag, pilot or rollback gate mode,
synthetic canary identity, valid operator bearer for the readiness route, and
an expiry within the existing 30-minute window.

MatPort's protected workflow dispatch calls these inputs `project_name` and
`team_id`. Its reviewed main contract maps the verified team ID
`team_iiAXOy3dlpmr9L51Ul3BumS9` to the `cyanautomations-projects` hostname
slug. The MatMetrics settings below keep the project name and the hostname
slug needed by both local guards.

The Vercel app guard requires `VERCEL=1`, `VERCEL_ENV=preview`, and an exact
match between the request origin and `VERCEL_URL`. The hostname must follow
Vercel's immutable deployment shape
`<project>-<deployment-label>-<team>.vercel.app`, with the configured project
prefix and exact team suffix. Project aliases such as
`<project>.vercel.app` and `<project>-<team>.vercel.app`, custom domains,
production origins, extra suffixes, and malformed URLs are rejected.

The legacy Auth Worker uses the same two scope values and requires
`MATMETRICS_AUTH_FRONTEND_ORIGIN` to be the exact immutable Preview origin. It
does not call Vercel or infer deployment metadata; the pinned origin prevents
other hosts from using the synthetic auth routes. A Vercel `VERCEL_ENV` value
is rejected by the Worker policy unless it is `preview`. The MatPort readiness
workflow separately checks the Preview deployment ID, project/team readback,
`target: null`, and an empty alias list before invoking readiness.

## Isolated diagnostic pins

For the 2026-12-30 diagnostic, the non-secret settings are:

```text
MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME=matport-gate-20261230-1810
MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG=cyanautomations-projects
```

Set `MATMETRICS_AUTH_FRONTEND_ORIGIN` on the isolated legacy Auth Worker to
the exact immutable app Preview URL returned by Vercel readback. Do not use
the project alias or `matmetrics-teal.vercel.app`. Keep the existing operator,
account, Worker-origin, gate-mode, and expiry values in their current
server-only locations. No token or account value belongs in these examples.

The app source pin for this fix starts at MatMetrics
`bbfb83c701f75b34a26352bb1145e8bb313a4b45`. The public MatPort workflow and
readiness contract inspected for compatibility is MatPort
`27ca90e11ee4c22e17f22fa2802f9aeaa9348334`; its `history` dispatch is limited
to `main` and validates the app Preview readback before sending OIDC or the
synthetic diagnostic. Use the exact reviewed MatMetrics commit and MatPort
main commit recorded by the later approved window. This code change itself
does not deploy or start a hosted rehearsal.

## Offline checks

The app tests the actual readiness handler with a synthetic canary and mocked
dependencies. The legacy Auth Worker policy test checks the same project/team
hostname, production-target rejection, aliases, lookalike suffixes, disabled
gates, expiry, and non-synthetic email rejection. Run:

```sh
node --import tsx --test src/lib/legacy-history-rehearsal.server.test.ts
node --test workers/matmetrics-auth/rehearsal/shared-app-policy.test.mjs
```
