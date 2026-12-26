import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { legacyFixtureCanaryId, legacyFixtureConfig, legacyFixtureTransport } from './legacy-history-rehearsal.server';
import { resolveAuthorizedGitHubConfig } from './server-github-authz';
import { listSessionsForConfigWithIssues } from './session-storage';

// Operator-only, read-only readiness for the isolated preview. No session data
// or credentials are returned. The same storage guard applies before any I/O.
export async function legacyHistoryReadiness(request: NextRequest): Promise<Response> {
  const headers = { 'cache-control': 'no-store' };
  const notFound = () => new Response(null, { status: 404, headers });
  const token = process.env.MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN ?? '';
  const supplied = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (request.method !== 'GET' || request.nextUrl.search || !supplied ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(token) ||
      process.env.MATPORT_ONE_ACCOUNT_GATE_MODE !== 'pilot' ||
      !legacyFixtureTransport(legacyFixtureConfig, legacyFixtureCanaryId, request.nextUrl.origin)) return notFound();

  const digest = (value: string) => createHash('sha256').update(value).digest();
  if (!timingSafeEqual(digest(token), digest(supplied))) return notFound();

  try {
    const authorized = await resolveAuthorizedGitHubConfig(legacyFixtureCanaryId, undefined, { allowLegacyHistoryFixture: true });
    const config = authorized.config;
    if (authorized.forbiddenResponse || config?.owner !== legacyFixtureConfig.owner ||
        config.repo !== legacyFixtureConfig.repo || config.branch !== legacyFixtureConfig.branch) {
      return Response.json({ ready: false }, { status: 503, headers });
    }
    const result = await listSessionsForConfigWithIssues(config, {
      userId: legacyFixtureCanaryId, origin: request.nextUrl.origin,
    });
    const ready = result.issues.length === 0 && result.sessions.length === 1 &&
      result.sessions[0].id === 'synthetic-legacy-session-existing';
    return Response.json({ ready }, { status: ready ? 200 : 503, headers });
  } catch {
    return Response.json({ ready: false }, { status: 503, headers });
  }
}
