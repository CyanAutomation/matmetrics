import assert from 'node:assert/strict';
import test from 'node:test';
import { authFrontendOrigin } from './rehearsal-frontend-origin.server';

test('only the active isolated preview can derive its exact deployment origin', () => {
  const env = {
    VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_URL: 'matmetrics-legacy-fixture-example-team.vercel.app',
    MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot', MATMETRICS_LEGACY_HISTORY_REHEARSAL: 'enabled',
    MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
  };
  assert.equal(authFrontendOrigin(env), `https://${env.VERCEL_URL}`);
  for (const overrides of [
    { VERCEL_ENV: 'production' }, { VERCEL_URL: 'matmetrics-teal.vercel.app' },
    { VERCEL_URL: `${env.VERCEL_URL}/path` }, { VERCEL_URL: `${env.VERCEL_URL}:8443` },
    { VERCEL_URL: `https://${env.VERCEL_URL}` },
    { MATPORT_ONE_ACCOUNT_GATE_MODE: 'off' }, { MATMETRICS_LEGACY_HISTORY_REHEARSAL: '' },
    { MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: new Date(Date.now() - 1000).toISOString() },
  ]) assert.equal(authFrontendOrigin({ ...env, ...overrides }), undefined);
  assert.equal(authFrontendOrigin({ ...env, MATMETRICS_AUTH_FRONTEND_ORIGIN: 'https://configured.example.test' }),
    'https://configured.example.test');
});
