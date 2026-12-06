import { build } from 'esbuild';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const workerRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(workerRoot, '../..');
const output = process.env.MATMETRICS_AUTH_BROWSER_BUNDLE_PATH;
if (!output || !path.isAbsolute(output)) {
  throw new Error('The browser fixture requires an absolute temporary bundle path');
}

await build({
  entryPoints: [path.join(repoRoot, 'e2e/auth-worker-entry.mjs')],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  conditions: ['workerd', 'worker', 'browser'],
  external: ['cloudflare:workers', 'node:*'],
  alias: {
    resend: path.join(repoRoot, 'e2e/fake-resend.mjs'),
  },
  outfile: output,
  logLevel: 'silent',
});
