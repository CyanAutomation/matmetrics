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

test('legacy Auth Worker accepts the same explicitly configured MatPort Preview project and team', async () => {
  const project = 'matport-gate-20261230-1810';
  const team = 'cyanautomations-projects';
  const host = `${project}-app123-${team}.vercel.app`;
  const previewOrigin = `https://${host}`;
  const previewEnv = {
    ...env,
    VERCEL_ENV: 'preview',
    MATMETRICS_AUTH_FRONTEND_ORIGIN: previewOrigin,
    MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: project,
    MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: team,
  };
  assert.equal(await allowSharedRequest(new Request(origin + '/api/auth/jwks'), previewEnv), true);

  for (const value of [undefined, '', 'development', 'production']) {
    const unmarkedEnv = { ...previewEnv };
    if (value === undefined) delete unmarkedEnv.VERCEL_ENV;
    else unmarkedEnv.VERCEL_ENV = value;
    assert.equal(await allowSharedRequest(new Request(origin + '/api/auth/jwks'), unmarkedEnv), false,
      `unexpectedly accepted configured Preview with VERCEL_ENV=${String(value)}`);
  }

  for (const [frontend, overrides] of [
    [`https://${project}-app123-other-team.vercel.app`, {}],
    [`https://other-project-app123-${team}.vercel.app`, {}],
    [`https://${project}.vercel.app`, {}],
    [`https://${project}-${team}.vercel.app`, {}],
    [`https://${project}-app123-${team}.vercel.app.attacker.test`, {}],
    [`http://${project}-app123-${team}.vercel.app`, {}],
    [`https://${project}-app123-${team}.vercel.app:444`, {}],
    [previewOrigin + '/path', {}],
    [previewOrigin + '?unexpected=1', {}],
    [`https://${project}-prod123-${team}.vercel.app`, { VERCEL_ENV: 'production' }],
    ['https://matmetrics-teal.vercel.app', {}],
    [previewOrigin, { MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: 'other-project' }],
    [previewOrigin, { MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: '' }],
    [previewOrigin, { MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: 'other-team' }],
    [previewOrigin, { MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: '' }],
    [previewOrigin, { MATMETRICS_REHEARSAL_FAKE_EMAILS: 'false' }],
    [previewOrigin, { MATPORT_ONE_ACCOUNT_GATE_MODE: 'off' }],
    [previewOrigin, { MATPORT_GATE_CANONICAL_ID: '' }],
    [previewOrigin, { MATPORT_REHEARSAL_EXPIRES_AT: '2000-01-01T00:00:00Z' }],
  ]) {
    assert.equal(await allowSharedRequest(new Request(origin + '/api/auth/jwks'), {
      ...previewEnv, MATMETRICS_AUTH_FRONTEND_ORIGIN: frontend, ...overrides,
    }), false, `unexpectedly accepted ${frontend} with ${JSON.stringify(overrides)}`);
  }
  const signIn = new Request(origin + '/api/auth/sign-in/email', {
    method: 'POST', body: JSON.stringify({ email: 'real-account@example.com', password: 'test-password' }),
  });
  assert.equal(await allowSharedRequest(signIn, previewEnv), false);
});
