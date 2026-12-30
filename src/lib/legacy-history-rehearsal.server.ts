// Read-only GitHub contents contract for one disposable rehearsal canary.
// The reserved owner is never sent to GitHub, even when the fixture is disabled.
import type { GitHubConfig } from './types';
import { isConfiguredMatMetricsPreviewOrigin } from './rehearsal-vercel-preview-origin.mjs';

const owner = 'synthetic-rehearsal';
const repo = 'legacy-history-fixture';
const canary = 'synthetic-isolation-canary';
export const legacyFixtureConfig: Readonly<GitHubConfig> = { owner, repo, branch: 'main' };
export const legacyFixtureCanaryId = canary;
const file = 'data/2025/11/20251129-matmetrics.md';
const markdown = `---
id: "synthetic-legacy-session-existing"
date: "2025-11-29"
effort: 2
category: "Technical"
---

# 2025-11-29 - Judo Session: Technical

## Techniques Practiced
- Synthetic entry

## Session Description

Synthetic legacy history fixture.

## Notes

Rehearsal only.
`;

export function isReservedLegacyFixture(config: GitHubConfig | undefined): boolean {
  return config?.owner.toLowerCase() === owner;
}

type Environment = Readonly<Record<string, string | undefined>>;

function isIsolatedPreviewOrigin(origin: string, env: Environment): boolean {
  if (env.VERCEL !== '1' || env.VERCEL_ENV !== 'preview') return false;
  let url: URL;
  try { url = new URL(origin); } catch { return false; }
  return url.origin === origin && url.protocol === 'https:' && !url.port &&
    url.hostname === env.VERCEL_URL &&
    (/^matmetrics-legacy-fixture-[a-z0-9-]+\.vercel\.app$/.test(url.hostname) ||
      isConfiguredMatMetricsPreviewOrigin(origin, env));
}

function isIsolatedFixtureOrigin(origin: string, env: Environment): boolean {
  let url: URL;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin) return false;
  const localTest = env.NODE_ENV === 'test' && !env.VERCEL && !env.VERCEL_ENV &&
    url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  return localTest || isIsolatedPreviewOrigin(origin, env);
}

function createContentsTransport(): typeof fetch {
  const directories: Record<string, Array<{ path: string; type: 'dir' | 'file' }>> = {
    data: [{ path: 'data/2025', type: 'dir' }],
    'data/2025': [{ path: 'data/2025/11', type: 'dir' }],
    'data/2025/11': [{ path: file, type: 'file' }],
  };
  const prefix = `https://api.github.com/repos/${owner}/${repo}/contents/`;
  return async (input, init) => {
    const target = new URL(String(input));
    if ((init?.method ?? 'GET') !== 'GET' || !String(input).startsWith(prefix) ||
        target.search !== '?ref=main' || target.hash ||
        new Headers(init?.headers).has('authorization')) {
      return new Response(null, { status: 403 });
    }
    const path = target.pathname.slice(new URL(prefix).pathname.length);
    if (Object.hasOwn(directories, path)) return Response.json(directories[path]);
    if (path === file) {
      return Response.json({ content: Buffer.from(markdown).toString('base64'), sha: 'synthetic-legacy-revision' });
    }
    return new Response(null, { status: 404 });
  };
}

export function legacyFixtureTransport(
  config: GitHubConfig, userId: string, origin: string,
  env: Environment = process.env, now = Date.now(),
): typeof fetch | undefined {
  if (env.MATMETRICS_LEGACY_HISTORY_REHEARSAL !== 'enabled' ||
      !['pilot', 'rollback'].includes(env.MATPORT_ONE_ACCOUNT_GATE_MODE ?? '')) return undefined;
  if (config.owner !== owner || config.repo !== repo || config.branch !== 'main' || userId !== canary) return undefined;
  const expires = Date.parse(env.MATMETRICS_LEGACY_HISTORY_EXPIRES_AT ?? '');
  if (!Number.isFinite(expires) || expires <= now || expires - now > 30 * 60_000) return undefined;
  return isIsolatedFixtureOrigin(origin, env) ? createContentsTransport() : undefined;
}
