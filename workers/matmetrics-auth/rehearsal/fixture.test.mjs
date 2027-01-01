import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const migrations = [
  ['0001_auth_identity.sql', '../../matmetrics-data/migrations/0003_better_auth_identity.sql'],
  ['0002_auth_guards.sql', '../../matmetrics-data/migrations/0004_auth_registration_guards.sql'],
  ['0003_identity_triggers.sql', '../../matmetrics-data/migrations/0005_better_auth_identity_trigger.sql'],
];

for (const [fixture, source] of migrations) {
  test(`keeps ${fixture} byte-for-byte aligned with the MatMetrics auth schema`, async () => {
    const fixtureSql = await readFile(new URL(`./migrations/${fixture}`, import.meta.url), 'utf8');
    const sourceSql = await readFile(new URL(source, import.meta.url), 'utf8');
    assert.equal(fixtureSql, sourceSql);
  });
}

test('pins a distinct disposable D1, the test origin and RP ID, with preview URLs off', async () => {
  const config = JSON.parse(await readFile(new URL('../wrangler.rehearsal.jsonc', import.meta.url), 'utf8'));
  assert.equal(config.name, 'matmetrics-auth-rehearsal');
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes, undefined);
  assert.deepEqual(config.d1_databases[0], {
    binding: 'DB',
    database_name: 'matmetrics-auth-rehearsal',
    database_id: '00000000-0000-0000-0000-000000000101',
    migrations_dir: 'rehearsal/migrations',
  });
  assert.equal(config.vars.MATMETRICS_AUTH_PUBLIC_URL, 'https://matmetrics-teal.vercel.app');
  assert.equal(config.vars.MATMETRICS_AUTH_FRONTEND_ORIGIN, 'https://matmetrics-teal.vercel.app');
  assert.equal(config.vars.VERCEL_ENV, 'preview');
  assert.equal(config.vars.MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME, '');
  assert.equal(config.vars.MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG, '');
  assert.equal(config.vars.MATMETRICS_AUTH_RP_ID, 'matmetrics-teal.vercel.app');
  assert.equal(config.vars.MATMETRICS_AUTH_ISSUER, 'https://matmetrics-auth-rehearsal.invalid');
  assert.equal(config.vars.MATMETRICS_AUTH_AUDIENCE, 'matmetrics-passkey-rehearsal');
  assert.equal(config.vars.MATMETRICS_PASSKEY_ENROLMENT_ENABLED, 'true');
  assert.equal(config.vars.MATMETRICS_REHEARSAL_FAKE_EMAILS, 'true');
});

test('uses string rate-limit namespace IDs distinct from the stock Worker', async () => {
  const config = JSON.parse(await readFile(new URL('../wrangler.rehearsal.jsonc', import.meta.url), 'utf8'));
  const stock = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const rehearsalIds = config.ratelimits.map(({ namespace_id }) => namespace_id);
  const stockIds = [...stock.matchAll(/"namespace_id"\s*:\s*"([^"]+)"/g)].map(([, id]) => id);

  assert.equal(rehearsalIds.length, 2);
  assert.ok(rehearsalIds.every((id) => typeof id === 'string'));
  assert.equal(new Set(rehearsalIds).size, rehearsalIds.length);
  assert.ok(rehearsalIds.every((id) => !stockIds.includes(id)));
});

test('skips automatic Vercel deployment for the preparation branch', async () => {
  const config = JSON.parse(await readFile(new URL('../../../vercel.json', import.meta.url), 'utf8'));
  assert.equal(config.git.deploymentEnabled['codex/isolated-passkey-rehearsal-fixtures'], false);
  assert.equal(config.git.deploymentEnabled['fix/isolated-legacy-preview-guard'], false);
});

test('keeps the stock Worker and Keiko endpoint outside the rehearsal fixture', async () => {
  const stock = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const entry = await readFile(new URL('./entry.mjs', import.meta.url), 'utf8');
  assert.match(stock, /"name": "matmetrics-auth"/);
  assert.match(stock, /"main": "src\/index.ts"/);
  assert.match(entry, /__internal\/keiko-token/);
});

test('fake email only auto-verifies the fixed synthetic address and makes no network call', async () => {
  const fakeEmail = await readFile(new URL('./fake-resend.mjs', import.meta.url), 'utf8');
  assert.match(fakeEmail, /passkey-rehearsal@example\.test/);
  assert.match(fakeEmail, /UPDATE user SET emailVerified = 1/);
  assert.doesNotMatch(fakeEmail, /\bfetch\s*\(/);
});
