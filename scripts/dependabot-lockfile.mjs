import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function bundleDependencyNames(packageInfo) {
  if (!isRecord(packageInfo)) return [];
  if (Array.isArray(packageInfo.bundleDependencies)) return packageInfo.bundleDependencies;
  if (Array.isArray(packageInfo.bundledDependencies)) return packageInfo.bundledDependencies;
  return [];
}

function bundledDependencyPath(packagePath, dependencyName) {
  return packagePath
    ? `${packagePath}/node_modules/${dependencyName}`
    : `node_modules/${dependencyName}`;
}

function bundledEntryProblem(packages, packagePath, dependencyName) {
  if (typeof dependencyName !== 'string') {
    return `${packagePath}: bundleDependencies must contain package names`;
  }
  const entry = packages[bundledDependencyPath(packagePath, dependencyName)];
  return entry?.inBundle === true
    ? null
    : `${packagePath}: missing inBundle lock entry for ${dependencyName}`;
}

export function bundledLockfileProblems(lockfile) {
  const packages = isRecord(lockfile?.packages) ? lockfile.packages : null;
  if (!packages) return ['package-lock.json must contain a packages object'];

  return Object.entries(packages).flatMap(([packagePath, packageInfo]) =>
    bundleDependencyNames(packageInfo)
      .map((dependencyName) => bundledEntryProblem(packages, packagePath, dependencyName))
      .filter((problem) => problem !== null),
  );
}

function runNpm(args, cwd) {
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    cwd,
    encoding: 'utf8',
    stdio: args[0] === '--version' ? 'pipe' : 'inherit',
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    error: result.error,
  };
}

function parseJson(text, fileName) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${fileName} is not valid JSON`, { cause: error });
  }
}

function pinnedNpmVersion(manifestText) {
  const manifest = parseJson(manifestText, 'package.json');
  const packageManager = /^npm@(\d+\.\d+\.\d+)$/.exec(manifest.packageManager ?? '');
  if (!packageManager) {
    throw new Error('package.json must pin an exact npm version with packageManager');
  }
  return packageManager[1];
}

function installedNpmVersion(executeNpm, cwd) {
  const versionResult = executeNpm(['--version'], cwd);
  if (versionResult.error || versionResult.status !== 0) {
    throw new Error(`Could not read the installed npm version${versionResult.error ? `: ${versionResult.error.message}` : ''}`);
  }
  return versionResult.stdout.trim();
}

function runNpmStep(executeNpm, args, cwd, failureMessage) {
  const result = executeNpm(args, cwd);
  if (result.error || result.status !== 0) throw new Error(failureMessage);
}

function assertManifestUnchanged(manifestPath, originalManifest, phase) {
  if (readFileSync(manifestPath, 'utf8') !== originalManifest) {
    throw new Error(`Lockfile repair changed package.json ${phase}; refusing to keep the change`);
  }
}

function assertGeneratedLockfileComplete(lockfilePath) {
  const lockfile = parseJson(readFileSync(lockfilePath, 'utf8'), 'package-lock.json');
  const problems = bundledLockfileProblems(lockfile);
  if (problems.length > 0) {
    throw new Error(`Regenerated lockfile is incomplete:\n${problems.join('\n')}`);
  }
}

function restoreOriginalFiles(manifestPath, lockfilePath, originalManifest, originalLockfile) {
  writeFileSync(lockfilePath, originalLockfile);
  assertManifestRestored(manifestPath, originalManifest);
}

function assertManifestRestored(manifestPath, originalManifest) {
  if (readFileSync(manifestPath, 'utf8') !== originalManifest) {
    writeFileSync(manifestPath, originalManifest);
  }
}

export function repairDependabotLockfile({ cwd = process.cwd(), runNpm: executeNpm = runNpm } = {}) {
  const manifestPath = resolve(cwd, 'package.json');
  const lockfilePath = resolve(cwd, 'package-lock.json');
  const originalManifest = readFileSync(manifestPath, 'utf8');
  const originalLockfile = readFileSync(lockfilePath, 'utf8');
  const requiredNpmVersion = pinnedNpmVersion(originalManifest);
  const actualNpmVersion = installedNpmVersion(executeNpm, cwd);
  if (actualNpmVersion !== requiredNpmVersion) {
    throw new Error(`Lockfile repair requires npm ${requiredNpmVersion}; found npm ${actualNpmVersion || '(unknown)'}`);
  }

  try {
    runNpmStep(
      executeNpm,
      ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'],
      cwd,
      'npm package-lock-only regeneration failed',
    );
    assertManifestUnchanged(manifestPath, originalManifest, 'during regeneration');
    assertGeneratedLockfileComplete(lockfilePath);
    runNpmStep(
      executeNpm,
      ['ci', '--ignore-scripts', '--no-audit', '--no-fund'],
      cwd,
      'npm ci validation failed after lockfile regeneration',
    );
    assertManifestUnchanged(manifestPath, originalManifest, 'during validation');

    return { npmVersion: actualNpmVersion };
  } catch (error) {
    restoreOriginalFiles(manifestPath, lockfilePath, originalManifest, originalLockfile);
    throw error;
  }
}

function main() {
  const command = process.argv[2];
  const cwd = process.cwd();

  if (command === 'check') {
    const lockfile = parseJson(readFileSync(resolve(cwd, 'package-lock.json'), 'utf8'), 'package-lock.json');
    const problems = bundledLockfileProblems(lockfile);
    if (problems.length > 0) {
      console.error('Bundled package lock entries are incomplete:');
      for (const problem of problems) console.error(`- ${problem}`);
      console.error('On a reviewed Dependabot branch, run: npm run repair:dependabot-lockfile');
      process.exitCode = 1;
      return;
    }
    console.log('Bundled package lock entries are complete.');
    return;
  }

  if (command === 'repair') {
    try {
      const result = repairDependabotLockfile({ cwd });
      console.log(`Regenerated and clean-installed the lockfile with npm ${result.npmVersion}.`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
    return;
  }

  console.error('Usage: node scripts/dependabot-lockfile.mjs <check|repair>');
  process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
