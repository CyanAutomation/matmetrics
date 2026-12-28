import { isRehearsalWorkerOrigin } from './rehearsal-worker-origin.mjs';

type AccessEnvironment = Readonly<Record<string, string | undefined>>;

export function rehearsalResponseHeaders(upstream: Headers): Headers {
  const headers = new Headers(upstream);
  for (const name of [...headers.keys()]) {
    if (name.toLowerCase().startsWith('cf-access-')) headers.delete(name);
  }
  const cookies = upstream.getSetCookie();
  headers.delete('set-cookie');
  for (const cookie of cookies) {
    if (!/^\s*CF_Authorization(?:=|_)/i.test(cookie)) headers.append('set-cookie', cookie);
  }
  return headers;
}

function accessConfig(env: AccessEnvironment) {
  const origins = env.MATPORT_REHEARSAL_ACCESS_ORIGINS?.trim();
  const id = env.MATPORT_REHEARSAL_ACCESS_CLIENT_ID?.trim();
  const secret = env.MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET?.trim();
  const expires = env.MATPORT_REHEARSAL_ACCESS_EXPIRES_AT?.trim();
  if (!origins && !id && !secret && !expires) return null;

  const remaining = Date.parse(expires ?? '') - Date.now();
  const allowed = (origins ?? '').split(',').map((origin) => origin.trim());
  if (!id || !secret || !Number.isFinite(remaining) || remaining <= 0 || remaining > 30 * 60_000 ||
      !allowed.every((origin) => isRehearsalWorkerOrigin(origin, ['identity', 'legacy', 'data', 'keiko'], env))) {
    throw new Error('Rehearsal service access is unavailable');
  }
  return { id, secret, allowed };
}

export async function rehearsalFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  env: AccessEnvironment = process.env,
  send: typeof fetch = fetch,
): Promise<Response> {
  const config = accessConfig(env);
  if (!config) return send(input, init);

  const url = new URL(input instanceof Request ? input.url : String(input));
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  for (const name of [...headers.keys()]) {
    if (name.toLowerCase().startsWith('cf-access-')) headers.delete(name);
  }
  if (!config.allowed.includes(url.origin)) return send(input, { ...init, headers });
  headers.set('cf-access-client-id', config.id);
  headers.set('cf-access-client-secret', config.secret);
  return send(input, { ...init, headers, redirect: init?.redirect === 'manual' ? 'manual' : 'error' });
}
