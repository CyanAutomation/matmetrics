import { env } from 'cloudflare:workers';

const workerFetch = globalThis.fetch.bind(globalThis);

globalThis.fetch = (input, init = {}) => {
  const fakeInboxUrl = env.MATMETRICS_TEST_INBOX_URL;
  let requestUrl;
  let method;
  try {
    requestUrl = input instanceof Request ? input.url : String(input);
    method = init.method ?? (input instanceof Request ? input.method : 'GET');
  } catch {
    return Promise.reject(new Error('Unexpected outbound request blocked'));
  }

  if (requestUrl !== fakeInboxUrl || method.toUpperCase() !== 'POST') {
    return Promise.reject(new Error('Unexpected outbound request blocked'));
  }

  return workerFetch(input, init);
};

export { default } from '../workers/matmetrics-auth/src/index';
