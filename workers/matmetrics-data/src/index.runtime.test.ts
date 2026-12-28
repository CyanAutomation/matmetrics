import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import worker, { type Env } from './index';
import { rehearsalRouteResponse } from './rehearsal-route-control.ts';

const INTERNAL_SECRET = 'worker-integration-secret';

type TestJob = {
  id: string;
  user_id: string;
  type: 'log-doctor-scan' | 'github-health';
  status: 'queued' | 'running' | 'completed' | 'failed';
  payload_json: string;
  result_json: string | null;
  error_message: string | null;
  attempts: number;
  created_at: number;
  updated_at: number;
};

class WorkerTestDatabase {
  readonly jobs = new Map<string, TestJob>();

  prepare(sql: string) {
    return {
      bind: (...params: unknown[]) => ({
        first: async <T>() => {
          if (sql.includes('FROM user_preferences')) return null;
          if (sql.includes('FROM background_jobs')) {
            return (this.jobs.get(String(params.at(-1))) ?? null) as T | null;
          }
          return null;
        },
        all: async <T>() => ({ results: [] as T[] }),
        run: async () => {
          if (sql.includes('INSERT INTO background_jobs')) {
            const job: TestJob = {
              id: params[0] as string,
              user_id: params[1] as string,
              type: params[2] as TestJob['type'],
              status: params[3] as TestJob['status'],
              payload_json: params[4] as string,
              result_json: null,
              error_message: null,
              attempts: params[5] as number,
              created_at: params[6] as number,
              updated_at: params[7] as number,
            };
            this.jobs.set(job.id, job);
            return { success: true };
          }
          if (sql.includes('UPDATE background_jobs')) {
            const job = this.jobs.get(String(params.at(-1)));
            if (!job) return { success: false };

            let index = 0;
            job.status = params[index++] as TestJob['status'];
            if (sql.includes('result_json = ?')) {
              job.result_json = params[index++] as string;
            }
            if (sql.includes('error_message = ?')) {
              job.error_message = params[index++] as string;
            } else if (sql.includes('error_message = NULL')) {
              job.error_message = null;
            }
            if (sql.includes('attempts = ?')) {
              job.attempts = params[index++] as number;
            }
            job.updated_at = params[index] as number;
            return { success: true };
          }
          return { success: true };
        },
      }),
    };
  }
}

class WorkerTestQueue {
  readonly messages: Array<{ id: string }> = [];

  async send(message: { id: string }): Promise<void> {
    this.messages.push(message);
  }
}

function createEnv(
  database = new WorkerTestDatabase(),
  secret = INTERNAL_SECRET
) {
  const queue = new WorkerTestQueue();
  const env = {
    DB: database,
    BACKGROUND_JOBS: queue,
    MATMETRICS_INTERNAL_API_SECRET: secret,
    MATMETRICS_BACKGROUND_EXECUTOR_URL: 'https://executor.example.test',
    MATMETRICS_BACKGROUND_EXECUTOR_SECRET: 'executor-secret',
  } as unknown as Env;
  return { env, database, queue };
}

function makeJob(overrides: Partial<TestJob> = {}): TestJob {
  return {
    id: 'job-runtime-1',
    user_id: 'user-1',
    type: 'log-doctor-scan',
    status: 'queued',
    payload_json:
      '{"type":"log-doctor-scan","config":{"owner":"dojo","repo":"matmetrics"}}',
    result_json: null,
    error_message: null,
    attempts: 0,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    ...overrides,
  };
}

async function signedHeaders(
  method: string,
  path: string,
  body: string,
  secret = INTERNAL_SECRET,
  userId = 'user-1'
): Promise<Headers> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const encoder = new TextEncoder();
  const bodyHash = [...new Uint8Array(
    await crypto.subtle.digest('SHA-256', encoder.encode(body))
  )]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = [...new Uint8Array(
    await crypto.subtle.sign(
      'HMAC',
      key,
      encoder.encode(JSON.stringify([
        'v2',
        timestamp,
        method.toUpperCase(),
        path,
        userId,
        bodyHash,
      ]))
    )
  )]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');

  return new Headers({
    Authorization: `Bearer ${signature}`,
    'X-Matmetrics-Timestamp': timestamp,
    'X-Matmetrics-User-Id': userId,
  });
}

test('worker.fetch rejects requests with no signed identity before touching storage', async () => {
  const { env, database } = createEnv();
  const response = await worker.fetch(
    new Request('https://worker.example.test/v1/preferences'),
    env
  );

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'Unauthorized' });
  assert.equal(database.jobs.size, 0);
});

test('worker.fetch routes a signed preferences read through the production handler', async () => {
  const { env } = createEnv();
  const headers = await signedHeaders('GET', '/v1/preferences', '');
  const response = await worker.fetch(
    new Request('https://worker.example.test/v1/preferences', { headers }),
    env
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { preferences: null, revision: 0 });
});

test('identity route mapping reads the signed account and reports all four counts', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE app_users (id TEXT);
      CREATE TABLE auth_identities (provider TEXT, provider_subject TEXT, app_user_id TEXT);
      INSERT INTO app_users VALUES ('user-1'), ('user-2');
      INSERT INTO auth_identities VALUES ('better-auth', 'user-1', 'user-1');`);
    const database = { prepare: (sql: string) => ({
      bind: (...values: string[]) => ({ first: async () => db.prepare(sql).get(...values) }),
    }) };
    const { env } = createEnv();
    const testEnv = { ...env, DB: database } as unknown as Env;
    const path = '/v1/identity-route-mapping';
    const headers = await signedHeaders('GET', path, '');
    const read = () => worker.fetch(new Request(`https://worker.example.test${path}`, { headers }), testEnv);
    assert.deepEqual(await (await read()).json(), {
      subjectCount: 1, canonicalCount: 1, exactCount: 1, appUserCount: 1,
    });
    db.exec("INSERT INTO auth_identities VALUES ('better-auth', 'user-1', 'user-2')");
    assert.deepEqual(await (await read()).json(), {
      subjectCount: 2, canonicalCount: 1, exactCount: 1, appUserCount: 1,
    });
    headers.set('X-Matmetrics-User-Id', 'user-2');
    assert.equal((await read()).status, 401);
  } finally {
    db.close();
  }
});

test('route control is read only from the expiring isolated Data Worker', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE app_users (id TEXT);
      CREATE TABLE auth_identities (provider TEXT, provider_subject TEXT, app_user_id TEXT);
      CREATE TABLE rehearsal_route_control (id INTEGER PRIMARY KEY, mode TEXT);
      INSERT INTO app_users VALUES ('user-1');
      INSERT INTO auth_identities VALUES ('better-auth', 'user-1', 'user-1');
      INSERT INTO rehearsal_route_control VALUES (1, 'pilot');`);
    const database = { prepare: (sql: string) => ({
      first: async () => db.prepare(sql).get(),
      bind: (...values: string[]) => ({ first: async () => db.prepare(sql).get(...values) }),
    }) };
    const { env } = createEnv();
    const origin = 'https://matport-gate-data-20261224.example.workers.dev';
    const isolated = { ...env, DB: database, MATPORT_REHEARSAL_ROUTE_CONTROL: 'enabled',
      MATPORT_REHEARSAL_DATA_ORIGIN: origin, MATPORT_REHEARSAL_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
    } as unknown as Env;
    const path = '/v1/identity-route-mapping';
    const headers = await signedHeaders('GET', path, '');
    const read = (host = origin, config = isolated) => worker.fetch(new Request(host + path, { headers }), config);
    assert.equal((await rehearsalRouteResponse(new Request(origin + path), isolated, null)).status, 503);
    assert.equal((await (await read()).json() as { rehearsalMode: string }).rehearsalMode, 'pilot');
    db.exec("UPDATE rehearsal_route_control SET mode='rollback' WHERE id=1");
    assert.equal((await (await read()).json() as { rehearsalMode: string }).rehearsalMode, 'rollback');
    assert.equal((await read('https://production.example.test')).status, 503);
    assert.equal((await read(origin, { ...isolated, MATPORT_REHEARSAL_EXPIRES_AT: '2000-01-01' })).status, 503);
    db.exec("UPDATE rehearsal_route_control SET mode='invalid' WHERE id=1");
    assert.equal((await read()).status, 503);
  } finally { db.close(); }
});

test('worker.fetch rejects a signed request whose user identity was changed', async () => {
  const { env } = createEnv();
  const headers = await signedHeaders('GET', '/v1/preferences', '');
  headers.set('X-Matmetrics-User-Id', 'user-2');
  const response = await worker.fetch(
    new Request('https://worker.example.test/v1/preferences', { headers }),
    env
  );

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'Unauthorized' });
});

test('worker.fetch rejects an oversized request body before signature verification', async () => {
  const { env } = createEnv();
  const body = 'x'.repeat(4 * 1024 * 1024 + 1);
  const response = await worker.fetch(
    new Request('https://worker.example.test/v1/preferences', {
      method: 'PUT',
      body,
    }),
    env
  );

  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: 'Request body exceeds the allowed size' });
});

test('worker.fetch rejects an oversized declared body before reading it', async () => {
  const { env } = createEnv();
  const response = await worker.fetch(
    new Request('https://worker.example.test/v1/plugin-overrides', {
      method: 'PUT',
      headers: { 'content-length': String(4 * 1024 + 1) },
      body: '{}',
    }),
    env
  );

  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: 'Request body exceeds the allowed size' });
});

test('worker.fetch accepts a valid Unicode preference within the existing preference limit', async () => {
  const { env } = createEnv();
  const body = JSON.stringify({
    preferences: { note: '🥋'.repeat(500_000) },
    revision: 0,
  });
  const headers = await signedHeaders('PUT', '/v1/preferences', body);
  const response = await worker.fetch(
    new Request('https://worker.example.test/v1/preferences', {
      method: 'PUT',
      headers,
      body,
    }),
    env
  );

  assert.equal(new TextEncoder().encode(body).byteLength > 1_048_576, true);
  assert.equal(response.status, 200);
});

test('worker.fetch accepts matching query signatures and trims its shared secret', async () => {
  const { env } = createEnv(new WorkerTestDatabase(), ` ${INTERNAL_SECRET} `);
  const path = '/v1/preferences?scope=app';
  const headers = await signedHeaders('GET', path, '');
  const response = await worker.fetch(
    new Request(`https://worker.example.test${path}`, { headers }),
    env
  );

  assert.equal(response.status, 200);
});

test('worker.fetch requires the query string to match the signed request path', async () => {
  const { env } = createEnv();
  const headers = await signedHeaders('GET', '/v1/preferences', '');
  const response = await worker.fetch(
    new Request('https://worker.example.test/v1/preferences?scope=app', {
      headers,
    }),
    env
  );

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'Unauthorized' });
});

test('worker.fetch validates signed job creation payloads before enqueueing', async () => {
  const { env, queue } = createEnv();
  const path = '/v1/background-jobs';
  const body = '{';
  const headers = await signedHeaders('POST', path, body);
  const response = await worker.fetch(
    new Request(`https://worker.example.test${path}`, {
      method: 'POST',
      headers,
      body,
    }),
    env
  );

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: 'Invalid background job payload',
  });
  assert.deepEqual(queue.messages, []);
});

test('worker.fetch queues valid signed job payloads and returns the stored job', async () => {
  const { env, queue } = createEnv();
  const path = '/v1/background-jobs';
  const body = JSON.stringify({
    type: 'github-health',
    config: { owner: ' dojo ', repo: ' matmetrics ' },
  });
  const headers = await signedHeaders('POST', path, body);
  const response = await worker.fetch(
    new Request(`https://worker.example.test${path}`, {
      method: 'POST',
      headers,
      body,
    }),
    env
  );
  const payload = (await response.json()) as {
    id: string;
    type: string;
    status: string;
    attempts: number;
    createdAt: string;
    updatedAt: string;
  };

  assert.equal(response.status, 202);
  assert.equal(payload.type, 'github-health');
  assert.equal(payload.status, 'queued');
  assert.equal(payload.attempts, 0);
  assert.match(payload.createdAt, /^\d{4}-\d\d-\d\dT/);
  assert.match(payload.updatedAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(queue.messages, [{ id: payload.id }]);
});

test('worker.fetch persists signed plugin override updates', async () => {
  const { env } = createEnv();
  const path = '/v1/plugin-overrides';
  const body = JSON.stringify({ pluginId: 'github-sync', enabled: false });
  const headers = await signedHeaders('PUT', path, body);
  const response = await worker.fetch(
    new Request(`https://worker.example.test${path}`, {
      method: 'PUT',
      headers,
      body,
    }),
    env
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { persisted: true });
});

test('worker.queue runs the production job flow and acknowledges a successful result', async () => {
  const { env, database } = createEnv();
  database.jobs.set('job-runtime-1', makeJob());
  const message = {
    body: { id: 'job-runtime-1' },
    ackCount: 0,
    retryCount: 0,
    ack() {
      this.ackCount += 1;
    },
    retry() {
      this.retryCount += 1;
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.equal(
      String(input),
      'https://executor.example.test/api/internal/background-jobs/execute'
    );
    assert.equal(init?.method, 'POST');
    assert.equal(
      new Headers(init?.headers).get('Authorization'),
      'Bearer executor-secret'
    );
    return new Response('{"result":"complete"}', { status: 200 });
  };

  try {
    await worker.queue({ messages: [message] } as never, env);

    assert.equal(message.ackCount, 1);
    assert.equal(message.retryCount, 0);
    assert.equal(database.jobs.get('job-runtime-1')?.status, 'completed');
    assert.equal(database.jobs.get('job-runtime-1')?.attempts, 1);
    assert.equal(
      database.jobs.get('job-runtime-1')?.result_json,
      '{"result":"complete"}'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('worker.queue retries executor failures and records the retry state', async () => {
  const { env, database } = createEnv();
  database.jobs.set('job-runtime-1', makeJob());
  const message = {
    body: { id: 'job-runtime-1' },
    ackCount: 0,
    retryCount: 0,
    ack() {
      this.ackCount += 1;
    },
    retry() {
      this.retryCount += 1;
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('temporarily unavailable', { status: 503 });

  try {
    await worker.queue({ messages: [message] } as never, env);

    assert.equal(message.ackCount, 0);
    assert.equal(message.retryCount, 1);
    assert.equal(database.jobs.get('job-runtime-1')?.status, 'queued');
    assert.equal(database.jobs.get('job-runtime-1')?.attempts, 1);
    assert.match(
      database.jobs.get('job-runtime-1')?.error_message ?? '',
      /Executor returned 503/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('route control pins the fresh Data Worker to its run and account', async () => {
  const origin = 'https://matport-gate-data-20261228-1205.scheimann.workers.dev';
  const env = { MATPORT_REHEARSAL_ROUTE_CONTROL: 'enabled', MATPORT_REHEARSAL_DATA_ORIGIN: origin,
    MATPORT_REHEARSAL_RUN_ID: '20261228-1205', MATPORT_REHEARSAL_WORKERS_SUBDOMAIN: 'scheimann',
    MATPORT_REHEARSAL_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
    DB: { prepare: () => ({ first: async () => ({ mode: 'pilot' }) }) } };
  const read = (host: string) => rehearsalRouteResponse(new Request(host), {
    ...env, MATPORT_REHEARSAL_DATA_ORIGIN: host,
  } as unknown as Parameters<typeof rehearsalRouteResponse>[1], {});
  assert.equal((await read(origin)).status, 200);
  for (const invalid of [origin.replace('1205', '1206'), origin.replace('scheimann', 'other'),
    origin.replace('-data-', '-legacy-'), 'https://production.example.test']) {
    assert.equal((await read(invalid)).status, 503);
  }
});
