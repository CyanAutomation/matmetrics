# API contracts and programmatic access

This index describes the API surfaces that exist in this repository and where
their request and response contracts are defined. It is an index into the
current implementation, not a second OpenAPI specification. The route inventory
below is checked against the shared Next.js dispatcher by
[`api-contract-index.test.ts`](../src/app/api/api-contract-index.test.ts).

## Choose the access mode

| Mode | Operations and storage | Programmatic contract |
| --- | --- | --- |
| Guest browser | Preview sessions and guest changes stay in browser storage and the browser's local queue. No session server route accepts guest state. | There is no guest HTTP API. Local UI state, filters, dialogs, and drafts are browser-only. |
| Signed-in MatMetrics app | Same-origin `/api/*` routes authenticate the app user, then use that account's selected GitHub repository, Keiko account, or signed Data Worker service according to the route and account. | Use the app routes only from the authenticated MatMetrics app context. The `matmetrics-api` token is not a Keiko token or a standalone integration credential. |
| Keiko API client | Keiko owns the user-scoped session store and GitHub backup/job API. | The pinned [`openapi.yaml`](../src/lib/keiko-api/openapi.yaml) is the canonical API contract. [`generated.ts`](../src/lib/keiko-api/generated.ts) and [`client.ts`](../src/lib/keiko-api/client.ts) are its generated types and typed server client. |
| Legacy GitHub/Go path | Non-cutover signed-in accounts use GitHub Markdown through the MatMetrics façade; local server development can use Markdown files. Go handlers implement the compatibility backend. | The `/api/go/*` handlers below are internal compatibility paths, not the supported external API boundary. The exact deployed Go-function routing has not been independently checked. |

MatMetrics guest session CRUD, guest search, presentation state, and the offline
queue are browser capabilities. They do not create server data and cannot be
called through the routes in this index. For a signed-in account, the session
backend is account-routed: the configured Keiko cutover account uses Keiko D1
and its selected GitHub App backup; other accounts use the selected GitHub
Markdown repository (or local Markdown in local development). The client cannot
choose another account by supplying an `appUserId`.

## Authentication and account scope

Except for the public recent-release route, the Auth Worker proxy, and the
server-only callbacks noted below, the app routes require:

```http
Authorization: Bearer <MatMetrics app JWT>
```

The server accepts an EdDSA JWT from the configured Better Auth issuer and
audience, verifies it through the configured JWKS, and derives the account from
the verified identity. Missing or invalid credentials return `401`; an
identity that cannot pass the configured one-account routing gate returns
`403`. Authentication verification outages return `503`; invalid auth
configuration returns `500`. Bodies vary by route: most use
`{"error":"..."}`, preference errors also carry a stable `code`, and AI
errors use `{"error":{"code":"...","message":"..."}}`. Do not assume a
single app-wide error envelope.

Legacy GitHub routes may accept `owner`, `repo`, or `branch` for compatibility,
but the server checks the requested repository against that signed-in user's
stored selection. A caller-supplied repository does not change that selection.
Keiko routes use the verified account's GitHub App installation; their
`owner`/`repo` inputs are not an account selector.

For a Keiko-routed request, the intended app path verifies the MatMetrics
bearer and matching Better Auth session cookie in the Node gateway, then calls
the Auth Worker exchange described below. The MatPort issuer handoff, cookie
routing, and one-account writer rules remain covered by the
[identity routing guide](architecture/one-account-matport-gate.md) and the
linked issuer/JWKS contract in [README](../README.md#deployment).

## Keiko exchange access boundary

The `POST /__internal/keiko-token` exchange is intended for the server-side
gateway. Its checked-in caller is the Node gateway in
[`keiko-session-gateway.server.ts`](../src/lib/keiko-session-gateway.server.ts).
The Auth Worker handler checks the trusted `Origin`, requires
`Sec-Fetch-Site: same-origin`, validates JSON and body size, verifies the
MatMetrics bearer and Better Auth session, and matches both identities with
`expectedUserId`. It limits token scopes to the approved list. On success it
returns the short-lived Keiko JWT in JSON as `{token, expiresAt, scopes}` with
`Cache-Control: no-store`.

These checks bind the request to a user session and enforce browser-origin
metadata; the handler does not authenticate a specific server workload. A
caller that can reach the Worker and present matching account credentials and
the required metadata is not distinguished by this handler from the Node
gateway. Deployment ingress or Cloudflare Access restrictions were not
verified here, so this documentation does not prove that every possible caller
is server-side.

The local gateway harness verifies that this Node path consumes the exchange
response, validates the Keiko token, forwards that token to the fixed Keiko
API, omits the app session cookie on that Keiko request, and does not include
the JWT in its application response. That harness covers the intended gateway
path only; it does not establish exclusive access to the exchange or guarantee
that no other caller can receive its JSON response. In this path, the
MatMetrics bearer and session cookie are sent to the Auth Worker, not forwarded
to Keiko.

MatPort's current contract independently records the same boundary: the
exchange returns a service JWT in its own JSON response, has no workload-only
credential check, and its local gateway test does not establish that every
possible caller is server-side. See the [confirmed follow-up proposal in
MatPort #45's API contract](https://github.com/CyanAutomation/matport/blob/f6292c9002b6e4be411068581d79fb6eaa6acaee/docs/api-contract.md#confirmed-follow-up-proposal)
and [MatPort PR #45](https://github.com/CyanAutomation/matport/pull/45).

## MatMetrics same-origin app API

These routes are dispatched by
[`src/app/api/[...path]/route.ts`](../src/app/api/%5B...path%5D/route.ts).
For body fields, validation limits, and response members, follow the linked
handler, schema, or type; those definitions remain authoritative.

| Method | Path | Input | Success response and status | Errors, storage, or side effects |
| --- | --- | --- | --- | --- |
| `POST` | `/api/ai/assess-session` | JSON `description`; optional `notes`, `category`, `effort`, `techniques`, `includeTrainingThemes` ([parser](../src/lib/assess-session-request.ts)) | `200` `{assessment}` | `400` invalid input, `413` oversized body, auth errors, or shared AI errors (`429`, `502`, `503`, `500`) as `{error:{code,message,providerStatus?}}`; model call only, no session write. |
| `POST` | `/api/ai/assess-sessions` | JSON `{sessions:[...]}`; each element uses the single-assessment fields and batch limit ([parser](../src/lib/assess-sessions-request.ts)) | `200` `{assessments:[...]}` | Same AI errors; response count must match input count. Model call only. |
| `POST` | `/api/ai/search-sessions` | JSON `{query,candidates}`; candidates are session summaries validated by [`session-history-search-request.ts`](../src/lib/session-history-search-request.ts) | `200` `{matches:[...]}` | `400` invalid input, `413` oversized body, auth and AI errors; the caller supplies the candidate list, so this route does not read or mutate stored sessions. |
| `POST` | `/api/ai/suggest-techniques` | JSON `{description}`; UTF-8 length and request-body limits in [`ai-request-limits.ts`](../src/lib/ai-request-limits.ts) | `200` `{suggestions,verificationStatus}` | `400` invalid/oversized description, `413` oversized body, auth and AI errors; optional JEV verification may be unavailable. No session write. |
| `POST` | `/api/ai/transform-description` | JSON `{description,customPrompt?}` ([handler](../src/app/api/ai/transform-description/handler.ts)) | `200` `{transformedDescription,fidelityStatus}` | `400` invalid input, `413` oversized body, auth and AI errors. AI result only; the client decides whether to save it. |
| `GET` | `/api/background-jobs/{id}` | Job ID path parameter | `200` legacy or Keiko job object ([types](../src/lib/background-jobs.ts), [OpenAPI](../src/lib/keiko-api/openapi.yaml)); `404` if missing | Auth errors, upstream `4xx`/`5xx`; lookup is scoped to the verified user and does not mutate the job. Legacy jobs use the Data Worker; cutover jobs use Keiko. |
| `POST` | `/api/github/health` | Legacy: `{owner,repo,branch?}`; Keiko: `{branch?}` ([validation](../src/lib/github-route-helpers.ts), [Keiko validation](../src/lib/github-keiko-route.server.ts)) | `202` queued job for both account paths | `400` bad input, auth/account errors, `409` no Keiko installation, `503` unavailable service, or route/upstream errors. Queues a connection check; poll the returned job instead of blindly repeating a timed-out request. |
| `GET` | `/api/github/installation` | No body | `200` connection state. Legacy response is `{cutover:false,connected:false,installation:null}`; Keiko response adds `cutover:true` to the installation status. | Auth errors; Keiko response validation can return `502`. Read-only. |
| `POST` | `/api/github/installation` | No caller body | Keiko `201` one-time installation URL and expiry | Auth errors; `404` when the account is not Keiko-routed; Keiko validation, scope, rate-limit, or service errors. Starts a user-bound GitHub App installation. |
| `DELETE` | `/api/github/installation` | No body | Keiko `204` | Auth errors; `404` when the account is not Keiko-routed; Keiko scope, rate-limit, or service errors. Revokes the account's Keiko backup connection. |
| `POST` | `/api/github/log-doctor` | Legacy: `{owner,repo,branch?}`; Keiko: `{branch?}` | `202` `{id,type,status,attempts,createdAt,updatedAt,...}` | `400` invalid config, auth/account errors, `503` unavailable queue/service, other upstream errors. Queues a selected-repository scan; poll `/api/background-jobs/{id}`. |
| `POST` | `/api/github/log-doctor/fix` | `{owner,repo,branch?,mode?,paths,options?,confirmApply?}` ([Zod schema](../src/lib/validators/log-doctor-schema.ts)); `mode` is `dry-run` or `apply`; apply requires confirmation and is limited to 25 files | Legacy Go `200` result; Keiko `202` job | `400` schema/confirmation failure, auth errors, `503` legacy GitHub setup failure, or upstream errors. Legacy fields are translated; Keiko uses its selected installation. Apply changes Markdown; preview does not. |
| `POST` | `/api/github/sync-all` | Legacy `{owner,repo,branch?}`; Keiko `{}`; legacy config validation in [helper](../src/lib/github-route-helpers.ts), Keiko config is server-owned | Legacy `200` result; Keiko `202` job | `400` invalid config, auth errors, `409` no Keiko installation, `500` legacy sync failure, or upstream errors. Reconciles sessions to the selected GitHub backup. Check the result/job before retrying. |
| `POST` | `/api/github/validate` | Legacy `{owner,repo,branch?}`; Keiko `{branch?}` | Legacy `200` validation result or `401` when GitHub credentials are rejected; Keiko `202` health job | `400` invalid config, auth/account errors, `503` unavailable configuration, or upstream errors. Despite the legacy name, Keiko mode queues the same health check as `/api/github/health`. |
| `POST` | `/api/internal/background-jobs/execute` | Internal worker callback using [`BackgroundJobRequest`](../src/lib/background-jobs.ts) and a server secret | `200` job result | `400` invalid body/job, `401` bad internal authorization, `500` missing executor configuration, `503` execution failure. Internal callback only; not a user or agent endpoint. |
| `POST` | `/api/plugins/create` | Body ignored | None; authenticated calls return `403` `{error,code:'PLUGIN_ROUTE_DISABLED',...}` | Deliberately disabled for standard UI and end-user workflows; no plugin is created. |
| `GET` | `/api/plugins/discovered-dashboard-tabs` | No body | `200` `{extensions:[...]}` | Auth errors or `500`; derived enabled dashboard presentation metadata, no persisted mutation. |
| `GET` | `/api/plugins/list` | No body | `200` or `206` `{plugins,maturityDebug,...contract fields}` | Auth errors or `500`; discovery/validation may be partial (`206`). Returns local project manifests and the caller's enabled overrides. |
| `POST` | `/api/plugins/toggle` | JSON `{id,enabled,confirm:true,confirmOverwrite:true}` ([handler](../src/app/api/plugins/toggle/api-handler.ts)) | `200` `{persisted:true,manifest,...validation fields}` | `400` invalid ID/manifest, `404` unknown plugin, `409` confirmation required, auth errors, or `500`. Persists an enabled override for the authenticated user in the Data Worker. |
| `POST` | `/api/plugins/update` | Body ignored | None; authenticated calls return `403` `{error,code:'PLUGIN_ROUTE_DISABLED',...}` | Deliberately disabled; no plugin update occurs. |
| `POST` | `/api/plugins/validate` | No body is read | `200` or `206` `{plugins:[...],...validation fields}` | Auth errors or `500`; dry-run validation, no project files or user state are written. |
| `GET` | `/api/preferences` | No body | `200` `{preferences,revision}` | Auth errors; Data Worker errors use `{error,code}` and may return `409`, `429`, `500`, or `503`. Reads the authenticated user's D1 preferences. |
| `PUT` | `/api/preferences` | JSON `{preferences:object,revision:non-negative integer}` ([handler](../src/app/api/preferences/api-handler.ts)) | `200` updated `{preferences,revision}` | `400` invalid payload; `409` revision conflict; auth or Data Worker errors. Compare-and-set write; on `409`, GET and reconcile before submitting again. |
| `GET` | `/api/releases/recent` | Optional `If-None-Match` | `200` `{currentVersion,releases}` (up to three) or `304` | Public cached read; `500` `{error,details}`. No side effect. |
| `POST` | `/api/sessions/create` | Session JSON ([`JudoSession`](../src/lib/types.ts)); create may omit `id`; optional legacy `gitHubConfig`; optional `Idempotency-Key` ([key format](../src/lib/keiko-api/idempotency.ts)) | `201` session; Keiko facade adds `keikoRevision` | `400` validation/key error, `409` conflict/key reuse, `428` missing Keiko idempotency key, `503` Keiko create disabled/unavailable, auth/account errors, or `500`. Writes to the account's selected store; Keiko retries require the same key and payload. |
| `GET` | `/api/sessions/create-mode` | No body | `200` `{mode:'legacy, keiko-idempotent, or keiko-unavailable'}` | Auth errors. Server-derived routing hint, `private, no-store`; it is not a client override. |
| `GET` | `/api/sessions/list` | Filters `from`, `to`, `category`, `effort`; legacy compatibility also reads `owner`, `repo`, `branch`; legacy `force=1`; optional `If-None-Match` | `200` `{sessions,issues}` or `304`; Keiko facade gathers its cursor pages and returns the combined list | `400` bad path/query where applicable, `403` repository mismatch, auth errors, `502` invalid/oversized Keiko list, `503` storage unavailable, or `500`. Read-only; legacy responses use private ETag revalidation. |
| `GET` | `/api/sessions/{id}` | Session ID path; legacy may include `owner`, `repo`, `branch` query | `200` session; Keiko facade adds `keikoRevision` | `404` missing record; `403` repository mismatch; auth errors, `503` service unavailable, or `500`. Read-only. |
| `PUT` | `/api/sessions/{id}` | Full session JSON; optional matching body `id`; optional legacy `gitHubConfig`; Keiko requires `If-Match` | `200` updated session; Keiko facade adds `keikoRevision` and preserves `ETag` | `400` invalid body/ID mismatch, `404` missing record, `409` legacy revision/duplicate conflict, `412` stale Keiko revision, `428` missing Keiko `If-Match`, auth/account errors, `503` or `500`. Re-read after conflict; do not retry with a newer revision without reconciling. |
| `DELETE` | `/api/sessions/{id}` | Session ID path; optional JSON `gitHubConfig` and legacy `revisionSha`; Keiko requires `If-Match` | Legacy `200` `{message:'Session deleted'}`; Keiko `204` | `400` invalid optional body, `404` missing record, `409` legacy revision/duplicate conflict, `412` stale Keiko revision, `428` missing Keiko `If-Match`, auth/account errors, `503` or `500`. This is destructive; fetch and reconcile the current revision before retrying. |
| `GET` | `/api/internal/legacy-history-rehearsal/ready` | No body; reserved synthetic canary plus operator-only bearer. The named isolated Preview requires `MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME` and `MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG`; see the [Preview-origin contract](architecture/legacy-history-preview-origin.md). | `200` `{ready:boolean}` | `404` outside the guarded Preview/canary boundary; `503` fixture unavailable. Rehearsal-only, not a supported API. |
| `POST` | `/api/video-library/check-links` | JSON `{sessionIds?:string[],gitHubConfig?}`; at most 50 distinct IDs are selected and at most 100 matching sessions are processed ([handler](../src/app/api/video-library/check-links/api-handler.ts)) | `200` `{results,processedCount,truncated}`; each status is `reachable`, `broken`, `disallowed_domain`, or `check_failed` | Auth/repository errors or `500`. Read-only against sessions; makes bounded safe network requests to video URLs and checks redirects/hostnames against safety rules and the user's allowed domains. |

`OPTIONS` returns `204` with the route's `Allow` header. `HEAD` uses the `GET`
handler and removes the body. Unsupported methods return `405` with `Allow`;
unknown app paths return `404` `{error:'Not found'}`. These dispatcher
responses are separate from handler-specific errors.

## Keiko's versioned API

For direct, typed operation contracts use the pinned OpenAPI file and generated
types rather than reconstructing schemas from the app façade. The snapshot pin
and hash are recorded in [`metadata.ts`](../src/lib/keiko-api/metadata.ts).
CI verifies the pin and generated client with `npm run keiko-api:check`.

| Method and path | Scope | Inputs and success | Status codes | Side effect / retry notes |
| --- | --- | --- | --- | --- |
| `GET /healthz`, `GET /readyz` | None | Liveness `200`; readiness `200` or `503` | `/healthz`: `200` or default; `/readyz`: `200`, `503`, or default | Service probes only. |
| `GET /v1/sessions` | `sessions:read` | `from`, `to`, `category`, `effort`, `limit` (default 50, max 100), opaque `cursor`; `{data:[{session,revision}],pagination:{nextCursor,hasMore}}` | `200`, `400`, `401`, `403`, `429`, `503`, default | Stable date-descending, ID-descending keyset pagination. Pass `nextCursor` unchanged; `null` means final page. |
| `POST /v1/sessions` | `sessions:write` | Session fields; `id` optional. `{data:{session,revision}}` plus `ETag` | `201`, `400`, `401`, `403`, `409`, `413`, `415`, `429`, `503`, default | Optional `Idempotency-Key` (1–128 ASCII `[A-Za-z0-9._~-]`) is user-scoped and retained indefinitely. Reuse only for the same validated payload; changed payload returns `409 idempotency_key_reuse`. |
| `GET /v1/sessions/{id}` | `sessions:read` | ID path and optional `If-None-Match`; record plus `ETag`, or empty `304` | `200`, `304`, `400`, `401`, `403`, `404`, `429`, `503`, default | User-scoped conditional read. |
| `PUT /v1/sessions/{id}` | `sessions:write` | Full update session fields; required current `If-Match`; updated record plus `ETag` | `200`, `400`, `401`, `403`, `404`, `412`, `428`, `429`, `503`, default | Optimistic concurrency. `412` means stale ETag; `428` means missing `If-Match`. Re-read and reconcile, do not blindly replay. |
| `DELETE /v1/sessions/{id}` | `sessions:write` | Required current `If-Match`; empty `204` | `204`, `400`, `401`, `403`, `404`, `412`, `428`, `429`, `503`, default | Optimistic-concurrency delete. `412`/`428` as above. |
| `GET /v1/analytics/summary` | `sessions:read` | Summary of the caller's sessions and backup status | `200`, `401`, `403`, `429`, `503`, default | Read-only. |
| `GET /v1/backups/status` | `backups:read` | Selected repository and pending/last-sync status | `200`, `401`, `403`, `429`, `503`, default | Read-only, caller-scoped. |
| `GET /v1/backups/github-installation` | `backups:read` | Connection metadata, no installation token | `200`, `401`, `403`, `429`, `503`, default | Read-only. |
| `POST /v1/backups/github-installation` | `backups:write` | JSON `{}`; one-time user-bound installation URL and expiry | `201`, `400`, `401`, `403`, `413`, `429`, `503`, default | Starts the account's GitHub App install flow. The callback is GitHub-driven. |
| `DELETE /v1/backups/github-installation` | `backups:write` | No body; empty `204` | `204`, `401`, `403`, `429`, `503`, default | Revokes the connection. |
| `GET /v1/backups/github-installation/callback` | None (one-time `state`) | Query `state`, `installation_id`; generic result redirect | `302` | GitHub redirect only; `state` comes from the authenticated installation start flow. |
| `POST /v1/github/health` | `github:read` | `{branch?}`; operation job | `202`, `400`, `401`, `403`, `409`, `413`, `429`, `503`, default | Queues selected-repository health check. |
| `POST /v1/github/sync-all` | `github:write` | `{}`; operation job | `202`, `400`, `401`, `403`, `409`, `413`, `429`, `503`, default | Queues full D1-to-Markdown reconciliation. |
| `POST /v1/github/log-doctor` | `github:read` | `{branch?}`; operation job | `202`, `400`, `401`, `403`, `409`, `413`, `429`, `503`, default | Queues selected repository scan. |
| `POST /v1/github/log-doctor/fix` | `github:write` | `{mode,paths,branch?,confirmApply?,options?}`; operation job | `202`, `400`, `401`, `403`, `409`, `413`, `429`, `503`, default | `dry-run` previews; `apply` requires `confirmApply:true`, is limited to 25 safe session Markdown paths, and writes to the selected backup. |
| `GET /v1/github/jobs/{jobId}` | `github:read` | Caller-owned job with status and optional result/error | `200`, `401`, `403`, `404`, `429`, `503`, default | Poll the returned ID before deciding whether a timed-out queue request should be repeated. |
| `POST /mcp` | `sessions:read` | MCP JSON-RPC protocol response | `200`, `401`, `403`, `429`, `503`, default | Read-only `list_sessions`, `get_session`, and `get_training_summary`. |

For both create and update, `date`, `techniques`, `effort` (integer 1–5), and
`category` (`Technical`, `Randori`, `Shiai`, `Cardio`, or `S&C`) are required.
`description`, `notes`, `duration` (non-negative minutes), and an absolute
HTTP(S) `videoUrl` are optional. IDs may contain only letters, digits,
underscores, and hyphens; Keiko creates a missing ID. Video URLs with embedded
credentials or private/internal hosts are rejected. The OpenAPI file contains
the precise field constraints and response schemas.

Authenticated Keiko API routes use a short-lived EdDSA bearer JWT for audience
`keiko-dojo-api`; `/healthz`, `/readyz`, and the one-time GitHub callback are
the documented unauthenticated exceptions. For authenticated routes, `sub`
and `appUserId` must match the verified account, and the token must include the
route's scope. Client IDs and repository names do not select a user's account.
OpenAPI declares endpoint-specific status codes; the
common error shape is
`{"error":{"code":"...","message":"..."},"requestId":"..."}` and
responses carry `X-Request-Id`. `429` includes `Retry-After`. Validation,
authentication/scope, conflict, missing-precondition, not-found, and service
errors retain their documented status. Retry only when the OpenAPI operation
and response semantics permit it.

Example list request and sanitized result:

```http
GET /v1/sessions?from=2030-01-01&limit=2 HTTP/1.1
Authorization: Bearer <short-lived-sessions-read-token>
```

```json
{
  "data": [
    {
      "session": {
        "id": "session-example-1",
        "date": "2030-01-15",
        "techniques": ["O-soto-gari"],
        "effort": 3,
        "category": "Technical"
      },
      "revision": 1
    }
  ],
  "pagination": { "nextCursor": null, "hasMore": false }
}
```

For updates, use the exact `ETag` received for that item as `If-Match`. A
sanitized conflict shape is:

```json
{
  "error": { "code": "revision_conflict", "message": "The session changed." },
  "requestId": "request-example-1"
}
```

These examples use synthetic values. The OpenAPI file defines the exact
required fields, validation constraints, endpoint-specific responses, and error
codes.

## Internal compatibility and service contracts

The Go Functions in `api/go/` are legacy backend handlers called by the
authenticated Node façade for non-cutover accounts. Their routes and input
shapes are:

| Method and path | Input | Response and errors |
| --- | --- | --- |
| `GET /api/go/sessions/list` | `owner`, `repo`, optional `branch`, optional `force=1` query; `If-None-Match` | `200` `JudoSession[]`, `304`, or Go `{error}` with `400`/`401`/`500`. |
| `POST /api/go/sessions/create` | `{session:JudoSession,config:GitHubConfig}` | `201` session; `{error}` with `400`/`401`/`409`/`500`. |
| `GET /api/go/sessions/get` | `id`, `owner`, `repo`, optional `branch` query | `200` session; `{error}` with `400`/`401`/`404`/`500`. |
| `PUT /api/go/sessions/update` | `{session:JudoSession,config:GitHubConfig}` | `200` session; `{error}` with `400`/`401`/`409`/`500`. |
| `DELETE /api/go/sessions/delete` | `{id,revisionSha?,config:GitHubConfig}` | `200` `{message:'Session deleted'}`; `{error}` with `400`/`401`/`409`/`500`. |
| `POST /api/go/github/validate` | `GitHubConfig` | `200` validation result or `401` for rejected GitHub credentials; `{success:false,message}` on errors. |
| `POST /api/go/github/sync-all` | `GitHubConfig` | `200` sync result or `500`; `{success:false,message}` on errors. |
| `POST /api/go/github/log-doctor` | `GitHubConfig` | `200` scan result; `{success:false,message}` on errors. |
| `POST /api/go/github/log-doctor/fix` | `{owner,repo,branch?,mode,paths,options,confirmApply}` | `200` fix result; `{success:false,message}` with `400`/`401`/`500`. Apply mode requires confirmation. |

These Go routes check the MatMetrics bearer, but repository selection and
account-to-repository matching are enforced by the Node façade before proxying.
Do not call them directly as a public API: direct calls do not pass through
that façade check. The repository source confirms the Go Functions, but hosted
availability and routing are not established by this audit. Session field and
validation parity is covered by [`go-contract.md`](go-contract.md) and the
shared validation fixtures.

The Data Worker contracts under `workers/matmetrics-data/src/index.ts` are
server-to-server routes signed with the internal per-user request signature:
`GET`/`PUT /v1/preferences`, `POST /v1/background-jobs`, and
`GET /v1/background-jobs/{id}`. The signed user ID comes from the verified app
principal; the preferences write uses `{preferences,revision}` compare-and-set;
background jobs use the cross-language [`background-jobs.ts`](../src/lib/background-jobs.ts)
contract. These Worker routes are not browser or agent endpoints. The Auth
Worker's `/api/auth/*` surface is Better Auth identity/session management; its
passkey flows and one-account handoff are not MatMetrics domain API operations.
The Keiko token exchange is intended for the Node gateway and has the boundary
described above. Keep the `/api/auth/*` alias and the existing passkey/MatPort
handoff boundary intact. The separate
`/api/internal/passkey-rehearsal` page/client and its proxied phase operations
are a synthetic, time-bounded rehearsal surface guarded by an exact origin and
Cloudflare Access; they are not an activation or production API. See the
[rehearsal route notes](architecture/passkey-rehearsal-route.md).

## Confirmed gaps for separate proposals

Before any production pilot, a separately scoped service-to-service
authentication and response-boundary review is required. It must decide how
the exchange authenticates the intended workload and how a successful token
response is restricted to that gateway, then verify the boundary in an
isolated hosted rehearsal. The current route checks and local gateway harness
do not establish that boundary. This work is not implemented here; see the
confirmed proposal in [MatPort #45's API contract](https://github.com/CyanAutomation/matport/blob/f6292c9002b6e4be411068581d79fb6eaa6acaee/docs/api-contract.md#confirmed-follow-up-proposal).

This repository does not provide a user-operated or approved-agent credential
grant for calling the app API or Keiko API outside the authenticated MatMetrics
app flow. The checked-in Node gateway path requires the verified MatMetrics
bearer and matching session cookie, and its local test confirms that its app
response omits the Keiko JWT. Those checks describe that path, not an exclusive
server-side boundary for the exchange endpoint. Guest state is browser local
and has no server API. A separate API-access proposal would need explicit user
consent, per-user scopes, token lifetime and revocation, an audit trail, and an
account ownership model before adding or exposing any credential route. No
such endpoint or behavior is added here.

The plugin create and update routes are also deliberately disabled with `403`.
If programmatic plugin authoring is needed, scope its trust, validation,
provenance, and persistence contract separately rather than using these
disabled routes.
