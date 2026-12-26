import assert from 'node:assert/strict';
import test from 'node:test';
import { exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuthenticatedUser } from './server-auth';
import { applyOneAccountRoute, decideOneAccountRoute, type MappingCounts } from './one-account-route.server';

const legacy = 'https://legacy.example.test';
const matport = 'https://matport.example.test';
const enrolled = 'synthetic-canonical';
const ready: MappingCounts = { subjectCount: 1, canonicalCount: 1, exactCount: 1, appUserCount: 1 };
const config = {
  MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot', MATPORT_GATE_CANONICAL_ID: enrolled,
  MATPORT_GATE_LEGACY_ISSUER: legacy, MATPORT_GATE_ISSUER: matport,
};

test('the isolated preview reads route-only rollback from the signed Data Worker', async () => {
  const env = { ...config, VERCEL: '1', VERCEL_ENV: 'preview',
    VERCEL_URL: 'matmetrics-legacy-fixture-example-team.vercel.app',
    MATMETRICS_LEGACY_HISTORY_REHEARSAL: 'enabled',
    MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
    CLOUDFLARE_DATA_WORKER_URL: 'https://data.example.test', MATMETRICS_INTERNAL_API_SECRET: 'synthetic-test-secret',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  let mode: string | undefined = 'pilot';
  Object.assign(process.env, env);
  globalThis.fetch = async () => Response.json({ ...ready, rehearsalMode: mode });
  const user = { userId: enrolled, appUserId: enrolled, provider: 'better-auth' as const,
    verifiedIssuer: matport, email: null, displayName: null, emailVerified: true };
  try {
    assert.deepEqual((await applyOneAccountRoute(user))?.oneAccountRoute,
      { application: 'matport', writer: 'matport', session: 'matport' });
    mode = 'rollback';
    assert.deepEqual((await applyOneAccountRoute(user))?.oneAccountRoute,
      { application: 'matmetrics', writer: 'matport', session: 'matport' });
    mode = undefined;
    await assert.rejects(applyOneAccountRoute(user));
    process.env.VERCEL_ENV = 'production';
    assert.equal((await applyOneAccountRoute(user))?.oneAccountRoute?.application, 'matport');
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key); else process.env[key] = value;
    }
  }
});

test('one account routing uses verified issuer and mapping, and rollback retains the MatPort writer', async () => {
  const keys = await generateKeyPair('EdDSA');
  const token = async (issuer: string, subject: string, appUserId = subject) =>
    new SignJWT({ appUserId }).setProtectedHeader({ alg: 'EdDSA' })
      .setIssuer(issuer).setSubject(subject).setAudience('matmetrics-api')
      .setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
  // Each verifier pins its own issuer. No token claim selects a verifier.
  const verify = async (value: string, issuer: string) => {
    const { payload } = await jwtVerify(value, keys.publicKey, {
      algorithms: ['EdDSA'], issuer, audience: 'matmetrics-api',
    });
    assert.equal(typeof payload.sub, 'string');
    assert.equal(payload.appUserId, payload.sub);
    return { issuer, subject: payload.sub!, canonicalId: payload.appUserId as string };
  };
  const read = async (id: string) => { assert.equal(id, enrolled); return ready; };
  const oldPilot = await verify(await token(legacy, enrolled), legacy);
  const other = await verify(await token(legacy, 'synthetic-other'), legacy);
  const pilot = await verify(await token(matport, enrolled), matport);
  const otherPort = await verify(await token(matport, 'synthetic-other'), matport);
  assert.deepEqual(await decideOneAccountRoute(other, 'application', read, config),
    { kind: 'route', application: 'matmetrics', writer: 'matmetrics', session: 'matmetrics' });
  assert.deepEqual(await decideOneAccountRoute(oldPilot, 'application', read, config),
    { kind: 'route', application: 'matmetrics', writer: 'matport', session: 'matmetrics' });
  assert.deepEqual(await decideOneAccountRoute(oldPilot, 'identity-write', read, config), { kind: 'deny' });
  assert.deepEqual(await decideOneAccountRoute(pilot, 'application', read, config),
    { kind: 'route', application: 'matport', writer: 'matport', session: 'matport' });
  const rollback = { ...config, MATPORT_ONE_ACCOUNT_GATE_MODE: 'rollback' };
  assert.deepEqual(await decideOneAccountRoute(pilot, 'application', read, rollback),
    { kind: 'route', application: 'matmetrics', writer: 'matport', session: 'matport' });
  assert.deepEqual(await decideOneAccountRoute(pilot, 'identity-write', read, rollback),
    { kind: 'route', application: 'matport', writer: 'matport', session: 'matport' });
  assert.deepEqual(await decideOneAccountRoute(otherPort, 'application', read, config), { kind: 'deny' });
  await assert.rejects(verify(await token(matport, enrolled), legacy));
  await assert.rejects(verify(await token(legacy, enrolled, 'different-id'), legacy));
  for (const field of Object.keys(ready) as Array<keyof MappingCounts>) {
    assert.deepEqual(await decideOneAccountRoute(pilot, 'application',
      async () => ({ ...ready, [field]: 0 }), config), { kind: 'deny' });
    assert.deepEqual(await decideOneAccountRoute(pilot, 'application',
      async () => ({ ...ready, [field]: 2 }), config), { kind: 'deny' });
  }
  assert.deepEqual(await decideOneAccountRoute(pilot, 'application', async () => { throw Error(); }, config), { kind: 'deny' });
  assert.deepEqual(await decideOneAccountRoute(pilot, 'application', read,
    { ...config, MATPORT_ONE_ACCOUNT_GATE_MODE: 'off' }), { kind: 'deny' });
  assert.deepEqual(await decideOneAccountRoute(pilot, 'application', read,
    { ...config, MATPORT_GATE_ISSUER: legacy }), { kind: 'deny' });
});

test('the server authentication boundary requires the signed app mapping for the enrolled issuer', async () => {
  const keys = await generateKeyPair('EdDSA');
  const jwk = { ...await exportJWK(keys.publicKey), kid: 'route-test', alg: 'EdDSA' };
  const env = {
    ...config, MATMETRICS_AUTH_ISSUER: legacy, MATMETRICS_AUTH_AUDIENCE: 'matmetrics-api',
    MATMETRICS_AUTH_JWKS_URL: `${legacy}/jwks`, MATPORT_AUTH_JWKS_URL: `${matport}/api/auth/jwks`,
    MATPORT_GATE_LEGACY_ISSUER: legacy, MATMETRICS_AUTH_TEST_MODE: 'false',
    CLOUDFLARE_DATA_WORKER_URL: 'https://data.example.test', MATMETRICS_INTERNAL_API_SECRET: 'synthetic-test-secret',
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  let counts = ready;
  let reads = 0;
  Object.assign(process.env, env);
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === `${matport}/api/auth/jwks` || url === `${legacy}/jwks`) return Response.json({ keys: [jwk] });
    assert.equal(url, 'https://data.example.test/v1/identity-route-mapping');
    assert.equal(new Headers(init?.headers).get('x-matmetrics-user-id'), enrolled);
    assert.match(new Headers(init?.headers).get('authorization') ?? '', /^Bearer [a-f0-9]{64}$/);
    reads++;
    return Response.json(counts);
  };
  try {
    const signed = async (issuer: string, id: string) => new SignJWT({ appUserId: id })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'route-test' }).setIssuer(issuer)
      .setSubject(id).setAudience('matmetrics-api').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
    const authenticate = async (issuer: string, id: string) => requireAuthenticatedUser(new NextRequest(
      'https://app.example.test/api/preferences?pilot=true', { headers: { authorization: `Bearer ${await signed(issuer, id)}` } },
    ));
    const pilot = await authenticate(matport, enrolled);
    assert.ok(!(pilot instanceof NextResponse));
    assert.equal(pilot.oneAccountRoute?.application, 'matport');
    process.env.MATPORT_ONE_ACCOUNT_GATE_MODE = 'rollback';
    const rolledBack = await authenticate(matport, enrolled);
    assert.ok(!(rolledBack instanceof NextResponse));
    assert.deepEqual(rolledBack.oneAccountRoute, { application: 'matmetrics', writer: 'matport', session: 'matport' });
    counts = { ...ready, exactCount: 0 };
    assert.equal((await authenticate(matport, enrolled) as NextResponse).status, 403);
    assert.equal((await authenticate(matport, 'synthetic-other') as NextResponse).status, 401);
    counts = ready;
    const legacyRead = await authenticate(legacy, enrolled);
    assert.ok(!(legacyRead instanceof NextResponse));
    assert.deepEqual(legacyRead.oneAccountRoute, { application: 'matmetrics', writer: 'matport', session: 'matmetrics' });
    counts = { ...ready, exactCount: 0 };
    for (const mode of ['enabled', '']) {
      process.env.MATPORT_ONE_ACCOUNT_GATE_MODE = mode;
      assert.equal((await authenticate(matport, enrolled) as NextResponse).status, 500);
    }
    process.env.MATPORT_ONE_ACCOUNT_GATE_MODE = 'pilot';
    delete process.env.MATPORT_GATE_ISSUER;
    assert.equal((await authenticate(matport, enrolled) as NextResponse).status, 500);
    process.env.MATPORT_GATE_ISSUER = matport;
    process.env.MATMETRICS_AUTH_ISSUER = 'https://unlisted.example.test';
    assert.equal((await authenticate('https://unlisted.example.test', enrolled) as NextResponse).status, 500);
    process.env.MATMETRICS_AUTH_ISSUER = legacy;
    counts = ready;
    const restoredPilot = await authenticate(matport, enrolled);
    assert.ok(!(restoredPilot instanceof NextResponse));
    assert.equal(restoredPilot.oneAccountRoute?.application, 'matport');
    assert.equal(reads, 5, 'nonenrolled and wrong-subject requests do not read the mapping');
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  }
});
