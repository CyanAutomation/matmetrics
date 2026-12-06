import { env } from 'cloudflare:workers';

const workerFetch = globalThis.fetch.bind(globalThis);
const fakeInboxUrl = env.MATMETRICS_TEST_INBOX_URL;

globalThis.fetch = (input, init = {}) => {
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
