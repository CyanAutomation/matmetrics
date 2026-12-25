import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { GET, HEAD, POST, PUT } from '../app/api/[...path]/route';
import { proxyPasskeyRehearsal, rehearsalOrigin } from './passkey-rehearsal.server.ts';
import { proxyAuthRequest } from './auth-handoff.server.ts';

const now = Date.UTC(2026, 11, 15, 19);
const token = 'a'.repeat(48);
const env = {
  MATPORT_REHEARSAL_ENABLED: 'true',
  MATPORT_REHEARSAL_EXPIRES_AT: '2026-12-15T19:20:00Z',
  MATPORT_REHEARSAL_OPERATOR_TOKEN: token,
  MATPORT_REHEARSAL_WORKERS_DOMAIN: 'fixture.workers.dev',
  MATPORT_REHEARSAL_ACCOUNT_ID: 'synthetic-user',
  MATPORT_REHEARSAL_ACCESS_CLIENT_ID: 'synthetic-access-id',
  MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET: 'synthetic-access-secret',
};

function request(
  suffix = 'matport/get-session',
  overrides: RequestInit = {},
  origin = rehearsalOrigin,
) {
  return new Request(`${origin}/api/internal/passkey-rehearsal/${suffix}`, {
    ...overrides,
    headers: {
      'sec-fetch-site': 'same-origin',
      authorization: `Bearer ${token}`,
      ...overrides.headers,
    },
  });
}

const uncalled: typeof fetch = async () => assert.fail('upstream must not be called');

test('disabled, expired, other origin, and unauthenticated requests never reach either Worker', async () => {
  for (const [req, config, clock] of [
    [request(), {}, now],
    [request(), env, now + 1_200_000],
    [request(), { ...env, MATPORT_REHEARSAL_WORKERS_DOMAIN: 'example.org' }, now],
    [request('matport/get-session', {}, 'https://preview.vercel.app'), env, now],
    [request('matport/get-session', { headers: { authorization: 'Bearer wrong' } }), env, now],
    [request('matport/get-session', { headers: { 'sec-fetch-site': 'same-site' } }), env, now],
    [request('matport/passkey/verify-authentication', { method: 'POST', headers: { origin: 'https://wrong.example', 'content-type': 'application/json' }, body: '{}' }), env, now],
  ] as const) {
    assert.equal((await proxyPasskeyRehearsal(req, config, uncalled, clock)).status, 404);
  }
});

test('excludes production API, arbitrary destinations and non-rehearsal auth operations', async () => {
  for (const suffix of ['other/get-session', 'matport/jwks', 'matport/sign-up/email', 'matport/request-password-reset', 'matport/get-session?redirectTo=https://example.org', 'matport/passkey%2fverify-authentication']) {
    assert.equal((await proxyPasskeyRehearsal(request(suffix), env, uncalled, now)).status, 404);
  }
});

test('only sends MatPort test cookies, independently generated Access credentials and original browser metadata', async () => {
  const calls: URL[] = [];
  const fake: typeof fetch = async (url, init) => {
    calls.push(new URL(String(url)));
    const h = new Headers(init?.headers);
    assert.equal(init?.redirect, 'manual');
    assert.equal(h.get('authorization'), null);
    assert.equal(h.get('cf-access-client-secret'), 'synthetic-access-secret');
    assert.equal(h.get('origin'), rehearsalOrigin);
    assert.equal(h.get('sec-fetch-site'), 'same-origin');
    assert.equal(h.get('cookie'), '__Secure-better-auth.session_token=TEST');
    return new Response('{}', { headers: {
      'content-type': 'application/json',
      'set-cookie': '__Secure-better-auth.session_token=NEXT; Domain=example.org; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=100',
      'access-control-allow-origin': '*',
    } });
  };
  const response = await proxyPasskeyRehearsal(request('matport/sign-out', { method: 'POST', headers: {
    origin: rehearsalOrigin,
    'content-type': 'application/json',
    cookie: '__Secure-better-auth.session_token=LIVE; __Secure-mm-rehearsal-matmetrics-better-auth.session_token=OTHER; __Secure-mm-rehearsal-matport-__Secure-better-auth.session_token=TEST',
  }, body: '{}' }), env, fake, now);
  assert.equal(response.status, 200);
  assert.equal(calls[0].href, 'https://matport-auth-rehearsal.fixture.workers.dev/api/auth/sign-out');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.match(response.headers.get('set-cookie') ?? '', /^__Secure-mm-rehearsal-matport-__Secure-better-auth\.session_token=NEXT; Path=\/api\/internal\/passkey-rehearsal\/matport; Secure; HttpOnly; SameSite=Strict; Max-Age=100$/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('does not forward redirects, HTML, or unapproved upstream cookies', async () => {
  const redirect = await proxyPasskeyRehearsal(request(), env, async () => Response.redirect('https://example.org'), now);
  assert.equal(redirect.status, 502);
  assert.equal(redirect.headers.get('location'), null);
  const html = await proxyPasskeyRehearsal(request(), env, async () => new Response('<script>no</script>', { headers: { 'content-type': 'text/html' } }), now);
  assert.equal(html.status, 502);
  const cookies = await proxyPasskeyRehearsal(request(), env, async () => Response.json({}, { headers: { 'set-cookie': 'unapproved=live; Path=/' } }), now);
  assert.equal(cookies.headers.get('set-cookie'), null);
});

test('proxies to MatMetrics separately and only returns the synthetic account ID', async () => {
  const response = await proxyPasskeyRehearsal(request('matmetrics/get-session', {
    headers: {
      cookie: '__Secure-mm-rehearsal-matmetrics-better-auth.better-auth-passkey=CHALLENGE',
    },
  }), env, async (url, init) => {
    assert.equal(String(url), 'https://matmetrics-auth-rehearsal.fixture.workers.dev/api/auth/get-session');
    assert.equal(new Headers(init?.headers).get('cookie'), 'better-auth.better-auth-passkey=CHALLENGE');
    return Response.json({
      user: { email: 'passkey-rehearsal@example.test', id: 'synthetic-user' },
      session: { userId: 'synthetic-user', token: 'fixture-session-token' },
    });
  }, now);
  assert.deepEqual(await response.json(), { accountId: 'synthetic-user' });
  assert.equal((await proxyPasskeyRehearsal(request('matport/passkey/generate-register-options'), env, uncalled, now)).status, 404);
});

test('rejects authenticated sessions for a different account or mismatched session user', async () => {
  for (const data of [
    {
      user: { email: 'another-user@example.test', id: 'synthetic-user' },
      session: { userId: 'synthetic-user' },
    },
    {
      user: { email: 'passkey-rehearsal@example.test', id: 'another-user' },
      session: { userId: 'another-user' },
    },
    {
      user: { email: 'passkey-rehearsal@example.test', id: 'synthetic-user' },
      session: { userId: 'another-user' },
    },
  ]) {
    const response = await proxyPasskeyRehearsal(request('matport/get-session'), env, async () => Response.json(data), now);
    assert.equal(response.status, 403);
    assert.equal(await response.text(), '');
  }
});

test('reports an unauthenticated session without exposing an account ID', async () => {
  const response = await proxyPasskeyRehearsal(request('matmetrics/get-session'), env, async () => Response.json({ session: null, user: null }), now);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { accountId: null });
});

test('keeps normal auth routing in the shared API handler without a static rewrite', async () => {
  const prior = process.env.CLOUDFLARE_AUTH_WORKER_URL;
  const priorHost = process.env.CLOUDFLARE_AUTH_WORKER_HOST;
  const priorNodeEnv = process.env.NODE_ENV;
  const originalFetch = globalThis.fetch;
  try {
    process.env.CLOUDFLARE_AUTH_WORKER_URL = 'https://matmetrics-auth.example.workers.dev/';
    process.env.CLOUDFLARE_AUTH_WORKER_HOST = 'matmetrics-auth.example.workers.dev';
    Reflect.set(process.env, 'NODE_ENV', 'test');
    const { default: config } = await import('../../next.config.ts');
    assert.equal(config.rewrites, undefined, 'auth routing is owned by the shared API handler');

    let seenUrl = '';
    globalThis.fetch = async (input) => {
      seenUrl = String(input);
      return new Response('ok');
    };
    const normalAuthRequest = new NextRequest(`${rehearsalOrigin}/api/auth/get-session`);
    const response = await proxyAuthRequest(normalAuthRequest);
    assert.equal(response.status, 200);
    assert.equal(seenUrl, 'https://matmetrics-auth.example.workers.dev/api/auth/get-session');
  } finally {
    globalThis.fetch = originalFetch;
    if (prior === undefined) delete process.env.CLOUDFLARE_AUTH_WORKER_URL;
    else process.env.CLOUDFLARE_AUTH_WORKER_URL = prior;
    if (priorHost === undefined) delete process.env.CLOUDFLARE_AUTH_WORKER_HOST;
    else process.env.CLOUDFLARE_AUTH_WORKER_HOST = priorHost;
    if (priorNodeEnv === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV');
    else Reflect.set(process.env, 'NODE_ENV', priorNodeEnv);
  }
});

test('password sign-in is restricted to the synthetic address before the Worker call', async () => {
  const signIn = request('matmetrics/sign-in/email', {
    method: 'POST',
    body: JSON.stringify({ email: 'not-the-synthetic-user@example.test', password: 'test-only' }),
    headers: { origin: rehearsalOrigin, 'content-type': 'application/json' },
  });
  assert.equal((await proxyPasskeyRehearsal(signIn, env, uncalled, now)).status, 400);
});

test('the shared API handler keeps the rehearsal closed by default', async () => {
  const disabled = process.env.MATPORT_REHEARSAL_ENABLED;
  try {
    delete process.env.MATPORT_REHEARSAL_ENABLED;
    for (const suffix of ['', '/client', '/matport/get-session']) {
      const response = await GET(new NextRequest(rehearsalOrigin + '/api/internal/passkey-rehearsal' + suffix));
      assert.equal(response.status, 404);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
  } finally {
    if (disabled !== undefined) process.env.MATPORT_REHEARSAL_ENABLED = disabled;
  }
});

const credential = { id: 'Y3JlZA', rawId: 'Y3JlZA', type: 'public-key' };
const registration = {
  ...credential,
  authenticatorAttachment: 'platform',
  response: {
    clientDataJSON: 'e30',
    attestationObject: 'oA',
    authenticatorData: 'AA',
    publicKey: 'AQ',
    publicKeyAlgorithm: -7,
    transports: ['internal', 'hybrid'],
  },
};
const authentication = {
  ...credential,
  response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AQ', userHandle: null },
};

function verifyRequest(phase: string, operation: string, response: unknown) {
  return request(phase + '/passkey/verify-' + operation, {
    method: 'POST',
    headers: { origin: rehearsalOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ response }),
  });
}

test('forwards browser-shaped registration and authentication to their dedicated Workers', async () => {
  for (const [phase, operation, payload] of [
    ['matmetrics', 'registration', registration],
    ['matport', 'authentication', authentication],
    ['matport', 'authentication', { ...authentication, response: {
      clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AQ',
    } }],
  ] as const) {
    let calls = 0;
    const response = await proxyPasskeyRehearsal(verifyRequest(phase, operation, payload), env, async (url, init) => {
      calls++;
      assert.equal(String(url), 'https://' + phase + '-auth-rehearsal.fixture.workers.dev/api/auth/passkey/verify-' + operation);
      assert.deepEqual(JSON.parse(String(init?.body)), { response: payload });
      return Response.json({});
    }, now);
    assert.equal(response.status, 200);
    assert.equal(calls, 1);
  }
});

test('rejects unexpected fields, wrong types and mismatched ceremonies without forwarding', async () => {
  const cases = [
    ['registration', { ...registration, unexpected: true }],
    ['registration', { ...registration, response: { ...registration.response, transports: ['internal', ['usb']] } }],
    ['registration', { ...registration, response: { ...registration.response, publicKeyAlgorithm: '-7' } }],
    ['authentication', { ...authentication, response: { ...authentication.response, signature: { value: 'AQ' } } }],
    ['authentication', { ...authentication, response: { ...authentication.response, unexpected: true } }],
    ['authentication', { ...authentication, rawId: 'not a credential id' }],
    ['authentication', registration],
    ['registration', authentication],
  ] as const;
  let calls = 0;
  const fake: typeof fetch = async () => {
    calls++;
    return Response.json({});
  };
  for (const [operation, payload] of cases) {
    const res = await proxyPasskeyRehearsal(verifyRequest('matmetrics', operation, payload), env, fake, now);
    assert.equal(res.status, 400);
  }
  assert.equal(calls, 0);
});

test('compares cookie expiry and the rehearsal window against the same injected clock', async () => {
  const clock = Date.UTC(2000, 0, 1, 0, 0);
  const timed = { ...env, MATPORT_REHEARSAL_EXPIRES_AT: '2000-01-01T00:20:00Z' };
  for (const [expiry, age] of [[clock - 1000, 0], [clock, 0], [clock + 1_800_000, 1200]]) {
    const fake: typeof fetch = async () => Response.json({}, { headers: {
      'set-cookie': 'better-auth.session_token=TEST; Expires=' + new Date(expiry).toUTCString(),
    } });
    const res = await proxyPasskeyRehearsal(request(), timed, fake, clock);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('set-cookie') ?? '', new RegExp('Max-Age=' + age + '$'));
  }
});

test('the shared API handler serves only the rehearsal page, script and allowed authenticated requests', async (t) => {
  const prior = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, env, { MATPORT_REHEARSAL_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString() });
    const prefix = rehearsalOrigin + '/api/internal/passkey-rehearsal';
    const page = await GET(new NextRequest(prefix));
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.match(await page.text(), /passkey-rehearsal\/client/);
    const res = await GET(new NextRequest(prefix + '/client'));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const head = await HEAD(new NextRequest(prefix + '/client', { method: 'HEAD' }));
    assert.equal(head.status, 200);
    assert.equal(head.body, null);

    const send = t.mock.method(globalThis, 'fetch', async (_input: RequestInfo | URL) => Response.json({}));
    assert.equal((await GET(new NextRequest(prefix + '/matport/get-session'))).status, 404);
    assert.equal((await POST(new NextRequest(prefix, { method: 'POST' }))).status, 404);
    assert.equal((await PUT(new NextRequest(prefix + '/matport/get-session', { method: 'PUT' }))).status, 404);
    assert.equal((await GET(new NextRequest(prefix + '/matport/not-an-operation'))).status, 404);
    assert.equal(send.mock.callCount(), 0);
    const allowed = await GET(new NextRequest(request('matport/get-session')));
    assert.equal(allowed.status, 200);
    assert.equal(send.mock.callCount(), 1);
    assert.equal(String(send.mock.calls[0].arguments[0]), 'https://matport-auth-rehearsal.fixture.workers.dev/api/auth/get-session');
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('rehearsal does not add a separately deployed Next API route', () => {
  const handlers = readdirSync(new URL('../app/api/', import.meta.url), { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /(?:^|\/)route\.[cm]?[jt]sx?$/.test(file));
  assert.deepEqual(handlers, ['[...path]/route.ts'], 'register API handlers with the shared dispatcher');
});
