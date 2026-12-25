import assert from 'node:assert/strict';
import test from 'node:test';
import { allowSharedRequest } from './shared-app-policy.mjs';

const origin = 'https://matport-gate-legacy-20261224.example.workers.dev';
const env = { MATMETRICS_REHEARSAL_FAKE_EMAILS: 'true', MATMETRICS_AUTH_PUBLIC_URL: origin,
  MATMETRICS_AUTH_FRONTEND_ORIGIN: 'https://matport-gate-rehearsal-20261224.vercel.app',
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
});
