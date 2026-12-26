import { NextResponse } from 'next/server';
import { loadStoredPreferences } from './preferences-store.server';
import { normalizeGitHubConfig } from './session-storage';
import { isReservedLegacyFixture } from './legacy-history-rehearsal.server';
import type { GitHubConfig } from './types';

type StoredPreferences = {
  gitHub?: {
    config?: GitHubConfig;
  };
};

const FORBIDDEN_REPO_MESSAGE =
  'Forbidden: requested GitHub repository does not match your configured repository.';

function readTestModeGitHubConfig(): GitHubConfig | undefined {
  const rawConfig = process.env.MATMETRICS_TEST_USER_GITHUB_CONFIG;
  if (rawConfig) {
    try {
      return normalizeGitHubConfig(JSON.parse(rawConfig));
    } catch (error) {
      console.error('Invalid MATMETRICS_TEST_USER_GITHUB_CONFIG JSON', error);
      return undefined;
    }
  }

  return {
    owner: 'test-owner',
    repo: 'test-repo',
  };
}

async function getStoredGitHubConfigForUser(
  uid: string
): Promise<GitHubConfig | undefined> {
  if (process.env.MATMETRICS_AUTH_TEST_MODE === 'true') {
    return readTestModeGitHubConfig();
  }

  const stored = await loadStoredPreferences(uid);
  const preferences = stored.preferences as StoredPreferences | null;
  return normalizeGitHubConfig(preferences?.gitHub?.config);
}

/**
 * `requestedConfig` accepts `GitHubConfig` or `undefined`.
 * When undefined, the stored user config is used (if present) so requests
 * without an explicit `gitHubConfig` still target the configured repository.
 */
export async function resolveAuthorizedGitHubConfig(
  uid: string,
  requestedConfig: GitHubConfig | undefined,
  options: { allowLegacyHistoryFixture?: boolean } = {}
): Promise<{ config?: GitHubConfig; forbiddenResponse?: NextResponse }> {
  const storedConfig = await getStoredGitHubConfigForUser(uid);
  if (isReservedLegacyFixture(storedConfig) && !options.allowLegacyHistoryFixture) {
    return {
      forbiddenResponse: NextResponse.json({ error: FORBIDDEN_REPO_MESSAGE }, { status: 403 }),
    };
  }

  if (!requestedConfig) {
    return { config: storedConfig };
  }

  if (!storedConfig) {
    return {
      forbiddenResponse: NextResponse.json(
        { error: FORBIDDEN_REPO_MESSAGE },
        { status: 403 }
      ),
    };
  }

  const effectiveRequestedBranch =
    requestedConfig.branch ?? storedConfig.branch;

  if (
    requestedConfig.owner !== storedConfig.owner ||
    requestedConfig.repo !== storedConfig.repo ||
    effectiveRequestedBranch !== storedConfig.branch
  ) {
    return {
      forbiddenResponse: NextResponse.json(
        { error: FORBIDDEN_REPO_MESSAGE },
        { status: 403 }
      ),
    };
  }

  return { config: storedConfig };
}
