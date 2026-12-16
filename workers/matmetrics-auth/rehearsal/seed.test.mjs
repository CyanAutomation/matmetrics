import assert from 'node:assert/strict';
import test from 'node:test';
import { REHEARSAL_EMAIL, REHEARSAL_ORIGIN, seedSyntheticUser } from './seed.mjs';

function statuses(...rows) {
  const values = [...rows];
  return async () => [values.shift() ?? { total: 1, verified: 1 }];
}

test('seeds only the fixed synthetic address through the Access-protected fixture origin', async () => {
  let call;
  const result = await seedSyntheticUser({
    workerOrigin: 'https://matmetrics-auth-rehearsal.account.workers.dev',
    clientId: 'test-access-id',
    clientSecret: 'test-access-secret',
    password: 'test-only-password-123',
    query: statuses({ total: 0 }, { total: 1, verified: 1 }),
    wait: async () => {},
    fetcher: async (url, init) => {
      call = { url, init };
      return new Response(null, { status: 200 });
    },
  });
  assert.deepEqual(result, { users: 1, verified: 1 });
  assert.equal(call.url, 'https://matmetrics-auth-rehearsal.account.workers.dev/api/auth/sign-up/email');
  assert.equal(call.init.headers.origin, REHEARSAL_ORIGIN);
  assert.equal(call.init.headers['cf-access-client-secret'], 'test-access-secret');
  assert.deepEqual(JSON.parse(call.init.body), {
    name: 'Passkey rehearsal', email: REHEARSAL_EMAIL, password: 'test-only-password-123',
  });
  assert.equal(call.init.credentials, 'omit');
  assert.equal(call.init.redirect, 'error');
});

test('refuses alternate Worker origins and non-empty rehearsal databases before signup', async () => {
  let calls = 0;
  const common = {
    clientId: 'test-access-id', clientSecret: 'test-access-secret',
    password: 'test-only-password-123',
    query: statuses({ total: 0 }), wait: async () => {},
    fetcher: async () => { calls++; return new Response(null, { status: 200 }); },
  };
  await assert.rejects(() => seedSyntheticUser({ ...common, workerOrigin: 'https://other.example' }), /not allowlisted/);
  await assert.rejects(() => seedSyntheticUser({ ...common, workerOrigin: 'https://matmetrics-auth-rehearsal.account.workers.dev', query: statuses({ total: 1 }) }), /must be empty/);
  assert.equal(calls, 0);
});

test('stops unless the fixed synthetic user becomes verified', async () => {
  let waits = 0;
  await assert.rejects(() => seedSyntheticUser({
    workerOrigin: 'https://matmetrics-auth-rehearsal.account.workers.dev',
    clientId: 'test-access-id', clientSecret: 'test-access-secret',
    password: 'test-only-password-123',
    query: statuses({ total: 0 }, ...Array.from({ length: 30 }, () => ({ total: 1, verified: 0 }))),
    wait: async () => { waits++; },
    fetcher: async () => new Response(null, { status: 200 }),
  }), /not verified/);
  assert.equal(waits, 30);
});
