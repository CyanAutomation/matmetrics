import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPair, SignJWT, exportJWK } from 'jose';
import { NextRequest } from 'next/server';
import { forwardSessionRequestToKeiko } from './keiko-session-gateway.server';
import { POST as createSessionRoute } from '../app/api/sessions/create/api-handler';

const authUrl = 'https://matmetrics-auth.example.workers.dev';
const authOrigin = 'https://matmetrics.example.test';
const keikoUrl = 'https://keiko.example.test';
const issuer = authOrigin;
const jwksUrl = `${authOrigin}/api/auth/jwks`;
const userId = 'better-user-123';

const withEnv = async (
  fn: () => Promise<void>,
  overrides: Record<string, string | undefined>
) => {
  const saved = Object.fromEntries(
    Object.keys(overrides).map((key) => [key, process.env[key]])
  );
  Object.assign(process.env, overrides);
  try {
    await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

test('forwards only the Better Auth session cookie to the trusted Worker and only the Keiko JWT to Keiko', async () => {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', {
    crv: 'Ed25519',
  });
  const keyId = 'keiko-gateway-test-key';
  const publicJwk = {
    ...(await exportJWK(publicKey)),
    alg: 'EdDSA',
    kid: keyId,
    use: 'sig',
  };
  const token = await new SignJWT({
    appUserId: userId,
    scope: 'sessions:read',
  })
    .setProtectedHeader({ alg: 'EdDSA', kid: keyId })
    .setSubject(userId)
    .setIssuer(issuer)
    .setAudience('keiko-dojo-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  const originalFetch = globalThis.fetch;
  const seen: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    seen.push({
      url,
      init: input instanceof Request
        ? { method: input.method, headers: input.headers }
        : init,
    });
    if (url === `${authUrl}/__internal/keiko-token`) {
      return Response.json({ token, scopes: ['sessions:read'] });
    }
    if (url === jwksUrl) return Response.json({ keys: [publicJwk] });
    if (url === `${keikoUrl}/v1/sessions`) {
      return Response.json({
        data: [],
        pagination: { hasMore: false, nextCursor: null },
      });
    }
    if (url === `${keikoUrl}/v1/sessions/bearer-challenge`) {
      return Response.json(
        { error: { code: 'authentication_required', message: 'Denied' }, requestId: 'challenge-1' },
        { status: 401, headers: { 'www-authenticate': 'Bearer' } }
      );
    }
    if (url === `${keikoUrl}/v1/sessions/untrusted-challenge`) {
      return Response.json(
        { error: { code: 'authentication_required', message: 'Denied' }, requestId: 'challenge-2' },
        { status: 401, headers: { 'www-authenticate': 'Basic realm="unexpected"' } }
      );
    }
    throw new Error(`Unexpected outbound request: ${url}`);
  }) as typeof fetch;

  try {
    await withEnv(
      async () => {
        const request = new NextRequest(`${authOrigin}/api/sessions/list`, {
          headers: {
            authorization: 'Bearer matmetrics-api-token',
            cookie:
              `__Secure-better-auth.session_token=session-value; theme=dark; ` +
              `github_access_token=must-not-forward`,
            'sec-fetch-site': 'same-origin',
          },
        });
        const response = await forwardSessionRequestToKeiko(request, {
          userId,
          appUserId: userId,
          provider: 'better-auth',
          email: null,
          displayName: null,
          emailVerified: true,
        }, {
          path: '/v1/sessions',
          method: 'GET',
          scope: 'sessions:read',
        });

        assert.equal(response.status, 200);
        assert.match(response.headers.get('cache-control') ?? '', /no-store/);
        assert.doesNotMatch(await response.text(), /eyJ/);

        const authCall = seen.find((call) => call.url === `${authUrl}/__internal/keiko-token`);
        assert.ok(authCall);
        const authHeaders = new Headers(authCall.init?.headers);
        assert.equal(
          authHeaders.get('cookie'),
          '__Secure-better-auth.session_token=session-value'
        );
        assert.equal(authHeaders.get('authorization'), 'Bearer matmetrics-api-token');
        assert.equal(authHeaders.get('origin'), authOrigin);
        assert.equal(authCall.init?.redirect, 'error');
        assert.deepEqual(JSON.parse(String(authCall.init?.body)), {
          expectedUserId: userId,
          scopes: ['sessions:read'],
        });

        const keikoCall = seen.find((call) => call.url === `${keikoUrl}/v1/sessions`);
        assert.ok(keikoCall);
        const keikoHeaders = new Headers(keikoCall.init?.headers);
        assert.equal(keikoHeaders.get('authorization'), `Bearer ${token}`);
        assert.equal(keikoHeaders.get('cookie'), null);

        const principal = {
          userId,
          appUserId: userId,
          provider: 'better-auth' as const,
          email: null,
          displayName: null,
          emailVerified: true,
        };
        const requestHeaders = {
          authorization: 'Bearer matmetrics-api-token',
          cookie: '__Secure-better-auth.session_token=session-value',
          origin: authOrigin,
          'sec-fetch-site': 'same-origin',
        };
        const unsupportedMethod = await forwardSessionRequestToKeiko(
          new NextRequest(`${authOrigin}/api/sessions/session-smoke`, {
            method: 'POST', headers: requestHeaders,
          }),
          principal,
          { path: '/v1/sessions/session-smoke', method: 'POST', scope: 'sessions:read' }
        );
        assert.equal(unsupportedMethod.status, 500);

        const validChallenge = await forwardSessionRequestToKeiko(
          new NextRequest(`${authOrigin}/api/sessions/bearer-challenge`, { headers: requestHeaders }),
          principal,
          { path: '/v1/sessions/bearer-challenge', method: 'GET', scope: 'sessions:read' }
        );
        assert.equal(validChallenge.status, 401);
        assert.equal(validChallenge.headers.get('www-authenticate'), 'Bearer');

        const invalidChallenge = await forwardSessionRequestToKeiko(
          new NextRequest(`${authOrigin}/api/sessions/untrusted-challenge`, { headers: requestHeaders }),
          principal,
          { path: '/v1/sessions/untrusted-challenge', method: 'GET', scope: 'sessions:read' }
        );
        assert.equal(invalidChallenge.status, 401);
        assert.equal(invalidChallenge.headers.get('www-authenticate'), null);
      },
      {
        CLOUDFLARE_AUTH_WORKER_URL: authUrl,
        CLOUDFLARE_AUTH_WORKER_HOST: new URL(authUrl).hostname,
        KEIKO_API_BASE_URL: keikoUrl,
        MATMETRICS_AUTH_FRONTEND_ORIGIN: authOrigin,
        MATMETRICS_AUTH_ISSUER: issuer,
        MATMETRICS_AUTH_JWKS_URL: jwksUrl,
        NODE_ENV: 'production',
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('exchanges the enrolled MatPort session for a five-minute read-only Keiko token without exposing it', async () => {
  const canonicalId = 'synthetic-pilot-account';
  const pilotIssuer = 'https://matport-pilot.example.test';
  const pilotJwksUrl = `${pilotIssuer}/api/auth/jwks`;
  const pilotWorkerUrl = 'https://matport-auth.example.workers.dev';
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
  const keyId = 'matport-pilot-gateway-key';
  const publicJwk = { ...(await exportJWK(publicKey)), alg: 'EdDSA', kid: keyId, use: 'sig' };
  const token = await new SignJWT({ appUserId: canonicalId, scope: 'sessions:read' })
    .setProtectedHeader({ alg: 'EdDSA', kid: keyId })
    .setSubject(canonicalId)
    .setIssuer(pilotIssuer)
    .setAudience('keiko-dojo-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({ url, init: input instanceof Request ? { headers: input.headers, method: input.method } : init });
    if (url === `${pilotWorkerUrl}/__internal/keiko-token`) {
      assert.deepEqual(JSON.parse(String(init?.body)), { expectedUserId: canonicalId, scopes: ['sessions:read'] });
      return Response.json({ token, scopes: ['sessions:read'] });
    }
    if (url === pilotJwksUrl) return Response.json({ keys: [publicJwk] });
    if (url === `${keikoUrl}/v1/sessions`) return Response.json({
      data: [], pagination: { hasMore: false, nextCursor: null },
    });
    throw new Error(`Unexpected outbound request: ${url}`);
  }) as typeof fetch;

  try {
    await withEnv(async () => {
      const request = new NextRequest(`${authOrigin}/api/sessions/list`, {
        headers: {
          authorization: 'Bearer matport-application-token',
          cookie: `__Secure-matport.session_token=pilot-session`,
          origin: authOrigin,
          'sec-fetch-site': 'same-origin',
        },
      });
      const user = {
        userId: canonicalId,
        appUserId: canonicalId,
        provider: 'better-auth' as const,
        email: null,
        displayName: null,
        emailVerified: true,
        verifiedIssuer: pilotIssuer,
        oneAccountRoute: { application: 'matport' as const, writer: 'matport' as const, session: 'matport' as const },
      };
      const response = await forwardSessionRequestToKeiko(request, user, {
        path: '/v1/sessions', method: 'GET', scope: 'sessions:read',
      });
      assert.equal(response.status, 200);
      assert.doesNotMatch(await response.text(), /eyJ/);

      const exchange = calls.find((call) => call.url === `${pilotWorkerUrl}/__internal/keiko-token`);
      assert.ok(exchange);
      const exchangeHeaders = new Headers(exchange.init?.headers);
      assert.equal(exchangeHeaders.get('cookie'), '__Secure-matport.session_token=pilot-session');
      assert.equal(exchangeHeaders.get('authorization'), 'Bearer matport-application-token');
      const keikoCall = calls.find((call) => call.url === `${keikoUrl}/v1/sessions`);
      assert.ok(keikoCall);
      assert.equal(new Headers(keikoCall.init?.headers).get('authorization'), `Bearer ${token}`);
      assert.equal(new Headers(keikoCall.init?.headers).get('cookie'), null);

      const deniedWrite = await forwardSessionRequestToKeiko(request, user, {
        path: '/v1/sessions', method: 'POST', scope: 'sessions:write', body: {},
      });
      assert.equal(deniedWrite.status, 403);
    }, {
      CLOUDFLARE_AUTH_WORKER_URL: authUrl,
      CLOUDFLARE_AUTH_WORKER_HOST: new URL(authUrl).hostname,
      MATPORT_AUTH_WORKER_URL: pilotWorkerUrl,
      MATPORT_AUTH_WORKER_HOST: new URL(pilotWorkerUrl).hostname,
      MATPORT_GATE_ISSUER: pilotIssuer,
      MATPORT_AUTH_JWKS_URL: pilotJwksUrl,
      MATPORT_GATE_CANONICAL_ID: canonicalId,
      KEIKO_API_BASE_URL: keikoUrl,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: authOrigin,
      MATMETRICS_AUTH_ISSUER: issuer,
      MATMETRICS_AUTH_JWKS_URL: jwksUrl,
      NODE_ENV: 'production',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('forwards the idempotency key through the typed gateway and preserves its conflict code', async () => {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
  const keyId = 'keiko-idempotency-gateway-test-key';
  const gatewayJwksUrl = `${authOrigin}/api/auth/jwks-idempotency-test`;
  const publicJwk = { ...(await exportJWK(publicKey)), alg: 'EdDSA', kid: keyId, use: 'sig' };
  const token = await new SignJWT({ appUserId: userId, scope: 'sessions:write' })
    .setProtectedHeader({ alg: 'EdDSA', kid: keyId })
    .setSubject(userId)
    .setIssuer(issuer)
    .setAudience('keiko-dojo-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  const originalFetch = globalThis.fetch;
  const idempotencyKey = crypto.randomUUID();
  let keikoHeaders = new Headers();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = input instanceof Request ? input.headers : new Headers(init?.headers);
    if (url === `${authUrl}/__internal/keiko-token`) {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        expectedUserId: userId,
        scopes: ['sessions:write'],
      });
      return Response.json({ token, scopes: ['sessions:write'] });
    }
    if (url === gatewayJwksUrl) return Response.json({ keys: [publicJwk] });
    if (url === `${keikoUrl}/v1/sessions`) {
      keikoHeaders = headers;
      return Response.json({
        error: { code: 'idempotency_key_reuse', message: 'Key was used for another request' },
        requestId: 'keiko-conflict-1',
      }, { status: 409 });
    }
    throw new Error(`Unexpected outbound request: ${url}`);
  }) as typeof fetch;

  try {
    let response: Response | undefined;
    await withEnv(async () => {
      const request = new NextRequest(`${authOrigin}/api/sessions/create`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer matmetrics-api-token',
          cookie: '__Secure-better-auth.session_token=session-value',
          origin: authOrigin,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          id: 'gateway-idempotency-session',
          date: '2026-11-01',
          techniques: [],
          effort: 3,
          category: 'Technical',
        }),
      });
      response = await forwardSessionRequestToKeiko(request, {
        userId,
        appUserId: userId,
        provider: 'better-auth',
        email: null,
        displayName: null,
        emailVerified: true,
      }, {
        path: '/v1/sessions',
        method: 'POST',
        scope: 'sessions:write',
        body: {
          id: 'gateway-idempotency-session',
          date: '2026-11-01',
          techniques: [],
          effort: 3,
          category: 'Technical',
        },
        idempotencyKey,
      });
    }, {
      CLOUDFLARE_AUTH_WORKER_URL: authUrl,
      CLOUDFLARE_AUTH_WORKER_HOST: new URL(authUrl).hostname,
      KEIKO_API_BASE_URL: keikoUrl,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: authOrigin,
      MATMETRICS_AUTH_ISSUER: issuer,
      MATMETRICS_AUTH_JWKS_URL: gatewayJwksUrl,
      NODE_ENV: 'production',
    });

    assert.ok(response);
    assert.equal(response.status, 409);
    assert.equal(keikoHeaders.get('Idempotency-Key'), idempotencyKey);
    assert.deepEqual(await response.json(), {
      error: { code: 'idempotency_key_reuse', message: 'Key was used for another request' },
      requestId: 'keiko-conflict-1',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('forwards selected-repository GitHub operations using the new Keiko scopes', async () => {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
  const keyId = 'keiko-github-gateway-test-key';
  const githubJwksUrl = `${authOrigin}/api/auth/jwks-github-test`;
  const publicJwk = { ...(await exportJWK(publicKey)), alg: 'EdDSA', kid: keyId, use: 'sig' };
  const token = await new SignJWT({ appUserId: userId, scope: 'github:write' })
    .setProtectedHeader({ alg: 'EdDSA', kid: keyId })
    .setSubject(userId)
    .setIssuer(issuer)
    .setAudience('keiko-dojo-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({ url, init });
    if (url === `${authUrl}/__internal/keiko-token`) {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        expectedUserId: userId,
        scopes: ['github:write'],
      });
      return Response.json({ token, scopes: ['github:write'] });
    }
    if (url === githubJwksUrl) return Response.json({ keys: [publicJwk] });
    if (url === `${keikoUrl}/v1/github/sync-all`) {
      assert.equal(init?.method, 'POST');
      assert.equal(String(init?.body), '{}');
      return Response.json({ id: 'job-1', type: 'github-sync-all', status: 'queued' }, { status: 202 });
    }
    throw new Error(`Unexpected outbound request: ${url}`);
  }) as typeof fetch;

  try {
    await withEnv(async () => {
      const request = new NextRequest(`${authOrigin}/api/github/sync-all`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer matmetrics-api-token',
          cookie: '__Secure-better-auth.session_token=session-value',
          origin: authOrigin,
          'sec-fetch-site': 'same-origin',
        },
      });
      const response = await forwardSessionRequestToKeiko(request, {
        userId,
        appUserId: userId,
        provider: 'better-auth',
        email: null,
        displayName: null,
        emailVerified: true,
      }, {
        path: '/v1/github/sync-all',
        method: 'POST',
        scope: 'github:write',
        body: {},
      });
      assert.equal(response.status, 202);
      assert.equal(new Headers(calls[2]?.init?.headers).get('authorization'), `Bearer ${token}`);
    }, {
      CLOUDFLARE_AUTH_WORKER_URL: authUrl,
      CLOUDFLARE_AUTH_WORKER_HOST: new URL(authUrl).hostname,
      KEIKO_API_BASE_URL: keikoUrl,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: authOrigin,
      MATMETRICS_AUTH_ISSUER: issuer,
      MATMETRICS_AUTH_JWKS_URL: githubJwksUrl,
      NODE_ENV: 'production',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('preserves a bodyless successful DELETE response from Keiko', async () => {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', {
    crv: 'Ed25519',
  });
  const keyId = 'keiko-gateway-delete-test-key';
  const deleteJwksUrl = `${authOrigin}/api/auth/jwks-delete-test`;
  const publicJwk = {
    ...(await exportJWK(publicKey)),
    alg: 'EdDSA',
    kid: keyId,
    use: 'sig',
  };
  const token = await new SignJWT({
    appUserId: userId,
    scope: 'sessions:write',
  })
    .setProtectedHeader({ alg: 'EdDSA', kid: keyId })
    .setSubject(userId)
    .setIssuer(issuer)
    .setAudience('keiko-dojo-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `${authUrl}/__internal/keiko-token`) {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        expectedUserId: userId,
        scopes: ['sessions:write'],
      });
      return Response.json({ token, scopes: ['sessions:write'] });
    }
    if (url === deleteJwksUrl) return Response.json({ keys: [publicJwk] });
    if (url === `${keikoUrl}/v1/sessions/session-smoke`) {
      assert.equal(input instanceof Request ? input.method : init?.method, 'DELETE');
      assert.equal(
        new Headers(input instanceof Request ? input.headers : init?.headers).get('if-match'),
        '"1"'
      );
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected outbound request: ${url}`);
  }) as typeof fetch;

  try {
    let response: Response | undefined;
    await withEnv(async () => {
      const request = new NextRequest(`${authOrigin}/api/sessions/session-smoke`, {
        method: 'DELETE',
        headers: {
          authorization: 'Bearer matmetrics-api-token',
          cookie: '__Secure-better-auth.session_token=session-value',
          origin: authOrigin,
          'sec-fetch-site': 'same-origin',
        },
      });
      response = await forwardSessionRequestToKeiko(request, {
        userId,
        appUserId: userId,
        provider: 'better-auth',
        email: null,
        displayName: null,
        emailVerified: true,
      }, {
        path: '/v1/sessions/session-smoke',
        method: 'DELETE',
        scope: 'sessions:write',
        ifMatch: '"1"',
      });
    }, {
      CLOUDFLARE_AUTH_WORKER_URL: authUrl,
      CLOUDFLARE_AUTH_WORKER_HOST: new URL(authUrl).hostname,
      KEIKO_API_BASE_URL: keikoUrl,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: authOrigin,
      MATMETRICS_AUTH_ISSUER: issuer,
      MATMETRICS_AUTH_JWKS_URL: deleteJwksUrl,
      NODE_ENV: 'production',
    });

    assert.ok(response);
    assert.equal(response.status, 204);
    assert.equal(await response.text(), '');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('normalizes weak numeric revision ETags returned by Keiko', async () => {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', {
    crv: 'Ed25519',
  });
  const keyId = 'keiko-gateway-weak-etag-test-key';
  const weakEtagJwksUrl = `${authOrigin}/api/auth/jwks-weak-etag-test`;
  const publicJwk = {
    ...(await exportJWK(publicKey)),
    alg: 'EdDSA',
    kid: keyId,
    use: 'sig',
  };
  const token = await new SignJWT({
    appUserId: userId,
    scope: 'sessions:read',
  })
    .setProtectedHeader({ alg: 'EdDSA', kid: keyId })
    .setSubject(userId)
    .setIssuer(issuer)
    .setAudience('keiko-dojo-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `${authUrl}/__internal/keiko-token`) {
      return Response.json({ token, scopes: ['sessions:read'] });
    }
    if (url === weakEtagJwksUrl) return Response.json({ keys: [publicJwk] });
    if (url === `${keikoUrl}/v1/sessions/session-smoke`) {
      return Response.json(
        { data: { session: { id: 'session-smoke' }, revision: 1 } },
        { headers: { etag: 'W/"1"' } }
      );
    }
    throw new Error(`Unexpected outbound request: ${url}`);
  }) as typeof fetch;

  try {
    let response: Response | undefined;
    await withEnv(async () => {
      const request = new NextRequest(`${authOrigin}/api/sessions/session-smoke`, {
        headers: {
          authorization: 'Bearer matmetrics-api-token',
          cookie: '__Secure-better-auth.session_token=session-value',
          origin: authOrigin,
          'sec-fetch-site': 'same-origin',
        },
      });
      response = await forwardSessionRequestToKeiko(request, {
        userId,
        appUserId: userId,
        provider: 'better-auth',
        email: null,
        displayName: null,
        emailVerified: true,
      }, {
        path: '/v1/sessions/session-smoke',
        method: 'GET',
        scope: 'sessions:read',
      });
    }, {
      CLOUDFLARE_AUTH_WORKER_URL: authUrl,
      CLOUDFLARE_AUTH_WORKER_HOST: new URL(authUrl).hostname,
      KEIKO_API_BASE_URL: keikoUrl,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: authOrigin,
      MATMETRICS_AUTH_ISSUER: issuer,
      MATMETRICS_AUTH_JWKS_URL: weakEtagJwksUrl,
      NODE_ENV: 'production',
    });

    assert.ok(response);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('etag'), '"1"');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('rejects CSRF, missing or ambiguous cookies, missing Origin on writes, and untrusted Auth Worker URLs before fetch', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return Response.json({ token: 'should-not-be-used' });
  }) as typeof fetch;
  try {
    await withEnv(async () => {
      const principal = {
        userId,
        appUserId: userId,
        provider: 'better-auth' as const,
        email: null,
        displayName: null,
        emailVerified: true,
      };
      const cookie = '__Secure-better-auth.session_token=session-value';
      const cases = [
        { origin: 'https://attacker.example', 'sec-fetch-site': 'same-origin' },
        { origin: authOrigin, 'sec-fetch-site': 'cross-site' },
        { origin: authOrigin, 'sec-fetch-site': 'same-origin', cookie: 'theme=dark' },
        {
          origin: authOrigin,
          'sec-fetch-site': 'same-origin',
          cookie: `${cookie}; ${cookie}`,
        },
      ];
      for (const headers of cases) {
        const requestHeaders = new Headers({ authorization: 'Bearer valid' });
        for (const [key, value] of Object.entries(headers)) {
          if (typeof value === 'string') requestHeaders.set(key, value);
        }
        const request = new NextRequest(`${authOrigin}/api/sessions/list`, {
          headers: requestHeaders,
        });
        const response = await forwardSessionRequestToKeiko(request, principal, {
          path: '/v1/sessions',
          method: 'GET',
          scope: 'sessions:read',
        });
        assert.equal(response.ok, false);
      }

      const writeWithoutOrigin = new NextRequest(`${authOrigin}/api/sessions/create`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer valid',
          cookie,
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({}),
      });
      const writeResponse = await forwardSessionRequestToKeiko(
        writeWithoutOrigin,
        principal,
        {
          path: '/v1/sessions',
          method: 'POST',
          scope: 'sessions:write',
          body: {},
        }
      );
      assert.equal(writeResponse.status, 403);

      await withEnv(async () => {
        const request = new NextRequest(`${authOrigin}/api/sessions/list`, {
          headers: {
            authorization: 'Bearer valid',
            cookie,
            origin: authOrigin,
            'sec-fetch-site': 'same-origin',
          },
        });
        const response = await forwardSessionRequestToKeiko(request, principal, {
          path: '/v1/sessions',
          method: 'GET',
          scope: 'sessions:read',
        });
        assert.equal(response.status, 503);
      }, {
        CLOUDFLARE_AUTH_WORKER_URL: 'https://attacker.example',
        CLOUDFLARE_AUTH_WORKER_HOST: new URL(authUrl).hostname,
      });
      await withEnv(async () => {
        const request = new NextRequest(`${authOrigin}/api/sessions/list`, {
          headers: {
            authorization: 'Bearer valid',
            cookie,
            origin: authOrigin,
            'sec-fetch-site': 'same-origin',
          },
        });
        const response = await forwardSessionRequestToKeiko(request, principal, {
          path: '/v1/sessions',
          method: 'GET',
          scope: 'sessions:read',
        });
        assert.equal(response.status, 503);
      }, {
        CLOUDFLARE_AUTH_WORKER_URL: 'https://attacker.workers.dev',
        CLOUDFLARE_AUTH_WORKER_HOST: new URL(authUrl).hostname,
      });
    }, {
      CLOUDFLARE_AUTH_WORKER_URL: authUrl,
      CLOUDFLARE_AUTH_WORKER_HOST: new URL(authUrl).hostname,
      KEIKO_API_BASE_URL: keikoUrl,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: authOrigin,
      MATMETRICS_AUTH_ISSUER: issuer,
      MATMETRICS_AUTH_JWKS_URL: jwksUrl,
      NODE_ENV: 'production',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 0);
});

test('rejects a missing MatMetrics bearer token before exchanging the session cookie', async () => {
  const originalFetch = globalThis.fetch;
  let authExchangeCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/__internal/keiko-token')) authExchangeCalls += 1;
    throw new Error(`Unexpected outbound request: ${url}`);
  }) as typeof fetch;
  try {
    const request = new NextRequest(`${authOrigin}/api/sessions/create`, {
      method: 'POST',
      headers: {
        cookie: '__Secure-better-auth.session_token=session-value',
        origin: authOrigin,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: 'must-not-create',
        date: '2026-10-17',
        techniques: ['Uchi mata'],
        effort: 3,
        category: 'Technical',
      }),
    });
    const response = await createSessionRoute(request);
    assert.equal(response.status, 401);
    assert.equal(authExchangeCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fails closed on an identity mismatch and does not call Keiko or expose the JWT', async () => {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', {
    crv: 'Ed25519',
  });
  const keyId = 'keiko-gateway-mismatch-key';
  const mismatchJwksUrl = `${authOrigin}/keiko-mismatch-jwks`;
  const publicJwk = {
    ...(await exportJWK(publicKey)),
    alg: 'EdDSA',
    kid: keyId,
    use: 'sig',
  };
  const token = await new SignJWT({ appUserId: 'another-user', scope: 'sessions:read' })
    .setProtectedHeader({ alg: 'EdDSA', kid: keyId })
    .setSubject('another-user')
    .setIssuer(issuer)
    .setAudience('keiko-dojo-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    if (url === `${authUrl}/__internal/keiko-token`) {
      return Response.json({ token, scopes: ['sessions:read'] });
    }
    if (url === mismatchJwksUrl) return Response.json({ keys: [publicJwk] });
    throw new Error(`Keiko should not be reached: ${url}`);
  }) as typeof fetch;
  try {
    await withEnv(async () => {
      const request = new NextRequest(`${authOrigin}/api/sessions/list`, {
        headers: {
          authorization: 'Bearer matmetrics-api-token',
          cookie: 'better-auth.session_token=session-value',
          origin: authOrigin,
          'sec-fetch-site': 'same-origin',
        },
      });
      const response = await forwardSessionRequestToKeiko(request, {
        userId,
        appUserId: userId,
        provider: 'better-auth',
        email: null,
        displayName: null,
        emailVerified: true,
      }, {
        path: '/v1/sessions',
        method: 'GET',
        scope: 'sessions:read',
      });
      assert.notEqual(response.status, 200);
      assert.doesNotMatch(await response.text(), /eyJ/);
    }, {
      CLOUDFLARE_AUTH_WORKER_URL: authUrl,
      CLOUDFLARE_AUTH_WORKER_HOST: new URL(authUrl).hostname,
      KEIKO_API_BASE_URL: keikoUrl,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: authOrigin,
      MATMETRICS_AUTH_ISSUER: issuer,
      MATMETRICS_AUTH_JWKS_URL: mismatchJwksUrl,
      NODE_ENV: 'production',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [`${authUrl}/__internal/keiko-token`, mismatchJwksUrl]);
});
