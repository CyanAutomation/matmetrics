import { proxyPasskeyRehearsal } from '@/lib/passkey-rehearsal.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return proxyPasskeyRehearsal(request);
}

export function POST(request: Request) {
  return proxyPasskeyRehearsal(request);
}
