import http from 'node:http';
import https from 'node:https';

const allowedOrigin = process.env.MATMETRICS_E2E_ALLOWED_HTTP_ORIGIN;
if (!allowedOrigin) throw new Error('Frontend network guard is not configured');

const allowed = new URL(allowedOrigin);
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => {
  const raw = input instanceof Request ? input.url : String(input);
  if (new URL(raw).origin !== allowed.origin) {
    return Promise.reject(new Error('Unexpected outbound request blocked'));
  }
  return originalFetch(input, init);
};

for (const httpModule of [http, https]) {
  const originalRequest = httpModule.request;
  httpModule.request = function guardedRequest(...args) {
    const [input, options] = args;
    let target;
    try {
      if (input instanceof URL) target = input;
      else if (typeof input === 'string') target = new URL(input);
      else {
        const host = options?.hostname ?? options?.host ?? input?.hostname ?? input?.host;
        const port = options?.port ?? input?.port;
        const protocol = options?.protocol ?? input?.protocol ?? (httpModule === https ? 'https:' : 'http:');
        target = new URL(`${protocol}//${host}${port ? `:${port}` : ''}`);
      }
    } catch {
      throw new Error('Unexpected outbound request blocked');
    }
    if (target.origin !== allowed.origin) {
      throw new Error('Unexpected outbound request blocked');
    }
    return originalRequest.apply(this, args);
  };
}
