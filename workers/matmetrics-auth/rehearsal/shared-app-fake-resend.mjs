import { env } from 'cloudflare:workers';

export class Resend {
  constructor() {
    this.emails = {
      async send(message) {
        if (env.MATMETRICS_REHEARSAL_FAKE_EMAILS !== 'true' ||
            message?.to !== 'synthetic-canary@example.test') {
          return { data: null, error: { statusCode: 503 } };
        }
        if (/verify your email/i.test(message.subject ?? '')) {
          await env.DB.prepare('UPDATE user SET emailVerified=1 WHERE email=? AND emailVerified=0')
            .bind('synthetic-canary@example.test').run();
        }
        return { data: { id: 'synthetic-no-delivery' }, error: null };
      },
    };
  }
}
