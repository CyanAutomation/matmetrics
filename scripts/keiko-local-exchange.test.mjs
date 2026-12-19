import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { setDefaultResultOrder } from 'node:dns';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { forwardSessionRequestToKeiko } from '../src/lib/keiko-session-gateway.server.ts';

const matmetricsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const authWorkerRoot = path.join(matmetricsRoot, 'workers/matmetrics-auth');
const wrangler = path.join(authWorkerRoot, 'node_modules/.bin/wrangler');
const canonicalUserId = 'synthetic-keiko-exchange-user';
const email = 'keiko-rehearsal@example.test';
setDefaultResultOrder('ipv4first');

async function getAvailablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const { port } = address;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function localWranglerEnv(tempRoot) {
  return {
    HOME: tempRoot,
    PATH: process.env.PATH || '/usr/bin:/bin',
    TMPDIR: tempRoot,
    WRANGLER_LOG_PATH: path.join(tempRoot, 'wrangler.log'),
    WRANGLER_SEND_METRICS: 'false',
  };
}

function runWrangler(binary, args, cwd, env, label, redactions = []) {
  const result = spawnSync(binary, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) {
    let detail = [result.stderr, result.stdout]
      .filter(Boolean)
      .join('\n')
      .replace(/\u001b\[[0-9;]*m/g, '');
    for (const value of redactions) {
      if (value) detail = detail.replaceAll(value, '[redacted]');
    }
    detail = detail.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT redacted]');
    throw new Error(
      label + ' failed.' +
      (detail ? '\n' + detail.slice(-2_000) : ' Check that the disposable local D1 migration configuration is valid.')
    );
  }
}

function startWorker(binary, args, cwd, env, redactions = []) {
  const child = spawn(binary, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.output = '';
  const collect = (chunk) => {
    child.output = (child.output + chunk.toString()).slice(-8_000);
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.redactions = redactions;
  child.once('error', () => {});
  return child;
}

function safeWorkerDiagnostics(child) {
  let detail = child.output || '';
  for (const value of child.redactions || []) {
    if (value) detail = detail.replaceAll(value, '[redacted]');
  }
  detail = detail
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT redacted]');
  return detail.split('\n').slice(-20).join('\n').trim();
}

async function waitForHealth(child, url) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const detail = safeWorkerDiagnostics(child);
      throw new Error('A local Worker stopped before becoming ready.' + (detail ? '\n' + detail : ''));
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {
      // The local Wrangler process is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('A local Worker did not become ready within 30 seconds.');
}

async function stopWorker(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 3_000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

function makePrincipal(userId) {
  return {
    userId,
    appUserId: userId,
    provider: 'better-auth',
    email,
    displayName: 'Synthetic Keiko exchange user',
    emailVerified: true,
  };
}

function makeRequest(origin, bearer, cookie) {
  return new NextRequest(origin + '/api/sessions/list', {
    method: 'GET',
    headers: {
      authorization: 'Bearer ' + bearer,
      cookie,
      origin,
      'sec-fetch-site': 'same-origin',
    },
  });
}

async function assertNoServiceToken(response, issuedTokens) {
  const body = await response.clone().text();
  const headers = Array.from(response.headers.entries())
    .map(([name, value]) => name + ': ' + value)
    .join('\n');
  for (const token of issuedTokens) {
    assert.equal(body.includes(token), false, 'the Keiko token must not reach the browser response body');
    assert.equal(headers.includes(token), false, 'the Keiko token must not reach the browser response headers');
  }
  return body;
}

test('a synthetic MatMetrics session exchanges with local Keiko without exposing its scoped token', async () => {
  const keikoRootText = process.env.KEIKO_DOJO_LOCAL_ROOT;
  assert.ok(
    keikoRootText,
    'Set KEIKO_DOJO_LOCAL_ROOT to a local Keiko Dojo checkout; this test never uses a hosted Worker.'
  );
  const keikoRoot = path.resolve(keikoRootText);
  const keikoPackage = JSON.parse(await readFile(path.join(keikoRoot, 'package.json'), 'utf8'));
  assert.equal(keikoPackage.name, 'keiko-dojo');
  await Promise.all([
    access(path.join(keikoRoot, 'src/index.ts')),
    access(path.join(keikoRoot, 'migrations')),
    access(wrangler),
  ]);

  const tempRoot = await mkdtemp(path.join(tmpdir(), 'matmetrics-keiko-local-'));
  const authConfigRoot = path.join(tempRoot, 'auth');
  const keikoConfigRoot = path.join(tempRoot, 'keiko');
  const authState = path.join(tempRoot, 'auth-state');
  const keikoState = path.join(tempRoot, 'keiko-state');
  await Promise.all([mkdir(authConfigRoot), mkdir(keikoConfigRoot)]);

  const authPort = await getAvailablePort();
  let keikoPort = await getAvailablePort();
  while (keikoPort === authPort) keikoPort = await getAvailablePort();
  const authOrigin = 'http://localhost:' + authPort;
  const keikoOrigin = 'http://127.0.0.1:' + keikoPort;
  const authDatabase = 'matmetrics-keiko-local-test';
  const keikoDatabase = 'keiko-dojo-local-test';
  const authDatabaseId = '00000000-0000-0000-0000-000000000091';
  const keikoDatabaseId = '00000000-0000-0000-0000-000000000092';
  const secret = randomBytes(32).toString('hex');
  const authConfigPath = path.join(authConfigRoot, 'wrangler.jsonc');
  const keikoConfigPath = path.join(keikoConfigRoot, 'wrangler.jsonc');
  const authMigrations = path.join(matmetricsRoot, 'workers/matmetrics-data/migrations');
  const keikoMigrations = path.join(keikoRoot, 'migrations');

  const authConfig = {
    name: 'matmetrics-auth-local-keiko-test',
    main: path.join(authWorkerRoot, 'src/index.ts'),
    compatibility_date: '2026-09-15',
    compatibility_flags: ['nodejs_compat'],
    vars: {
      ENVIRONMENT: 'development',
      MATMETRICS_AUTH_PUBLIC_URL: authOrigin,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: authOrigin,
      MATMETRICS_AUTH_RP_ID: 'localhost',
      MATMETRICS_AUTH_ISSUER: authOrigin,
      MATMETRICS_AUTH_AUDIENCE: 'matmetrics-api',
      MATMETRICS_AUTH_EMAIL_FROM: 'MatMetrics <no-reply@example.test>',
      MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED: 'false',
      MATMETRICS_AUTH_SIGNIN_ENABLED: 'true',
      MATMETRICS_PASSKEY_ENROLMENT_ENABLED: 'false',
    },
    secrets: { required: ['BETTER_AUTH_SECRET', 'RESEND_API_KEY'] },
    ratelimits: [
      { name: 'AUTH_SIGNIN_LIMITER', namespace_id: '990091', simple: { limit: 30, period: 60 } },
      { name: 'AUTH_REGISTRATION_LIMITER', namespace_id: '990092', simple: { limit: 10, period: 60 } },
    ],
    d1_databases: [{
      binding: 'DB',
      database_name: authDatabase,
      database_id: authDatabaseId,
      migrations_dir: path.relative(authConfigRoot, authMigrations),
    }],
  };
  const keikoConfig = {
    name: 'keiko-dojo-local-keiko-test',
    main: path.join(keikoRoot, 'src/index.ts'),
    compatibility_date: '2026-10-17',
    compatibility_flags: ['nodejs_compat'],
    vars: {
      ENVIRONMENT: 'local',
      AUTH_JWKS_URL: authOrigin + '/api/auth/jwks',
      AUTH_ISSUER: authOrigin,
      AUTH_AUDIENCE: 'keiko-dojo-api',
      GITHUB_APP_ID: 'test-only',
      GITHUB_APP_INSTALL_URL: 'https://github.com/apps/test-only/installations/new',
      MATMETRICS_FRONTEND_URL: authOrigin,
    },
    d1_databases: [{
      binding: 'DB',
      database_name: keikoDatabase,
      database_id: keikoDatabaseId,
      migrations_dir: path.relative(keikoConfigRoot, keikoMigrations),
    }],
  };

  let authWorker;
  let keikoWorker;
  const envOverrides = {
    CLOUDFLARE_AUTH_WORKER_URL: authOrigin,
    KEIKO_API_BASE_URL: keikoOrigin,
    MATMETRICS_AUTH_FRONTEND_ORIGIN: authOrigin,
    MATMETRICS_AUTH_ISSUER: authOrigin,
    MATMETRICS_AUTH_JWKS_URL: authOrigin + '/api/auth/jwks',
    NODE_ENV: 'test',
  };
  const savedEnv = Object.fromEntries(
    Object.keys(envOverrides).map((key) => [key, process.env[key]])
  );
  let originalFetch;

  try {
    await writeFile(authConfigPath, JSON.stringify(authConfig, null, 2) + '\n');
    await writeFile(keikoConfigPath, JSON.stringify(keikoConfig, null, 2) + '\n');
    await writeFile(
      path.join(authConfigRoot, '.env'),
      'BETTER_AUTH_SECRET="' + secret + '"\nRESEND_API_KEY="re_test_local_only_no_mail"\n',
      { mode: 0o600 }
    );

    const localEnv = localWranglerEnv(tempRoot);
    const authWrangler = path.join(authWorkerRoot, 'node_modules/.bin/wrangler');
    const keikoWrangler = path.join(keikoRoot, 'node_modules/.bin/wrangler');
    await access(keikoWrangler);
    runWrangler(authWrangler, [
      'd1', 'migrations', 'apply', authDatabase, '--config', authConfigPath,
      '--local', '--persist-to', authState,
    ], authWorkerRoot, localEnv, 'MatMetrics disposable D1 migrations', [secret, tempRoot]);
    runWrangler(keikoWrangler, [
      'd1', 'migrations', 'apply', keikoDatabase, '--config', keikoConfigPath,
      '--local', '--persist-to', keikoState,
    ], keikoRoot, localEnv, 'Keiko disposable D1 migrations', [secret, tempRoot]);

    const now = Date.now();
    const sessionToken = 'synthetic-session-' + randomUUID();
    const sessionId = 'synthetic-session-row-' + randomUUID();
    const sessionExpiry = now + 10 * 60 * 1000;
    const seedSql =
      'INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt) VALUES (' +
      "'" + canonicalUserId + "', 'Synthetic Keiko exchange user', '" + email + "', 1, NULL, " + now + ', ' + now + ');' +
      'INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, ipAddress, userAgent, userId) VALUES (' +
      "'" + sessionId + "', " + sessionExpiry + ", '" + sessionToken + "', " + now + ', ' + now + ', NULL, NULL, ' +
      "'" + canonicalUserId + "');";
    const seedSqlPath = path.join(authConfigRoot, 'synthetic-seed.sql');
    await writeFile(seedSqlPath, seedSql + '\n', { mode: 0o600 });
    runWrangler(authWrangler, [
      'd1', 'execute', authDatabase, '--config', authConfigPath,
      '--local', '--persist-to', authState, '--file', seedSqlPath,
    ], authWorkerRoot, localEnv, 'MatMetrics synthetic account seed', [secret, sessionToken, tempRoot]);

    authWorker = startWorker(authWrangler, [
      'dev', '--config', authConfigPath, '--local', '--persist-to', authState,
      '--ip', '127.0.0.1', '--port', String(authPort), '--log-level', 'error',
      '--show-interactive-dev-session=false',
    ], authWorkerRoot, localEnv, [secret, tempRoot]);
    keikoWorker = startWorker(keikoWrangler, [
      'dev', '--config', keikoConfigPath, '--local', '--persist-to', keikoState,
      '--ip', '127.0.0.1', '--port', String(keikoPort), '--log-level', 'error',
      '--show-interactive-dev-session=false',
    ], keikoRoot, localEnv);
    await Promise.all([
      waitForHealth(authWorker, authOrigin + '/healthz'),
      waitForHealth(keikoWorker, keikoOrigin + '/healthz'),
    ]);

    const signature = createHmac('sha256', secret).update(sessionToken).digest('base64');
    const cookie = 'better-auth.session_token=' +
      encodeURIComponent(sessionToken + '.' + signature);
    const authTokenResponse = await fetch(authOrigin + '/api/auth/token', {
      headers: { cookie, origin: authOrigin, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(authTokenResponse.status, 200, 'the synthetic MatMetrics session must resolve locally');
    const authTokenBody = await authTokenResponse.json();
    assert.equal(typeof authTokenBody.token, 'string');

    const previous = process.env.NODE_ENV;
    Object.assign(process.env, envOverrides);
    const issuedTokens = [];
    const keikoRequests = [];
    let internalCookie = null;
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const headers = input instanceof Request ? input.headers : new Headers(init?.headers);
      const response = await originalFetch(input, init);
      if (url === authOrigin + '/__internal/keiko-token') {
        internalCookie = headers.get('cookie');
        const body = await response.clone().json().catch(() => null);
        if (typeof body?.token === 'string') issuedTokens.push(body.token);
      }
      if (url.startsWith(keikoOrigin + '/')) {
        keikoRequests.push({
          url,
          authorization: headers.get('authorization'),
          cookie: headers.get('cookie'),
        });
      }
      return response;
    };

    try {
      const request = makeRequest(authOrigin, authTokenBody.token, cookie);
      const principal = makePrincipal(canonicalUserId);
      const accepted = await forwardSessionRequestToKeiko(request, principal, {
        path: '/v1/sessions',
        method: 'GET',
        scope: 'sessions:read',
      });
      assert.equal(accepted.status, 200, 'Keiko must accept the right synthetic identity and scope');
      const acceptedBody = await assertNoServiceToken(accepted, issuedTokens);
      assert.match(acceptedBody, /"data":\s*\[\]/);
      assert.ok(
        internalCookie === cookie,
        'the server exchange should forward only the synthetic session cookie'
      );
      assert.equal(keikoRequests.length, 1);
      assert.equal(keikoRequests[0].cookie, null, 'MatMetrics session cookies must not reach Keiko');
      assert.ok(
        keikoRequests[0].authorization === 'Bearer ' + issuedTokens[0],
        'Keiko should receive the same scoped token returned by the internal issuer'
      );
      const claims = JSON.parse(Buffer.from(issuedTokens[0].split('.')[1], 'base64url').toString('utf8'));
      assert.equal(claims.sub, canonicalUserId);
      assert.equal(claims.appUserId, canonicalUserId);
      assert.equal(claims.scope, 'sessions:read');

      const beforeWrongAccount = keikoRequests.length;
      const wrongAccount = await forwardSessionRequestToKeiko(
        request,
        makePrincipal('different-synthetic-user'),
        { path: '/v1/sessions', method: 'GET', scope: 'sessions:read' }
      );
      assert.equal(wrongAccount.status, 403, 'the issuer must reject a session paired with another account ID');
      await assertNoServiceToken(wrongAccount, issuedTokens);
      assert.equal(keikoRequests.length, beforeWrongAccount, 'wrong-account exchanges must stop before calling Keiko');

      const restoreScope = await forwardSessionRequestToKeiko(request, principal, {
        path: '/v1/backups/github-installation',
        method: 'DELETE',
        scope: 'backups:restore',
      });
      assert.equal(restoreScope.status, 403, 'backups:restore must not substitute for Keiko backups:write');
      await assertNoServiceToken(restoreScope, issuedTokens);

      const writeScope = await forwardSessionRequestToKeiko(request, principal, {
        path: '/v1/backups/github-installation',
        method: 'DELETE',
        scope: 'backups:write',
      });
      assert.equal(writeScope.status, 204, 'Keiko must accept its declared backups:write permission');
      await assertNoServiceToken(writeScope, issuedTokens);
      assert.ok(issuedTokens.length >= 3);
    } finally {
      globalThis.fetch = originalFetch;
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  } finally {
    await Promise.all([stopWorker(authWorker), stopWorker(keikoWorker)]);
    await rm(tempRoot, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
