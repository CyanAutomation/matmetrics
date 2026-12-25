import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { proxyAuthRequest, restoreAuthHandoff, selectAuthHandoff } from './auth-handoff.server';

const envNames = [
  'MATPORT_ONE_ACCOUNT_GATE_MODE', 'MATPORT_GATE_SIGNIN_IDENTIFIER',
  'MATMETRICS_AUTH_HANDOFF_SECRET', 'CLOUDFLARE_AUTH_WORKER_URL',
  'MATMETRICS_AUTH_FRONTEND_ORIGIN',
  'CLOUDFLARE_AUTH_WORKER_HOST', 'MATPORT_AUTH_WORKER_URL', 'MATPORT_AUTH_WORKER_HOST',
  'NODE_ENV',
] as const;

async function withEnv(values: Record<string, string | undefined>, run: () => Promise<void>) {
  const previous = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  for (const name of envNames) Reflect.deleteProperty(process.env, name);
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else Reflect.set(process.env, name, value);
  }
  try { await run(); }
  finally {
    for (const name of envNames) {
      const value = previous[name];
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else Reflect.set(process.env, name, value);
    }
  }
}

function ticketFromCookie(response: Response): string {
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie);
  return cookie.split(';', 1)[0]!.slice(cookie.indexOf('=') + 1);
}

test('the handoff routes only the enrolled identifier to a fixed Worker and keeps the ticket non-authorizing', async () => {
  await withEnv({
    MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot',
    MATPORT_GATE_SIGNIN_IDENTIFIER: 'enrolled@example.test',
    MATMETRICS_AUTH_HANDOFF_SECRET: 'synthetic-only-handoff-secret-0123456789',
    CLOUDFLARE_AUTH_WORKER_URL: 'http://localhost:9002',
    MATPORT_AUTH_WORKER_URL: 'http://localhost:9003',
    NODE_ENV: 'test',
  }, async () => {
    const selected = await selectAuthHandoff(new NextRequest('https://app.example.test/api/auth/__handoff', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: ' ENROLLED@example.test ' }),
    }));
    assert.equal(selected.status, 200);
    const selectedBody = await selected.json() as { ticket: string };
    assert.equal(typeof selectedBody.ticket, 'string');
    const routeCookie = ticketFromCookie(selected);
    const originalFetch = globalThis.fetch;
    let seenUrl = '';
    let seenCookie = '';
    globalThis.fetch = async (input, init) => {
      seenUrl = String(input);
      seenCookie = new Headers(init?.headers).get('cookie') ?? '';
      return Response.json({ user: { id: 'whatever-the-worker-authenticates' } });
    };
    try {
      const proxied = await proxyAuthRequest(new NextRequest('https://app.example.test/api/auth/get-session', {
        headers: {
          cookie: `__Secure-mm-auth-route=${routeCookie}; better-auth.session_token=legacy-secret`,
        },
      }));
      assert.equal(proxied.status, 200);
      assert.equal(seenUrl, 'http://localhost:9003/api/auth/get-session');
      assert.equal(seenCookie, '', 'a legacy session cookie is not forwarded to the MatPort Worker');
      assert.doesNotMatch(await proxied.text(), /keiko-dojo-api/);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const tamperedTicket = selectedBody.ticket.slice(0, -1) + 'A';
    const restored = await restoreAuthHandoff(new NextRequest('https://app.example.test/api/auth/__handoff/restore', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: tamperedTicket }),
    }));
    assert.equal(restored.status, 401);
  });
});

test('a client route field cannot select the pilot and dual session cookies are rejected as ambiguous', async () => {
  await withEnv({
    MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot',
    MATPORT_GATE_SIGNIN_IDENTIFIER: 'enrolled@example.test',
    MATMETRICS_AUTH_HANDOFF_SECRET: 'synthetic-only-handoff-secret-0123456789',
    CLOUDFLARE_AUTH_WORKER_URL: 'http://localhost:9002',
    MATPORT_AUTH_WORKER_URL: 'http://localhost:9003',
    NODE_ENV: 'test',
  }, async () => {
    const selected = await selectAuthHandoff(new NextRequest('https://app.example.test/api/auth/__handoff', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'other@example.test', route: 'matport' }),
    }));
    assert.equal(selected.status, 200);
    const routeCookie = ticketFromCookie(selected);
    const originalFetch = globalThis.fetch;
    let seenUrl = '';
    globalThis.fetch = async (input) => {
      seenUrl = String(input);
      return new Response('ok');
    };
    try {
      await proxyAuthRequest(new NextRequest('https://app.example.test/api/auth/get-session', {
        headers: { cookie: `__Secure-mm-auth-route=${routeCookie}` },
      }));
      assert.equal(seenUrl, 'http://localhost:9002/api/auth/get-session');

      const ambiguous = await proxyAuthRequest(new NextRequest('https://app.example.test/api/auth/get-session', {
        headers: { cookie: 'better-auth.session_token=legacy; matport.session_token=pilot' },
      }));
      assert.equal(ambiguous.status, 401);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test('legacy auth handoff remains fixed to the existing Worker while the gate is off', async () => {
  await withEnv({
    MATPORT_ONE_ACCOUNT_GATE_MODE: 'off',
    CLOUDFLARE_AUTH_WORKER_URL: 'http://localhost:9002',
    NODE_ENV: 'test',
  }, async () => {
    const selected = await selectAuthHandoff(new NextRequest('https://app.example.test/api/auth/__handoff', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'enrolled@example.test' }),
    }));
    assert.equal(selected.status, 200);
    assert.equal(selected.headers.get('set-cookie'), null);
    const originalFetch = globalThis.fetch;
    let seenUrl = '';
    globalThis.fetch = async (input) => {
      seenUrl = String(input);
      return new Response('ok');
    };
    try {
      await proxyAuthRequest(new NextRequest('https://app.example.test/api/auth/get-session'));
      assert.equal(seenUrl, 'http://localhost:9002/api/auth/get-session');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test('auth redirects use only the exact configured public origin behind an internal app origin', async () => {
  await withEnv({
    MATPORT_ONE_ACCOUNT_GATE_MODE: 'off',
    MATMETRICS_AUTH_FRONTEND_ORIGIN: 'https://app.example.test',
    CLOUDFLARE_AUTH_WORKER_URL: 'http://localhost:9002',
    NODE_ENV: 'test',
  }, async () => {
    const originalFetch = globalThis.fetch;
    let location = 'https://app.example.test/reset-password?token=synthetic';
    globalThis.fetch = async () => new Response(null, { status: 302, headers: { location } });
    try {
      const request = () => new NextRequest('http://localhost:9000/api/auth/reset-password/synthetic?callbackURL=https%3A%2F%2Fapp.example.test%2Freset-password');
      const publicRedirect = await proxyAuthRequest(request());
      assert.equal(publicRedirect.headers.get('location'), 'https://app.example.test/reset-password?token=synthetic');

      location = 'http://localhost:9002/api/auth/verify-email?token=synthetic';
      const workerRedirect = await proxyAuthRequest(request());
      assert.equal(workerRedirect.headers.get('location'), 'https://app.example.test/api/auth/verify-email?token=synthetic');

      location = 'https://attacker.example.test/reset-password?token=synthetic';
      const rejected = await proxyAuthRequest(request());
      assert.equal(rejected.status, 502);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
