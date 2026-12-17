import { env } from 'cloudflare:workers';

const testEmail = 'passkey-rehearsal@example.test';

export class Resend {
  constructor(_apiKey) {
    this.emails = {
      async send(message) {
        if (
          env.MATMETRICS_REHEARSAL_FAKE_EMAILS !== 'true' ||
          message?.to !== testEmail
        ) {
          return { data: null, error: { statusCode: 503 } };
        }

        // This fixture has no outbound email path. A sign-up message marks only
        // the single disposable user verified so no real inbox is involved.
        if (/verify your email/i.test(message.subject ?? '')) {
          await env.DB.prepare(
            'UPDATE user SET emailVerified = 1 WHERE email = ? AND emailVerified = 0',
          ).bind(testEmail).run();
        }
        return { data: { id: 'rehearsal-fake-email' }, error: null };
      },
    };
  }
}
