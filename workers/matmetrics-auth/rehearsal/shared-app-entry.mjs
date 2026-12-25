import { env } from 'cloudflare:workers';
import worker from '../src/index';
import { allowSharedRequest } from './shared-app-policy.mjs';

const sharedAppWorker = {
  async fetch(request) {
    if (!await allowSharedRequest(request, env)) return new Response(null, { status: 404 });
    return worker.fetch(request);
  },
};

export default sharedAppWorker;
