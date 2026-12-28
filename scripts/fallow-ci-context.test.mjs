import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { comparisonRequest, resolveComparison } from './fallow-ci-context.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);

test('pull request context uses the exact PR base and source head', () => {
  const request = comparisonRequest({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_BASE_SHA: base,
    PR_HEAD_SHA: head,
  });
  assert.deepEqual(resolveComparison(request, head, [base]), {
    event: 'pull_request', event_base_sha: base, base_sha: base, head_sha: head,
  });
});

test('main push context audits the exact before and after commits', () => {
  const request = comparisonRequest({
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/main',
    PUSH_BEFORE_SHA: base,
    GITHUB_SHA: head,
  });
  assert.deepEqual(resolveComparison(request, head, [base]), {
    event: 'push', event_base_sha: base, base_sha: base, head_sha: head,
  });
});

test('event fields and merge bases must be complete, exact, and unique', () => {
  for (const env of [
    null,
    {},
    { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/feature', GITHUB_EVENT_BEFORE: base, GITHUB_SHA: head },
    { GITHUB_EVENT_NAME: 'pull_request', PR_BASE_SHA: base.slice(1), PR_HEAD_SHA: head },
    { GITHUB_EVENT_NAME: 'pull_request', PR_BASE_SHA: base.toUpperCase(), PR_HEAD_SHA: head },
    { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', PUSH_BEFORE_SHA: '0'.repeat(40), GITHUB_SHA: head },
  ]) assert.throws(() => comparisonRequest(env));

  const request = comparisonRequest({ GITHUB_EVENT_NAME: 'pull_request', PR_BASE_SHA: base, PR_HEAD_SHA: head });
  for (const [checkoutHead, mergeBases] of [
    [head.toUpperCase(), [base]],
    [head.slice(1), [base]],
    [head, []],
    [head, [base, '3'.repeat(40)]],
    [head, ['not-a-sha']],
    [null, [base]],
    [head, null],
  ]) assert.throws(() => resolveComparison(request, checkoutHead, mergeBases));
});

test('context CLI resolves both real PR and main push commit pairs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-context-git-'));
  const script = fileURLToPath(new URL('./fallow-ci-context.mjs', import.meta.url));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '-q');
    git('config', 'user.email', 'test@example.test');
    git('config', 'user.name', 'Fallow context fixture');
    writeFileSync(join(dir, 'change.txt'), 'before\n');
    git('add', 'change.txt');
    git('commit', '-m', 'base');
    const eventBase = git('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'change.txt'), 'after\n');
    git('commit', '-am', 'head');
    const eventHead = git('rev-parse', 'HEAD');

    for (const event of [
      { GITHUB_EVENT_NAME: 'pull_request', PR_BASE_SHA: eventBase, PR_HEAD_SHA: eventHead },
      { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', PUSH_BEFORE_SHA: eventBase, GITHUB_SHA: eventHead },
    ]) {
      const output = join(dir, event.GITHUB_EVENT_NAME + '-context.json');
      const run = spawnSync(process.execPath, [script, output], {
        cwd: dir, encoding: 'utf8', env: { ...process.env, ...event },
      });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), {
        event: event.GITHUB_EVENT_NAME, event_base_sha: eventBase, base_sha: eventBase, head_sha: eventHead,
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
