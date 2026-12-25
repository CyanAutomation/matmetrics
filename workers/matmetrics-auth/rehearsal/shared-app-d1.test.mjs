import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('Wrangler applies the shared app schema once with complete migration bookkeeping', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'matport-shared-d1-'));
  const data = fileURLToPath(new URL('../../matmetrics-data/migrations/', import.meta.url));
  const wrangler = fileURLToPath(new URL('../../matmetrics-data/node_modules/wrangler/bin/wrangler.js', import.meta.url));
  try {
    const migrations = path.join(root, 'migrations');
    mkdirSync(migrations);
    const files = readdirSync(data).filter((name) => name.endsWith('.sql')).sort();
    for (const name of files) copyFileSync(path.join(data, name), path.join(migrations, name));
    const guard = '0007_rehearsal_protected_identity.sql';
    copyFileSync(new URL(`./shared-migrations/${guard}`, import.meta.url), path.join(migrations, guard));
    const config = path.join(root, 'wrangler.json');
    writeFileSync(config, JSON.stringify({ name: 'local-shared-d1-test', compatibility_date: '2026-09-15',
      d1_databases: [{ binding: 'DB', database_name: 'local-shared-d1-test',
        database_id: '00000000-0000-0000-0000-000000000001', migrations_dir: 'migrations' }] }));
    const run = (...args) => {
      const result = spawnSync(process.execPath, [wrangler, ...args, '--local', '--config', config,
        '--persist-to', path.join(root, 'state')], { cwd: root, encoding: 'utf8',
        env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' } });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      return result.stdout;
    };
    run('d1', 'migrations', 'apply', 'local-shared-d1-test');
    run('d1', 'migrations', 'apply', 'local-shared-d1-test');
    const result = JSON.parse(run('d1', 'execute', 'local-shared-d1-test', '--json', '--command',
      'SELECT name FROM d1_migrations ORDER BY id'));
    assert.deepEqual(result[0].results.map((row) => row.name), [...files, guard]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
