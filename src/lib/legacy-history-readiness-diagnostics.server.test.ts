import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import {
  legacyHistoryReadinessRejection,
  reportLegacyHistoryReadiness,
} from './legacy-history-readiness-diagnostics.server';

const now = Date.parse('2026-12-31T19:15:00Z');
const project = 'matport-gate-20270101-1200';
const team = 'example-team';
const host = `${project}-app123-${team}.vercel.app`;
const origin = `https://${host}`;
const token = 'a'.repeat(43);
const env = {
  VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_URL: host,
  MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: project,
  MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: team,
  MATMETRICS_LEGACY_HISTORY_REHEARSAL: 'enabled',
  MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: '2026-12-31T19:30:00Z',
  MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN: token,
  MATMETRICS_LEGACY_HISTORY_DIAGNOSTICS: 'enabled',
  MATMETRICS_LEGACY_HISTORY_DIAGNOSTICS_EXPIRES_AT: '2026-12-31T19:30:00Z',
  MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot',
};
const request = (url = origin, supplied = token, method = 'GET') =>
  new NextRequest(url + '/api/internal/legacy-history-rehearsal/ready', {
    method, headers: { authorization: 'Bearer ' + supplied },
  });

test('classifies guarded readiness without accepting a different origin or operator', () => {
  assert.equal(legacyHistoryReadinessRejection(request(), env, now), undefined);
  assert.equal(legacyHistoryReadinessRejection(request(origin, 'b'.repeat(43)), env, now), 'operator_rejected');
  assert.equal(legacyHistoryReadinessRejection(request(), { ...env, MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN: '' }, now), 'operator_unconfigured');
  assert.equal(legacyHistoryReadinessRejection(request('https://other.example.test'), env, now), 'origin_mismatch');
  const proxyRequest = new NextRequest('http://localhost:9002/api/internal/legacy-history-rehearsal/ready', {
    headers: { authorization: 'Bearer ' + token, host, 'x-forwarded-host': host, 'x-forwarded-proto': 'https' },
  });
  assert.equal(legacyHistoryReadinessRejection(proxyRequest, env, now), 'origin_mismatch_host_matches');
  assert.equal(legacyHistoryReadinessRejection(request(), { ...env, VERCEL_ENV: 'production' }, now), 'preview_environment');
  assert.equal(legacyHistoryReadinessRejection(request(), { ...env, MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: '2026-12-31T19:14:00Z' }, now), 'rehearsal_expiry');
  assert.equal(legacyHistoryReadinessRejection(request(), { ...env, MATPORT_ONE_ACCOUNT_GATE_MODE: 'off' }, now), 'rehearsal_disabled');
  assert.equal(legacyHistoryReadinessRejection(request(), { ...env, MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: 'other-team' }, now), 'rehearsal_unavailable');
  assert.equal(legacyHistoryReadinessRejection(request(origin, token, 'POST'), env, now), 'request_invalid');
  assert.equal(legacyHistoryReadinessRejection(request(origin + '?extra=1'), env, now), 'request_invalid');
});

test('emits only fixed categories in an opted-in, valid isolated Preview', () => {
  const messages: string[] = [];
  const emit = (message: string) => { messages.push(message); };
  reportLegacyHistoryReadiness('operator_rejected', env, now, emit);
  assert.deepEqual(messages, ['[legacy-history-readiness] operator_rejected']);
  for (const override of [
    { VERCEL_ENV: 'production' }, { VERCEL: '' }, { VERCEL_URL: 'matmetrics-teal.vercel.app' },
    { MATMETRICS_LEGACY_HISTORY_DIAGNOSTICS: '' },
    { MATMETRICS_LEGACY_HISTORY_DIAGNOSTICS_EXPIRES_AT: '2026-12-31T19:14:00Z' },
    { MATMETRICS_LEGACY_HISTORY_DIAGNOSTICS_EXPIRES_AT: '2026-12-31T20:00:00Z' },
  ]) reportLegacyHistoryReadiness('operator_rejected', { ...env, ...override }, now, emit);
  reportLegacyHistoryReadiness('rehearsal_expiry', { ...env, MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: '2026-12-31T19:14:00Z' }, now, emit);
  assert.deepEqual(messages, ['[legacy-history-readiness] operator_rejected', '[legacy-history-readiness] rehearsal_expiry']);
  reportLegacyHistoryReadiness(token as Parameters<typeof reportLegacyHistoryReadiness>[0], env, now, emit);
  assert.equal(messages.length, 2);
  assert.ok(!messages.join(' ').includes(token));
  assert.ok(!messages.join(' ').includes(host));
});

test('retains opaque HTTP rejection even with diagnostics enabled', async () => {
  const { legacyHistoryReadiness } = await import('./legacy-history-readiness.server');
  const previous = { ...process.env };
  const messages: string[] = [];
  const originalWarn = console.warn;
  try {
    Object.assign(process.env, env, {
      MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
      MATMETRICS_LEGACY_HISTORY_DIAGNOSTICS_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
    });
    console.warn = (message: unknown) => { messages.push(String(message)); };
    const response = await legacyHistoryReadiness(request(origin, 'b'.repeat(43)));
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(await response.text(), '');
    assert.deepEqual(messages, ['[legacy-history-readiness] operator_rejected']);
    process.env.VERCEL_ENV = 'production';
    assert.equal((await legacyHistoryReadiness(request())).status, 404);
    assert.equal(messages.length, 1);
  } finally {
    console.warn = originalWarn;
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
});

test('matches the original fail-closed guard across synthetic configurations', async () => {
  const { legacyFixtureCanaryId, legacyFixtureConfig, legacyFixtureTransport } =
    await import('./legacy-history-rehearsal.server');
  const originalAllows = (req: NextRequest, settings: Record<string, string | undefined>) => {
    const supplied = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(req.headers.get('authorization') ?? '')?.[1];
    const configured = settings.MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN ?? '';
    return req.method === 'GET' && !req.nextUrl.search && !!supplied &&
      /^[A-Za-z0-9_-]{43,128}$/.test(configured) &&
      !!legacyFixtureTransport(legacyFixtureConfig, legacyFixtureCanaryId, req.nextUrl.origin, settings, now) &&
      configured === supplied;
  };
  const settings = [
    env, { ...env, VERCEL_ENV: 'production' }, { ...env, VERCEL_URL: 'other.vercel.app' },
    { ...env, MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN: '' },
    { ...env, MATMETRICS_LEGACY_HISTORY_EXPIRES_AT: '2026-12-31T20:00:00Z' },
    { ...env, MATPORT_ONE_ACCOUNT_GATE_MODE: 'off' },
    { ...env, NODE_ENV: 'test', VERCEL: '', VERCEL_ENV: '', VERCEL_URL: '' },
  ];
  const requests = [
    request(), request(origin, 'b'.repeat(43)), request('https://other.example.test'),
    request(origin, token, 'POST'), request(origin + '?extra=1'),
    request('http://localhost:9002'),
  ];
  for (const setting of settings) for (const req of requests) {
    assert.equal(legacyHistoryReadinessRejection(req, setting, now) === undefined, originalAllows(req, setting));
  }
});
