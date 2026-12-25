import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workerRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shared = process.argv.includes('--shared-app');
const output = path.join(workerRoot, shared ? 'rehearsal/shared-app-worker.mjs' : 'rehearsal/worker.mjs');

await build({
  entryPoints: [path.join(workerRoot, shared ? 'rehearsal/shared-app-entry.mjs' : 'rehearsal/entry.mjs')],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  conditions: ['workerd', 'worker', 'browser'],
  external: ['cloudflare:workers', 'node:*'],
  alias: {
    resend: path.join(workerRoot, shared ? 'rehearsal/shared-app-fake-resend.mjs' : 'rehearsal/fake-resend.mjs'),
  },
  outfile: output,
  logLevel: 'silent',
});

process.stdout.write('Built the MatMetrics rehearsal Worker bundle.\n');
