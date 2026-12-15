import { isPasskeyRehearsalEnabled, rehearsalEmail, rehearsalOrigin, rehearsalPrefix } from '@/lib/passkey-rehearsal.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const script = `
(() => {
  const result = document.querySelector('#result');
  const buttons = [...document.querySelectorAll('button[data-step]')];
  let accountId = null;
  let registeredCredentialId = null;
  let baselinePassed = false;
  async function call(phase, operation, data) {
    const response = await fetch('${rehearsalPrefix}/' + phase + '/' + operation, {
      method: data === undefined ? 'GET' : 'POST',
      credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: {
        authorization: 'Bearer ' + document.querySelector('#token').value,
        ...(data === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (!response.ok) throw new Error('step did not complete');
    return response.json();
  }
  async function passkey(phase, register) {
    const options = await call(phase, 'passkey/generate-' + (register ? 'register' : 'authenticate') + '-options');
    const publicKey = register
      ? PublicKeyCredential.parseCreationOptionsFromJSON(options)
      : PublicKeyCredential.parseRequestOptionsFromJSON(options);
    if ((register ? publicKey.rp.id : publicKey.rpId) !== location.hostname) {
      throw new Error('unexpected RP ID');
    }
    const credential = register
      ? await navigator.credentials.create({ publicKey })
      : await navigator.credentials.get({ publicKey });
    if (!credential || typeof credential.toJSON !== 'function') throw new Error('unsupported authenticator response');
    if (!register && (!registeredCredentialId || credential.id !== registeredCredentialId)) {
      throw new Error('not the enrolled rehearsal passkey');
    }
    const { clientExtensionResults: _clientExtensionResults, ...response } = credential.toJSON();
    await call(phase, 'passkey/verify-' + (register ? 'registration' : 'authentication'), { response });
    if (register) registeredCredentialId = credential.id;
  }
  async function checkAccount(phase) {
    const session = await call(phase, 'get-session');
    if (!accountId || session.accountId !== accountId) throw new Error('account verification failed');
  }
  for (const button of buttons) button.addEventListener('click', async () => {
    buttons.forEach((item) => { item.disabled = true; });
    result.textContent = 'Checking…';
    try {
      if (!window.PublicKeyCredential?.parseCreationOptionsFromJSON ||
          !window.PublicKeyCredential.parseRequestOptionsFromJSON ||
          !window.PublicKeyCredential.prototype.toJSON) {
        result.textContent = 'Pending: this browser lacks the WebAuthn JSON methods needed for the rehearsal.';
        return;
      }
      switch (button.dataset.step) {
        case 'seed': {
          const password = document.querySelector('#password');
          try {
            await call('matmetrics', 'sign-in/email', { email: '${rehearsalEmail}', password: password.value });
          } finally { password.value = ''; }
          accountId = (await call('matmetrics', 'get-session')).accountId;
          baselinePassed = false;
          registeredCredentialId = null;
          if (!accountId) throw new Error('test account missing');
          result.textContent = 'Signed in to the synthetic MatMetrics account.';
          break;
        }
        case 'enrol':
          if (registeredCredentialId) throw new Error('already enrolled');
          await checkAccount('matmetrics');
          await passkey('matmetrics', true);
          result.textContent = 'Passkey enrolled. Test it on MatMetrics before switching.';
          break;
        case 'baseline':
          if (!accountId) throw new Error('seed first');
          await call('matmetrics', 'sign-out', {});
          if ((await call('matmetrics', 'get-session')).accountId !== null) throw new Error('still signed in');
          await passkey('matmetrics', false);
          await checkAccount('matmetrics');
          baselinePassed = true;
          result.textContent = 'Baseline passed. Keep this tab open for the MatPort handoff.';
          break;
        case 'handoff':
          if (!baselinePassed) throw new Error('baseline first');
          if ((await call('matport', 'get-session')).accountId !== null) throw new Error('stale MatPort session');
          await passkey('matport', false);
          await checkAccount('matport');
          result.textContent = 'Handoff passed. The existing passkey returned the same synthetic account ID.';
          break;
        case 'signout':
          await checkAccount('matport');
          await call('matport', 'sign-out', {});
          if ((await call('matport', 'get-session')).accountId !== null) throw new Error('still signed in');
          result.textContent = 'Sign-out passed. MatPort no longer reports a session.';
          break;
      }
    } catch {
      result.textContent = 'Step did not pass. Stop and check the rehearsal setup; do not change normal sign-in.';
    } finally {
      buttons.forEach((item) => { item.disabled = false; });
    }
  });
})();
`;

export function GET(request: Request) {
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  if (!isPasskeyRehearsalEnabled() || new URL(request.url).origin !== rehearsalOrigin) {
    return new Response(null, { status: 404, headers });
  }
  return new Response(script, { headers: { ...headers, 'content-type': 'text/javascript; charset=utf-8' } });
}
