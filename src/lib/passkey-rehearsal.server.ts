import { createHash, timingSafeEqual } from 'node:crypto';

export const rehearsalOrigin = 'https://matmetrics-teal.vercel.app';
export const rehearsalPrefix = '/api/internal/passkey-rehearsal';
export const rehearsalEmail = 'passkey-rehearsal@example.test';

const endpoints: Readonly<Record<string, string>> = {
  'get-session': 'GET',
  'sign-out': 'POST',
  'sign-in/email': 'POST',
  'passkey/generate-register-options': 'GET',
  'passkey/verify-registration': 'POST',
  'passkey/generate-authenticate-options': 'GET',
  'passkey/verify-authentication': 'POST',
};
const enrolment = new Set([
  'sign-in/email',
  'passkey/generate-register-options',
  'passkey/verify-registration',
]);
const upstreamCookieName = /^(?:__Secure-)?better-auth\.(?:session_token|session_data|dont_remember|better-auth-passkey)$/;
const maxBytes = 48 * 1024;
export const rehearsalQuietHeaders = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
};

type Phase = 'matmetrics' | 'matport';
type Environment = Readonly<Record<string, string | undefined>>;

function config(env: Environment, now: number) {
  const expires = Date.parse(env.MATPORT_REHEARSAL_EXPIRES_AT ?? '');
  const token = env.MATPORT_REHEARSAL_OPERATOR_TOKEN ?? '';
  const domain = env.MATPORT_REHEARSAL_WORKERS_DOMAIN ?? '';
  const accountId = env.MATPORT_REHEARSAL_ACCOUNT_ID ?? '';
  const clientId = env.MATPORT_REHEARSAL_ACCESS_CLIENT_ID;
  const clientSecret = env.MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET;

  if (
    env.MATPORT_REHEARSAL_ENABLED !== 'true' ||
    !Number.isFinite(expires) || expires <= now || expires - now > 30 * 60_000 ||
    !/^[A-Za-z0-9_-]{43,128}$/.test(token) ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/.test(domain) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(accountId) ||
    !clientId || !clientSecret
  ) return null;

  return { expires, token, domain, accountId, clientId, clientSecret };
}

export function isPasskeyRehearsalEnabled(env: Environment = process.env) {
  return config(env, Date.now()) !== null;
}

function reject(status = 404): Response {
  return new Response(null, { status, headers: rehearsalQuietHeaders });
}

function matchesToken(header: string | null, token: string): boolean {
  const candidate = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(header ?? '')?.[1];
  if (!candidate) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(candidate), digest(token));
}

function cookiePrefix(phase: Phase) {
  return `__Secure-mm-rehearsal-${phase}-`;
}

function authCookies(input: string, phase: Phase) {
  const prefix = cookiePrefix(phase);
  const cookies = new Map<string, string>();
  for (const entry of input.split(';')) {
    const [first, ...rest] = entry.trim().split('=');
    if (!first?.startsWith(prefix)) continue;
    const name = first.slice(prefix.length);
    const value = rest.join('=');
    if (!upstreamCookieName.test(name) || !/^[\x21-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/.test(value)) continue;
    if (cookies.has(name)) return '';
    cookies.set(name, value);
  }
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
}

function responseCookie(cookie: string, phase: Phase, lifetime: number, now: number) {
  const [entry, ...attrs] = cookie.split(';');
  const index = entry.indexOf('=');
  if (index < 1) return null;
  const name = entry.slice(0, index);
  const value = entry.slice(index + 1);
  if (!upstreamCookieName.test(name) || !/^[\x21-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/.test(value)) return null;
  const maxAge = attrs.map((attribute) => /^\s*max-age=(-?\d+)\s*$/i.exec(attribute)?.[1]).find((age) => age !== undefined);
  const expired = attrs.some((attribute) => {
    const date = /^\s*expires=(.*)$/i.exec(attribute)?.[1];
    return date !== undefined && Date.parse(date) <= now;
  });
  const boundedAge = !value || expired ? 0 : Math.max(0, Math.min(lifetime, maxAge === undefined ? lifetime : Number(maxAge)));
  return `${cookiePrefix(phase)}${name}=${value}; Path=${rehearsalPrefix}/${phase}; Secure; HttpOnly; SameSite=Strict; Max-Age=${boundedAge}`;
}

function onlyKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key));
}

function base64url(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value);
}

function isCredentialResponse(value: unknown, register: boolean): boolean {
  // The rehearsal client omits extension results. The Worker still performs
  // the cryptographic, challenge, origin and RP checks.
  if (!onlyKeys(value, ['id', 'rawId', 'type', 'authenticatorAttachment', 'response']) ||
      !base64url(value.id) || !base64url(value.rawId) || value.type !== 'public-key' ||
      (value.authenticatorAttachment != null &&
        value.authenticatorAttachment !== 'platform' && value.authenticatorAttachment !== 'cross-platform')) {
    return false;
  }
  const response = value.response;
  if (register) {
    return onlyKeys(response, ['clientDataJSON', 'attestationObject', 'authenticatorData', 'publicKey', 'publicKeyAlgorithm', 'transports']) &&
      base64url(response.clientDataJSON) && base64url(response.attestationObject) &&
      (response.authenticatorData === undefined || base64url(response.authenticatorData)) &&
      (response.publicKey === undefined || base64url(response.publicKey)) &&
      (response.publicKeyAlgorithm === undefined || Number.isSafeInteger(response.publicKeyAlgorithm)) &&
      (response.transports === undefined ||
        (Array.isArray(response.transports) && response.transports.length <= 16 &&
          response.transports.every((item: unknown) => typeof item === 'string' && /^[a-z0-9-]{1,32}$/.test(item))));
  }
  return onlyKeys(response, ['clientDataJSON', 'authenticatorData', 'signature', 'userHandle']) &&
    base64url(response.clientDataJSON) && base64url(response.authenticatorData) && base64url(response.signature) &&
    (response.userHandle == null || base64url(response.userHandle));
}

async function readBounded(stream: ReadableStream<Uint8Array> | null) {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export async function proxyPasskeyRehearsal(
  request: Request,
  env: Environment = process.env,
  send: typeof fetch = fetch,
  now = Date.now(),
): Promise<Response> {
  const settings = config(env, now);
  const url = new URL(request.url);
  const path = url.pathname.startsWith(rehearsalPrefix + '/')
    ? url.pathname.slice(rehearsalPrefix.length + 1)
    : '';
  const [phase, ...parts] = path.split('/');
  const operation = parts.join('/');
  const origin = request.headers.get('origin');
  if (
    !settings || url.origin !== rehearsalOrigin || url.search ||
    (phase !== 'matmetrics' && phase !== 'matport') ||
    !Object.hasOwn(endpoints, operation) || endpoints[operation] !== request.method ||
    (phase !== 'matmetrics' && enrolment.has(operation)) ||
    !matchesToken(request.headers.get('authorization'), settings.token) ||
    request.headers.get('sec-fetch-site') !== 'same-origin' ||
    (request.method === 'POST' ? origin !== rehearsalOrigin : origin !== null && origin !== rehearsalOrigin)
  ) return reject();

  const headers = new Headers({
    accept: 'application/json',
    'sec-fetch-site': 'same-origin',
    'cf-access-client-id': settings.clientId,
    'cf-access-client-secret': settings.clientSecret,
  });
  // Forward only browser-supplied metadata that passed the check above.
  if (origin) headers.set('origin', origin);
  const cookies = authCookies(request.headers.get('cookie') ?? '', phase);
  if (cookies) headers.set('cookie', cookies);

  let body: string | undefined;
  try {
    if (request.method === 'POST') {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return reject(415);
      const bytes = await readBounded(request.body);
      if (!bytes) return reject(413);
      const data = JSON.parse(new TextDecoder().decode(bytes));
      if (!data || typeof data !== 'object' || Array.isArray(data)) return reject(400);
      if (operation === 'sign-in/email') {
        if (data.email !== rehearsalEmail || typeof data.password !== 'string') return reject(400);
        body = JSON.stringify({ email: rehearsalEmail, password: data.password, rememberMe: false });
      } else {
        if (operation === 'sign-out') body = '{}';
        else if (!onlyKeys(data, ['response']) ||
          !isCredentialResponse(data.response, operation === 'passkey/verify-registration')) return reject(400);
        else body = JSON.stringify({ response: data.response });
      }
      headers.set('content-type', 'application/json');
    }
  } catch {
    return reject(400);
  }

  try {
    const upstream = await send(`https://${phase}-auth-rehearsal.${settings.domain}/api/auth/${operation}`, {
      method: request.method, redirect: 'manual', cache: 'no-store', headers, body,
      signal: AbortSignal.timeout(10_000),
    });
    if (upstream.status >= 300 && upstream.status < 400) return reject(502);
    if (!/^application\/json(?:\s*;|$)/i.test(upstream.headers.get('content-type') ?? '')) return reject(502);
    const bytes = await readBounded(upstream.body);
    if (!bytes) return reject(502);
    const data = JSON.parse(new TextDecoder().decode(bytes));
    const responseHeaders = new Headers(rehearsalQuietHeaders);
    const lifetime = Math.max(0, Math.floor((settings.expires - now) / 1000));
    for (const cookie of upstream.headers.getSetCookie()) {
      const mapped = responseCookie(cookie, phase, lifetime, now);
      if (mapped) responseHeaders.append('set-cookie', mapped);
    }

    if (!upstream.ok) return Response.json({ message: 'Rehearsal authentication did not complete.' }, { status: upstream.status, headers: responseHeaders });
    // Send WebAuthn public options as-is. Other endpoints expose no tokens,
    // application data, or session material to the rehearsal UI.
    let result: unknown;
    if (operation.includes('/generate-')) {
      result = data;
    } else if (operation === 'get-session') {
      const user = data?.user;
      const session = data?.session;
      if (user == null && session == null) {
        result = { accountId: null };
      } else if (
        user?.email !== rehearsalEmail ||
        typeof user.id !== 'string' ||
        user.id !== settings.accountId ||
        typeof session?.userId !== 'string' ||
        session.userId !== user.id
      ) {
        return reject(403);
      } else {
        result = { accountId: settings.accountId };
      }
    } else {
      result = { ok: true };
    }
    return Response.json(result, { headers: responseHeaders });
  } catch {
    return reject(502);
  }
}
