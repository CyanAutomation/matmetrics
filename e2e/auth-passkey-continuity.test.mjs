import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createBrowserRouteLifecycle } from './support/browser-route-lifecycle.mjs';
import {
  APP_ORIGIN,
  RP_ID,
  WRONG_RP_ID,
  startAuthPasskeyFixture,
  syntheticEmail,
  syntheticPassword,
} from './auth-passkey-fixture.mjs';

let fixture;
let browser;
const closeSessions = new Set();

before(async () => {
  fixture = await startAuthPasskeyFixture();
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {}),
    args: [
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-background-networking',
      '--disable-component-update',
    ],
  });
});

after(async () => {
  try {
    await Promise.all([...closeSessions].map(close => close()));
    assert.deepEqual(fixture?.metrics.localProxyFailures ?? [], [], 'live browser requests reached the local fixture');
  } finally {
    try { await browser?.close(); }
    finally { await fixture?.stop(); }
  }
});

async function createBrowserSession(credentials = []) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const routes = createBrowserRouteLifecycle(context, fixture.metrics.localProxyFailures);
  const close = async () => {
    try { await routes.close(); }
    finally { closeSessions.delete(close); }
  };
  closeSessions.add(close);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  for (const credential of credentials) {
    await cdp.send('WebAuthn.addCredential', { authenticatorId, credential });
  }

  const handleRoute = async (route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.origin !== APP_ORIGIN) {
      fixture.metrics.unexpectedBrowserOrigins.push(requestUrl.origin);
      await route.abort('blockedbyclient');
      return;
    }

    const localUrl = `${fixture.frontendUrl}${requestUrl.pathname}${requestUrl.search}`;
    const response = await route.fetch({
      url: localUrl,
      maxRedirects: 0,
      timeout: 10_000,
      headers: { ...route.request().headers(), 'accept-encoding': 'identity' },
    });

    if (requestUrl.pathname.startsWith('/api/auth/')) {
      const key = `${route.request().method()} ${requestUrl.pathname}`;
      fixture.metrics.authStatuses.set(
        key,
        [...(fixture.metrics.authStatuses.get(key) ?? []), response.status()]
      );
    }
    if (route.request().resourceType() === 'document') {
      fixture.metrics.browserResponses.push(`${route.request().method()} ${requestUrl.pathname} ${response.status()}`);
    }
    const location = response.headers()['location'];
    if (location && response.status() >= 300 && response.status() < 400) {
      const target = new URL(location, requestUrl);
      fixture.metrics.redirectTargets.push(`${target.origin}${target.pathname}`);
      if (route.request().resourceType() === 'document') {
        if (target.origin !== APP_ORIGIN) {
          fixture.metrics.wrongOriginRedirects.push(`${target.origin}${target.pathname}`);
          await route.abort('blockedbyclient');
          return;
        }
        const responseHeaders = response.headers();
        delete responseHeaders.location;
        delete responseHeaders['content-length'];
        delete responseHeaders['content-encoding'];
        delete responseHeaders['transfer-encoding'];
        responseHeaders['content-type'] = 'text/html; charset=utf-8';
        fixture.metrics.adaptedRedirectCount += 1;
        const redirectTarget = `${target.pathname}${target.search}${target.hash}`;
        await route.fulfill({
          response,
          status: 200,
          headers: responseHeaders,
          body: `<!doctype html><meta http-equiv="refresh" content="0;url=${redirectTarget.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">`,
        });
        return;
      }
    }
    if (requestUrl.pathname.startsWith('/_next/')) {
      fixture.metrics.staticAssetStatuses.push(response.status());
      fixture.metrics.staticAssetTypes.push(
        `${route.request().resourceType()}:${response.headers()['content-type'] ?? 'none'}`
      );
    }
    if (
      requestUrl.pathname === '/api/auth/passkey/generate-register-options' &&
      response.ok()
    ) {
      try {
        const body = await response.json();
        const rpId = body?.rp?.id ?? body?.options?.rp?.id ?? body?.publicKey?.rp?.id;
        if (typeof rpId === 'string') fixture.metrics.registrationRpIds.push(rpId);
      } catch {
        // The browser assertion below still exercises the real ceremony.
      }
    }
    if (requestUrl.pathname.startsWith('/api/auth/') && route.request().method() === 'POST') {
      const headers = await response.headersArray();
      for (const header of headers) {
        if (
          header.name.toLowerCase() === 'set-cookie' &&
          header.value.includes('better-auth.session_token=')
        ) {
          fixture.metrics.sessionCookie = {
            hostOnly: !/;\s*domain=/i.test(header.value),
            secure: /;\s*secure(?:;|$)/i.test(header.value),
            httpOnly: /;\s*httponly(?:;|$)/i.test(header.value),
            sameSiteLax: /;\s*samesite=lax(?:;|$)/i.test(header.value),
          };
        }
      }
    }

    await route.fulfill({ response });
  };
  await context.route('**/*', (route) => routes.handle(route, handleRoute));

  page.on('websocket', (socket) => {
    const url = new URL(socket.url());
    if (url.hostname !== new URL(APP_ORIGIN).hostname || url.port) {
      fixture.metrics.unexpectedBrowserOrigins.push(url.origin);
    }
  });
  page.on('pageerror', (error) => fixture.metrics.clientErrorNames.push(error.name));
  page.on('requestfailed', (request) => {
    fixture.metrics.failedBrowserRequestCount += 1;
    const failedUrl = new URL(request.url());
    fixture.metrics.failedNavigations.push(`${request.resourceType()} ${failedUrl.origin}${failedUrl.pathname}`);
  });

  return { context, page, cdp, authenticatorId, close };
}

async function goToApp(page) {
  let response;
  try {
    response = await page.goto(APP_ORIGIN, { waitUntil: 'domcontentloaded' });
  } catch {
    throw new Error('Could not open the isolated MatMetrics origin');
  }
  const state = await page.evaluate(() => ({ origin: location.origin, secure: isSecureContext }));
  assert.equal(state.origin, APP_ORIGIN, 'browser uses the configured MatMetrics origin');
  assert.equal(state.secure, true, 'configured MatMetrics origin is a secure WebAuthn context');
  await page.getByRole('button', { name: 'Open account menu' })
    .waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  const ui = await page.evaluate(() => ({
    loading: document.body.innerText.includes('Loading your workspace...'),
    hasMain: Boolean(document.querySelector('main')),
    accountMenuCount: document.querySelectorAll('button[aria-label="Open account menu"]').length,
    readyState: document.readyState,
    scriptCount: document.scripts.length,
    scriptSourceCount: document.querySelectorAll('script[src]').length,
    nextFlight: Array.isArray(window.__next_f),
  }));
  if (ui.accountMenuCount !== 1) {
    const sessionStatuses = (fixture.metrics.authStatuses.get('GET /api/auth/get-session') ?? []).join(',') || 'none';
    const assets = fixture.metrics.staticAssetStatuses.join(',') || 'none';
    const assetTypes = [...new Set(fixture.metrics.staticAssetTypes)].join(',') || 'none';
    const clientErrors = fixture.metrics.clientErrorNames.join(',') || 'none';
    throw new Error(`MatMetrics sign-in UI did not render (HTTP ${response?.status() ?? 'none'}, loading=${ui.loading}, main=${ui.hasMain}, ready=${ui.readyState}, scripts=${ui.scriptCount}/${ui.scriptSourceCount}, flight=${ui.nextFlight}, assets=${assets}, asset-types=${assetTypes}, get-session=${sessionStatuses}, client-errors=${clientErrors}, failed-requests=${fixture.metrics.failedBrowserRequestCount})`);
  }
}

async function openSignIn(page) {
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign In', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'visible' });
}

async function openSignInMethods(page) {
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign-in methods', exact: true }).click();
  await page.getByRole('dialog', { name: 'Sign-in methods' }).waitFor({ state: 'visible' });
}

async function readSession(page) {
  return page.evaluate(async () => {
    try {
      const response = await fetch('/api/auth/get-session', { cache: 'no-store' });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  });
}

async function waitForSession(page, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const session = await readSession(page);
    if (session?.user?.id && session?.session?.id) return session;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Auth Worker did not return a valid browser session');
}

async function waitForSignedOut(page, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await readSession(page))?.user?.id) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Auth Worker kept a session that should be invalid');
}

async function waitForPasswordResetForm(page, resetLink) {
  try {
    await page.getByRole('heading', { name: 'Set a new password' }).waitFor({ state: 'visible' });
  } catch {
    const pageState = await page.evaluate(() => ({
      path: location.pathname,
      queryKeys: [...new URLSearchParams(location.search).keys()],
      title: document.title,
      body: document.body.innerText.slice(0, 180),
    }));
    const auth = [...fixture.metrics.authStatuses]
      .map(([key, values]) => `${key}=${values.join(',')}`)
      .join(';') || 'none';
    const resetUrl = new URL(resetLink);
    throw new Error(`Password recovery page did not render (reset-path=${resetUrl.pathname}, reset-query=${[...resetUrl.searchParams.keys()].join(',') || 'none'}, path=${pageState.path}, query=${pageState.queryKeys.join(',') || 'none'}, title=${pageState.title || 'none'}, text=${pageState.body || 'none'}, auth=${auth}, client-errors=${fixture.metrics.clientErrorNames.join(',') || 'none'})`);
  }
}

async function emailPasswordSignIn(page, email, password) {
  await openSignIn(page);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await waitForSession(page);
}

async function passkeySignIn(page) {
  await openSignIn(page);
  await page.getByRole('button', { name: 'Use a passkey', exact: true }).click();
  try {
    return await waitForSession(page);
  } catch {
    const statuses = [...fixture.metrics.authStatuses]
      .filter(([key]) => key.includes('passkey') || key.includes('sign-in'))
      .map(([key, values]) => `${key}=${values.join(',')}`)
      .join(';') || 'none';
    throw new Error(`Passkey sign-in did not establish a session (auth=${statuses}, client-errors=${fixture.metrics.clientErrorNames.join(',') || 'none'})`);
  }
}

async function signOutAndAssertInvalidated(page) {
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign Out', exact: true }).click();
  await waitForSignedOut(page);
}

function assertSameAccount(session, accountId, description) {
  assert.ok(session?.user?.id === accountId, description);
}

test('preserves the account and both passkeys through verified-email recovery', { timeout: 300_000 }, async () => {
  const email = syntheticEmail();
  const initialPassword = syntheticPassword();
  const recoveredPassword = syntheticPassword();
  const initialEmailCount = fixture.inbox.messages.length;
  const setup = await createBrowserSession();

  await goToApp(setup.page);
  await openSignIn(setup.page);
  await setup.page.getByRole('button', { name: 'Create account', exact: true }).click();
  await setup.page.getByLabel('Display name').fill('Synthetic Passkey Account');
  await setup.page.getByLabel('Email').fill(email);
  await setup.page.getByLabel('Password').fill(initialPassword);
  await setup.page.getByRole('button', { name: 'Create account', exact: true }).click();
  const verificationLink = await fixture.inbox.waitForLink(email, 'verification', initialEmailCount);
  try {
    await setup.page.goto(verificationLink, { waitUntil: 'commit', timeout: 10_000 });
  } catch {
    const pathOnly = new URL(setup.page.url()).pathname;
    throw new Error(`Could not follow the synthetic verification email (page=${pathOnly}, requests=${fixture.metrics.browserResponses.slice(-8).join(';') || 'none'}, redirects=${fixture.metrics.redirectTargets.slice(-8).join(';') || 'none'}, redirect-adapters=${fixture.metrics.adaptedRedirectCount}, wrong-origin-redirects=${fixture.metrics.wrongOriginRedirects.join(';') || 'none'}, failures=${fixture.metrics.failedNavigations.slice(-8).join(';') || 'none'}, auth=${[...fixture.metrics.authStatuses].map(([key, values]) => `${key}=${values.join(',')}`).join(';') || 'none'}, proxy-failures=${fixture.metrics.localProxyFailures.join(';') || 'none'})`);
  }
  await goToApp(setup.page);
  await emailPasswordSignIn(setup.page, email, initialPassword);
  const originalAccountSession = await waitForSession(setup.page);
  const accountId = originalAccountSession.user.id;
  assert.ok(typeof accountId === 'string' && accountId.length > 0, 'synthetic user has a canonical account ID');

  await openSignInMethods(setup.page);
  const signInMethods = setup.page.getByRole('dialog', { name: 'Sign-in methods' });
  await signInMethods.getByLabel('Name for the new passkey').fill('Primary synthetic passkey');
  await signInMethods.getByRole('button', { name: 'Add', exact: true }).click();
  await signInMethods.getByText('Primary synthetic passkey', { exact: true }).waitFor({ state: 'visible' });
  let primaryCredential = (await setup.cdp.send('WebAuthn.getCredentials', {
    authenticatorId: setup.authenticatorId,
  })).credentials[0];
  assert.ok(primaryCredential?.credentialId, 'first passkey was created by the Chromium virtual authenticator');
  await setup.close();

  const previousSession = await createBrowserSession([primaryCredential]);
  await goToApp(previousSession.page);
  assert.equal((await readSession(previousSession.page))?.user?.id ?? null, null, 'new browser context starts signed out');
  const firstPasskeySession = await passkeySignIn(previousSession.page);
  assertSameAccount(firstPasskeySession, accountId, 'first passkey signs into the original account');
  primaryCredential = (await previousSession.cdp.send('WebAuthn.getCredentials', {
    authenticatorId: previousSession.authenticatorId,
  })).credentials[0];
  assert.ok(primaryCredential?.credentialId, 'the first authenticator returns its updated credential state after sign-in');
  const cookie = (await previousSession.context.cookies(APP_ORIGIN)).find((item) => item.name.endsWith('better-auth.session_token'));
  assert.ok(cookie, 'passkey sign-in sets a session cookie');
  assert.equal(cookie.domain, new URL(APP_ORIGIN).hostname, 'session cookie is scoped to the current host');
  assert.equal(cookie.path, '/', 'session cookie covers the app path');
  assert.equal(cookie.httpOnly, true, 'session cookie is HttpOnly');
  assert.equal(cookie.secure, true, 'session cookie is Secure');
  assert.equal(cookie.sameSite, 'Lax', 'session cookie uses SameSite=Lax');
  assert.deepEqual(fixture.metrics.sessionCookie, {
    hostOnly: true,
    secure: true,
    httpOnly: true,
    sameSiteLax: true,
  }, 'the session cookie is valid and host-only');
  const expiresAt = Date.parse(firstPasskeySession.session.expiresAt);
  assert.ok(Number.isFinite(expiresAt) && expiresAt > Date.now(), 'passkey session has a future expiry');

  const resetEmailCount = fixture.inbox.messages.length;
  await openSignInMethods(previousSession.page);
  await previousSession.page.getByRole('dialog', { name: 'Sign-in methods' })
    .getByRole('button', { name: 'Email password link', exact: true }).click();
  await previousSession.page.getByRole('status')
    .filter({ hasText: 'If the address is eligible, a password link is on its way.' })
    .waitFor({ state: 'visible' });
  let resetLink;
  try {
    resetLink = await fixture.inbox.waitForLink(email, 'password-reset', resetEmailCount);
  } catch {
    const auth = [...fixture.metrics.authStatuses]
      .map(([key, values]) => `${key}=${values.join(',')}`)
      .join(';') || 'none';
    const subjects = fixture.inbox.messages.map((message) => message.subject).join(';') || 'none';
    throw new Error(`Fake inbox did not receive the password reset email (auth=${auth}, inbox-count=${fixture.inbox.messages.length}, subjects=${subjects})`);
  }

  const recovery = await createBrowserSession();
  await recovery.page.goto(resetLink, { waitUntil: 'domcontentloaded' }).catch(() => {
    throw new Error('Could not follow the synthetic password recovery email');
  });
  await waitForPasswordResetForm(recovery.page, resetLink);
  await recovery.page.getByLabel('New password').fill(recoveredPassword);
  await recovery.page.getByLabel('Confirm password').fill(recoveredPassword);
  await recovery.page.getByRole('button', { name: 'Update password', exact: true }).click();
  await recovery.page.getByText('Password updated', { exact: true }).waitFor({ state: 'visible' });
  await waitForSignedOut(previousSession.page);

  const recoveredPasswordSession = await createBrowserSession();
  await goToApp(recoveredPasswordSession.page);
  await emailPasswordSignIn(recoveredPasswordSession.page, email, recoveredPassword);
  const afterRecoverySession = await waitForSession(recoveredPasswordSession.page);
  assertSameAccount(afterRecoverySession, accountId, 'password recovery retains the original account ID');
  await signOutAndAssertInvalidated(recoveredPasswordSession.page);

  const afterRecoveryPasskey = await createBrowserSession([primaryCredential]);
  await goToApp(afterRecoveryPasskey.page);
  const recoveredPasskeySession = await passkeySignIn(afterRecoveryPasskey.page);
  assertSameAccount(recoveredPasskeySession, accountId, 'original passkey still signs in after password recovery');
  primaryCredential = (await afterRecoveryPasskey.cdp.send('WebAuthn.getCredentials', {
    authenticatorId: afterRecoveryPasskey.authenticatorId,
  })).credentials.find((credential) => credential.credentialId === primaryCredential.credentialId);
  assert.ok(primaryCredential?.credentialId, 'the original credential remains present after recovery');
  await signOutAndAssertInvalidated(afterRecoveryPasskey.page);
  await afterRecoveryPasskey.close();

  const secondEnrollment = await createBrowserSession();
  await goToApp(secondEnrollment.page);
  await emailPasswordSignIn(secondEnrollment.page, email, recoveredPassword);
  assertSameAccount(await waitForSession(secondEnrollment.page), accountId, 'recovered password signs in to the original account before second passkey enrolment');
  await openSignInMethods(secondEnrollment.page);
  const methodsAfterRecovery = secondEnrollment.page.getByRole('dialog', { name: 'Sign-in methods' });
  await methodsAfterRecovery.getByLabel('Name for the new passkey').fill('Second synthetic passkey');
  await methodsAfterRecovery.getByRole('button', { name: 'Add', exact: true }).click();
  try {
    await methodsAfterRecovery.getByText('Second synthetic passkey', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  } catch {
    const statuses = [...fixture.metrics.authStatuses]
      .filter(([key]) => key.includes('passkey'))
      .map(([key, values]) => `${key}=${values.join(',')}`)
      .join(';') || 'none';
    const alertCount = await methodsAfterRecovery.getByRole('alert').count();
    const credentialCount = (await secondEnrollment.cdp.send('WebAuthn.getCredentials', {
      authenticatorId: secondEnrollment.authenticatorId,
    })).credentials.length;
    throw new Error(`Second passkey was not listed after adding it (auth=${statuses}, dialog-alerts=${alertCount}, virtual-credentials=${credentialCount})`);
  }

  const credentials = (await secondEnrollment.cdp.send('WebAuthn.getCredentials', {
    authenticatorId: secondEnrollment.authenticatorId,
  })).credentials;
  assert.equal(credentials.length, 1, 'the second virtual authenticator holds its independently created credential');
  const secondCredential = credentials[0];
  assert.ok(secondCredential?.credentialId, 'second credential has a distinct credential ID');
  assert.notEqual(secondCredential.credentialId, primaryCredential.credentialId, 'the second authenticator created a distinct passkey');
  await methodsAfterRecovery.getByRole('button', { name: 'Close' }).click();
  await signOutAndAssertInvalidated(secondEnrollment.page);
  await recovery.close();
  await previousSession.close();
  await secondEnrollment.close();

  for (const credential of [primaryCredential, secondCredential]) {
    const independentSession = await createBrowserSession([credential]);
    await goToApp(independentSession.page);
    const signedInSession = await passkeySignIn(independentSession.page);
    assertSameAccount(signedInSession, accountId, 'each credential independently signs into the same account');
    await signOutAndAssertInvalidated(independentSession.page);
    await independentSession.close();
  }

  const registrationStatuses = fixture.metrics.authStatuses.get('POST /api/auth/passkey/verify-registration') ?? [];
  const authenticationStatuses = fixture.metrics.authStatuses.get('POST /api/auth/passkey/verify-authentication') ?? [];
  assert.ok(registrationStatuses.filter((status) => status === 200).length >= 2, 'real Auth Worker registration handlers accepted both WebAuthn ceremonies');
  assert.ok(authenticationStatuses.filter((status) => status === 200).length >= 4, 'real Auth Worker authentication handlers accepted each credential independently');
  assert.ok(fixture.metrics.registrationRpIds.length >= 2, 'registration options came from the Auth Worker');
  assert.ok(fixture.metrics.registrationRpIds.every((rpId) => rpId === RP_ID), 'Auth Worker registration options use the configured RP ID');
  assert.ok(fixture.metrics.adaptedRedirectCount >= 1, 'same-origin Worker document redirects were kept inside the isolated browser route');
  assert.equal(fixture.metrics.wrongOriginRedirects.length, 0, 'Worker document redirects stay on the configured exact origin');
  assert.ok(fixture.metrics.redirectTargets.every((target) => target.startsWith(`${APP_ORIGIN}/`)), 'all observed redirect targets use the configured origin');
  assert.equal(fixture.inbox.unexpectedRequests(), 0, 'fake inbox received only its local delivery endpoint');
  assert.equal(fixture.metrics.unexpectedBrowserOrigins.length, 0, 'browser made no requests outside the isolated exact origin');
});

test('Chromium rejects a deliberately wrong RP ID at the configured HTTPS origin', { timeout: 30_000 }, async () => {
  const session = await createBrowserSession();
  await goToApp(session.page);
  const result = await session.page.evaluate(async (wrongRpId) => {
    try {
      await navigator.credentials.create({
        publicKey: {
          challenge: new Uint8Array(32).fill(7),
          rp: { id: wrongRpId, name: 'MatMetrics RP mismatch fixture' },
          user: {
            id: new Uint8Array([1, 2, 3, 4]),
            name: 'rp-canary@example.test',
            displayName: 'RP canary',
          },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          timeout: 5_000,
        },
      });
      return 'accepted';
    } catch (error) {
      return error instanceof DOMException ? error.name : 'unexpected-error';
    }
  }, WRONG_RP_ID);
  assert.equal(result, 'SecurityError', 'real Chromium WebAuthn rejects a mismatched RP ID');
  await session.close();
});
