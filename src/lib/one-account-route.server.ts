import { requestDataWorker } from './data-worker-client.server';
import { AuthConfigurationError } from './server-auth-errors';
import { legacyFixtureCanaryId, legacyFixtureConfig, legacyFixtureTransport } from './legacy-history-rehearsal.server';
import type { AuthenticatedPrincipal } from './server-auth-types';

type Mode = 'off' | 'pilot' | 'rollback';
type Environment = Readonly<Record<string, string | undefined>>;

// Only construct this after signature, issuer and audience verification. The
// issuer must be the verifier's configured issuer, never a decoded claim.
type VerifiedRouteIdentity = {
  issuer: string;
  subject: string;
  canonicalId: string;
};

export type MappingCounts = {
  subjectCount: number;
  canonicalCount: number;
  exactCount: number;
  appUserCount: number;
};

type RouteDecision =
  | { kind: 'deny' }
  | { kind: 'route'; application: 'matmetrics' | 'matport'; writer: 'matmetrics' | 'matport'; session: 'matmetrics' | 'matport' };

function exactIssuer(value: string | undefined, environment: Environment): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const local = environment.NODE_ENV === 'test' && url.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(url.hostname);
    return url.origin === value && (url.protocol === 'https:' || local) ? value : null;
  } catch {
    return null;
  }
}

function mappingIsReady(counts: MappingCounts | null | undefined): boolean {
  return counts?.subjectCount === 1 && counts.canonicalCount === 1 &&
    counts.exactCount === 1 && counts.appUserCount === 1;
}

function route(application: 'matmetrics' | 'matport', writer: 'matmetrics' | 'matport', session: 'matmetrics' | 'matport'): RouteDecision {
  return { kind: 'route', application, writer, session };
}

function gateConfig(env: Environment) {
  const mode = (env.MATPORT_ONE_ACCOUNT_GATE_MODE ?? 'off') as Mode;
  const legacy = exactIssuer(env.MATPORT_GATE_LEGACY_ISSUER, env);
  const pilot = exactIssuer(env.MATPORT_GATE_ISSUER, env);
  const enrolled = env.MATPORT_GATE_CANONICAL_ID;
  if (!['off', 'pilot', 'rollback'].includes(mode) || !legacy || !pilot || legacy === pilot ||
      !enrolled || !/^[A-Za-z0-9_-]{1,255}$/.test(enrolled)) return null;
  return { mode, legacy, pilot, enrolled };
}

async function enrolledRoute(
  identity: VerifiedRouteIdentity, operation: 'application' | 'identity-write',
  readMapping: (canonicalId: string) => Promise<MappingCounts>,
  config: NonNullable<ReturnType<typeof gateConfig>>,
): Promise<RouteDecision> {
  try {
    if (!mappingIsReady(await readMapping(identity.canonicalId))) return { kind: 'deny' };
  } catch { return { kind: 'deny' }; }
  if (identity.issuer === config.legacy) {
    return operation === 'identity-write' ? { kind: 'deny' } : route('matmetrics', 'matport', 'matmetrics');
  }
  const application = operation === 'identity-write' || config.mode === 'pilot' ? 'matport' : 'matmetrics';
  return route(application, 'matport', 'matport');
}

/** No new issuer is trusted here. The caller must first verify the session. */
export async function decideOneAccountRoute(
  identity: VerifiedRouteIdentity,
  operation: 'application' | 'identity-write',
  readMapping: (canonicalId: string) => Promise<MappingCounts>,
  env: Environment = process.env,
): Promise<RouteDecision> {
  const config = gateConfig(env);
  if (!config || !identity.subject || identity.subject !== identity.canonicalId) return { kind: 'deny' };
  const { mode, legacy, pilot, enrolled } = config;
  if (identity.issuer !== legacy && identity.issuer !== pilot) return { kind: 'deny' };
  if (mode === 'off') {
    // Once migrated, use rollback mode; off must never hand writes back.
    if (identity.issuer !== legacy || identity.canonicalId === enrolled) return { kind: 'deny' };
    return route('matmetrics', 'matmetrics', 'matmetrics');
  }
  if (identity.canonicalId !== enrolled) {
    return identity.issuer === legacy
      ? route('matmetrics', 'matmetrics', 'matmetrics')
      : { kind: 'deny' };
  }
  // Existing legacy sessions can still read application data. They cannot
  // write a migrated identity; a fresh MatPort session is required.
  return enrolledRoute(identity, operation, readMapping, config);
}

/** Read the mapping from the authenticated app Data Worker, never from a client. */
function readOneAccountMapping(canonicalId: string): Promise<MappingCounts & { rehearsalMode?: string }> {
  return requestDataWorker<MappingCounts>('/v1/identity-route-mapping', {
    method: 'GET', userId: canonicalId,
  });
}

/** Convert a principal returned by the existing verifier into gate evidence. */
function verifiedRouteIdentity(
  principal: AuthenticatedPrincipal,
): VerifiedRouteIdentity | null {
  if (principal.provider !== 'better-auth' || !principal.verifiedIssuer) return null;
  return { issuer: principal.verifiedIssuer, subject: principal.userId, canonicalId: principal.appUserId };
}

async function decideVerifiedRoute(identity: VerifiedRouteIdentity, config: NonNullable<ReturnType<typeof gateConfig>>) {
  if (identity.canonicalId !== config.enrolled || process.env.VERCEL_ENV !== 'preview' ||
      process.env.MATMETRICS_LEGACY_HISTORY_REHEARSAL !== 'enabled') {
    return decideOneAccountRoute(identity, 'application', readOneAccountMapping);
  }
  const origin = `https://${process.env.VERCEL_URL ?? ''}`;
  if (!legacyFixtureTransport(legacyFixtureConfig, legacyFixtureCanaryId, origin)) throw new AuthConfigurationError();
  const mapping = await readOneAccountMapping(identity.canonicalId);
  if (mapping.rehearsalMode !== 'pilot' && mapping.rehearsalMode !== 'rollback') throw new AuthConfigurationError();
  return decideOneAccountRoute(identity, 'application', async () => mapping, {
    ...process.env, MATPORT_ONE_ACCOUNT_GATE_MODE: mapping.rehearsalMode,
  });
}

export async function applyOneAccountRoute(user: AuthenticatedPrincipal): Promise<AuthenticatedPrincipal | null> {
  if ((process.env.MATPORT_ONE_ACCOUNT_GATE_MODE ?? 'off') === 'off') return user;
  const config = gateConfig(process.env);
  const issuer = user.verifiedIssuer;
  if (!config || !issuer || (issuer !== config.legacy && issuer !== config.pilot)) {
    console.error('Invalid MatPort one-account routing configuration');
    throw new AuthConfigurationError();
  }
  const identity = verifiedRouteIdentity(user);
  const decision = identity && await decideVerifiedRoute(identity, config);
  if (!decision || decision.kind === 'deny') return null;
  const { application, writer, session } = decision;
  return { ...user, oneAccountRoute: { application, writer, session } };
}
