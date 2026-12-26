import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { rehearsalFetch, rehearsalResponseHeaders } from './rehearsal-access.server';
import { authFrontendOrigin } from './rehearsal-frontend-origin.server';

const HANDOFF_COOKIE_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
const HANDOFF_TICKET_LIFETIME_SECONDS = 60 * 60;
const LEGACY_AUTH_COOKIE_PREFIXES = ['better-auth.'] as const;
const PILOT_AUTH_COOKIE_PREFIXES = ['matport.'] as const;

type AuthRoute = 'legacy' | 'matport';

function hasAuthCookiePrefix(name: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => name.startsWith(prefix) || name.startsWith(`__Secure-${prefix}`));
}

class HandoffError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function gateEnabled(): boolean {
  const mode = process.env.MATPORT_ONE_ACCOUNT_GATE_MODE ?? 'off';
  if (mode === 'off') return false;
  if (mode !== 'pilot' && mode !== 'rollback') {
    throw new HandoffError(503, 'Authentication routing is unavailable');
  }
  return true;
}

function hasCleanOriginSyntax(url: URL, configured: string): boolean {
  return url.origin === configured && url.pathname === '/' && !url.search && !url.hash &&
    !url.username && !url.password;
}

function publicOrigin(request: NextRequest): URL {
  const configured = authFrontendOrigin();
  if (!configured) return new URL(request.nextUrl.origin);
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new HandoffError(503, 'Authentication service is unavailable');
  }
  if (!hasCleanOriginSyntax(url, configured) || (url.protocol !== 'https:' && !isLocalWorkerUrl(url))) {
    throw new HandoffError(503, 'Authentication service is unavailable');
  }
  return url;
}

function cookieName(request: NextRequest): string {
  return publicOrigin(request).protocol === 'https:' ? '__Secure-mm-auth-route' : 'mm-auth-route';
}

function handoffSecret(): string {
  const secret = process.env.MATMETRICS_AUTH_HANDOFF_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new HandoffError(503, 'Authentication routing is unavailable');
  }
  return secret;
}

function encode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function signature(payload: string): Buffer {
  return createHmac('sha256', handoffSecret()).update(payload).digest();
}

function makeTicket(route: AuthRoute, expiresAt: number): string {
  const payload = encode(`${route}.${expiresAt}`);
  return `${payload}.${signature(payload).toString('base64url')}`;
}

function invalidRoutingTicket(): HandoffError {
  return new HandoffError(401, 'Authentication routing could not be verified');
}

function splitTicket(ticket: string): { payload: string; suppliedSignature: string } {
  if (ticket.length > 256 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(ticket)) {
    throw invalidRoutingTicket();
  }
  const [payload, suppliedSignature] = ticket.split('.');
  if (!payload || !suppliedSignature) throw invalidRoutingTicket();
  return { payload, suppliedSignature };
}

function verifyTicketSignature(payload: string, suppliedSignature: string): string {
  const expected = signature(payload);
  let actual: Buffer;
  let decoded: string;
  try {
    actual = Buffer.from(suppliedSignature, 'base64url');
    decoded = Buffer.from(payload, 'base64url').toString('utf8');
  } catch {
    throw invalidRoutingTicket();
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw invalidRoutingTicket();
  }
  return decoded;
}

function parseTicketPayload(decoded: string): { route: AuthRoute; expiresAt: number } {
  const match = /^(legacy|matport)\.(\d{10,13})$/.exec(decoded);
  if (!match) throw invalidRoutingTicket();
  const expiresAt = Number(match[2]);
  if (!Number.isSafeInteger(expiresAt) || expiresAt < Math.floor(Date.now() / 1000)) {
    throw invalidRoutingTicket();
  }
  return { route: match[1] as AuthRoute, expiresAt };
}

function readTicket(ticket: string): { route: AuthRoute; expiresAt: number } {
  const { payload, suppliedSignature } = splitTicket(ticket);
  return parseTicketPayload(verifyTicketSignature(payload, suppliedSignature));
}

function readHandoffCookie(request: NextRequest): AuthRoute | null {
  const name = cookieName(request);
  const raw = request.headers.get('cookie');
  if (!raw) return null;
  const matches = raw.split(';').map((part) => part.trim()).filter((part) => part.startsWith(`${name}=`));
  if (matches.length > 1) throw new HandoffError(401, 'Authentication routing could not be verified');
  if (!matches.length) return null;
  const value = matches[0]!.slice(name.length + 1);
  return readTicket(value).route;
}

function authCookieNames(raw: string): string[] {
  return raw.split(';').flatMap((part) => {
    const separator = part.indexOf('=');
    return separator <= 0 ? [] : [part.slice(0, separator).trim()];
  });
}

function routeFromAuthCookies(request: NextRequest): AuthRoute | null {
  const raw = request.headers.get('cookie');
  if (!raw) return null;
  const names = authCookieNames(raw);
  const legacy = names.some((name) => hasAuthCookiePrefix(name, LEGACY_AUTH_COOKIE_PREFIXES));
  const pilot = names.some((name) => hasAuthCookiePrefix(name, PILOT_AUTH_COOKIE_PREFIXES));
  if (legacy && pilot) throw new HandoffError(401, 'Authentication routing is ambiguous');
  return pilot ? 'matport' : legacy ? 'legacy' : null;
}

function selectedRoute(request: NextRequest): AuthRoute {
  if (!gateEnabled()) return 'legacy';
  return readHandoffCookie(request) ?? routeFromAuthCookies(request) ?? 'legacy';
}

function isLocalWorkerUrl(url: URL): boolean {
  const localRuntime = process.env.NODE_ENV !== 'production' ||
    process.env.MATMETRICS_E2E_ALLOW_LOCAL_AUTH_ISSUER === 'true';
  return localRuntime && url.protocol === 'http:' &&
    ['localhost', '127.0.0.1'].includes(url.hostname);
}

function isConfiguredWorkerHost(value: string | undefined, hostname: string): boolean {
  const expectedHost = value?.trim().toLowerCase();
  return Boolean(expectedHost && hostname === expectedHost &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+workers\.dev$/.test(expectedHost));
}

function configuredWorkerUrl(name: string): URL {
  const value = process.env[name]?.trim();
  if (!value) throw new HandoffError(503, 'Authentication service is unavailable');
  try {
    return new URL(value);
  } catch {
    throw new HandoffError(503, 'Authentication service is unavailable');
  }
}

function hasAllowedWorkerProtocol(url: URL, localHttp: boolean): boolean {
  return url.protocol === 'https:' || localHttp;
}

function hasCleanWorkerUrlParts(url: URL): boolean {
  return !url.username && !url.password && !url.search && !url.hash &&
    (url.pathname === '/' || url.pathname === '');
}

function hasAllowedWorkerHost(url: URL, localHttp: boolean, expectedWorkerHost: string | undefined): boolean {
  return localHttp || (isConfiguredWorkerHost(expectedWorkerHost, url.hostname) && url.port === '');
}

function isSafeWorkerUrl(url: URL, localHttp: boolean, expectedWorkerHost: string | undefined): boolean {
  if (!hasAllowedWorkerProtocol(url, localHttp)) return false;
  if (!hasCleanWorkerUrlParts(url)) return false;
  return hasAllowedWorkerHost(url, localHttp, expectedWorkerHost);
}

function validatedWorkerUrl(name: string, hostName: string): URL {
  const url = configuredWorkerUrl(name);
  const localHttp = isLocalWorkerUrl(url);
  if (!isSafeWorkerUrl(url, localHttp, process.env[hostName])) {
    throw new HandoffError(503, 'Authentication service is unavailable');
  }
  return url;
}

function workerFor(route: AuthRoute): URL {
  return route === 'matport'
    ? validatedWorkerUrl('MATPORT_AUTH_WORKER_URL', 'MATPORT_AUTH_WORKER_HOST')
    : validatedWorkerUrl('CLOUDFLARE_AUTH_WORKER_URL', 'CLOUDFLARE_AUTH_WORKER_HOST');
}

function setRouteCookie(response: NextResponse, request: NextRequest, route: AuthRoute): void {
  const secure = publicOrigin(request).protocol === 'https:';
  const expiresAt = Math.floor(Date.now() / 1000) + HANDOFF_COOKIE_LIFETIME_SECONDS;
  const ticket = makeTicket(route, expiresAt);
  response.headers.append('set-cookie', `${cookieName(request)}=${ticket}; Path=/api/auth; Max-Age=${HANDOFF_COOKIE_LIFETIME_SECONDS}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}

async function readJson(request: NextRequest): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > 2048) throw new HandoffError(400, 'Invalid authentication routing request');
  try {
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > 2048) throw new Error();
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new HandoffError(400, 'Invalid authentication routing request');
  }
}

function routeForIdentifier(identifier: string): AuthRoute {
  if (!gateEnabled()) return 'legacy';
  const enrolled = process.env.MATPORT_GATE_SIGNIN_IDENTIFIER?.trim().toLowerCase();
  if (!enrolled || enrolled.length > 320 || !enrolled.includes('@')) {
    throw new HandoffError(503, 'Authentication routing is unavailable');
  }
  return identifier.trim().toLowerCase() === enrolled ? 'matport' : 'legacy';
}

function responseWithRoute(request: NextRequest, route: AuthRoute, ticket: string): NextResponse {
  const response = NextResponse.json({ ticket }, { headers: { 'cache-control': 'no-store' } });
  setRouteCookie(response, request, readTicket(ticket).route ?? route);
  return response;
}

export async function selectAuthHandoff(request: NextRequest): Promise<NextResponse> {
  try {
    const body = await readJson(request);
    if (typeof body.identifier !== 'string' || body.identifier.length > 320) {
      throw new HandoffError(400, 'Invalid authentication routing request');
    }
    if (!gateEnabled()) return NextResponse.json({}, { headers: { 'cache-control': 'no-store' } });
    const route = routeForIdentifier(body.identifier);
    const ticket = makeTicket(route, Math.floor(Date.now() / 1000) + HANDOFF_TICKET_LIFETIME_SECONDS);
    return responseWithRoute(request, route, ticket);
  } catch (error) {
    const status = error instanceof HandoffError ? error.status : 503;
    return NextResponse.json({ error: 'Authentication routing is unavailable' }, {
      status,
      headers: { 'cache-control': 'no-store' },
    });
  }
}

export async function restoreAuthHandoff(request: NextRequest): Promise<NextResponse> {
  try {
    if (!gateEnabled()) return NextResponse.json({}, { headers: { 'cache-control': 'no-store' } });
    const body = await readJson(request);
    if (typeof body.ticket !== 'string') throw new HandoffError(400, 'Invalid authentication routing request');
    const { route } = readTicket(body.ticket);
    return responseWithRoute(request, route, body.ticket);
  } catch (error) {
    const status = error instanceof HandoffError ? error.status : 503;
    return NextResponse.json({ error: 'Authentication routing is unavailable' }, {
      status,
      headers: { 'cache-control': 'no-store' },
    });
  }
}

function upstreamCookie(request: NextRequest, route: AuthRoute): string {
  const prefixes = route === 'matport' ? PILOT_AUTH_COOKIE_PREFIXES : LEGACY_AUTH_COOKIE_PREFIXES;
  const raw = request.headers.get('cookie');
  if (!raw) return '';
  const selected = raw.split(';').map((part) => part.trim()).filter((part) => {
    const name = part.slice(0, part.indexOf('='));
    return hasAuthCookiePrefix(name, prefixes);
  });
  if (selected.length > 8) throw new HandoffError(401, 'A valid session is required');
  return selected.join('; ');
}

function rewriteLocation(location: string | null, request: NextRequest, workerUrl: URL): string | null {
  if (!location) return null;
  const origin = publicOrigin(request);
  let url: URL;
  try {
    url = new URL(location, origin);
  } catch {
    throw new HandoffError(502, 'Authentication response could not be verified');
  }
  if (url.origin === workerUrl.origin && url.pathname.startsWith('/api/auth/')) {
    url.protocol = origin.protocol;
    url.hostname = origin.hostname;
    url.port = origin.port;
    return url.toString();
  }
  if (url.origin !== origin.origin) {
    throw new HandoffError(502, 'Authentication response could not be verified');
  }
  return url.toString();
}

function authWorkerTarget(request: NextRequest, workerUrl: URL): URL {
  const relative = request.nextUrl.pathname.slice('/api/auth/'.length);
  let decodedParts: string[];
  try {
    decodedParts = relative.split('/').map((part) => decodeURIComponent(part));
  } catch {
    throw new HandoffError(404, 'Not found');
  }
  if (!relative || relative.includes('\\') || /%2f|%5c/i.test(relative) ||
      decodedParts.some((part) => part === '.' || part === '..' || part.includes('/') || part.includes('\\'))) {
    throw new HandoffError(404, 'Not found');
  }
  return new URL(`/api/auth/${relative}${request.nextUrl.search}`, workerUrl);
}

function authWorkerHeaders(request: NextRequest, route: AuthRoute): Headers {
  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('content-length');
  headers.delete('cookie');
  headers.delete('cf-access-client-id');
  headers.delete('cf-access-client-secret');
  const cookie = upstreamCookie(request, route);
  if (cookie) headers.set('cookie', cookie);
  return headers;
}

async function authWorkerBody(request: NextRequest): Promise<ArrayBuffer | undefined> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  const body = await request.arrayBuffer();
  if (body.byteLength > 1024 * 1024) throw new HandoffError(413, 'Authentication request is too large');
  return body;
}

function authWorkerResponse(
  request: NextRequest,
  workerUrl: URL,
  upstream: Response,
): Response {
  const responseHeaders = rehearsalResponseHeaders(upstream.headers);
  responseHeaders.set('cache-control', 'no-store');
  const location = rewriteLocation(upstream.headers.get('location'), request, workerUrl);
  if (location) responseHeaders.set('location', location);
  const response = new NextResponse(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
  // Only explicit handoffs may change the routing cookie. An older in-flight
  // response, including sign-out, must not overwrite a newer handoff.
  return response;
}

export async function proxyAuthRequest(request: NextRequest): Promise<Response> {
  try {
    const route = selectedRoute(request);
    const workerUrl = workerFor(route);
    const target = authWorkerTarget(request, workerUrl);
    const body = await authWorkerBody(request);
    const upstream = await rehearsalFetch(target, {
      method: request.method,
      headers: authWorkerHeaders(request, route),
      ...(body ? { body } : {}),
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    return authWorkerResponse(request, workerUrl, upstream);
  } catch (error) {
    const status = error instanceof HandoffError ? error.status : 503;
    return NextResponse.json({ error: 'Authentication service is unavailable' }, {
      status,
      headers: { 'cache-control': 'no-store' },
    });
  }
}

export async function signOutAuthHandoff(request: NextRequest): Promise<Response> {
  const response = await proxyAuthRequest(request);
  if (response.ok && gateEnabled()) {
    const secure = publicOrigin(request).protocol === 'https:' ? '; Secure' : '';
    response.headers.append('set-cookie', `${cookieName(request)}=; Path=/api/auth; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
  }
  return response;
}
