import { createRemoteJWKSet, customFetch, jwtVerify, type JWTPayload } from 'jose';
import { rehearsalFetch } from './rehearsal-access.server';
import { authFrontendOrigin } from './rehearsal-frontend-origin.server';
import { NextRequest, NextResponse } from 'next/server';
import type { AuthenticatedPrincipal } from './server-auth-types';
import { isKeikoRevision, type SessionSnapshot } from './keiko-session-revision';
import {
  createKeikoApiClient,
  type KeikoCreateSession,
  type KeikoResponse,
  type KeikoSessionListQuery,
  type KeikoUpdateSession,
} from './keiko-api/client';
import type { components } from './keiko-api/generated';
import { isValidIdempotencyKey } from './keiko-api/idempotency';

const KEIKO_AUDIENCE = 'keiko-dojo-api';
const LEGACY_SESSION_COOKIE_NAMES = [
  '__Secure-better-auth.session_token',
  'better-auth.session_token',
] as const;
const PILOT_SESSION_COOKIE_NAMES = [
  '__Secure-matport.session_token',
  'matport.session_token',
] as const;
const ALLOWED_SCOPES = new Set([
  'sessions:read',
  'sessions:write',
  'backups:read',
  'backups:write',
  'backups:restore',
  'github:read',
  'github:write',
]);

type KeikoOperation = {
  path: string;
  query?: URLSearchParams;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  scope: string | string[];
  body?: unknown;
  ifMatch?: string;
  idempotencyKey?: string;
};

class GatewayError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const cachedJwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function fail(status: number, message: string): never {
  throw new GatewayError(status, message);
}

function exactOrigin(): string {
  const configured = authFrontendOrigin();
  if (!configured) fail(503, 'Session authentication is unavailable');
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    fail(503, 'Session authentication is unavailable');
  }
  if (
    url.origin !== configured ||
    (url.protocol !== 'https:' &&
      !(process.env.NODE_ENV !== 'production' && url.hostname === 'localhost' && url.protocol === 'http:'))
  ) {
    fail(503, 'Session authentication is unavailable');
  }
  return configured;
}

function isLocalAuthHttp(url: URL): boolean {
  const localRuntime = process.env.NODE_ENV !== 'production' ||
    process.env.MATMETRICS_E2E_ALLOW_LOCAL_AUTH_ISSUER === 'true';
  return localRuntime && url.protocol === 'http:' && isLoopbackHost(url.hostname);
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

function hasSafeUrlShape(url: URL): boolean {
  return !url.username && !url.password && !url.search && !url.hash &&
    (url.pathname === '/' || url.pathname === '');
}

function isExpectedWorkerHost(url: URL, hostConfig: string): boolean {
  const expectedWorkerHost = process.env[hostConfig]?.trim().toLowerCase();
  if (!expectedWorkerHost || url.hostname !== expectedWorkerHost || url.port !== '') return false;
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+workers\.dev$/.test(expectedWorkerHost);
}

function isAllowedBaseUrl(url: URL, allowedWorker: boolean, hostConfig: string): boolean {
  const localHttp = isLocalAuthHttp(url);
  if (url.protocol !== 'https:' && !localHttp) return false;
  if (!hasSafeUrlShape(url)) return false;
  return !allowedWorker || localHttp || isExpectedWorkerHost(url, hostConfig);
}

function validatedBaseUrl(name: string, allowedWorker: boolean, hostConfig = 'CLOUDFLARE_AUTH_WORKER_HOST'): URL {
  const value = process.env[name]?.trim();
  if (!value) fail(503, 'Session service is unavailable');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail(503, 'Session service is unavailable');
  }
  if (!isAllowedBaseUrl(url, allowedWorker, hostConfig)) {
    fail(503, 'Session service is unavailable');
  }
  return url;
}

function sessionCookieRoute(name: string): 'legacy' | 'matport' | null {
  if ((LEGACY_SESSION_COOKIE_NAMES as readonly string[]).includes(name)) return 'legacy';
  if ((PILOT_SESSION_COOKIE_NAMES as readonly string[]).includes(name)) return 'matport';
  return null;
}

function sessionCookieValue(trimmed: string): string {
  const separator = trimmed.indexOf('=');
  if (separator <= 0) return '';
  const name = trimmed.slice(0, separator).trim();
  const value = trimmed.slice(separator + 1).trim();
  if (!value || value.length > 2048 || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z%]+$/.test(value)) {
    fail(401, 'A valid session is required');
  }
  return `${name}=${value}`;
}

type RoutedSessionCookie = { route: 'legacy' | 'matport'; raw: string };

function recognizedSessionCookies(raw: string): RoutedSessionCookie[] {
  const matches: RoutedSessionCookie[] = [];
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    const separator = trimmed.indexOf('=');
    if (separator <= 0) continue;
    const route = sessionCookieRoute(trimmed.slice(0, separator).trim());
    if (route) matches.push({ route, raw: trimmed });
  }
  return matches;
}

function sessionCookieHeader(request: NextRequest, user: AuthenticatedPrincipal): string {
  const raw = request.headers.get('cookie');
  if (!raw || raw.length > 4096 || raw.includes(',')) {
    fail(401, 'A valid session is required');
  }
  const selectedRoute = user.oneAccountRoute?.session === 'matport' ? 'matport' : 'legacy';
  const matches = recognizedSessionCookies(raw);
  if (matches.length !== 1 || matches[0]?.route !== selectedRoute) {
    fail(401, 'A valid session is required');
  }
  return sessionCookieValue(matches[0]!.raw);
}

function verifiedMatmetricsBearerHeader(request: NextRequest): string {
  const authorization = request.headers.get('authorization');
  const match = authorization && /^Bearer ([^\s]{1,16384})$/i.exec(authorization.trim());
  if (!match) fail(401, 'Authentication required');
  return `Bearer ${match[1]}`;
}

function requestedScopes(scope: KeikoOperation['scope']): string[] {
  const scopes = Array.isArray(scope) ? scope : [scope];
  if (
    !scopes.length ||
    scopes.length > 5 ||
    new Set(scopes).size !== scopes.length ||
    scopes.some((item) => !ALLOWED_SCOPES.has(item))
  ) {
    fail(500, 'Invalid Keiko operation');
  }
  return [...scopes].sort();
}

function assertSafePath(path: string): void {
  if (!/^\/v1\/(?:sessions(?:\/[A-Za-z0-9_-]{1,100})?|analytics\/summary|backups(?:\/[A-Za-z0-9_-]{1,100}|\/github-installation)?|github\/(?:health|sync-all|log-doctor(?:\/fix)?|jobs\/[A-Za-z0-9_-]{1,100}))$/.test(path)) {
    fail(500, 'Invalid Keiko operation');
  }
}

function safeQuery(query: URLSearchParams | undefined): URLSearchParams {
  const result = new URLSearchParams();
  if (!query) return result;
  const allowed = new Set(['from', 'to', 'category', 'effort', 'limit', 'cursor']);
  for (const [key, value] of query.entries()) {
    if (!allowed.has(key) || value.length > 512 || result.has(key)) {
      fail(500, 'Invalid Keiko operation');
    }
    result.set(key, value);
  }
  return result;
}

function getJwks(url: string) {
  const existing = cachedJwks.get(url);
  if (existing) return existing;
  const remote = createRemoteJWKSet(new URL(url), {
    timeoutDuration: 5000,
    [customFetch]: (target, options) => rehearsalFetch(target, options),
  });
  cachedJwks.set(url, remote);
  return remote;
}

function configuredExchangeIssuer(pilot: boolean): { issuer: string; jwksUrl: string } {
  const issuerName = pilot ? 'MATPORT_GATE_ISSUER' : 'MATMETRICS_AUTH_ISSUER';
  const jwksName = pilot ? 'MATPORT_AUTH_JWKS_URL' : 'MATMETRICS_AUTH_JWKS_URL';
  const issuer = process.env[issuerName]?.trim();
  const jwksUrl = process.env[jwksName]?.trim();
  if (!issuer || !jwksUrl) fail(503, 'Session authentication is unavailable');
  return { issuer, jwksUrl };
}

function isLocalPilotIssuer(url: URL): boolean {
  return process.env.MATMETRICS_E2E_ALLOW_LOCAL_AUTH_ISSUER === 'true' &&
    url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
}

function isCanonicalPilotPrincipal(user: AuthenticatedPrincipal, canonicalId: string, issuer: string): boolean {
  return user.appUserId === canonicalId && user.userId === canonicalId && user.verifiedIssuer === issuer;
}

function parsePilotExchangeUrls(issuer: string, jwksUrl: string): { issuerUrl: URL; jwks: URL } {
  try {
    return { issuerUrl: new URL(issuer), jwks: new URL(jwksUrl) };
  } catch {
    fail(503, 'Session authentication is unavailable');
  }
}

function isValidPilotIssuerUrl(issuerUrl: URL, issuer: string, localPilot: boolean): boolean {
  return issuerUrl.origin === issuer && (issuerUrl.protocol === 'https:' || localPilot);
}

function isValidPilotJwksUrl(jwks: URL, issuer: string, localPilot: boolean): boolean {
  return jwks.origin === issuer && jwks.pathname === '/api/auth/jwks' &&
    (jwks.protocol === 'https:' || localPilot) && !jwks.search && !jwks.hash &&
    !jwks.username && !jwks.password;
}

function validatePilotExchangeIssuer(user: AuthenticatedPrincipal, issuer: string, jwksUrl: string): string {
  const canonicalId = process.env.MATPORT_GATE_CANONICAL_ID?.trim();
  if (!canonicalId || !isCanonicalPilotPrincipal(user, canonicalId, issuer)) {
    fail(503, 'Session authentication is unavailable');
  }
  const { issuerUrl, jwks } = parsePilotExchangeUrls(issuer, jwksUrl);
  const localPilot = isLocalPilotIssuer(issuerUrl);
  if (!isValidPilotIssuerUrl(issuerUrl, issuer, localPilot) || !isValidPilotJwksUrl(jwks, issuer, localPilot)) {
    fail(503, 'Session authentication is unavailable');
  }
  return canonicalId;
}

function exchangeIssuerPair(user: AuthenticatedPrincipal): { issuer: string; jwksUrl: string; canonicalId?: string } {
  const pilot = user.oneAccountRoute?.session === 'matport';
  const { issuer, jwksUrl } = configuredExchangeIssuer(pilot);
  if (user.verifiedIssuer && user.verifiedIssuer !== issuer) fail(503, 'Session authentication is unavailable');
  if (!pilot) return { issuer, jwksUrl };
  return { issuer, jwksUrl, canonicalId: validatePilotExchangeIssuer(user, issuer, jwksUrl) };
}

function validateIssuedTokenPayload(
  payload: JWTPayload,
  userId: string,
  expectedScopes: string[]
): void {
  const scopes = typeof payload.scope === 'string'
    ? payload.scope.split(/\s+/).filter(Boolean).sort()
    : Array.isArray(payload.scope)
      ? payload.scope.filter((value): value is string => typeof value === 'string').sort()
      : [];
  if (
    payload.sub !== userId ||
    payload.appUserId !== userId ||
    !Array.isArray(payload.aud) && payload.aud !== KEIKO_AUDIENCE ||
    Array.isArray(payload.aud) && (payload.aud.length !== 1 || payload.aud[0] !== KEIKO_AUDIENCE) ||
    typeof payload.iat !== 'number' ||
    typeof payload.exp !== 'number' ||
    payload.exp <= payload.iat ||
    payload.exp - payload.iat > 300 ||
    payload.iat > Math.floor(Date.now() / 1000) + 30 ||
    scopes.length !== expectedScopes.length ||
    scopes.some((scope, index) => scope !== expectedScopes[index])
  ) {
    fail(502, 'Session token validation failed');
  }
}

function validatePilotKeikoIdentity(payload: JWTPayload, canonicalId: string | undefined): void {
  if (canonicalId && (payload.sub !== canonicalId || payload.appUserId !== canonicalId)) {
    fail(502, 'Session token validation failed');
  }
}

function exchangeWorker(user: AuthenticatedPrincipal, scopes: string[]): URL {
  if (user.oneAccountRoute?.session !== 'matport') return validatedBaseUrl('CLOUDFLARE_AUTH_WORKER_URL', true);
  if (scopes.length !== 1 || scopes[0] !== 'sessions:read') {
    fail(403, 'This MatPort exchange does not grant the requested scope');
  }
  return validatedBaseUrl('MATPORT_AUTH_WORKER_URL', true, 'MATPORT_AUTH_WORKER_HOST');
}

async function issueKeikoToken(
  request: NextRequest,
  user: AuthenticatedPrincipal,
  scopes: string[]
): Promise<string> {
  const origin = exactOrigin();
  const requestOrigin = request.headers.get('origin');
  const isSameOriginGetWithoutOrigin =
    request.method === 'GET' && requestOrigin === null;
  if (
    (requestOrigin !== origin && !isSameOriginGetWithoutOrigin) ||
    request.headers.get('sec-fetch-site') !== 'same-origin' ||
    request.nextUrl.origin !== origin
  ) {
    fail(403, 'Request origin could not be verified');
  }
  const authorization = verifiedMatmetricsBearerHeader(request);
  const cookie = sessionCookieHeader(request, user);
  const workerUrl = exchangeWorker(user, scopes);
  const endpoint = new URL('/__internal/keiko-token', workerUrl);
  const timeout = AbortSignal.timeout(5000);
  let response: Response;
  try {
    response = await rehearsalFetch(endpoint, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization,
        cookie,
        origin,
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({ expectedUserId: user.appUserId, scopes }),
      redirect: 'error',
      cache: 'no-store',
      signal: timeout,
    });
  } catch {
    fail(503, 'Session authentication is unavailable');
  }
  if (!response.ok) fail(response.status === 401 || response.status === 403 ? response.status : 503, 'Session authentication failed');
  let envelope: unknown;
  try {
    envelope = await response.json();
  } catch {
    fail(502, 'Session token validation failed');
  }
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    !('token' in envelope) ||
    typeof envelope.token !== 'string' ||
    envelope.token.length > 8192 ||
    !('scopes' in envelope) ||
    !Array.isArray(envelope.scopes) ||
    envelope.scopes.length !== scopes.length ||
    envelope.scopes.some((item, index) => item !== scopes[index])
  ) {
    fail(502, 'Session token validation failed');
  }

  const { issuer, jwksUrl, canonicalId } = exchangeIssuerPair(user);
  try {
    const { payload } = await jwtVerify(envelope.token, getJwks(jwksUrl), {
      algorithms: ['EdDSA'],
      issuer,
      audience: KEIKO_AUDIENCE,
      maxTokenAge: '5m',
      clockTolerance: 5,
    });
    validateIssuedTokenPayload(payload, user.appUserId, scopes);
    validatePilotKeikoIdentity(payload, canonicalId);
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    fail(502, 'Session token validation failed');
  }
  return envelope.token;
}

export async function forwardSessionRequestToKeiko(
  request: NextRequest,
  user: AuthenticatedPrincipal,
  operation: KeikoOperation
): Promise<NextResponse> {
  try {
    if (operation.idempotencyKey !== undefined && (
      !isValidIdempotencyKey(operation.idempotencyKey) ||
      operation.method !== 'POST' ||
      operation.path !== '/v1/sessions'
    )) {
      fail(500, 'Invalid Keiko operation');
    }
    assertSafePath(operation.path);
    const scopes = requestedScopes(operation.scope);
    const query = safeQuery(operation.query);
    const token = await issueKeikoToken(request, user, scopes);
    const keikoUrl = validatedBaseUrl('KEIKO_API_BASE_URL', false);
    const target = new URL(operation.path, keikoUrl);
    target.search = query.toString();
    if (target.origin !== keikoUrl.origin) fail(503, 'Session service is unavailable');
    let response: Response;
    let responseBody: Response;
    try {
      const sessionPath = operation.path.match(/^\/v1\/sessions(?:\/([^/]+))?$/);
      if (sessionPath) {
        const client = createKeikoApiClient(keikoUrl.origin, token, rehearsalFetch);
        let result: KeikoResponse | undefined;
        if (!sessionPath[1] && operation.method === 'GET') {
          const typedQuery: Record<string, string | number> = Object.fromEntries(query.entries());
          if (typeof typedQuery.effort === 'string') typedQuery.effort = Number(typedQuery.effort);
          if (typeof typedQuery.limit === 'string') typedQuery.limit = Number(typedQuery.limit);
          result = await client.listSessions(typedQuery as KeikoSessionListQuery);
        } else if (!sessionPath[1] && operation.method === 'POST') {
          result = await client.createSession(
            operation.body as KeikoCreateSession,
            operation.idempotencyKey
          );
        } else if (sessionPath[1]) {
          const id = decodeURIComponent(sessionPath[1]);
          if (operation.method === 'GET') result = await client.getSession(id);
          else if (operation.method === 'PUT') {
            result = await client.updateSession(id, operation.body as KeikoUpdateSession, operation.ifMatch);
          } else if (operation.method === 'DELETE') {
            result = await client.deleteSession(id, operation.ifMatch);
          } else {
            fail(500, 'Invalid Keiko operation');
          }
        } else {
          fail(500, 'Invalid Keiko operation');
        }
        if (!result) fail(500, 'Invalid Keiko operation');
        response = result.response;
        responseBody = result.facadeResponse;
      } else {
        const headers = new Headers({
          accept: 'application/json',
          authorization: `Bearer ${token}`,
        });
        if (operation.body !== undefined) headers.set('content-type', 'application/json');
        if (operation.ifMatch) headers.set('if-match', operation.ifMatch);
        response = await rehearsalFetch(target, {
          method: operation.method,
          headers,
          ...(operation.body === undefined ? {} : { body: JSON.stringify(operation.body) }),
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(10000),
        });
        responseBody = response;
      }
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      fail(503, 'Session service is unavailable');
    }
    const body = await responseBody.text();
    if (body.includes(token)) {
      fail(502, 'Session service returned an invalid response');
    }
    const bodylessStatus = [204, 205, 304].includes(response.status);
    const safeHeaders = new Headers({ 'cache-control': 'no-store' });
    const contentType = response.headers.get('content-type');
    if (!bodylessStatus && contentType) safeHeaders.set('content-type', contentType);
    const etag = response.headers.get('etag');
    const revisionEtag = etag?.match(/^(?:W\/)?("[1-9][0-9]{0,15}(?:-[a-f0-9]{24})?")$/);
    if (revisionEtag) safeHeaders.set('etag', revisionEtag[1]);
    for (const name of ['retry-after', 'x-request-id']) {
      const value = response.headers.get(name);
      if (value && value.length <= 256) safeHeaders.set(name, value);
    }
    const authenticationChallenge = response.headers.get('www-authenticate');
    if (authenticationChallenge?.trim().toLowerCase() === 'bearer') {
      safeHeaders.set('www-authenticate', 'Bearer');
    }
    return new NextResponse(bodylessStatus ? null : body, {
      status: response.status,
      headers: safeHeaders,
    });
  } catch (error) {
    if (error instanceof GatewayError) {
      return NextResponse.json({ error: error.message }, {
        status: error.status,
        headers: { 'cache-control': 'no-store' },
      });
    }
    console.error('keiko_session_gateway_failed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return NextResponse.json({ error: 'Session service is unavailable' }, {
      status: 503,
      headers: { 'cache-control': 'no-store' },
    });
  }
}

export async function keikoSessionRecordResponse(
  response: NextResponse
): Promise<NextResponse> {
  if (!response.ok) return response;
  try {
    const value: unknown = await response.json();
    if (
      !value || typeof value !== 'object' || !('data' in value) ||
      !isSessionRecord(value.data)
    ) {
      return NextResponse.json({ error: 'Session service returned an invalid response' }, {
        status: 502,
        headers: { 'cache-control': 'no-store' },
      });
    }
    const etag = response.headers.get('etag');
    const record = value.data as components['schemas']['SessionRecord'];
    const session = record.session;
    return NextResponse.json({
      ...session,
      keikoRevision: record.revision,
    }, {
      status: response.status,
      headers: {
        'cache-control': 'no-store',
        ...(etag ? { etag } : {}),
      },
    });
  } catch {
    return NextResponse.json({ error: 'Session service returned an invalid response' }, {
      status: 502,
      headers: { 'cache-control': 'no-store' },
    });
  }
}

function isSessionRecord(value: unknown): value is components['schemas']['SessionRecord'] {
  if (!value || typeof value !== 'object' || !('session' in value) || !('revision' in value)) {
    return false;
  }
  const record = value as { session?: unknown; revision?: unknown };
  const session = record.session;
  return Boolean(
    isKeikoRevision(record.revision) && session && typeof session === 'object' &&
    !Array.isArray(session) && 'id' in session && typeof session.id === 'string' &&
    'date' in session && typeof session.date === 'string' &&
    'techniques' in session && Array.isArray(session.techniques) &&
    'effort' in session && typeof session.effort === 'number' &&
    'category' in session && typeof session.category === 'string'
  );
}

export async function listAllKeikoSessions(
  request: NextRequest,
  user: AuthenticatedPrincipal,
  filters: URLSearchParams
): Promise<NextResponse> {
  const sessions: SessionSnapshot[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const query = new URLSearchParams(filters);
    query.set('limit', '100');
    if (cursor) query.set('cursor', cursor);
    const response = await forwardSessionRequestToKeiko(request, user, {
      path: '/v1/sessions',
      query,
      method: 'GET',
      scope: 'sessions:read',
    });
    if (!response.ok) return response;
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      return NextResponse.json({ error: 'Session service returned an invalid response' }, {
        status: 502,
        headers: { 'cache-control': 'no-store' },
      });
    }
    if (
      !value || typeof value !== 'object' || !('data' in value) || !Array.isArray(value.data) ||
      !('pagination' in value) || !value.pagination || typeof value.pagination !== 'object'
    ) {
      return NextResponse.json({ error: 'Session service returned an invalid response' }, {
        status: 502,
        headers: { 'cache-control': 'no-store' },
      });
    }
    const page = value as components['schemas']['SessionListResponse'];
    for (const item of page.data) {
      if (!isSessionRecord(item)) {
        return NextResponse.json({ error: 'Session service returned an invalid response' }, {
          status: 502,
          headers: { 'cache-control': 'no-store' },
        });
      }
      const record = item as components['schemas']['SessionRecord'];
      sessions.push({ ...record.session, keikoRevision: record.revision } as SessionSnapshot);
    }
    const pagination = page.pagination;
    if (pagination.hasMore !== true) {
      return NextResponse.json({ sessions, issues: [] }, {
        status: 200,
        headers: { 'cache-control': 'no-store', vary: 'Authorization' },
      });
    }
    if (typeof pagination.nextCursor !== 'string' || !pagination.nextCursor || pagination.nextCursor.length > 512) {
      return NextResponse.json({ error: 'Session service returned an invalid response' }, {
        status: 502,
        headers: { 'cache-control': 'no-store' },
      });
    }
    cursor = pagination.nextCursor;
  }
  return NextResponse.json({ error: 'Session list exceeds the supported size' }, {
    status: 502,
    headers: { 'cache-control': 'no-store' },
  });
}

export function isKeikoCutoverUser(userId: string): boolean {
  const value = process.env.KEIKO_SESSION_CUTOVER_USER_IDS;
  if (!value) return false;
  return value.split(',').map((item) => item.trim()).filter(Boolean).includes(userId);
}
