import assert from 'node:assert/strict';
import test from 'node:test';
import { rehearsalFetch, rehearsalResponseHeaders } from './rehearsal-access.server';

const origin = 'https://matport-gate-identity-20261224.example.workers.dev';
const config = {
  MATPORT_REHEARSAL_ACCESS_ORIGINS: origin,
  MATPORT_REHEARSAL_ACCESS_CLIENT_ID: 'test-id',
  MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET: 'test-secret',
  MATPORT_REHEARSAL_ACCESS_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
};

test('rehearsal credentials go only to an exact isolated origin without redirects', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const send = (async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response('ok');
  }) as typeof fetch;
  await rehearsalFetch(`${origin}/api/auth/jwks`, { headers: { authorization: 'Bearer test' } }, config, send);
  const headers = new Headers(calls[0].init?.headers);
  assert.equal(headers.get('cf-access-client-id'), 'test-id');
  assert.equal(headers.get('cf-access-client-secret'), 'test-secret');
  assert.equal(headers.get('authorization'), 'Bearer test');
  assert.equal(calls[0].init?.redirect, 'error');
  await rehearsalFetch('https://other.example.workers.dev/path', {}, config, send);
  assert.equal(new Headers(calls[1].init?.headers).has('cf-access-client-secret'), false);
  await assert.rejects(rehearsalFetch(`${origin}/path`, {}, { ...config,
    MATPORT_REHEARSAL_ACCESS_EXPIRES_AT: '2000-01-01T00:00:00Z' }, send));
  await assert.rejects(rehearsalFetch(`${origin}/path`, {}, { ...config,
    MATPORT_REHEARSAL_ACCESS_ORIGINS: 'https://production.example.workers.dev' }, send));
  assert.equal(calls.length, 2);
});

test('Access cookies and headers never reach the browser', () => {
  const headers = new Headers({ 'cf-access-jwt-assertion': 'secret', 'content-type': 'application/json' });
  headers.append('set-cookie', 'CF_Authorization=secret; Secure; HttpOnly');
  headers.append('set-cookie', 'better-auth.session_token=ok; Secure; HttpOnly');
  const safe = rehearsalResponseHeaders(headers);
  assert.equal(safe.has('cf-access-jwt-assertion'), false);
  assert.deepEqual(safe.getSetCookie(), ['better-auth.session_token=ok; Secure; HttpOnly']);
});
