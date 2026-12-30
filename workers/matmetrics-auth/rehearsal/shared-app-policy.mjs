import { isRehearsalWorkerOrigin } from '../../../src/lib/rehearsal-worker-origin.mjs';
import { isConfiguredMatMetricsPreviewOrigin } from '../../../src/lib/rehearsal-vercel-preview-origin.mjs';

const canary = 'synthetic-canary@example.test';
const routes = new Map([
  ['/healthz', 'GET'], ['/api/auth/jwks', 'GET'], ['/api/auth/token', 'GET'],
  ['/api/auth/get-session', 'GET'], ['/api/auth/sign-out', 'POST'],
  ['/api/auth/sign-up/email', 'POST'], ['/api/auth/sign-in/email', 'POST'],
  ['/api/auth/request-password-reset', 'POST'], ['/api/auth/reset-password', 'POST'],
  ['/__internal/keiko-token', 'POST'],
]);
const emailRoutes = new Set(['/api/auth/sign-up/email', '/api/auth/sign-in/email',
  '/api/auth/request-password-reset']);

async function smallJson(request) {
  const reader = request.clone().body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 4096) { void reader.cancel().catch(() => {}); return null; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch { return null; }
  finally { reader.releaseLock(); }
}

export async function allowSharedRequest(request, env) {
  const url = new URL(request.url);
  const frontendOrigin = env.MATMETRICS_AUTH_FRONTEND_ORIGIN ?? '';
  const fixedPreviewOrigin = /^https:\/\/matmetrics-legacy-fixture-[a-z0-9-]+\.vercel\.app$/.test(frontendOrigin);
  const configuredPreviewOrigin = env.VERCEL_ENV === 'preview' &&
    isConfiguredMatMetricsPreviewOrigin(frontendOrigin, env);
  const remaining = Date.parse(env.MATPORT_REHEARSAL_EXPIRES_AT ?? '') - Date.now();
  if (env.MATMETRICS_REHEARSAL_FAKE_EMAILS !== 'true' ||
      !Number.isFinite(remaining) || remaining <= 0 || remaining > 30 * 60_000 ||
      url.origin !== env.MATMETRICS_AUTH_PUBLIC_URL ||
      !isRehearsalWorkerOrigin(url.origin, ['legacy'], env) ||
      (env.VERCEL_ENV !== undefined && env.VERCEL_ENV !== 'preview') ||
      (!fixedPreviewOrigin && !configuredPreviewOrigin) ||
      !['pilot', 'rollback'].includes(env.MATPORT_ONE_ACCOUNT_GATE_MODE) ||
      !/^[A-Za-z0-9_-]{1,255}$/.test(env.MATPORT_GATE_CANONICAL_ID ?? '') ||
      routes.get(url.pathname) !== request.method) return false;
  if (emailRoutes.has(url.pathname)) return (await smallJson(request))?.email === canary;
  return true;
}
