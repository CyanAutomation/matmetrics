import { createRemoteJWKSet, customFetch, decodeJwt, jwtVerify, type JWTPayload } from 'jose';
import { rehearsalFetch } from './rehearsal-access.server';
import {
  AuthConfigurationError,
  AuthVerificationUnavailableError,
  isRemoteJwksUnavailable,
} from './server-auth-errors';
import type { AuthenticatedPrincipal } from './server-auth-types';

type IssuerEntry = {
  issuer: string;
  jwksUrl: string;
  audience: string;
  pilot: boolean;
  canonicalId?: string;
};

const remoteJwksByUrl = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function requiredBetterAuthConfig(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new AuthConfigurationError();
  return value;
}

function isLoopbackIssuerUrl(url: URL): boolean {
  return process.env.MATMETRICS_E2E_ALLOW_LOCAL_AUTH_ISSUER === 'true' &&
    url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
}

function isValidIssuerUrl(url: URL, configured: string): boolean {
  if (url.origin !== configured) return false;
  if (url.protocol !== 'https:' && !isLoopbackIssuerUrl(url)) return false;
  return url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash;
}

function validateIssuer(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AuthConfigurationError();
  }
  if (!isValidIssuerUrl(url, value)) throw new AuthConfigurationError();
  return value;
}

function isSafeJwksUrl(url: URL): boolean {
  return (url.protocol === 'https:' || isLoopbackIssuerUrl(url)) &&
    !url.username && !url.password && !url.search && !url.hash;
}

function validateJwksUrl(value: string, issuer: string, pilot: boolean): string {
  try {
    const url = new URL(value);
    const issuerUrl = new URL(issuer);
    if (!isSafeJwksUrl(url) ||
        (pilot && (url.origin !== issuerUrl.origin || url.pathname !== '/api/auth/jwks'))) {
      throw new Error();
    }
    return value;
  } catch {
    throw new AuthConfigurationError();
  }
}

function issuerEntries(): IssuerEntry[] {
  const legacyIssuer = validateIssuer(requiredBetterAuthConfig('MATMETRICS_AUTH_ISSUER'));
  const legacyAudience = requiredBetterAuthConfig('MATMETRICS_AUTH_AUDIENCE');
  const legacy: IssuerEntry = {
    issuer: legacyIssuer,
    jwksUrl: validateJwksUrl(requiredBetterAuthConfig('MATMETRICS_AUTH_JWKS_URL'), legacyIssuer, false),
    audience: legacyAudience,
    pilot: false,
  };
  if (legacyAudience !== 'matmetrics-api') throw new AuthConfigurationError();
  const mode = process.env.MATPORT_ONE_ACCOUNT_GATE_MODE ?? 'off';
  if (mode === 'off') return [legacy];
  if (mode !== 'pilot' && mode !== 'rollback') throw new AuthConfigurationError();

  const pilotIssuer = validateIssuer(requiredBetterAuthConfig('MATPORT_GATE_ISSUER'));
  const configuredLegacyIssuer = validateIssuer(requiredBetterAuthConfig('MATPORT_GATE_LEGACY_ISSUER'));
  const canonicalId = requiredBetterAuthConfig('MATPORT_GATE_CANONICAL_ID');
  const pilotJwksUrl = validateJwksUrl(requiredBetterAuthConfig('MATPORT_AUTH_JWKS_URL'), pilotIssuer, true);
  if (legacy.issuer !== configuredLegacyIssuer || legacy.issuer === pilotIssuer ||
      !/^[A-Za-z0-9_-]{1,255}$/.test(canonicalId)) throw new AuthConfigurationError();
  return [legacy, {
    issuer: pilotIssuer,
    jwksUrl: pilotJwksUrl,
    audience: 'matmetrics-api',
    pilot: true,
    canonicalId,
  }];
}

function getBetterAuthJwks(url: string): ReturnType<typeof createRemoteJWKSet> {
  const existing = remoteJwksByUrl.get(url);
  if (existing) return existing;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new AuthConfigurationError();
  }
  const remote = createRemoteJWKSet(parsedUrl, {
    [customFetch]: (target, options) => rehearsalFetch(target, options),
  });
  remoteJwksByUrl.set(url, remote);
  return remote;
}

function selectIssuer(token: string, entries: IssuerEntry[]): IssuerEntry {
  try {
    const issuer = decodeJwt(token).iss;
    if (typeof issuer !== 'string') throw new Error();
    const match = entries.find((entry) => entry.issuer === issuer);
    if (!match) throw new Error();
    return match;
  } catch {
    throw new Error('Better Auth token issuer is not trusted');
  }
}

function hasExactAudience(payload: JWTPayload, expected: string): boolean {
  return typeof payload.aud === 'string'
    ? payload.aud === expected
    : Array.isArray(payload.aud) && payload.aud.length === 1 && payload.aud[0] === expected;
}

export async function verifyBetterAuthToken(
  token: string
): Promise<AuthenticatedPrincipal> {
  const entry = selectIssuer(token, issuerEntries());
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, getBetterAuthJwks(entry.jwksUrl), {
      algorithms: ['EdDSA'],
      issuer: entry.issuer,
      audience: entry.audience,
    }));
  } catch (error) {
    if (isRemoteJwksUnavailable(error)) {
      throw new AuthVerificationUnavailableError();
    }
    throw error;
  }
  const appUserId = payload.appUserId;
  if (
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    typeof appUserId !== 'string' ||
    !appUserId ||
    payload.sub !== appUserId ||
    !hasExactAudience(payload, entry.audience) ||
    (entry.pilot && (payload.sub !== entry.canonicalId || appUserId !== entry.canonicalId))
  ) {
    throw new Error('Better Auth token identity is invalid');
  }

  return {
    userId: payload.sub,
    appUserId,
    provider: 'better-auth',
    email: typeof payload.email === 'string' ? payload.email : null,
    displayName: typeof payload.name === 'string' ? payload.name : null,
    emailVerified: payload.emailVerified === true,
    ...((process.env.MATPORT_ONE_ACCOUNT_GATE_MODE ?? 'off') === 'off'
      ? {}
      : { verifiedIssuer: entry.issuer }),
  };
}
