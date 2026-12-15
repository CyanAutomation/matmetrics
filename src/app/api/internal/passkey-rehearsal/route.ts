import { isPasskeyRehearsalEnabled, rehearsalOrigin, rehearsalPrefix } from '@/lib/passkey-rehearsal.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy': "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export function GET(request: Request) {
  if (!isPasskeyRehearsalEnabled() || new URL(request.url).origin !== rehearsalOrigin) {
    return new Response(null, { status: 404, headers });
  }

  // A separate document deliberately does not mount the normal MatMetrics
  // app/auth providers. This shell contains no test or production data.
  return new Response(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MatPort passkey rehearsal</title>
<main>
  <h1>MatPort passkey rehearsal</h1>
  <p>Use only the temporary operator token and synthetic account.</p>
  <p><label>Operator token <input id="token" type="password" autocomplete="off"></label></p>
  <p><label>Synthetic password <input id="password" type="password" autocomplete="off"></label></p>
  <ol>
    <li><button type="button" data-step="seed">Sign in to test MatMetrics</button></li>
    <li><button type="button" data-step="enrol">Enrol the passkey on MatMetrics</button></li>
    <li><button type="button" data-step="baseline">Sign in with the passkey on MatMetrics</button></li>
    <li>Wait for the operator to transfer only the synthetic account and public passkey record.</li>
    <li><button type="button" data-step="handoff">Use the same passkey on MatPort</button></li>
    <li><button type="button" data-step="signout">Verify MatPort sign-out</button></li>
  </ol>
  <p id="result" role="status">Ready.</p>
  <noscript>JavaScript is required for the rehearsal.</noscript>
</main>
<script src="${rehearsalPrefix}/client" defer></script>
</html>`, { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
}
