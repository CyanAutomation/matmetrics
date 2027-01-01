const KASEKI_HEALTH_ACTION =
  "CyanAutomation/kaseki-agent/.github/actions/verify-controller-health";
const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/;

export function parseKasekiHealthActionPin(workflow: string): string {
  const references = Array.from(
    workflow.matchAll(/^\s*uses:\s*([^\s#]+)/gm),
    (match) => match[1]!,
  ).filter((reference) => reference.includes("verify-controller-health"));

  if (references.length !== 1) {
    throw new Error(
      `Expected exactly one Kaseki controller health action, found ${references.length}`,
    );
  }

  const prefix = `${KASEKI_HEALTH_ACTION}@`;
  const reference = references[0]!;
  if (!reference.startsWith(prefix)) {
    throw new Error(`Kaseki health action must use the trusted action path ${KASEKI_HEALTH_ACTION}`);
  }

  const commitSha = reference.slice(prefix.length);
  if (!FULL_COMMIT_SHA.test(commitSha)) {
    throw new Error("Kaseki health action must be pinned to a full 40-character commit SHA");
  }

  return commitSha;
}
