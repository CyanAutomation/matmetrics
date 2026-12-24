import { jwtVerify } from 'jose';
import { readBoundedBody } from './read-bounded-body';

type WriterConfig = {
  MATPORT_ONE_ACCOUNT_GATE_MODE?: string;
  MATPORT_GATE_CANONICAL_ID?: string;
};

export function migratedIdentityId(config: WriterConfig): string | null {
  const mode = config.MATPORT_ONE_ACCOUNT_GATE_MODE ?? 'off';
  if (mode === 'off') return null;
  const id = config.MATPORT_GATE_CANONICAL_ID;
  if (mode !== 'pilot' && mode !== 'rollback') {
    console.error('Invalid MATPORT_ONE_ACCOUNT_GATE_MODE');
    throw new Error('Invalid identity writer mode');
  }
  if (!id || !/^[A-Za-z0-9_-]{1,255}$/.test(id)) {
    console.error('Missing or invalid MATPORT_GATE_CANONICAL_ID');
    throw new Error('Invalid identity writer enrollment');
  }
  return id;
}

function blocked(): Response {
  return Response.json({ code: 'MATPORT_IDENTITY_REQUIRED', message: 'Use the current identity service' }, {
    status: 409, headers: { 'Cache-Control': 'no-store' },
  });
}

async function verifiedEmailTarget(url: URL, config: WriterConfig & { DB: D1Database; BETTER_AUTH_SECRET: string }): Promise<string | null> {
  const token = url.searchParams.get('token');
  if (!token) return null;
  let payload;
  try {
    ({ payload } = await jwtVerify(token, new TextEncoder().encode(config.BETTER_AUTH_SECRET), { algorithms: ['HS256'] }));
  } catch { return null; } // The auth handler rejects invalid tokens.
  if (typeof payload.userId === 'string') return payload.userId;
  if (typeof payload.email !== 'string') return null;
  const user = await config.DB.prepare('SELECT id FROM user WHERE lower(email) = lower(?)')
    .bind(payload.email).first<{ id: string }>();
  return user?.id ?? null;
}

async function tokenWriteBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const bytes = await readBoundedBody(request.clone().body, 64 * 1024);
  if (!bytes) throw new Error('Request body exceeds guard limit');
  try { return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>; }
  catch { return null; }
}

async function tokenWriteTarget(request: Request, path: string, db: D1Database): Promise<string | null> {
  const body = await tokenWriteBody(request);
  if (!body) return null;
  if (path === '/api/auth/reset-password' && typeof body?.token === 'string') {
    const row = await db.prepare('SELECT value FROM verification WHERE identifier = ?')
      .bind(`reset-password:${body.token}`).first<{ value: string }>();
    return row?.value ?? null;
  }
  const response = body.response as { id?: unknown } | undefined;
  if (path !== '/api/auth/passkey/verify-authentication' || typeof response?.id !== 'string') return null;
  const key = await db.prepare('SELECT userId FROM passkey WHERE credentialID = ?')
    .bind(response.id).first<{ userId: string }>();
  return key?.userId ?? null;
}

const TOKEN_WRITES = new Set(['/api/auth/reset-password', '/api/auth/passkey/verify-authentication']);
const SESSION_CREATION = new Set([
  '/api/auth/sign-in/email', '/api/auth/sign-up/email', '/api/auth/passkey/verify-authentication',
  '/api/auth/request-password-reset', '/api/auth/send-verification-email',
]);

// Existing legacy sessions remain readable. Mutations for the migrated ID
// cannot be sent to the legacy writer, including through old recovery links.
export async function guardLegacyIdentityWrite(
  request: Request,
  config: WriterConfig & { DB: D1Database; BETTER_AUTH_SECRET: string },
  getSessionId: (headers: Headers) => Promise<string | undefined>,
): Promise<Response | null> {
  let id: string | null;
  try { id = migratedIdentityId(config); } catch {
    return Response.json({ code: 'IDENTITY_ROUTE_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  if (!id) return null;
  const url = new URL(request.url);
  try {
    if (url.pathname === '/api/auth/verify-email' && request.method === 'GET' &&
      await verifiedEmailTarget(url, config) === id) return blocked();
    if (request.method !== 'POST' || url.pathname === '/api/auth/sign-out') return null;
    if (TOKEN_WRITES.has(url.pathname) && await tokenWriteTarget(request, url.pathname, config.DB) === id) return blocked();
    // Session creation and reset token creation have their own ID based hooks.
    if (SESSION_CREATION.has(url.pathname)) return null;
    if (!request.headers.has('cookie')) return null;
    if (await getSessionId(request.headers) === id) return blocked();
  } catch {
    return Response.json({ code: 'IDENTITY_ROUTE_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  return null;
}
