import { env } from 'cloudflare:workers';
import worker from '../src/index.ts';

const testEmail = 'passkey-rehearsal@example.test';
const emailEndpoints = new Set([
  '/api/auth/sign-up/email',
  '/api/auth/sign-in/email',
  '/api/auth/request-password-reset',
  '/api/auth/send-verification-email',
]);

async function rejectsNonSyntheticEmail(request) {
  if (request.method !== 'POST' || !emailEndpoints.has(new URL(request.url).pathname)) {
    return false;
  }
  try {
    const body = await request.clone().json();
    return body?.email !== testEmail;
  } catch {
    return true;
  }
}

export default {
  async fetch(request, workerEnv, executionContext) {
    const path = new URL(request.url).pathname;
    if (path === '/__internal/keiko-token') return new Response(null, { status: 404 });
    if (await rejectsNonSyntheticEmail(request)) return new Response(null, { status: 403 });
    if (env.MATMETRICS_REHEARSAL_FAKE_EMAILS !== 'true') {
      return new Response(null, { status: 503 });
    }
    return worker.fetch(request, workerEnv, executionContext);
  },
};
