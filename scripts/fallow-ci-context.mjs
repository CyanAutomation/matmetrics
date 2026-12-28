import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const fullSha = /^[0-9a-f]{40}$/;

function requireSha(value) {
  if (typeof value !== 'string' || !fullSha.test(value) || /^0+$/.test(value)) {
    throw new Error('Missing or malformed full commit SHA.');
  }
  return value;
}

export function comparisonRequest(env) {
  if (env === null || typeof env !== 'object' || Array.isArray(env)) {
    throw new Error('Missing workflow event context.');
  }
  if (env.GITHUB_EVENT_NAME === 'pull_request') {
    return {
      event: 'pull_request',
      event_base_sha: requireSha(env.PR_BASE_SHA),
      head_sha: requireSha(env.PR_HEAD_SHA),
    };
  }
  if (env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main') {
    return {
      event: 'push',
      event_base_sha: requireSha(env.PUSH_BEFORE_SHA),
      head_sha: requireSha(env.GITHUB_SHA),
    };
  }
  throw new Error('Unsupported Fallow workflow event.');
}

export function resolveComparison(request, checkoutHead, mergeBases) {
  if (request === null || typeof request !== 'object' || Array.isArray(request)) {
    throw new Error('Missing expected comparison context.');
  }
  if (!['pull_request', 'push'].includes(request.event)) throw new Error('Unsupported comparison event.');
  const eventBase = requireSha(request.event_base_sha);
  const expectedHead = requireSha(request.head_sha);
  const actualHead = requireSha(checkoutHead);
  if (actualHead !== expectedHead) throw new Error('Checked-out commit does not match event head.');
  if (!Array.isArray(mergeBases) || mergeBases.length !== 1) {
    throw new Error('Comparison does not have one unique merge base.');
  }
  const baseSha = requireSha(mergeBases[0]);
  return { event: request.event, event_base_sha: eventBase, base_sha: baseSha, head_sha: actualHead };
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function main() {
  const outputPath = process.argv[2];
  try {
    if (typeof outputPath !== 'string' || !outputPath) throw new Error('Missing output path.');
    const request = comparisonRequest(process.env);
    const checkoutHead = git('rev-parse', '--verify', 'HEAD^{commit}');
    git('cat-file', '-e', request.event_base_sha + '^{commit}');
    const rawBases = git('merge-base', '--all', checkoutHead, request.event_base_sha);
    const mergeBases = rawBases ? rawBases.split(/\r?\n/) : [];
    const result = resolveComparison(request, checkoutHead, mergeBases);
    writeFileSync(outputPath, JSON.stringify(result, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  } catch {
    console.error('Fallow comparison context is missing, malformed, ambiguous, or does not match the checkout.');
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
