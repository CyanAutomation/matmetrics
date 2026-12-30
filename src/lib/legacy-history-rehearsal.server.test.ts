import assert from 'node:assert/strict';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { NextRequest } from 'next/server';
import { GET } from '../app/api/sessions/list/api-handler';
import { POST as createSession } from '../app/api/sessions/create/api-handler';
import { legacyHistoryReadiness } from './legacy-history-readiness.server';
import { legacyFixtureTransport } from './legacy-history-rehearsal.server';
import { createSessionForConfig, PersistentSessionStorageUnavailableError, scanSessionsFromGitHub } from './session-storage';

const config = { owner: 'synthetic-rehearsal', repo: 'legacy-history-fixture', branch: 'main' };
const canary = 'synthetic-isolation-canary';
const origin = 'http://localhost:9002';

test('the synthetic transport is confined to the expiring isolated preview or local tests', () => {
  const now = Date.now();
  const env = {
    VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_URL: 'matmetrics-legacy-fixture-example-team.vercel.app',
    MATMETRICS_LEGACY_HISTORY_REHEARSAL: 'enabled',
    MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: new Date(now + 60000).toISOString(),
    MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot',
  };
  const preview = 'https://' + env.VERCEL_URL;
  assert.equal(typeof legacyFixtureTransport(config, canary, preview, env, now), 'function');
  for (const override of [
    { VERCEL_ENV: 'production' }, { VERCEL_ENV: 'development' }, { VERCEL: '' },
    { VERCEL_URL: 'matmetrics-teal.vercel.app' }, { MATPORT_ONE_ACCOUNT_GATE_MODE: 'off' },
    { MATMETRICS_LEGACY_HISTORY_REHEARSAL: '' },
    { MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: new Date(now - 1).toISOString() },
    { MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: new Date(now + 31 * 60000).toISOString() },
  ]) assert.equal(legacyFixtureTransport(config, canary, preview, { ...env, ...override }, now), undefined);
  assert.equal(legacyFixtureTransport(config, canary, 'https://matmetrics-teal.vercel.app', env, now), undefined);
  assert.equal(legacyFixtureTransport(config, 'another-user', preview, env, now), undefined);
  assert.equal(legacyFixtureTransport({ ...config, branch: 'other' }, canary, preview, env, now), undefined);
  assert.equal(legacyFixtureTransport({ ...config, repo: 'other' }, canary, preview, env, now), undefined);
});

test('the named MatPort Preview project is accepted only with its configured project and team', () => {
  const now = Date.now();
  const project = 'matport-gate-20261230-1810';
  const team = 'cyanautomations-projects';
  const host = `${project}-app123-${team}.vercel.app`;
  const preview = `https://${host}`;
  const env = {
    VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_URL: host,
    MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: project,
    MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: team,
    MATMETRICS_LEGACY_HISTORY_REHEARSAL: 'enabled',
    MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: new Date(now + 60_000).toISOString(),
    MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot',
  };
  assert.equal(typeof legacyFixtureTransport(config, canary, preview, env, now), 'function');

  const rejected: Array<[string, Partial<typeof env>]> = [
    [`https://${project}-app123-other-team.vercel.app`, {}],
    [`https://other-project-app123-${team}.vercel.app`, {}],
    [`https://${project}.vercel.app`, {}],
    [`https://${project}-${team}.vercel.app`, {}],
    [`https://${project}-app123-${team}.vercel.app.attacker.test`, {}],
    [`http://${project}-app123-${team}.vercel.app`, {}],
    [`https://${project}-app123-${team}.vercel.app:444`, {}],
    [`https://${project}-app123-${team}.vercel.app/path`, {}],
    [`${preview}?unexpected=1`, {}],
    [`https://${project}-prod123-${team}.vercel.app`, { VERCEL_ENV: 'production' }],
    [preview, { VERCEL_ENV: 'production' }],
    // A matching hostname shape is not enough when the runtime's exact pin differs.
    [preview, { VERCEL_URL: `${project}-other123-${team}.vercel.app` }],
    [preview, { MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: 'other-project' }],
    [preview, { MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: 'other-team' }],
    [preview, { MATPORT_ONE_ACCOUNT_GATE_MODE: 'off' }],
    [preview, { MATMETRICS_LEGACY_HISTORY_REHEARSAL: '' }],
    [preview, { MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: '' }],
  ];
  for (const [origin, overrides] of rejected) {
    assert.equal(legacyFixtureTransport(config, canary, origin, { ...env, ...overrides }, now), undefined,
      `unexpectedly accepted ${origin} with ${JSON.stringify(overrides)}`);
  }
  assert.equal(legacyFixtureTransport(config, 'real-account-id', preview, env, now), undefined);
});

test('the real session-list handler reads only the canary fixture and routes the pilot to Keiko', async () => {
  const legacy = 'https://legacy-history.example.test';
  const pilot = 'https://pilot-history.example.test';
  const authWorker = 'https://legacy-auth.example.workers.dev';
  const pilotWorker = 'https://pilot-auth.example.workers.dev';
  const data = 'https://data-history.example.test';
  const keiko = 'https://keiko-history.example.test';
  const pilotId = 'synthetic-pilot-history';
  const env: Record<string, string | undefined> = {
    NODE_ENV: 'test', VERCEL: undefined, VERCEL_ENV: undefined, VERCEL_URL: undefined,
    MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: undefined,
    MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: undefined,
    GITHUB_TOKEN: undefined, MATMETRICS_AUTH_TEST_MODE: 'false',
    MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN: 'a'.repeat(43),
    MATMETRICS_LEGACY_HISTORY_REHEARSAL: 'enabled',
    MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: new Date(Date.now() + 60000).toISOString(),
    MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot', MATPORT_GATE_CANONICAL_ID: pilotId,
    MATPORT_GATE_LEGACY_ISSUER: legacy, MATPORT_GATE_ISSUER: pilot,
    MATMETRICS_AUTH_ISSUER: legacy, MATMETRICS_AUTH_JWKS_URL: legacy + '/jwks',
    MATMETRICS_AUTH_AUDIENCE: 'matmetrics-api', MATPORT_AUTH_JWKS_URL: pilot + '/api/auth/jwks',
    CLOUDFLARE_DATA_WORKER_URL: data, MATMETRICS_INTERNAL_API_SECRET: 'synthetic-secret',
    MATMETRICS_AUTH_FRONTEND_ORIGIN: origin, CLOUDFLARE_AUTH_WORKER_URL: authWorker,
    CLOUDFLARE_AUTH_WORKER_HOST: new URL(authWorker).hostname,
    MATPORT_AUTH_WORKER_URL: pilotWorker, MATPORT_AUTH_WORKER_HOST: new URL(pilotWorker).hostname,
    KEIKO_API_BASE_URL: keiko, KEIKO_SESSION_CUTOVER_USER_IDS: pilotId,
  };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const { privateKey, publicKey } = await generateKeyPair('EdDSA');
  const jwk = { ...await exportJWK(publicKey), kid: 'fixture-key', alg: 'EdDSA' };
  const sign = (issuer: string, subject: string, audience: string, scope?: string) =>
    new SignJWT({ appUserId: subject, ...(scope ? { scope } : {}) })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'fixture-key' }).setIssuer(issuer)
      .setSubject(subject).setAudience(audience).setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const canaryToken = await sign(legacy, canary, 'matmetrics-api');
  const pilotToken = await sign(pilot, pilotId, 'matmetrics-api');
  const downstream = await sign(pilot, pilotId, 'keiko-dojo-api', 'sessions:read');
  let requestedRepo: typeof config | undefined = config;
  const outbound: string[] = [];
  Object.assign(process.env, env);
  for (const key of Object.keys(env)) if (env[key] === undefined) delete process.env[key];
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    outbound.push(url);
    if ([legacy + '/jwks', pilot + '/api/auth/jwks'].includes(url)) return Response.json({ keys: [jwk] });
    if (url === data + '/v1/identity-route-mapping') {
      assert.equal(new Headers(init?.headers).get('x-matmetrics-user-id'), pilotId);
      return Response.json({ subjectCount: 1, canonicalCount: 1, exactCount: 1, appUserCount: 1 });
    }
    if (url === data + '/v1/preferences') {
      const id = new Headers(init?.headers).get('x-matmetrics-user-id');
      return Response.json({ preferences: id === canary ? { gitHub: { config: requestedRepo } } : {}, revision: 1 });
    }
    if (url === pilotWorker + '/__internal/keiko-token') {
      assert.deepEqual(JSON.parse(String(init?.body)), { expectedUserId: pilotId, scopes: ['sessions:read'] });
      return Response.json({ token: downstream, scopes: ['sessions:read'] });
    }
    if (url === keiko + '/v1/sessions?limit=100') {
      assert.equal((input instanceof Request ? input.headers : new Headers(init?.headers)).get('authorization'), 'Bearer ' + downstream);
      return Response.json({ data: [{ userId: pilotId, session: {
        id: 'synthetic-keiko-session-existing', date: '2025-11-30', category: 'Technical', effort: 3,
        techniques: ['O-soto-gari'], description: 'Synthetic existing Keiko session',
      }, revision: 2 }], pagination: { hasMore: false, nextCursor: null } });
    }
    throw new Error('Unexpected network request in synthetic fixture test');
  };
  const request = (token: string, path = '') => new NextRequest(origin + '/api/sessions/list' + path, {
    headers: { authorization: 'Bearer ' + token, origin, 'sec-fetch-site': 'same-origin',
      cookie: '__Secure-matport.session_token=synthetic-session' },
  });
  try {
    const readyRequest = (token: string) => new NextRequest(origin + '/api/internal/legacy-history-rehearsal/ready', {
      headers: { authorization: 'Bearer ' + token },
    });
    assert.equal((await legacyHistoryReadiness(readyRequest('b'.repeat(43)))).status, 404);
    const ready = await legacyHistoryReadiness(readyRequest('a'.repeat(43)));
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { ready: true });
    process.env.MATPORT_ONE_ACCOUNT_GATE_MODE = 'rollback';
    assert.equal((await legacyHistoryReadiness(readyRequest('a'.repeat(43)))).status, 200);
    process.env.MATPORT_ONE_ACCOUNT_GATE_MODE = 'pilot';
    const legacyResponse = await GET(request(canaryToken));
    assert.equal(legacyResponse.status, 200);
    const legacyBody = await legacyResponse.json();
    assert.equal(legacyBody.sessions[0].id, 'synthetic-legacy-session-existing');
    assert.deepEqual(legacyBody.issues, []);
    const pilotResponse = await GET(request(pilotToken));
    assert.equal(pilotResponse.status, 200);
    const pilotText = await pilotResponse.text();
    assert.ok(pilotText.includes('synthetic-keiko-session-existing'));
    assert.ok(!pilotText.includes('synthetic-legacy-session-existing'));
    assert.ok(!pilotText.includes(downstream));
    assert.equal((await GET(request(canaryToken, '?owner=other&repo=repo'))).status, 403);
    process.env.GITHUB_TOKEN = 'synthetic-not-a-token';
    const write = await createSession(new NextRequest(origin + '/api/sessions/create', {
      method: 'POST', headers: { authorization: 'Bearer ' + canaryToken, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'synthetic-write', date: '2025-11-29', category: 'Technical', effort: 2, techniques: [] }),
    }));
    assert.equal(write.status, 403, 'the fixture cannot be written or sent to a GitHub proxy');
    process.env.MATPORT_ONE_ACCOUNT_GATE_MODE = 'off';
    assert.equal((await GET(request(canaryToken))).status, 503, 'gate off cannot reuse a cached fixture');
    assert.equal((await legacyHistoryReadiness(readyRequest('a'.repeat(43)))).status, 404);
    process.env.MATPORT_ONE_ACCOUNT_GATE_MODE = 'pilot';
    requestedRepo = { ...config, branch: 'wrong' };
    assert.equal((await GET(request(canaryToken))).status, 503);
    assert.equal((await legacyHistoryReadiness(readyRequest('a'.repeat(43)))).status, 503);
    process.env.VERCEL = '1';
    process.env.VERCEL_ENV = 'production';
    assert.equal((await GET(request(canaryToken))).status, 503);
    assert.equal((await legacyHistoryReadiness(readyRequest('a'.repeat(43)))).status, 404);
    delete process.env.GITHUB_TOKEN;
    requestedRepo = undefined;
    assert.equal((await GET(request(canaryToken))).status, 503, 'unconfigured hosted storage remains unavailable');
    await assert.rejects(scanSessionsFromGitHub(config), PersistentSessionStorageUnavailableError);
    await assert.rejects(createSessionForConfig({ id: 'synthetic', date: '2025-11-29',
      category: 'Technical', effort: 2, techniques: [] }, config), PersistentSessionStorageUnavailableError);

    const previewHost = 'matport-gate-20261230-1810-app123-cyanautomations-projects.vercel.app';
    requestedRepo = config;
    Object.assign(process.env, {
      VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_URL: previewHost,
      MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: 'matport-gate-20261230-1810',
      MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: 'cyanautomations-projects',
    });
    const previewReadiness = (token: string) => legacyHistoryReadiness(new NextRequest(
      `https://${previewHost}/api/internal/legacy-history-rehearsal/ready`,
      { headers: { authorization: `Bearer ${token}` } },
    ));
    assert.equal((await previewReadiness('b'.repeat(43))).status, 404);
    const previewReady = await previewReadiness('a'.repeat(43));
    assert.equal(previewReady.status, 200);
    assert.deepEqual(await previewReady.json(), { ready: true });
    assert.ok(outbound.every(url => new URL(url).hostname !== 'api.github.com'));
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
