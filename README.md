# MatMetrics

[![CI](https://github.com/CyanAutomation/matmetrics/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/CyanAutomation/matmetrics/actions/workflows/ci.yml) [![CodeQL](https://github.com/CyanAutomation/matmetrics/actions/workflows/github-code-scanning/codeql/badge.svg?branch=main)](https://github.com/CyanAutomation/matmetrics/actions/workflows/github-code-scanning/codeql) [![Documentation links](https://github.com/CyanAutomation/matmetrics/actions/workflows/documentation-links.yml/badge.svg?branch=main)](https://github.com/CyanAutomation/matmetrics/actions/workflows/documentation-links.yml)

MatMetrics is a web application for judoka to log Judo practice sessions and understand their training patterns, techniques, and intensity.

## Contents

- [Quick Start](#quick-start)
- [Core Features](#core-features)
- [Using MatMetrics](#using-matmetrics)
- [Documentation](#documentation)
- [Tech Stack](#tech-stack)
- [Design System](#design-system)
- [Getting Started and Configuration](#getting-started)
- [Available Scripts](#available-scripts)
- [Authentication Setup](#authentication-setup)
- [Deployment](#deployment)
- [Project Structure](#project-structure)
- [AI Features](#ai-features)
- [Contributing](#contributing)
- [License](#license)
- [Roadmap](#roadmap)
- [Plugin Development](#plugin-development)

## Quick Start

Run the local app with its guest demo data; no credentials or `.env.local` file
are needed for this preview.

```bash
git clone https://github.com/CyanAutomation/matmetrics.git
cd matmetrics
npm ci
npm run dev
```

Open [http://localhost:9002](http://localhost:9002). The guest preview starts
with sample sessions stored in this browser. Select **Log session** to open the
session form and try adding a practice entry. Guest changes stay in browser
storage and are not synced to GitHub. For account-backed local development, see
the [full local setup guide](SETUP.md#local-development).

AI suggestions, description transforms, and other integrations need their own
credentials. Add only the settings for the features you enable; see
[`.env.example`](.env.example) and [Environment variable behavior](#environment-variable-behavior).

## Core Features

- **Session Logging**: Quickly log training sessions with date, techniques practiced, and effort level
- **AI Technique Helper**: Intelligently suggests Judo techniques as you type, powered by Cloudflare AI Gateway
- **Effort Rating**: Track perceived training intensity on a 1-5 scale (1 = easy, 3 = normal, 5 = intense)
- **Session History**: Browse and review all logged training sessions
- **Dashboard Overview**: Visual metrics including average effort levels and frequently practiced techniques
- **Dark Mode Support**: Light and dark theme options for comfortable viewing

## Using MatMetrics

### Explore the guest preview

The Dashboard opens with sample Judo sessions. Open **Training History** to
review them, or choose **Log session** to create an entry. Add session details,
optionally include techniques or notes, review the entry, and select **Save
session**. In guest mode, the preview and new entries are stored in this
browser. They are not sent to a server or synced to GitHub.

To keep sessions in an account, configure sign-in and a GitHub-backed storage
repository. See the [full local setup guide](SETUP.md#local-development) and
[deployment instructions](#deployment).

### Use the Go CLI

List Markdown sessions from the repository's sample `data/` directory as JSON:

```bash
go run ./go/cmd/matmetrics-cli sessions list --data-dir data --format json
```

The CLI reads local files for this command; GitHub credentials are only needed
for GitHub validation and synchronization. See [Go tooling](go/README.md) for
other commands and protected Go API configuration.

## Documentation

| Guide | Purpose |
| --- | --- |
| [API contract index](docs/api-contract-index.md) | Current route inventory, access modes, authentication, and programmatic contracts |
| [Setup guide](SETUP.md#local-development) | Guest preview, local Workers, authentication, email, and deployment setup |
| [Contributing](CONTRIBUTING.md) | Development, verification, and release guidance |
| [Go tooling](go/README.md) | CLI commands and Go API authentication |
| [Auth Worker](workers/matmetrics-auth/README.md) | Worker configuration, tests, and deployment |
| [Auth migration](docs/better-auth-passkey-migration.md) | Auth rollout and post-deployment checks |
| [D1 migration](docs/cloudflare-d1-migration.md) | D1-backed preference migration |
| [Architecture stabilisation](docs/architecture/current-state.md) | Verified service boundaries, target architecture, and migration roadmap |
| [Plugin UI contract](docs/plugin-ui-contract.md) | Plugin onboarding and UI requirements |

## Tech Stack

- **Framework**: [Next.js 16](https://nextjs.org/) with TypeScript
- **Styling**: [Tailwind CSS](https://tailwindcss.com/) with [Radix UI](https://www.radix-ui.com/) components
- **Deployment**: [Vercel](https://vercel.com/) for hosting and serverless functions
- **Data Storage**: Keiko D1 is primary for allowlisted accounts, with selected-repository GitHub Markdown backups; other accounts retain GitHub-backed Markdown, guest preview uses browser storage, and local server development can use local Markdown files
- **Additional components**: Go CLI/API and Cloudflare Workers for authentication and D1-backed data services
- **AI Integration**: Cloudflare AI Gateway with `dynamic/matmetrics` model routing
- **Forms and validation**: React form components with [Zod](https://zod.dev/) validation
- **UI Components**: Radix UI primitives with custom Tailwind styling
- **Date Management**: Built-in TypeScript calendar and formatting helpers

## Design System

- **Primary Color**: MatMetrics Blue (#006BAB) in light mode, MatMetrics Blue (#296BCD) in dark mode
- **Background**: App canvas surface (#F7FAFC) for a clean canvas
- **Accent Color**: Semantic tokens for interactive elements; see [blueprint.md](docs/blueprint.md)
- **Typography**: Inter (sans-serif) for clarity and modern appearance
- **Icons**: Minimalist line-art icons from Lucide React
- **Layout**: Clean, spacious design with responsive components

See [docs/blueprint.md](docs/blueprint.md) for full design specifications.

## Getting Started

### Prerequisites

- Node.js 26.x
- npm 11.x
- Go 1.26.x only if you are building or using the Go CLI/API
- Integration credentials only for the features that use them (see
  [`.env.example`](.env.example))

### Full local setup

The [Quick Start](#quick-start) is enough to open the guest demo. For local
integrations, copy the environment template and fill in only the values needed
for the features you plan to use. Keep secrets in `.env.local`; do not commit
them.

```bash
cp .env.example .env.local
```

For the local data and auth Workers, use the [setup guide](SETUP.md), which
describes their migrations and development configuration. The root app can
still run in guest preview mode without those Workers. The environment
reference below describes what each configured integration enables.

Important credential sources:

| Variable | Where to find it |
| --- | --- |
| `CLOUDFLARE_AUTH_WORKER_URL` | Cloudflare dashboard → `matmetrics-auth` Worker URL |
| `CLOUDFLARE_AUTH_WORKER_HOST` | Exact bare `*.workers.dev` hostname for the configured auth Worker URL |
| `CLOUDFLARE_DATA_WORKER_URL` | Cloudflare dashboard → `matmetrics-data` Worker URL |
| `MATMETRICS_INTERNAL_API_SECRET` | Shared server-only signing secret for Vercel and the data Worker |
| `MATMETRICS_AUTH_JWKS_URL` | Same-origin JWKS endpoint, usually `https://<app-origin>/api/auth/jwks` |
| `MATMETRICS_AUTH_ISSUER` | Public MatMetrics frontend origin used by Better Auth JWTs |
| `MATMETRICS_AUTH_AUDIENCE` | Better Auth JWT audience; defaults to `matmetrics-api` |
| `MATMETRICS_AUTH_FRONTEND_ORIGIN` | Exact MatMetrics origin used to validate the session-cookie exchange |
| `MATPORT_ONE_ACCOUNT_GATE_MODE` | Server-only one-account gate; defaults to `off` |
| `MATPORT_GATE_SIGNIN_IDENTIFIER` | Server-only enrolled sign-in routing hint; never an authorization credential |
| `MATPORT_GATE_LEGACY_ISSUER`, `MATPORT_GATE_ISSUER`, `MATPORT_AUTH_JWKS_URL` | Exact legacy and MatPort verifier configuration for a reviewed pilot |
| `MATPORT_AUTH_WORKER_URL`, `MATPORT_AUTH_WORKER_HOST` | Fixed MatPort auth Worker destination for server-side proxying |
| `MATMETRICS_AUTH_HANDOFF_SECRET` | Server-only HMAC key for signed auth-route handoff tickets |
| `KEIKO_IDEMPOTENT_CREATE_ENABLED` | Server-only switch for Keiko creates; keep `false` until the active Keiko Worker supports the pinned idempotency contract |
| `KEIKO_API_BASE_URL` | Server-only Keiko Worker/API origin |
| `KEIKO_SESSION_CUTOVER_USER_IDS` | Server-only comma-separated Better Auth user IDs routed to Keiko |
| `SENTRY_DSN` | Sentry dashboard → Project settings → Client keys (DSN) |
| `SENTRY_AUTH_TOKEN` | sentry.io → User settings → Auth tokens |

### Environment variable behavior

- `.env.local` is intentionally ignored by git and should contain any real local credentials you need. The guest preview does not require this file.
- Better Auth handles password and passkey sign-in in the Cloudflare auth Worker. Preferences and plugin overrides use the signed Cloudflare data Worker and D1.
- `GITHUB_TOKEN` enables the legacy GitHub-backed session storage and sync path for accounts outside the Keiko cutover allowlist.
- Allowlisted Keiko accounts use their selected GitHub App connection for backups, health checks, and Log Doctor; those operations do not require MatMetrics `GITHUB_TOKEN`.
- `KEIKO_IDEMPOTENT_CREATE_ENABLED` controls the authenticated create capability only for accounts in `KEIKO_SESSION_CUTOVER_USER_IDS`. The server rejects Keiko creates if the switch is off; deploy and verify the idempotency-capable Keiko Worker before enabling either the switch or account cutover.
- `CLOUDFLARE_API_TOKEN` is required for AI-assisted technique suggestions and description transforms.
- `OPENROUTER_API_KEY` enables the optional JEV training check-in, verification of AI technique-tag candidates, and review-only checks for unsupported facts in transformed descriptions. It is read only by server-side routes; add it as an encrypted Vercel environment variable and never use a `NEXT_PUBLIC_` prefix. Without it, check-ins and fidelity checks are skipped, and technique suggestions remain available without verification. If JEV is unreachable or rejects the key, suggestions and rewrites remain available and the UI asks users to review unchecked results.
- The optional history review runs when a user starts it and reviews every described session in the loaded history, in batches of up to three. It sends each selected session's description, notes, selected category, effort rating, and up to 12 saved technique tags to OpenRouter/TypeSafe. Session IDs stay in MatMetrics, and JEV offers suggestions without changing or saving sessions.
- History search automatically uses JEV to rank a bounded set of locally selected sessions after a short pause. Text matches appear immediately and remain visible while ranking runs or if JEV is unavailable. The search sends the query and selected short session excerpts, not IDs or the full history; see the data use notice beside history search.
- JEV check-ins send the session description, notes, selected category, effort rating, and saved technique tags to OpenRouter/TypeSafe. Technique suggestion verification sends the description and candidate tags; transformation checks send the original and transformed descriptions. The form labels these provider handoffs next to the relevant AI actions.
- Set `MATMETRICS_JEV_OBSERVABILITY=true` to emit sanitized server logs with the operation, requested and resolved model, question count, latency, provider-reported request cost, and success/error outcome. Logs omit session text, JEV answer values (including fatigue and injury signals), and provider error messages. Observability is disabled by default.
- To smoke-test the JEV request with the Vercel Production environment without writing secrets to a local env file, run `vercel env run -e production -- npm run smoke:jev`. This makes one JEV request with synthetic training text and prints only the assessment summary or a safe error code/status.
- JEV category thresholds can be evaluated against labeled outcomes without storing session text; see [JEV threshold evaluation](docs/jev-evaluation.md).
- `CLOUDFLARE_DATA_WORKER_URL` and `MATMETRICS_INTERNAL_API_SECRET` enable D1-backed preferences and per-user plugin overrides. See [the D1 migration guide](docs/cloudflare-d1-migration.md).
- `CLOUDFLARE_AUTH_WORKER_URL`, `MATMETRICS_AUTH_JWKS_URL`, `MATMETRICS_AUTH_ISSUER`, and `MATMETRICS_AUTH_AUDIENCE` connect Next.js and Go to the Better Auth Worker. `CLOUDFLARE_AUTH_WORKER_HOST` is a non-secret exact-host check used by the server-side Keiko session-cookie exchange when it calls a remote `*.workers.dev` auth Worker; local `http://localhost` Worker URLs do not need it. The shared Next.js API handler proxies same-origin `/api/auth/*` requests. Set `NEXT_PUBLIC_BETTER_AUTH_ENABLED=true` when the Worker and proxy are ready. Password signup is gated by `NEXT_PUBLIC_EMAIL_PASSWORD_SIGNUP_ENABLED` and Worker `MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED`; both default off. Passkey enrollment requires an authenticated session and is controlled by `NEXT_PUBLIC_PASSKEY_ENROLMENT_ENABLED` and Worker `MATMETRICS_PASSKEY_ENROLMENT_ENABLED`. Keep `BETTER_AUTH_SECRET` and `RESEND_API_KEY` only in Cloudflare. Configure the verified sender with `MATMETRICS_AUTH_EMAIL_FROM`. See [the auth setup guide](docs/better-auth-passkey-migration.md).
- The MatPort one-account issuer handoff is default-off. Its issuer/JWKS pairs, `matmetrics-api` and `keiko-dojo-api` audiences, signed server-only route ticket, legacy writer guard, and recovery/session requirements are documented in the [issuer and handoff contract](https://github.com/CyanAutomation/matport/blob/5f8083ba1ce479d042a5a4fc23a132132b173a5b/docs/issuer-jwks-audience-handoff-contract.md). A submitted email may only route a sign-in attempt to the fixed Worker; MatPort still verifies the credential, and email text never authorizes access. Do not use a client flag or unverified email claim as trust. `MATMETRICS_E2E_ALLOW_LOCAL_AUTH_ISSUER` is for the synthetic browser E2E only and must not be set in production.
- For accounts in `KEIKO_SESSION_CUTOVER_USER_IDS`, session API routes first verify the existing `matmetrics-api` bearer token, then exchange only the configured Better Auth session cookie with the fixed `CLOUDFLARE_AUTH_WORKER_URL`. The Auth Worker independently verifies that bearer token and checks both its user ID and its Better Auth session user against the expected identity before issuing a five-minute `keiko-dojo-api` token. The bearer token is sent only to the trusted Auth Worker and is never forwarded to Keiko. Set `MATMETRICS_AUTH_FRONTEND_ORIGIN` to the exact origin and `KEIKO_API_BASE_URL` to the Keiko origin. The internal issuance endpoint is outside `/api/auth/*`, so the browser rewrite cannot expose its token response. Do not put these settings under `NEXT_PUBLIC_*`.
- Before enabling a user in the cutover allowlist, run `npm run test:keiko:import` and the importer in dry-run mode. Configure `MATMETRICS_API_BASE_URL`, `MATMETRICS_BEARER_TOKEN`, and the single `BETTER_AUTH_SESSION_COOKIE` along with the auth and Keiko server settings. Run `node --import tsx scripts/import-keiko-sessions.ts` to compare Markdown sessions with Keiko; add `--apply` only after reviewing counts and mismatches. Apply mode spaces writes three seconds apart to stay below the Auth Worker's token-exchange limit. Keep the Markdown source for rollback.
- `MATMETRICS_BACKGROUND_EXECUTOR_URL` and `MATMETRICS_BACKGROUND_EXECUTOR_SECRET` enable the Cloudflare Queues background-job executor: the Worker posts background jobs to the URL, and the secret authorizes `POST` calls to `/api/internal/background-jobs/execute`.
- When GitHub is not configured in the app, the server stores sessions as local markdown files under `data/YYYY/MM/`.
- When GitHub is configured in the app and `GITHUB_TOKEN` is present on the server, session APIs read and write directly against the configured repository.
- The browser still keeps a local cache and an offline sync queue so create/update/delete operations can be retried after reconnecting.
- `SENTRY_DSN` enables browser-side error monitoring. Set in Vercel for every deployment environment.
- `SENTRY_AUTH_TOKEN` is used only in CI/Vercel to upload source maps and create releases.
- `MATMETRICS_AUTH_TEST_MODE` enables simplified test-mode authentication. Requires both this variable set to `true` and `NODE_ENV=test`. See [Authentication Setup](#test-mode-authentication) for details.

## Available Scripts

- **`npm run dev`**: Start the development server on port 9002 (with Turbopack)
- **`npm run build`**: Build for production
- **`npm run start`**: Start the production server
- **`npm run lint`**: Run the plugin UI contract validator, then ESLint
- **`npm run typecheck`**: Clear `.next/types` and `tsconfig.tsbuildinfo`, regenerate Next.js route types with `next typegen`, write a placeholder `.next/types/cache-life.d.ts`, then typecheck the app and operational scripts, including the data Worker migration tools.
- **`npm run verify`**: Run the full verification suite sequentially (`test:all`, auth Worker tests/typecheck, `plugin:maturity:check`, `typecheck`, `build`, `go:test`)
- **`npm run test`**: Run the focused TypeScript test suite (runs `validate:plugin-ui-contract` and the tsx availability preflight, then executes `src/lib/sync-queue.test.ts` with Node's test runner under `NODE_ENV=test`, followed by `npm run test:styles`)
- **`npm test -- <file>`**: Append a specific TypeScript test file to the focused run (for example: `npm test -- src/lib/plugins/validate.test.ts`)
- **API route tests**: Tests are in `src/tests/` and alongside route handlers under `src/app/api/`; they are covered by `npm run test:all`. For example, see `src/tests/api-sessions-id-route.test.ts` and `src/app/api/ai/routes.test.ts`.
- **`npm run test:all`**: Run all TypeScript tests under `plugins/` and `src/` (with `src/lib/storage.test.ts` executed separately), after `validate:plugin-ui-contract`, `validate:plugin-ui-migration-artifact`, `validate:docs`, and the tsx availability preflight
- **`npm run lint:readme`**: Check root README Markdown style with the repository's markdownlint config
- **`npm run test:readme`**: Test the root README link and heading validator
- **`npm run validate:readme`**: Check the root README heading hierarchy and local file/heading links

`npm run build` and `npm run typecheck` both read and write `.next` artifacts. Run them sequentially, or prefer `npm run verify`, instead of launching them in parallel.

CI and contribution verification require the full dependency set, including
`devDependencies`; see [Development and verification](CONTRIBUTING.md#development-and-verification).

## Authentication Setup

MatMetrics uses Better Auth for verified email/password accounts and passkeys.
Email/password signup is initially disabled; existing users can sign in with a
passkey and use the emailed password-reset link to set their first password.
Passkeys remain available as an additional sign-in method on the same account.

The Cloudflare auth Worker owns Better Auth and the existing D1 auth tables.
Next.js exposes it through a same-origin `/api/auth/*` proxy in the shared API
handler. With the one-account gate default-off, the proxy uses the existing
fixed Auth Worker. A reviewed pilot may route the enrolled sign-in identifier
to a separately fixed MatPort Worker using a server-signed handoff ticket;
the identifier is a routing hint only and cannot authorize the account. Better Auth
sends verification and password-reset links through Resend using the Worker
secret `RESEND_API_KEY` and verified sender `MATMETRICS_AUTH_EMAIL_FROM` (for
example `MatMetrics <auth@scheimann.xyz>`). The Worker uses `waitUntil` for
email delivery. Set the Resend key with Wrangler; never put it in Vercel or a
`NEXT_PUBLIC_*` variable.

Set these values for the Next.js deployment:

- `CLOUDFLARE_AUTH_WORKER_URL`
- `NEXT_PUBLIC_BETTER_AUTH_ENABLED=true`
- `NEXT_PUBLIC_EMAIL_PASSWORD_SIGNUP_ENABLED=false` until public signup is opened
- `NEXT_PUBLIC_PASSKEY_ENROLMENT_ENABLED=true`
- `MATMETRICS_AUTH_JWKS_URL`, `MATMETRICS_AUTH_ISSUER`, and `MATMETRICS_AUTH_AUDIENCE`

Set these Worker values in `workers/matmetrics-auth/wrangler.jsonc` or its
Cloudflare environment:

- `BETTER_AUTH_SECRET` and `RESEND_API_KEY` as Worker secrets
- `MATMETRICS_AUTH_EMAIL_FROM` to a sender on a verified Resend domain
- `MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED=false` until launch
- `MATMETRICS_AUTH_SIGNIN_ENABLED=true` and `MATMETRICS_PASSKEY_ENROLMENT_ENABLED=true`
- The exact frontend origin, RP ID, JWT issuer, and audience

After deploying the Worker and proxy, use the reset email for an existing
passkey account to set its first password. Better Auth preserves that account's
user ID, passkeys, preferences, and data ownership, and revokes its active
sessions after a password reset.

See [`workers/matmetrics-auth/README.md`](workers/matmetrics-auth/README.md)
and the [auth rollout and retirement record](docs/better-auth-passkey-migration.md)
for deployment and post-deploy account checks.

### Test Mode Authentication

For development and testing, set both `MATMETRICS_AUTH_TEST_MODE=true` and
`NODE_ENV=test`. Next.js and Go then accept only
`Authorization: Bearer test-token`; all other tokens receive HTTP 401. This
test-only token is not valid in development or production. Outside test mode,
protected APIs accept Better Auth service JWTs verified through the configured
JWKS URL, issuer, audience, expiry, and signature. The AI endpoint examples
below show the required bearer header.

## Deployment

### Vercel (Recommended)

MatMetrics works well on Vercel and stores sessions as markdown files, with GitHub as the preferred remote backend.

Use Node.js 26.x for local development. The root `package.json` engine range selects Node.js 26 for Vercel deployments and overrides the project-level Node.js version setting.

1. **Push to GitHub**: Ensure your code is on GitHub

2. **Create Vercel Project**:
   - Go to [vercel.com](https://vercel.com) and sign in
   - Click "Add New" → "Project"
   - Select your GitHub repository
   - Click "Import"

3. **Configure Environment Variables**:
   - Configure Better Auth with `CLOUDFLARE_AUTH_WORKER_URL`, `NEXT_PUBLIC_BETTER_AUTH_ENABLED`, the signup/enrollment flags, and the JWKS issuer/audience values listed above.
   - Add the server-side integrations used by your deployment:
     - `GITHUB_TOKEN`: Fine-grained token with repository contents read and write access to each user-configured repository
     - `CLOUDFLARE_API_TOKEN`: Cloudflare API token for AI-assisted suggestions and transforms (get with: `wrangler auth token`)
   - Optional integrations:
     - `OPENROUTER_API_KEY`: OpenRouter API key for the optional server-side JEV training check-in
     - `SENTRY_DSN`: Your Sentry DSN for error monitoring
     - `SENTRY_AUTH_TOKEN`: A Sentry auth token for source map uploads
     - `CLOUDFLARE_DATA_WORKER_URL` and `MATMETRICS_INTERNAL_API_SECRET` for D1-backed preferences and plugin overrides (required for those features)
     - `MATMETRICS_BACKGROUND_EXECUTOR_URL` and `MATMETRICS_BACKGROUND_EXECUTOR_SECRET` when using the Cloudflare Queues executor
   - Set credentials for Production and for Preview if preview deployments need authenticated features. Keep server credentials server-only.

4. **Deploy**:
   - Click "Deploy"
   - Vercel will automatically build and deploy your application

5. **Gate production deployments**:
   - Protect the `main` branch in GitHub, require pull requests, and require the `CI / release-readiness` status check before merging.
   - Set the Vercel Production Branch to `main`. This keeps production deployments on commits that passed the required CI checks.

**Data Storage**: Hosted Vercel Preview and Production deployments do not use local markdown files for session storage. Each user must configure a GitHub repository, and Vercel must have `GITHUB_TOKEN` with access to that repository. The API returns `503` when this persistent backend is unavailable instead of writing to an ephemeral function filesystem. Migrate any existing local `data/` sessions to the configured repository before deploying.

## Project Structure

```text
src/
├── app/                         # Next.js pages and catch-all API dispatcher
├── components/                  # Dashboard, session forms, and reusable UI
├── hooks/                       # Client-side state and data hooks
└── lib/                         # Storage, auth, AI clients, and shared types
api/go/                          # Go HTTP API handlers
go/cmd/matmetrics-cli/           # Go command-line application
internal/                        # Go session, Markdown, storage, and API logic
workers/
├── matmetrics-auth/             # Better Auth, passkeys, and auth email
└── matmetrics-data/             # D1 data API, migrations, and job support
```

The Next.js catch-all route registers API handler modules under `src/app/api/`.
The auth Worker hosts Better Auth and is exposed to the frontend through the
same-origin `/api/auth/*` proxy in the shared API handler. The data Worker owns D1 migrations and serves
the D1-backed data features. Go CLI and API code share session and storage
logic in `internal/`.

For session storage, accounts in `KEIKO_SESSION_CUTOVER_USER_IDS` use Keiko D1
as the primary store and the selected GitHub App repository as the Markdown
backup and rollback source. Other authenticated accounts retain the GitHub
Markdown path. Guest preview data stays in browser storage. Local server
development can use Markdown files under `data/YYYY/MM/`. Hosted Vercel
deployments do not write session data to the ephemeral function filesystem;
see [Deployment](#deployment).

## AI Features

### POST /api/ai/suggest-techniques

Accepts `{ "description": string }` and returns a `suggestions` array plus a
`verificationStatus` value (`verified`, `not_configured`, `unavailable`, or
`not_needed`). The endpoint analyzes the session description and suggests Judo
technique names through Cloudflare AI Gateway with the `dynamic/matmetrics`
model routing. `OPENROUTER_API_KEY` enables optional technique verification.

### POST /api/ai/transform-description

Accepts `{ "description": string, "customPrompt"?: string }` and returns
`transformedDescription` and `fidelityStatus`. It normalizes the text into
prose, using `customPrompt` when supplied or the default prompt otherwise.
When `OPENROUTER_API_KEY` is configured, JEV checks for unsupported factual
details; the status can be `clear`, `flagged`, or `unavailable`. Without the
key, it is `not_checked`. The check only flags possible issues and never blocks
the rewrite.

Both endpoints require `Authorization: Bearer <Better Auth service JWT>`; guest
mode requests receive HTTP 401. A signed-in MatMetrics client obtains a
short-lived service token from Better Auth and sends it as a bearer token via
the [auth header helper](src/lib/auth-session.ts). Both endpoints also require
`CLOUDFLARE_API_TOKEN` in the app environment; `OPENROUTER_API_KEY` enables
optional verification. For a direct request, set `MATMETRICS_SERVICE_JWT` to a
token obtained from an authenticated session. Do not use the test-only
`test-token` outside a test environment.

```bash
export MATMETRICS_ORIGIN=http://localhost:9002
export MATMETRICS_SERVICE_JWT=replace-with-a-short-lived-service-token

curl --fail-with-body "$MATMETRICS_ORIGIN/api/ai/suggest-techniques" \
  -H "Authorization: Bearer $MATMETRICS_SERVICE_JWT" \
  -H "Content-Type: application/json" \
  --data '{"description":"Practiced O-soto-gari entries during randori."}'
```

Example response:

```json
{
  "suggestions": ["O-soto-gari"],
  "verificationStatus": "verified"
}
```

```bash
curl --fail-with-body "$MATMETRICS_ORIGIN/api/ai/transform-description" \
  -H "Authorization: Bearer $MATMETRICS_SERVICE_JWT" \
  -H "Content-Type: application/json" \
  --data '{"description":"Worked on grip fighting and O-soto-gari entries."}'
```

Example response when no fidelity check is configured:

```json
{
  "transformedDescription": "Worked on grip fighting and O-soto-gari entries.",
  "fidelityStatus": "not_checked"
}
```

### Input Limits

API routes enforce UTF-8 byte size limits to prevent oversized requests:

| Limit             | Value | Applied To                                                            |
| ----------------- | ----- | --------------------------------------------------------------------- |
| Request body      | 16 KB | Entire JSON body passed to any AI endpoint                            |
| Description field | 8 KB  | The `description` string in `/api/ai/transform-description`           |
| Custom prompt     | 2 KB  | The optional `customPrompt` string in `/api/ai/transform-description` |

Requests exceeding these limits are rejected before calling the AI provider. `/api/ai/transform-description` returns an `INPUT_TOO_LARGE` error response (HTTP 413); `/api/ai/suggest-techniques` rejects oversized bodies with HTTP 413 and oversized descriptions with HTTP 400.

### Output Constraints

The `/api/ai/transform-description` endpoint enforces strict output formatting: the model returns plain prose only — no title, heading, Markdown syntax, asterisks, emphasis markers, bullet lists, or code fences. The narrative begins immediately without any introductory phrase. No "Overall" conclusion or reflection is appended unless supported by the user's input.

## Contributing

When contributing to MatMetrics, please ensure:

- Code follows the existing style (TypeScript, Tailwind CSS conventions)
- Components are built using Radix UI primitives where applicable
- All changes include appropriate type definitions
- The application maintains the clean, minimalist design aesthetic

Read the [contribution guide](CONTRIBUTING.md) for release and pull request
conventions. Report bugs and request features through
[GitHub Issues](https://github.com/CyanAutomation/matmetrics/issues).

## License

The repository does not currently include a project license file. Contact the
maintainers about licensing. Do not assume permission to reuse or redistribute
the code without a published license.

## Roadmap

Upcoming work is tracked in [nextsteps.md](nextsteps.md).

## Plugin Development

- Plugin onboarding UI baseline: [docs/plugin-ui-contract.md](docs/plugin-ui-contract.md).
- Individual onboarding references live in `plugins/*/README.md`.
