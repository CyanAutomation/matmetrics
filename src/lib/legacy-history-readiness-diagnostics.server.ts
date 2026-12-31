import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { legacyFixtureCanaryId, legacyFixtureConfig, legacyFixtureTransport } from './legacy-history-rehearsal.server';
import { isConfiguredMatMetricsPreviewOrigin } from './rehearsal-vercel-preview-origin.mjs';

type Environment = Readonly<Record<string, string | undefined>>;
type GuardRejection =
  | 'request_invalid'
  | 'operator_unconfigured'
  | 'operator_rejected'
  | 'preview_environment'
  | 'origin_mismatch'
  | 'origin_mismatch_host_matches'
  | 'rehearsal_disabled'
  | 'rehearsal_expiry'
  | 'rehearsal_unavailable';
type Diagnostic = GuardRejection | 'authorization_unavailable' | 'history_unavailable' | 'storage_error';
const diagnostics = new Set<Diagnostic>([
  'request_invalid', 'operator_unconfigured', 'operator_rejected', 'preview_environment',
  'origin_mismatch', 'origin_mismatch_host_matches', 'rehearsal_disabled', 'rehearsal_expiry', 'rehearsal_unavailable', 'authorization_unavailable',
  'history_unavailable', 'storage_error',
]);

const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/;
const digest = (value: string) => createHash('sha256').update(value).digest();

function operatorRejection(headers: Headers, env: Environment): GuardRejection | undefined {
  const supplied = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(headers.get('authorization') ?? '')?.[1];
  const token = env.MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN ?? '';
  if (!tokenPattern.test(token)) return 'operator_unconfigured';
  if (!supplied || !timingSafeEqual(digest(token), digest(supplied))) return 'operator_rejected';
}

function withinRehearsalWindow(value: string | undefined, now: number): boolean {
  const expires = Date.parse(value ?? '');
  return Number.isFinite(expires) && expires > now && expires - now <= 30 * 60_000;
}

function rehearsalRejection(origin: string, env: Environment, now: number): GuardRejection {
  if (env.VERCEL !== '1' || env.VERCEL_ENV !== 'preview') return 'preview_environment';
  if (!env.VERCEL_URL || origin !== `https://${env.VERCEL_URL}`) return 'origin_mismatch';
  if (env.MATMETRICS_LEGACY_HISTORY_REHEARSAL !== 'enabled' ||
      !['pilot', 'rollback'].includes(env.MATPORT_ONE_ACCOUNT_GATE_MODE ?? '')) return 'rehearsal_disabled';
  if (!withinRehearsalWindow(env.MATMETRICS_LEGACY_HISTORY_EXPIRES_AT, now)) return 'rehearsal_expiry';
  return 'rehearsal_unavailable';
}

// The caller must still return the same opaque 404 for every guard rejection.
export function legacyHistoryReadinessRejection(
  request: Pick<NextRequest, 'method' | 'nextUrl' | 'headers'>,
  env: Environment = process.env,
  now = Date.now(),
): GuardRejection | undefined {
  if (request.method !== 'GET' || request.nextUrl.search) return 'request_invalid';
  const operator = operatorRejection(request.headers, env);
  if (operator) return operator;
  const origin = request.nextUrl.origin;
  if (legacyFixtureTransport(legacyFixtureConfig, legacyFixtureCanaryId, origin, env, now)) return undefined;
  const rejection = rehearsalRejection(origin, env, now);
  if (rejection === 'origin_mismatch' && env.VERCEL_URL && request.headers.get('host') === env.VERCEL_URL) {
    return 'origin_mismatch_host_matches';
  }
  return rejection;
}

// Never log request headers, URLs, token values, environment values, or errors.
// Require an explicitly enabled, active, named MatPort Preview rehearsal.
export function reportLegacyHistoryReadiness(
  category: Diagnostic,
  env: Environment = process.env,
  now = Date.now(),
  emit: (message: string) => void = message => console.warn(message),
): void {
  if (!diagnostics.has(category) || env.MATMETRICS_LEGACY_HISTORY_DIAGNOSTICS !== 'enabled' ||
      env.VERCEL !== '1' || env.VERCEL_ENV !== 'preview' ||
      !/^matport-gate-\d{8}-\d{4}$/.test(env.MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME ?? '') ||
      !env.VERCEL_URL) return;
  if (!withinRehearsalWindow(env.MATMETRICS_LEGACY_HISTORY_DIAGNOSTICS_EXPIRES_AT, now)) return;
  const origin = `https://${env.VERCEL_URL}`;
  if (!isConfiguredMatMetricsPreviewOrigin(origin, env)) return;
  emit(`[legacy-history-readiness] ${category}`);
}
