import { legacyFixtureCanaryId, legacyFixtureConfig, legacyFixtureTransport } from './legacy-history-rehearsal.server';

// Vercel assigns a unique URL to each preview. Resolve it at runtime only for
// the same expiring, isolated rehearsal that permits the synthetic fixture.
export function authFrontendOrigin(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const configured = env.MATMETRICS_AUTH_FRONTEND_ORIGIN?.trim();
  if (configured) return configured;
  if (!env.VERCEL_URL) return undefined;
  const origin = `https://${env.VERCEL_URL}`;
  return legacyFixtureTransport(legacyFixtureConfig, legacyFixtureCanaryId, origin, env) ? origin : undefined;
}
