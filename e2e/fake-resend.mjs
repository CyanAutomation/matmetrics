import { env } from 'cloudflare:workers';

export class Resend {
  constructor(_apiKey) {
    this.emails = {
      async send(payload) {
        const response = await fetch(env.MATMETRICS_TEST_INBOX_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!response.ok) {
          return { data: null, error: { statusCode: response.status } };
        }
        return { data: { id: 'browser-test-email' }, error: null };
      },
    };
  }
}
