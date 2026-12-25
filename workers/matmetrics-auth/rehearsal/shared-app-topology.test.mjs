import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../../matmetrics-data/src/index.ts';

function createDataWorkerSignature(secret, timestamp, method, path, body, userId) {
  const digest = createHash('sha256').update(body).digest('hex');
  return createHmac('sha256', secret)
    .update(JSON.stringify(['v2', timestamp, method, path, userId, digest])).digest('hex');
}

const data = new URL('../../matmetrics-data/migrations/', import.meta.url);
const legacy = new URL('./migrations/', import.meta.url);
const sql = (base, file) => readFileSync(new URL(file, base), 'utf8');

test('shared app D1 uses one migration owner and isolates the legacy and pilot accounts', async () => {
  for (const [app, auth] of [
    ['0003_better_auth_identity.sql', '0001_auth_identity.sql'],
    ['0004_auth_registration_guards.sql', '0002_auth_guards.sql'],
    ['0005_better_auth_identity_trigger.sql', '0003_identity_triggers.sql'],
  ]) assert.equal(sql(data, app), sql(legacy, auth));
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    for (const file of ['0001_initial.sql', '0002_background_jobs.sql',
      '0003_better_auth_identity.sql', '0004_auth_registration_guards.sql',
      '0005_better_auth_identity_trigger.sql', '0006_retire_firebase_auth.sql']) db.exec(sql(data, file));
    assert.throws(() => db.exec(sql(legacy, '0001_auth_identity.sql')), /already exists/);
    db.exec(sql(new URL('./shared-migrations/', import.meta.url), '0007_rehearsal_protected_identity.sql'));
    const now = Date.now();
    db.prepare('INSERT INTO rehearsal_protected_identity (id, email) VALUES (?, ?)')
      .run('pilot', 'synthetic-pilot@example.test');
    db.prepare('INSERT INTO app_users VALUES (?, ?, ?)').run('pilot', now, now);
    db.prepare('INSERT INTO auth_identities VALUES (?, ?, ?, ?, ?)')
      .run('pilot-map', 'pilot', 'better-auth', 'pilot', now);
    db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)')
      .run('canary', 'Canary', 'synthetic-canary@example.test', now, now);
    const counts = db.prepare(`SELECT
      (SELECT count(*) FROM auth_identities WHERE provider='better-auth' AND provider_subject=?) AS subjectCount,
      (SELECT count(*) FROM auth_identities WHERE provider='better-auth' AND app_user_id=?) AS canonicalCount,
      (SELECT count(*) FROM auth_identities WHERE provider='better-auth' AND provider_subject=? AND app_user_id=?) AS exactCount,
      (SELECT count(*) FROM app_users WHERE id=?) AS appUserCount`);
    for (const id of ['pilot', 'canary']) {
      assert.deepEqual(Object.values(counts.get(id, id, id, id, id)), [1, 1, 1, 1]);
    }
    const pref = db.prepare('INSERT INTO user_preferences VALUES (?, ?, ?, ?)');
    pref.run('pilot', '{"theme":"dark"}', 1, now);
    pref.run('canary', '{"theme":"light"}', 1, now);
    const read = db.prepare('SELECT preferences_json FROM user_preferences WHERE user_id=?');
    assert.equal(read.get('pilot').preferences_json, '{"theme":"dark"}');
    assert.equal(read.get('canary').preferences_json, '{"theme":"light"}');
    assert.throws(() => db.prepare('INSERT INTO user (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)')
      .run('other', 'Pilot', 'synthetic-pilot@example.test', now, now), /REHEARSAL_IDENTITY_PROTECTED/);
    assert.throws(() => db.prepare('INSERT INTO session (id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)')
      .run('s', now + 1000, 'synthetic-token', now, now, 'pilot'), /REHEARSAL_IDENTITY_PROTECTED/);
    db.prepare('INSERT INTO session (id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)')
      .run('canary-session', now + 1000, 'canary-token', now, now, 'canary');
    assert.equal(db.prepare('SELECT count(*) AS n FROM session WHERE userId=?').get('pilot').n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM session WHERE userId=?').get('canary').n, 1);

    // Exercise the real signed Data Worker routes against the same database.
    const binding = { prepare: (query) => ({ bind: (...values) => ({
      first: async () => db.prepare(query).get(...values) ?? null,
      all: async () => ({ results: db.prepare(query).all(...values) }),
      run: async () => db.prepare(query).run(...values),
    }) }) };
    const secret = 'synthetic-data-worker-secret';
    async function call(id, path, method = 'GET', body = '', signAs = id) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = createDataWorkerSignature(secret, timestamp, method, path, body, signAs);
      return worker.fetch(new Request(`https://data.example.test${path}`, {
        method, headers: { authorization: `Bearer ${signature}`, 'x-matmetrics-timestamp': timestamp,
          'x-matmetrics-user-id': id }, ...(body ? { body } : {}),
      }), { DB: binding, MATMETRICS_INTERNAL_API_SECRET: secret });
    }
    for (const id of ['pilot', 'canary']) {
      const mapping = await call(id, '/v1/identity-route-mapping');
      assert.equal(mapping.status, 200);
      assert.deepEqual(Object.values(await mapping.json()), [1, 1, 1, 1]);
    }
    assert.deepEqual(await (await call('canary', '/v1/preferences')).json(),
      { preferences: { theme: 'light' }, revision: 1 });
    const changed = await call('canary', '/v1/preferences', 'PUT',
      JSON.stringify({ preferences: { theme: 'blue' }, revision: 1 }));
    assert.equal(changed.status, 200);
    assert.deepEqual(await (await call('pilot', '/v1/preferences')).json(),
      { preferences: { theme: 'dark' }, revision: 1 });
    assert.equal((await call('pilot', '/v1/preferences', 'GET', '', 'canary')).status, 401);
  } finally { db.close(); }
});
