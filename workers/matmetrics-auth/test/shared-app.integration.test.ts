import { env, exports } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { expect, it } from 'vitest';

function request(path: string, body?: unknown, cookie?: string) {
  const headers = new Headers({ origin: 'http://localhost:9002', 'sec-fetch-site': 'same-origin',
    'cf-connecting-ip': crypto.randomUUID() });
  if (body !== undefined) headers.set('content-type', 'application/json');
  if (cookie) headers.set('cookie', cookie);
  return (exports as unknown as { default: Fetcher }).default.fetch(
    new Request(`http://localhost:9002/api/auth${path}`, {
      method: body === undefined ? 'GET' : 'POST', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}

it('keeps a nonenrolled legacy sign-in independent of the protected pilot mapping', async () => {
  await applyD1Migrations(env.DB, env.TEST_SHARED_MIGRATIONS);
  const now = Date.now();
  const pilot = 'synthetic-pilot-id';
  await env.DB.prepare('INSERT INTO rehearsal_protected_identity (id,email) VALUES (?,?)')
    .bind(pilot, 'synthetic-pilot@example.test').run();
  await env.DB.prepare('INSERT INTO app_users VALUES (?,?,?)').bind(pilot, now, now).run();
  await env.DB.prepare('INSERT INTO auth_identities VALUES (?,?,?,?,?)')
    .bind('pilot-map', pilot, 'better-auth', pilot, now).run();
  const oldMode = env.MATPORT_ONE_ACCOUNT_GATE_MODE;
  const oldId = env.MATPORT_GATE_CANONICAL_ID;
  const oldSignup = env.MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED;
  const oldSignin = env.MATMETRICS_AUTH_SIGNIN_ENABLED;
  try {
    env.MATPORT_ONE_ACCOUNT_GATE_MODE = 'pilot';
    env.MATPORT_GATE_CANONICAL_ID = pilot;
    env.MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED = 'true';
    env.MATMETRICS_AUTH_SIGNIN_ENABLED = 'true';
    const email = 'synthetic-canary@example.test';
    const password = 'synthetic-canary-password-123';
    const signup = await request('/sign-up/email', { name: 'Canary', email, password });
    expect(signup.status).toBe(200);
    await env.DB.prepare('UPDATE user SET emailVerified=1 WHERE email=?').bind(email).run();
    const signin = await request('/sign-in/email', { email, password });
    expect(signin.status).toBe(200);
    const cookie = signin.headers.getSetCookie().find((value) => value.includes('better-auth.session_token'))?.split(';')[0];
    expect(cookie).toBeTruthy();
    const session = await (await request('/get-session', undefined, cookie)).json() as { user: { id: string; email: string } };
    expect(session.user.email).toBe(email);
    expect(session.user.id).not.toBe(pilot);
    const denied = await request('/sign-in/email', { email: 'synthetic-pilot@example.test', password });
    expect(denied.ok).toBe(false);
    await env.DB.prepare('INSERT INTO verification (id,identifier,value,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)')
      .bind('old-reset', 'reset-password:old-pilot-token', pilot, now + 60_000, now, now).run();
    const reset = await request('/reset-password', { token: 'old-pilot-token', newPassword: password });
    expect(reset.status).toBe(409);
    const count = await env.DB.prepare('SELECT count(*) AS n FROM user WHERE id=?').bind(pilot).first<{ n: number }>();
    expect(count?.n).toBe(0);
  } finally {
    if (oldMode === undefined) delete env.MATPORT_ONE_ACCOUNT_GATE_MODE; else env.MATPORT_ONE_ACCOUNT_GATE_MODE = oldMode;
    if (oldId === undefined) delete env.MATPORT_GATE_CANONICAL_ID; else env.MATPORT_GATE_CANONICAL_ID = oldId;
    env.MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED = oldSignup;
    env.MATMETRICS_AUTH_SIGNIN_ENABLED = oldSignin;
  }
});
