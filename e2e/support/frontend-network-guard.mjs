import http from 'node:http';
import https from 'node:https';

const configuredOrigins = process.env.MATMETRICS_E2E_ALLOWED_HTTP_ORIGIN;
if (!configuredOrigins) throw new Error('Frontend network guard is not configured');

const allowed = new Set(configuredOrigins.split(',').map((value) => new URL(value.trim()).origin));
if (allowed.size === 0) throw new Error('Frontend network guard is not configured');
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => {
  const raw = input instanceof Request ? input.url : String(input);
  if (!allowed.has(new URL(raw).origin)) {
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
    if (!allowed.has(target.origin)) {
      throw new Error('Unexpected outbound request blocked');
    }
    return originalRequest.apply(this, args);
  };
}
