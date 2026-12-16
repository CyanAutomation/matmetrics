import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REHEARSAL_EMAIL = 'passkey-rehearsal@example.test';
export const REHEARSAL_ORIGIN = 'https://matmetrics-teal.vercel.app';
const databaseName = 'matmetrics-auth-rehearsal';
const workerDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const emptyUserCountSql = 'SELECT count(*) AS total, 0 AS verified FROM user';
const verifiedUserCountSql = "SELECT count(*) AS total, COALESCE(SUM(CASE WHEN email = 'passkey-rehearsal@example.test' AND emailVerified = 1 THEN 1 ELSE 0 END), 0) AS verified FROM user";
const approvedRemoteQueries = new Set([emptyUserCountSql, verifiedUserCountSql]);

function validateOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('The rehearsal Worker origin is invalid');
  }
  if (
    url.protocol !== 'https:' ||
    url.origin !== value ||
    !/^matmetrics-auth-rehearsal\.[a-z0-9-]+\.workers\.dev$/.test(url.hostname)
  ) throw new Error('The rehearsal Worker origin is not allowlisted');
  return url.origin;
}

function countFrom(rows) {
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('D1 returned an unexpected row count');
  const total = Number(rows[0].total);
  const verified = Number(rows[0].verified ?? 0);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(verified)) {
    throw new Error('D1 returned invalid counts');
  }
  return { total, verified };
}

export async function seedSyntheticUser({
  workerOrigin,
  clientId,
  clientSecret,
  password,
  fetcher = fetch,
  query,
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
}) {
  const origin = validateOrigin(workerOrigin);
  if (!clientId || !clientSecret || typeof password !== 'string' || password.length < 16) {
    throw new Error('A service token and test-only password of at least 16 characters are required');
  }
  if (typeof query !== 'function') throw new Error('A rehearsal D1 status query is required');

  const before = countFrom(await query(emptyUserCountSql));
  if (before.total !== 0) throw new Error('The MatMetrics rehearsal D1 must be empty before seeding');

  const response = await fetcher(origin + '/api/auth/sign-up/email', {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    headers: {
      'content-type': 'application/json',
      origin: REHEARSAL_ORIGIN,
      'cf-access-client-id': clientId,
      'cf-access-client-secret': clientSecret,
    },
    body: JSON.stringify({
      name: 'Passkey rehearsal',
      email: REHEARSAL_EMAIL,
      password,
    }),
  });
  await response.body?.cancel().catch(() => {});
  if (!response.ok) throw new Error(`Synthetic signup was rejected with status ${response.status}`);

  for (let attempt = 0; attempt < 30; attempt++) {
    const state = countFrom(await query(verifiedUserCountSql));
    if (state.total > 1) throw new Error('The MatMetrics rehearsal D1 contains more than one account');
    if (state.total === 1 && state.verified === 1) return { users: 1, verified: 1 };
    await wait(1_000);
  }
  throw new Error('The synthetic user was not verified by the fake email fixture');
}

function parseRows(output) {
  let parsed;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error('Wrangler did not return machine-readable D1 output');
  }
  const candidates = [];
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (value && typeof value === 'object') {
      if (Array.isArray(value.results)) candidates.push(value.results);
      Object.values(value).forEach(visit);
    }
  };
  visit(parsed);
  if (candidates.length !== 1) throw new Error('Wrangler returned an unexpected D1 result shape');
  return candidates[0];
}

function remoteQuery(sql) {
  if (!approvedRemoteQueries.has(sql)) {
    throw new Error('Unapproved rehearsal D1 status query');
  }
  const wrangler = path.join(workerDirectory, 'node_modules/wrangler/bin/wrangler.js');
  const config = path.join(workerDirectory, 'wrangler.rehearsal.jsonc');
  const result = spawnSync(process.execPath, [
    wrangler, 'd1', 'execute', databaseName, '--remote', '--json', '--command', sql, '--config', config,
  ], {
    cwd: workerDirectory,
    encoding: 'utf8',
    env: {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
      CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
      WRANGLER_SEND_METRICS: 'false',
    },
    maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error('Remote D1 status query failed; Wrangler output was suppressed');
  return parseRows(result.stdout);
}

async function main() {
  if (!process.argv.includes('--execute')) {
    process.stdout.write('Prepared synthetic account seed. Re-run with --execute after the rehearsal Worker and Access preflight.\n');
    return;
  }
  const password = process.env.MATMETRICS_REHEARSAL_PASSWORD;
  try {
    const result = await seedSyntheticUser({
      workerOrigin: process.env.MATMETRICS_REHEARSAL_WORKER_ORIGIN,
      clientId: process.env.CF_ACCESS_CLIENT_ID,
      clientSecret: process.env.CF_ACCESS_CLIENT_SECRET,
      password,
      query: remoteQuery,
    });
    process.stdout.write(`Seed passed: ${result.users} verified synthetic account.\n`);
  } finally {
    delete process.env.MATMETRICS_REHEARSAL_PASSWORD;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : 'Unknown seed error';
    process.stderr.write(`Synthetic seed stopped: ${message}\n`);
    process.exitCode = 1;
  });
}
