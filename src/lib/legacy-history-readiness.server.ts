import type { NextRequest } from 'next/server';
import { legacyFixtureCanaryId, legacyFixtureConfig } from './legacy-history-rehearsal.server';
import { legacyHistoryReadinessRejection, reportLegacyHistoryReadiness } from './legacy-history-readiness-diagnostics.server';
import { resolveAuthorizedGitHubConfig } from './server-github-authz';
import { listSessionsForConfigWithIssues } from './session-storage';

// Operator-only, read-only readiness for the isolated preview. No session data
// or credentials are returned. The same storage guard applies before any I/O.
export async function legacyHistoryReadiness(request: NextRequest): Promise<Response> {
  const headers = { 'cache-control': 'no-store' };
  const notFound = () => new Response(null, { status: 404, headers });
  const rejection = legacyHistoryReadinessRejection(request);
  if (rejection) {
    reportLegacyHistoryReadiness(rejection);
    return notFound();
  }

  try {
    const authorized = await resolveAuthorizedGitHubConfig(legacyFixtureCanaryId, undefined, { allowLegacyHistoryFixture: true });
    const config = authorized.config;
    if (authorized.forbiddenResponse || config?.owner !== legacyFixtureConfig.owner ||
        config.repo !== legacyFixtureConfig.repo || config.branch !== legacyFixtureConfig.branch) {
      reportLegacyHistoryReadiness('authorization_unavailable');
      return Response.json({ ready: false }, { status: 503, headers });
    }
    const result = await listSessionsForConfigWithIssues(config, {
      userId: legacyFixtureCanaryId, origin: request.nextUrl.origin,
    });
    const ready = result.issues.length === 0 && result.sessions.length === 1 &&
      result.sessions[0].id === 'synthetic-legacy-session-existing';
    if (!ready) reportLegacyHistoryReadiness('history_unavailable');
    return Response.json({ ready }, { status: ready ? 200 : 503, headers });
  } catch {
    reportLegacyHistoryReadiness('storage_error');
    return Response.json({ ready: false }, { status: 503, headers });
  }
}
