import assert from 'node:assert/strict';
import test from 'node:test';
import { proxyPasskeyRehearsal, rehearsalOrigin } from './passkey-rehearsal.server.ts';

const now = Date.UTC(2026, 11, 15, 19);
const token = 'a'.repeat(48);
const env = {
  MATPORT_REHEARSAL_ENABLED: 'true',
  MATPORT_REHEARSAL_EXPIRES_AT: '2026-12-15T19:20:00Z',
  MATPORT_REHEARSAL_OPERATOR_TOKEN: token,
  MATPORT_REHEARSAL_WORKERS_DOMAIN: 'fixture.workers.dev',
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
      session: { token: 'fixture-session-token' },
    });
  }, now);
  assert.deepEqual(await response.json(), { accountId: 'synthetic-user' });
  assert.equal((await proxyPasskeyRehearsal(request('matport/passkey/generate-register-options'), env, uncalled, now)).status, 404);
});

test('password sign-in is restricted to the synthetic address before the Worker call', async () => {
  const signIn = request('matmetrics/sign-in/email', {
    method: 'POST',
    body: JSON.stringify({ email: 'not-the-synthetic-user@example.test', password: 'test-only' }),
    headers: { origin: rehearsalOrigin, 'content-type': 'application/json' },
  });
  assert.equal((await proxyPasskeyRehearsal(signIn, env, uncalled, now)).status, 400);
});

test('the Next route entry points are closed by default', async () => {
  const { GET: page } = await import('../app/api/internal/passkey-rehearsal/route.ts');
  const { GET: client } = await import('../app/api/internal/passkey-rehearsal/client/route.ts');
  const { GET: proxy } = await import('../app/api/internal/passkey-rehearsal/[phase]/[...operation]/route.ts');
  const disabled = process.env.MATPORT_REHEARSAL_ENABLED;
  try {
    delete process.env.MATPORT_REHEARSAL_ENABLED;
    assert.equal(page(new Request(`${rehearsalOrigin}/api/internal/passkey-rehearsal`)).status, 404);
    assert.equal(client(new Request(`${rehearsalOrigin}/api/internal/passkey-rehearsal/client`)).status, 404);
    assert.equal((await proxy(request())).status, 404);
  } finally {
    if (disabled !== undefined) process.env.MATPORT_REHEARSAL_ENABLED = disabled;
  }
});
