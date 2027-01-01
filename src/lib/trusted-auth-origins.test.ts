import assert from 'node:assert/strict';
import test from 'node:test';
import { getTrustedAuthOriginConfiguration } from './trusted-auth-origins';

const productionConfig = {
  ENVIRONMENT: 'production',
  MATMETRICS_AUTH_PUBLIC_URL: 'https://matmetrics-teal.vercel.app',
  MATMETRICS_AUTH_FRONTEND_ORIGIN: 'https://matmetrics-teal.vercel.app',
  MATMETRICS_AUTH_RP_ID: 'matmetrics-teal.vercel.app',
};

test('preserves the current production origin and RP ID', () => {
  const config = getTrustedAuthOriginConfiguration(productionConfig);

  assert.equal(config.publicUrl, 'https://matmetrics-teal.vercel.app');
  assert.equal(config.rpId, 'matmetrics-teal.vercel.app');
  assert.deepEqual(config.trustedOrigins, ['https://matmetrics-teal.vercel.app']);
  assert.deepEqual(config.passkeyOrigins, ['https://matmetrics-teal.vercel.app']);
});

test('supports additional explicitly configured origins under the existing RP ID', () => {
  const config = getTrustedAuthOriginConfiguration({
    ...productionConfig,
    MATMETRICS_AUTH_ADDITIONAL_FRONTEND_ORIGINS:
      'https://companion.matmetrics-teal.vercel.app,https://auth.matmetrics-teal.vercel.app',
  });

  assert.deepEqual(config.trustedOrigins, [
    'https://matmetrics-teal.vercel.app',
    'https://companion.matmetrics-teal.vercel.app',
    'https://auth.matmetrics-teal.vercel.app',
  ]);
  assert.deepEqual(config.passkeyOrigins, config.trustedOrigins);
});

test('allows HTTP localhost only in explicit development configuration', () => {
  const config = getTrustedAuthOriginConfiguration({
    ENVIRONMENT: 'development',
    MATMETRICS_AUTH_PUBLIC_URL: 'http://localhost:9002',
    MATMETRICS_AUTH_FRONTEND_ORIGIN: 'http://localhost:9002',
    MATMETRICS_AUTH_RP_ID: 'localhost',
  });

  assert.deepEqual(config.trustedOrigins, ['http://localhost:9002']);
  assert.throws(
    () => getTrustedAuthOriginConfiguration({
      ...productionConfig,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: 'http://localhost:9002',
      MATMETRICS_AUTH_PUBLIC_URL: 'http://localhost:9002',
      MATMETRICS_AUTH_RP_ID: 'localhost',
    }),
    /HTTPS/,
  );
});

test('rejects wildcards, credentials, paths, queries, and lookalike origins', () => {
  for (const origin of [
    '*',
    'https://user:password@matmetrics-teal.vercel.app',
    'https://matmetrics-teal.vercel.app/path',
    'https://matmetrics-teal.vercel.app?next=/',
    'https://matmetrics-teal.vercel.app.attacker.test',
  ]) {
    assert.throws(
      () => getTrustedAuthOriginConfiguration({
        ...productionConfig,
        MATMETRICS_AUTH_ADDITIONAL_FRONTEND_ORIGINS: origin,
      }),
    );
  }
});

test('rejects an additional origin outside the configured WebAuthn RP ID', () => {
  assert.throws(
    () => getTrustedAuthOriginConfiguration({
      ...productionConfig,
      MATMETRICS_AUTH_ADDITIONAL_FRONTEND_ORIGINS: 'https://companion.example.test',
    }),
    /RP ID/,
  );
});

test('rejects a primary frontend outside the RP ID and wildcard RP IDs', () => {
  assert.throws(
    () => getTrustedAuthOriginConfiguration({
      ...productionConfig,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: 'https://matmetrics-teal.vercel.app.attacker.test',
    }),
    /RP ID/,
  );
  assert.throws(
    () => getTrustedAuthOriginConfiguration({
      ...productionConfig,
      MATMETRICS_AUTH_RP_ID: '*',
    }),
    /exact domain/,
  );
});

test('requires explicit environment and origin configuration', () => {
  assert.throws(
    () => getTrustedAuthOriginConfiguration({
      MATMETRICS_AUTH_PUBLIC_URL: productionConfig.MATMETRICS_AUTH_PUBLIC_URL,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: productionConfig.MATMETRICS_AUTH_FRONTEND_ORIGIN,
      MATMETRICS_AUTH_RP_ID: productionConfig.MATMETRICS_AUTH_RP_ID,
    }),
    /ENVIRONMENT/,
  );
  assert.throws(
    () => getTrustedAuthOriginConfiguration({ ENVIRONMENT: 'production' }),
    /required/,
  );
});

test('keeps the server-side auth URL separate from browser origins', () => {
  const config = getTrustedAuthOriginConfiguration({
    ...productionConfig,
    MATMETRICS_AUTH_PUBLIC_URL: 'https://matmetrics-auth-production.scheimann.workers.dev',
  });

  assert.equal(config.publicUrl, 'https://matmetrics-auth-production.scheimann.workers.dev');
  assert.deepEqual(config.trustedOrigins, ['https://matmetrics-teal.vercel.app']);
  assert.deepEqual(config.passkeyOrigins, ['https://matmetrics-teal.vercel.app']);
});

const pilotConfig = {
  ENVIRONMENT: 'pilot',
  VERCEL_ENV: 'preview',
  MATMETRICS_AUTH_PUBLIC_URL: 'https://matport-gate-legacy-20261230-2300.scheimann.workers.dev',
  MATMETRICS_AUTH_FRONTEND_ORIGIN: 'https://matport-gate-20261230-2300-abcdef123-cyanautomations-projects.vercel.app',
  MATMETRICS_AUTH_RP_ID: 'matport-gate-20261230-2300-abcdef123-cyanautomations-projects.vercel.app',
  MATPORT_REHEARSAL_RUN_ID: '20261230-2300',
  MATPORT_REHEARSAL_WORKERS_SUBDOMAIN: 'scheimann',
  MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: 'matport-gate-20261230-2300',
  MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: 'cyanautomations-projects',
  MATMETRICS_REHEARSAL_FAKE_EMAILS: 'true',
  MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot',
  MATPORT_REHEARSAL_EXPIRES_AT: new Date(Date.now() + 25 * 60_000).toISOString(),
};

test('accepts only the scoped, expiring legacy Worker pilot origin', () => {
  const config = getTrustedAuthOriginConfiguration(pilotConfig);
  assert.equal(config.publicUrl, pilotConfig.MATMETRICS_AUTH_PUBLIC_URL);
  assert.deepEqual(config.trustedOrigins, [pilotConfig.MATMETRICS_AUTH_FRONTEND_ORIGIN]);
});

test('rejects missing or malformed pilot frontend origins without a URL parsing crash', () => {
  for (const frontend of [undefined, '', '   ', 'not a URL']) {
    assert.throws(
      () => getTrustedAuthOriginConfiguration({ ...pilotConfig, MATMETRICS_AUTH_FRONTEND_ORIGIN: frontend }),
      /ENVIRONMENT must be explicitly set/,
    );
  }
});

test('rejects incomplete, expired, excessive and mismatched pilot scopes', () => {
  for (const override of [
    { VERCEL_ENV: 'production' },
    { VERCEL_ENV: undefined },
    { MATPORT_REHEARSAL_RUN_ID: '' },
    { MATPORT_REHEARSAL_WORKERS_SUBDOMAIN: 'other' },
    { MATMETRICS_AUTH_PUBLIC_URL: 'https://matport-gate-identity-20261230-2300.scheimann.workers.dev' },
    { MATMETRICS_AUTH_FRONTEND_ORIGIN: 'https://matmetrics-teal.vercel.app' },
    { MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: 'other-project' },
    { MATMETRICS_REHEARSAL_FAKE_EMAILS: 'false' },
    { MATPORT_ONE_ACCOUNT_GATE_MODE: 'off' },
    { MATPORT_REHEARSAL_EXPIRES_AT: '2000-01-01T00:00:00Z' },
    { MATPORT_REHEARSAL_EXPIRES_AT: new Date(Date.now() + 31 * 60_000).toISOString() },
  ]) {
    assert.throws(() => getTrustedAuthOriginConfiguration({ ...pilotConfig, ...override }));
  }
});

test('accepts the scoped configuration during workerd initialization without a clock', (context) => {
  context.mock.method(Date, 'now', () => 0);
  assert.deepEqual(getTrustedAuthOriginConfiguration(pilotConfig).trustedOrigins,
    [pilotConfig.MATMETRICS_AUTH_FRONTEND_ORIGIN]);
});

test('rejects legacy pilot origin substitutions and extra browser origins', () => {
  for (const patch of [
    { MATMETRICS_AUTH_PUBLIC_URL: 'https://matport-gate-identity-20261230-2300.scheimann.workers.dev' },
    { MATMETRICS_AUTH_PUBLIC_URL: 'https://matport-gate-legacy-20261230-2300.other.workers.dev' },
    { MATMETRICS_AUTH_RP_ID: 'matmetrics-teal.vercel.app' },
    { MATMETRICS_AUTH_ADDITIONAL_FRONTEND_ORIGINS: 'https://other.example.test' },
    { MATMETRICS_AUTH_FRONTEND_ORIGIN: 'https://matport-gate-20261230-2300.vercel.app' },
    { MATPORT_REHEARSAL_EXPIRES_AT: undefined },
    { MATPORT_REHEARSAL_RUN_ID: undefined, MATPORT_REHEARSAL_WORKERS_SUBDOMAIN: undefined },
  ]) assert.throws(() => getTrustedAuthOriginConfiguration({ ...pilotConfig, ...patch }));
});
