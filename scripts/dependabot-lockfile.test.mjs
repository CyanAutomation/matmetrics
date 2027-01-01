import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  bundledLockfileProblems,
  repairDependabotLockfile,
} from './dependabot-lockfile.mjs';

function makeLockfile() {
  const parentPath = 'node_modules/@tailwindcss/oxide-wasm32-wasi';
  const bundled = ['@emnapi/core', '@emnapi/wasi-threads'];
  const packages = {
    [parentPath]: {
      version: '4.3.5',
      bundleDependencies: bundled,
      dependencies: {
        '@emnapi/core': '^1.11.3',
        '@emnapi/wasi-threads': '^1.2.3',
      },
    },
  };

  for (const [name, version] of [
    ['@emnapi/core', '1.11.3'],
    ['@emnapi/wasi-threads', '1.2.3'],
  ]) {
    packages[`${parentPath}/node_modules/${name}`] = {
      version,
      inBundle: true,
    };
  }

  return { lockfileVersion: 3, packages };
}

function makeProject() {
  const root = mkdtempSync(join(tmpdir(), 'matmetrics-dependabot-lockfile-'));
  const manifestText = `${JSON.stringify({
    name: 'lockfile-repair-fixture',
    private: true,
    packageManager: 'npm@11.6.2',
  }, null, 2)}\n`;
  const lockText = `${JSON.stringify(makeLockfile(), null, 2)}\n`;
  writeFileSync(join(root, 'package.json'), manifestText);
  writeFileSync(join(root, 'package-lock.json'), lockText);
  return { root, manifestText, lockText };
}

test('accepts every nested package recorded by bundleDependencies', () => {
  assert.deepEqual(bundledLockfileProblems(makeLockfile()), []);
});

test('checks root package bundles at the top-level node_modules path', () => {
  assert.deepEqual(bundledLockfileProblems({
    packages: {
      '': { bundleDependencies: ['root-bundle'] },
      'node_modules/root-bundle': { version: '1.0.0', inBundle: true },
    },
  }), []);
});

test('reports every dropped nested bundled package with its lockfile path', () => {
  const lockfile = makeLockfile();
  delete lockfile.packages[
    'node_modules/@tailwindcss/oxide-wasm32-wasi/node_modules/@emnapi/core'
  ];
  delete lockfile.packages[
    'node_modules/@tailwindcss/oxide-wasm32-wasi/node_modules/@emnapi/wasi-threads'
  ];

  assert.deepEqual(bundledLockfileProblems(lockfile), [
    'node_modules/@tailwindcss/oxide-wasm32-wasi: missing inBundle lock entry for @emnapi/core',
    'node_modules/@tailwindcss/oxide-wasm32-wasi: missing inBundle lock entry for @emnapi/wasi-threads',
  ]);
});

test('repair uses the pinned npm version and validates with a clean scriptless install', () => {
  const project = makeProject();
  const calls = [];

  try {
    const result = repairDependabotLockfile({
      cwd: project.root,
      runNpm(args) {
        calls.push(args);
        if (args[0] === '--version') return { status: 0, stdout: '11.6.2\n' };
        return { status: 0, stdout: '' };
      },
    });

    assert.deepEqual(calls, [
      ['--version'],
      ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'],
      ['ci', '--ignore-scripts', '--no-audit', '--no-fund'],
    ]);
    assert.equal(result.npmVersion, '11.6.2');
    assert.equal(readFileSync(join(project.root, 'package.json'), 'utf8'), project.manifestText);
  } finally {
    rmSync(project.root, { recursive: true, force: true });
  }
});

test('repair rejects an unpinned npm version before changing the lockfile', () => {
  const project = makeProject();
  const calls = [];

  try {
    assert.throws(
      () => repairDependabotLockfile({
        cwd: project.root,
        runNpm(args) {
          calls.push(args);
          return { status: 0, stdout: '11.9.0\n' };
        },
      }),
      /requires npm 11\.6\.2/,
    );
    assert.deepEqual(calls, [['--version']]);
    assert.equal(readFileSync(join(project.root, 'package-lock.json'), 'utf8'), project.lockText);
  } finally {
    rmSync(project.root, { recursive: true, force: true });
  }
});

test('repair rolls back lockfile changes when clean validation fails', () => {
  const project = makeProject();
  const calls = [];
  const initialBrokenLock = makeLockfile();
  delete initialBrokenLock.packages[
    'node_modules/@tailwindcss/oxide-wasm32-wasi/node_modules/@emnapi/core'
  ];
  const initialBrokenText = `${JSON.stringify(initialBrokenLock, null, 2)}\n`;
  writeFileSync(join(project.root, 'package-lock.json'), initialBrokenText);

  try {
    assert.throws(
      () => repairDependabotLockfile({
        cwd: project.root,
        runNpm(args) {
          calls.push(args);
          if (args[0] === '--version') return { status: 0, stdout: '11.6.2\n' };
          if (args[0] === 'install') {
            writeFileSync(join(project.root, 'package-lock.json'), project.lockText);
          }
          return { status: args[0] === 'ci' ? 1 : 0, stdout: '' };
        },
      }),
      /npm ci validation failed/,
    );
    assert.deepEqual(calls.map(([command]) => command), ['--version', 'install', 'ci']);
    assert.equal(readFileSync(join(project.root, 'package-lock.json'), 'utf8'), initialBrokenText);
  } finally {
    rmSync(project.root, { recursive: true, force: true });
  }
});
