import assert from 'node:assert/strict';
import test from 'node:test';
import { allowSharedRequest } from './shared-app-policy.mjs';

const origin = 'https://matport-gate-legacy-20261224.example.workers.dev';
const env = { MATMETRICS_REHEARSAL_FAKE_EMAILS: 'true', MATMETRICS_AUTH_PUBLIC_URL: origin,
  MATMETRICS_AUTH_FRONTEND_ORIGIN: 'https://matmetrics-legacy-fixture-example-team.vercel.app',
  MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot', MATPORT_GATE_CANONICAL_ID: 'synthetic-pilot',
  MATPORT_REHEARSAL_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString() };

test('legacy fixture accepts only the isolated origin and synthetic canary operations', async () => {
  const post = (email) => new Request(`${origin}/api/auth/sign-in/email`, {
    method: 'POST', body: JSON.stringify({ email, password: 'test-password' }),
  });
  assert.equal(await allowSharedRequest(post('synthetic-canary@example.test'), env), true);
  assert.equal(await allowSharedRequest(post('synthetic-pilot@example.test'), env), false);
  assert.equal(await allowSharedRequest(new Request(`${origin}/api/auth/passkey/verify-authentication`), env), false);
  assert.equal(await allowSharedRequest(new Request('https://production.example/api/auth/jwks'), env), false);
  assert.equal(await allowSharedRequest(post('synthetic-canary@example.test'), {
    ...env, MATPORT_REHEARSAL_EXPIRES_AT: '2000-01-01T00:00:00Z',
  }), false);
  for (const frontend of ['https://matmetrics-teal.vercel.app',
    'https://matmetrics-legacy-fixture-example.vercel.app.attacker.test',
    'https://matmetrics-legacy-fixture-example.vercel.app/path']) {
    assert.equal(await allowSharedRequest(post('synthetic-canary@example.test'), {
      ...env, MATMETRICS_AUTH_FRONTEND_ORIGIN: frontend,
    }), false);
  }
});

test('legacy policy accepts only the explicitly pinned rehearsal run and account', async () => {
  const fresh = 'https://matport-gate-legacy-20261228-1205.scheimann.workers.dev';
  const scoped = { ...env, MATMETRICS_AUTH_PUBLIC_URL: fresh,
    MATPORT_REHEARSAL_RUN_ID: '20261228-1205', MATPORT_REHEARSAL_WORKERS_SUBDOMAIN: 'scheimann' };
  const request = (host) => new Request(host + '/api/auth/jwks');
  assert.equal(await allowSharedRequest(request(fresh), scoped), true);
  for (const host of [origin, fresh.replace('1205', '1206'), fresh.replace('scheimann', 'other'),
    fresh.replace('-legacy-', '-identity-'), fresh + '.attacker.test']) {
    assert.equal(await allowSharedRequest(request(host), { ...scoped, MATMETRICS_AUTH_PUBLIC_URL: host }), false);
  }
  assert.equal(await allowSharedRequest(request(fresh), { ...scoped, MATPORT_REHEARSAL_WORKERS_SUBDOMAIN: '' }), false);
  assert.equal(await allowSharedRequest(request(fresh), { ...scoped, MATPORT_REHEARSAL_EXPIRES_AT: '2000-01-01' }), false);
});

test('partial run configuration never falls back to the legacy Worker', async () => {
  const request = new Request(origin + '/api/auth/jwks');
  assert.equal(await allowSharedRequest(request, env), true);
  for (const partial of [
    { MATPORT_REHEARSAL_RUN_ID: '20261228-1205' },
    { MATPORT_REHEARSAL_WORKERS_SUBDOMAIN: 'scheimann' },
  ]) {
    assert.equal(await allowSharedRequest(request, { ...env, ...partial }), false);
  }
});
