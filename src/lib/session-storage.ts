import { promises as fs } from 'fs';
import {
  createSession as createLocalSession,
  deleteSession as deleteLocalSession,
  findSessionFileById as findLocalSessionFileById,
  isSessionLookupOperationalError as isLocalSessionLookupOperationalError,
  isSessionNotFoundError as isLocalSessionNotFoundError,
  listSessions as listLocalSessions,
  updateSession as updateLocalSession,
} from './file-storage';
import {
  createSessionOnGitHub,
  deleteSessionOnGitHubById,
  findSessionPathOnGitHubById,
  GitHubSyncResult,
  GitHubRevisionConflictError,
  isGitHubConfigured,
  updateSessionOnGitHub,
} from './github-storage';
import { markdownToSession } from './markdown-serializer';
import { isReservedLegacyFixture, legacyFixtureTransport } from './legacy-history-rehearsal.server';
import type {
  GitHubConfig,
  JudoSession,
  SessionFileIssue,
  SessionFileIssueCode,
} from './types';
import { compareDateOnlyDesc } from './utils';

export { GitHubRevisionConflictError } from './github-storage';

export class PersistentSessionStorageUnavailableError extends Error {
  constructor() {
    super(
      'Session storage is unavailable because persistent GitHub storage is not configured for this deployment. Please contact the site administrator.'
    );
    this.name = 'PersistentSessionStorageUnavailableError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const GITHUB_SESSION_ROOT = 'data';
const GITHUB_SESSION_PATH_REGEX = new RegExp(
  `^${GITHUB_SESSION_ROOT}/(\\d{4})/(\\d{2})/\\1\\2\\d{2}-matmetrics(?:-(?:[A-Za-z0-9_-]+|\\d+))?\\.md$`
);

function isValidGitHubOwner(name: string): boolean {
  if (!name) {
    return false;
  }
  // 1–39 characters, start with alphanumeric, then alphanumeric, '.', '-', or '_'
  const pattern = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,38})$/;
  if (name.includes('..')) {
    return false;
  }
  return pattern.test(name);
}

function isValidGitHubRepo(name: string): boolean {
  if (!name) {
    return false;
  }
  // 1–100 characters, allow existing owner/repo charset.
  const pattern = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,99})$/;
  if (name.length > 100) {
    return false;
  }
  // Disallow whitespace/control chars and path traversal patterns.
  if (/[\x00-\x1F\x7F\s]/.test(name) || name.includes('..')) {
    return false;
  }
  return pattern.test(name);
}

function sanitizeGitHubName(
  raw: unknown,
  validator: (name: string) => boolean
): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const trimmed = raw.trim();
  if (!validator(trimmed)) {
    return '';
  }
  return trimmed;
}

function normalizeBranch(branch: string | undefined): string | undefined {
  const trimmed = branch?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Sanitize a GitHub branch name for safe use in a query parameter.
 * Rejects control characters, whitespace, and obvious path traversal.
 */
function sanitizeGitHubBranch(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  // Enforce maximum length (GitHub branch names can be up to 255 chars).
  if (trimmed.length > 255) {
    return undefined;
  }
  // Disallow whitespace and control characters
  if (/[\x00-\x1F\x7F\s]/.test(trimmed)) {
    return undefined;
  }
  // Disallow simple path traversal sequences
  if (trimmed.includes('..')) {
    return undefined;
  }
  return trimmed;
}

export function normalizeGitHubConfig(
  config: Partial<GitHubConfig> | null | undefined
): GitHubConfig | undefined {
  if (!config) {
    return undefined;
  }

  const owner = sanitizeGitHubName(config.owner, isValidGitHubOwner);
  const repo = sanitizeGitHubName(config.repo, isValidGitHubRepo);
  const branch = sanitizeGitHubBranch(config.branch);

  if (!owner || !repo) {
    return undefined;
  }

  return { owner, repo, ...(branch ? { branch } : {}) };
}

function shouldUseGitHubStorage(
  config: GitHubConfig | undefined
): config is GitHubConfig {
  if (isReservedLegacyFixture(config)) throw new PersistentSessionStorageUnavailableError();
  return !!config && isGitHubConfigured();
}

function assertLocalStorageAllowed(): void {
  if (process.env.VERCEL === '1' && process.env.VERCEL_ENV !== 'development') {
    throw new PersistentSessionStorageUnavailableError();
  }
}

export function isSessionNotFoundStorageError(error: unknown): boolean {
  return (
    isLocalSessionNotFoundError(error) ||
    (error instanceof Error && /GitHub session not found/.test(error.message))
  );
}

export function isSessionOperationalStorageError(error: unknown): boolean {
  return isLocalSessionLookupOperationalError(error);
}

async function requestGitHubContents(
  config: GitHubConfig, filePath: string, fixtureFetch?: typeof fetch
): Promise<Response> {
  const token = fixtureFetch ? undefined : process.env.GITHUB_TOKEN;
  if (!fixtureFetch && !token) throw new Error('GITHUB_TOKEN environment variable not set');
  const branch = normalizeBranch(config.branch);
  const query = branch ? `?ref=${encodeURIComponent(branch)}` : '';
  return (fixtureFetch ?? fetch)(
    `https://api.github.com/repos/${config.owner}/${config.repo}/contents/${filePath}${query}`,
    { headers: {
      ...(token ? { Authorization: `token ${token}` } : {}),
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'matmetrics',
    } }
  );
}

async function readGitHubFile(
  config: GitHubConfig, filePath: string, fixtureFetch?: typeof fetch
): Promise<{ content: string; sha: string }> {
  const response = await requestGitHubContents(config, filePath, fixtureFetch);

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(`GitHub session not found at ${filePath}`);
    }

    const payload = await response.json().catch(() => null);
    const message =
      payload && typeof payload.message === 'string'
        ? payload.message
        : response.statusText;
    throw new GitHubHttpError(
      response.status,
      `GitHub API error ${response.status}: ${message}`
    );
  }

  const payload = await response.json();
  if (typeof payload?.content !== 'string') {
    throw new Error(
      `GitHub contents response for ${filePath} did not include file content`
    );
  }

  const content = payload.content.replace(/\n/g, '');
  return {
    content: Buffer.from(content, 'base64').toString('utf8'),
    sha: payload.sha,
  };
}

type GitHubContentsEntry = {
  path: string;
  type: 'file' | 'dir';
};

class GitHubHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GitHubHttpError';
    Object.setPrototypeOf(this, new.target.prototype);
    this.status = status;
  }
}

async function listGitHubSessionPaths(config: GitHubConfig, fixtureFetch?: typeof fetch): Promise<string[]> {
  const paths: string[] = [];
  const queue: string[] = [GITHUB_SESSION_ROOT];

  while (queue.length > 0) {
    const currentPath = queue.shift();
    if (!currentPath) {
      continue;
    }

    const response = await requestGitHubContents(config, currentPath, fixtureFetch);

    if (response.status === 404 && currentPath === GITHUB_SESSION_ROOT) {
      break;
    }

    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const message =
        payload && typeof payload.message === 'string'
          ? payload.message
          : response.statusText;
      throw new GitHubHttpError(
        response.status,
        `GitHub API error ${response.status}: ${message}`
      );
    }

    const payload = await response.json();
    const entries = Array.isArray(payload)
      ? (payload as GitHubContentsEntry[])
      : [];

    for (const entry of entries) {
      if (entry.type === 'dir') {
        queue.push(entry.path);
        continue;
      }

      if (entry.type === 'file' && GITHUB_SESSION_PATH_REGEX.test(entry.path)) {
        paths.push(entry.path);
      }
    }
  }

  return paths;
}

export async function listSessionsFromGitHub(
  config: GitHubConfig
): Promise<JudoSession[]> {
  const { sessions } = await scanSessionsFromGitHub(config);
  return sessions;
}

export type GitHubSessionScanResult = {
  sessions: JudoSession[];
  issues: SessionFileIssue[];
};

function createGitHubSessionFileIssue(
  filePath: string,
  code: SessionFileIssueCode,
  message: string
): SessionFileIssue {
  return {
    source: 'github',
    code,
    filePath,
    message,
  };
}

const DEFAULT_GITHUB_SCAN_CONCURRENCY = 6;
const DEFAULT_GITHUB_READ_RETRY_ATTEMPTS = 2;
const DEFAULT_GITHUB_READ_RETRY_BASE_DELAY_MS = 50;

function isRetryableGitHubReadError(error: unknown): boolean {
  if (error instanceof GitHubHttpError) {
    return error.status === 429 || (error.status >= 500 && error.status <= 599);
  }

  if (error instanceof Error) {
    const match = error.message.match(/^GitHub API error (\d+):/);
    if (match) {
      const status = Number(match[1]);
      return status === 429 || (status >= 500 && status <= 599);
    }
  }

  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readGitHubFileContentWithRetry(
  config: GitHubConfig,
  filePath: string,
  maxRetries = DEFAULT_GITHUB_READ_RETRY_ATTEMPTS,
  baseDelayMs = DEFAULT_GITHUB_READ_RETRY_BASE_DELAY_MS,
  fixtureFetch?: typeof fetch
): Promise<{ content: string; sha: string }> {
  let attempt = 0;

  while (true) {
    try {
      return await readGitHubFile(config, filePath, fixtureFetch);
    } catch (error) {
      if (!isRetryableGitHubReadError(error) || attempt >= maxRetries) {
        throw error;
      }

      const delayMs = baseDelayMs * 2 ** attempt;
      await sleep(delayMs);
      attempt += 1;
    }
  }
}

type GitHubScanOptions = {
  concurrency?: number;
  readRetryAttempts?: number;
  readRetryBaseDelayMs?: number;
};

async function scanGitHubSessions(
  config: GitHubConfig, options?: GitHubScanOptions, fixtureFetch?: typeof fetch
): Promise<GitHubSessionScanResult> {
  if (isReservedLegacyFixture(config) && !fixtureFetch) throw new PersistentSessionStorageUnavailableError();
  const markdownPaths = await listGitHubSessionPaths(config, fixtureFetch);

  const concurrency = Math.max(
    1,
    options?.concurrency ?? DEFAULT_GITHUB_SCAN_CONCURRENCY
  );
  const readRetryAttempts = Math.max(
    0,
    options?.readRetryAttempts ?? DEFAULT_GITHUB_READ_RETRY_ATTEMPTS
  );
  const readRetryBaseDelayMs = Math.max(
    0,
    options?.readRetryBaseDelayMs ?? DEFAULT_GITHUB_READ_RETRY_BASE_DELAY_MS
  );

  const sessionResults: Array<{
    session: JudoSession | null;
    issue: SessionFileIssue | null;
  }> = new Array(markdownPaths.length);
  let nextIndex = 0;

  const worker = async () => {
    while (true) {
      const currentIndex = nextIndex++;
      if (currentIndex >= markdownPaths.length) {
        return;
      }

      const filePath = markdownPaths[currentIndex];

      try {
        const revision = await readGitHubFileContentWithRetry(
          config,
          filePath,
          readRetryAttempts,
          readRetryBaseDelayMs,
          fixtureFetch
        );
        try {
          sessionResults[currentIndex] = {
            session: {
              ...markdownToSession(revision.content),
              revisionSha: revision.sha,
            },
            issue: null,
          };
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          sessionResults[currentIndex] = {
            session: null,
            issue: createGitHubSessionFileIssue(
              filePath,
              'parse_failed',
              message
            ),
          };
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sessionResults[currentIndex] = {
          session: null,
          issue: createGitHubSessionFileIssue(filePath, 'read_failed', message),
        };
      }
    }
  };

  const workerCount = Math.min(concurrency, markdownPaths.length || 1);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const sessions = sessionResults
    .map((result) => result.session)
    .filter((session): session is JudoSession => session !== null);
  const issues = sessionResults
    .map((result) => result.issue)
    .filter((issue): issue is SessionFileIssue => issue !== null);

  issues.forEach((issue) => {
    console.warn(
      `[CORRUPT] Skipping GitHub session file at ${issue.filePath}: ${issue.message}`
    );
  });

  sessions.sort((a, b) => compareDateOnlyDesc(a.date, b.date));
  return {
    sessions,
    issues,
  };
}

export async function scanSessionsFromGitHub(
  config: GitHubConfig, options?: GitHubScanOptions
): Promise<GitHubSessionScanResult> {
  return scanGitHubSessions(config, options);
}

export type SessionListResult = {
  sessions: JudoSession[];
  issues: SessionFileIssue[];
};

export async function listSessionsForConfigWithIssues(
  config: GitHubConfig | undefined,
  rehearsal?: { userId: string; origin: string }
): Promise<SessionListResult> {
  if (config && isReservedLegacyFixture(config)) {
    const transport = rehearsal && legacyFixtureTransport(config, rehearsal.userId, rehearsal.origin);
    if (!transport) throw new PersistentSessionStorageUnavailableError();
    return scanGitHubSessions(config, undefined, transport);
  }
  if (shouldUseGitHubStorage(config)) {
    return scanSessionsFromGitHub(config);
  }

  assertLocalStorageAllowed();
  const sessions = await listLocalSessions();
  sessions.sort((a, b) => compareDateOnlyDesc(a.date, b.date));
  return {
    sessions,
    issues: [],
  };
}

async function readSessionByIdFromGitHub(
  id: string,
  config: GitHubConfig
): Promise<JudoSession | null> {
  const filePath = await findSessionPathOnGitHubById(id, config);
  if (!filePath) {
    return null;
  }

  const revision = await readGitHubFile(config, filePath);
  return { ...markdownToSession(revision.content), revisionSha: revision.sha };
}

export async function readSessionByIdForConfig(
  id: string,
  config: GitHubConfig | undefined
): Promise<JudoSession | null> {
  if (shouldUseGitHubStorage(config)) {
    return readSessionByIdFromGitHub(id, config);
  }

  assertLocalStorageAllowed();
  const filePath = await findLocalSessionFileById(id);
  if (!filePath) {
    return null;
  }

  return markdownToSession(await fs.readFile(filePath, 'utf8'));
}

export async function createSessionForConfig(
  session: JudoSession,
  config: GitHubConfig | undefined
): Promise<GitHubSyncResult | null> {
  if (shouldUseGitHubStorage(config)) {
    const result = await createSessionOnGitHub(session, config);
    if (!result.success) {
      throw new Error(result.message);
    }
    return result;
  }

  assertLocalStorageAllowed();
  await createLocalSession(session);
  return null;
}

export async function updateSessionForConfig(
  session: JudoSession,
  config: GitHubConfig | undefined
): Promise<GitHubSyncResult | null> {
  if (shouldUseGitHubStorage(config)) {
    const result = await updateSessionOnGitHub(session, config);
    if (!result.success) {
      if (result.errorType === 'conflict') {
        throw new GitHubRevisionConflictError(result.message);
      }
      throw new Error(result.message);
    }
    return result;
  }

  assertLocalStorageAllowed();
  await updateLocalSession(session);
  return null;
}

export async function deleteSessionForConfig(
  id: string,
  config: GitHubConfig | undefined,
  expectedRevision?: string
): Promise<GitHubSyncResult | null> {
  if (shouldUseGitHubStorage(config)) {
    const result = await deleteSessionOnGitHubById(
      id,
      config,
      expectedRevision
    );
    if (!result.success) {
      if (result.errorType === 'conflict') {
        throw new GitHubRevisionConflictError(result.message);
      }
      throw new Error(result.message);
    }
    return result;
  }

  assertLocalStorageAllowed();
  await deleteLocalSession(id);
  return null;
}
