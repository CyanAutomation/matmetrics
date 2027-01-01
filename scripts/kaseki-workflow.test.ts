import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  submitKasekiRun,
  validateKasekiBaseUrl,
  verifyKasekiController,
  waitForKasekiRun,
} from "./kaseki-workflow.ts";
import { parseKasekiHealthActionPin } from "./kaseki-action-pin.ts";

const baseUrl = "https://kaseki-tunnel.scheimann.xyz";
const token = "test-token";
const runId = "run_123";

const dryWorkflow = readFileSync(
  new URL("../.github/workflows/kaseki-dry.yaml", import.meta.url),
  "utf8",
);
const docsWorkflow = readFileSync(
  new URL("../.github/workflows/kaseki-docs.yaml", import.meta.url),
  "utf8",
);
const ciWorkflow = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8",
);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("accepts only the approved Kaseki controller URL", () => {
  assert.equal(validateKasekiBaseUrl(baseUrl), baseUrl);
  assert.throws(() =>
    validateKasekiBaseUrl("http://kaseki-tunnel.scheimann.xyz"),
  );
  assert.throws(() => validateKasekiBaseUrl("https://other.example"));
  assert.throws(() => validateKasekiBaseUrl(`${baseUrl}/`));
});

test("keeps both Kaseki workflows on main and uses a normal PR publish mode", () => {
  for (const workflow of [dryWorkflow, docsWorkflow]) {
    assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
    assert.match(workflow, /REF: main/);
  }
  assert.match(dryWorkflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(dryWorkflow, /runs-on: ubuntu-24\.04/);
  for (const workflow of [dryWorkflow, docsWorkflow]) {
    assert.match(workflow, /publishMode: "pr"/);
    assert.doesNotMatch(workflow, /publishMode: "draft_pr"/);
  }
});

test("pins the exact Kaseki health action to one shared full commit SHA", () => {
  const pins = [dryWorkflow, docsWorkflow].map(parseKasekiHealthActionPin);

  assert.match(pins[0]!, /^[0-9a-f]{40}$/);
  assert.equal(pins[1], pins[0]);
  for (const workflow of [dryWorkflow, docsWorkflow]) {
    assert.match(
      workflow,
      /uses: CyanAutomation\/kaseki-agent\/\.github\/actions\/verify-controller-health@[0-9a-f]{40}\n\s+with:\n\s+base-url: \$\{\{ vars\.KASEKI_BASE_URL \}\}/,
    );
  }
});

test("rejects missing, mutable, truncated, malformed, or untrusted Kaseki action pins", () => {
  const validSha = "a".repeat(40);
  const workflow = (reference: string) =>
    `steps:\n  - name: Verify controller health\n    uses: ${reference}\n    with:\n      base-url: \u0024{{ vars.KASEKI_BASE_URL }}\n`;
  const validReference =
    `CyanAutomation/kaseki-agent/.github/actions/verify-controller-health@${validSha}`;

  assert.equal(parseKasekiHealthActionPin(workflow(validReference)), validSha);
  assert.throws(() => parseKasekiHealthActionPin("steps:\n  - run: echo ok\n"));
  assert.throws(() =>
    parseKasekiHealthActionPin(workflow(validReference.replace(`@${validSha}`, "@main"))),
  );
  assert.throws(() =>
    parseKasekiHealthActionPin(workflow(validReference.replace(`@${validSha}`, "@deadbeef"))),
  );
  assert.throws(() =>
    parseKasekiHealthActionPin(workflow(validReference.replace(`@${validSha}`, `@${"g".repeat(40)}`))),
  );
  assert.throws(() =>
    parseKasekiHealthActionPin(
      workflow(validReference.replace("CyanAutomation/kaseki-agent", "untrusted/kaseki-agent")),
    ),
  );
  assert.throws(() =>
    parseKasekiHealthActionPin(
      workflow(validReference.replace("verify-controller-health", "other-action")),
    ),
  );
  assert.equal(
    parseKasekiHealthActionPin(
      workflow(
        `CyanAutomation/kaseki-agent/.github/actions/verify-controller-health@${"b".repeat(40)}`,
      ),
    ),
    "b".repeat(40),
  );
});

test("routes both Kaseki workflows through the shared API and poll helper", () => {
  for (const workflow of [dryWorkflow, docsWorkflow]) {
    assert.match(workflow, /node scripts\/kaseki-workflow\.ts preflight/);
    assert.match(workflow, /node scripts\/kaseki-workflow\.ts submit/);
    assert.match(workflow, /node scripts\/kaseki-workflow\.ts wait/);
  }
});

test("runs zizmor in CI and disables persisted checkout credentials", () => {
  assert.match(
    ciWorkflow,
    /zizmorcore\/zizmor-action@1b4550e929643b8b26a62303c6bd64814271a4f1/,
  );
  assert.match(ciWorkflow, /advanced-security: false/);
  const checkoutCount = (ciWorkflow.match(/uses: actions\/checkout@/g) ?? [])
    .length;
  const checkoutWithoutPersistedCredentialsCount = (
    ciWorkflow.match(/persist-credentials: false/g) ?? []
  ).length;
  assert.ok(checkoutCount > 0);
  assert.equal(checkoutWithoutPersistedCredentialsCount, checkoutCount);
});

test("checks readiness before authenticated gateway connectivity", async () => {
  const requests: { url: string; options: RequestInit }[] = [];
  const responses: Response[] = [
    jsonResponse({ status: "ready" }),
    jsonResponse({ status: "ok" }),
  ];

  await verifyKasekiController({
    baseUrl,
    token,
    fetchImpl: async (input, options = {}) => {
      const url = input instanceof Request ? input.url : String(input);
      requests.push({ url, options });
      return responses.shift()!;
    },
  });

  assert.equal(requests[0].url, `${baseUrl}/ready`);
  assert.equal(new Headers(requests[0].options.headers).get('authorization'), null);
  assert.equal(requests[1].url, `${baseUrl}/api/v1/gateway-test?stage=1`);
  assert.equal(
    new Headers(requests[1].options.headers).get('authorization'),
    `Bearer ${token}`
  );
});

test("stops preflight when readiness is not ready", async () => {
  let requests = 0;

  await assert.rejects(
    verifyKasekiController({
      baseUrl,
      token,
      fetchImpl: async () => {
        requests += 1;
        return jsonResponse({ status: "starting" });
      },
    }),
    /readiness check failed/,
  );
  assert.equal(requests, 1);
});

test("does not retry a successful response with invalid JSON", async () => {
  let requests = 0;
  let sleeps = 0;

  await assert.rejects(
    verifyKasekiController({
      baseUrl,
      token,
      fetchImpl: async () => {
        requests += 1;
        return new Response("not json", { status: 200 });
      },
      sleep: async () => {
        sleeps += 1;
      },
    }),
    /Kaseki returned invalid JSON/,
  );
  assert.equal(requests, 1);
  assert.equal(sleeps, 0);
});

test("submits JSON and validates the returned run ID", async () => {
  const idempotencyKey = "123e4567-e89b-42d3-a456-426614174000";
  const payload = { ref: "abc123", idempotencyKey };
  let request: { url: string; options: RequestInit } | undefined;

  const submittedRunId = await submitKasekiRun({
    baseUrl,
    token,
    payload,
    fetchImpl: async (input, options = {}) => {
      const url = input instanceof Request ? input.url : String(input);
      request = { url, options };
      return jsonResponse({ id: runId });
    },
  });

  assert.equal(submittedRunId, runId);
  assert.ok(request);
  assert.equal(request.url, `${baseUrl}/api/v1/runs`);
  assert.equal(request.options.method, "POST");
  assert.equal(new Headers(request.options.headers).get('authorization'), `Bearer ${token}`);
  assert.equal(new Headers(request.options.headers).get('idempotency-key'), idempotencyKey);
  assert.deepEqual(JSON.parse(String(request.options.body)), payload);
});

test("rejects a non-v4 idempotency key before making a request", async () => {
  let requests = 0;

  await assert.rejects(
    submitKasekiRun({
      baseUrl,
      token,
      payload: { idempotencyKey: "123e4567-e89b-52d3-a456-426614174000" },
      fetchImpl: async () => {
        requests += 1;
        return jsonResponse({ id: runId });
      },
    }),
    /Kaseki idempotencyKey must be a UUID v4/,
  );

  assert.equal(requests, 0);
});

test("fails once on a permanent HTTP error and reports bounded problem details", async () => {
  let requests = 0;
  let sleeps = 0;

  await assert.rejects(
    submitKasekiRun({
      baseUrl,
      token,
      payload: {
        repoUrl: "https://github.com/example/repo",
        idempotencyKey: "123e4567-e89b-42d3-a456-426614174000",
      },
      fetchImpl: async () => {
        requests += 1;
        return new Response(
          JSON.stringify({
            title: "Bad Request",
            detail: "publishMode must be pr",
            requestId: "request-123",
            privateDiagnostic: "must not be logged",
          }),
          {
            status: 400,
            headers: {
              "content-type": "application/problem+json",
              "x-request-id": "request-123",
            },
          },
        );
      },
      sleep: async () => {
        sleeps += 1;
      },
    }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /HTTP 400.*publishMode must be pr.*request-123/);
      assert.doesNotMatch(error.message, /must not be logged/);
      return true;
    },
  );

  assert.equal(requests, 1);
  assert.equal(sleeps, 0);
});

test("reuses the UUIDv4 idempotency key across transient submission retries", async () => {
  const idempotencyKey = "123e4567-e89b-42d3-a456-426614174000";
  const requests: RequestInit[] = [];

  const submittedRunId = await submitKasekiRun({
    baseUrl,
    token,
    payload: {
      repoUrl: "https://github.com/example/repo",
      idempotencyKey,
    },
    fetchImpl: async (_url, options = {}) => {
      requests.push(options);
      if (requests.length === 1) {
        return jsonResponse({ title: "Unavailable", detail: "Retry" }, 503);
      }
      return jsonResponse({ id: runId });
    },
    sleep: async () => {},
  });

  assert.equal(submittedRunId, runId);
  assert.equal(requests.length, 2);
  assert.equal(new Headers(requests[0].headers).get('idempotency-key'), idempotencyKey);
  assert.equal(new Headers(requests[1].headers).get('idempotency-key'), idempotencyKey);
  assert.equal(requests[0].body, requests[1].body);
});

test("preserves the final transient HTTP diagnostic after exhausting retries", async () => {
  let requests = 0;
  const delays: number[] = [];

  await assert.rejects(
    submitKasekiRun({
      baseUrl,
      token,
      payload: {
        repoUrl: "https://github.com/example/repo",
        idempotencyKey: "123e4567-e89b-42d3-a456-426614174000",
      },
      fetchImpl: async () => {
        requests += 1;
        return new Response(
          JSON.stringify({ title: "Unavailable", detail: "Queue is offline" }),
          {
            status: 503,
            headers: { "content-type": "application/problem+json" },
          },
        );
      },
      sleep: async (duration) => {
        delays.push(duration);
      },
    }),
    /failed after 4 attempts.*HTTP 503.*Queue is offline/,
  );

  assert.equal(requests, 4);
  assert.deepEqual(delays, [1_000, 2_000, 4_000]);
});

test("rejects unsafe run IDs before using them in a URL", async () => {
  let requests = 0;
  await assert.rejects(
    waitForKasekiRun({
      baseUrl,
      token,
      runId: "../other",
      fetchImpl: async () => {
        requests += 1;
        return jsonResponse({ status: "completed" });
      },
    }),
    /invalid Kaseki run ID/,
  );
  assert.equal(requests, 0);
});

test("waits through running states and accepts a successful completion", async () => {
  const states = ["queued", "running", "completed"];
  const delays: number[] = [];
  let now = 0;

  const result = await waitForKasekiRun({
    baseUrl,
    token,
    runId,
    fetchImpl: async () => jsonResponse({ status: states.shift() }),
    now: () => now,
    sleep: async (duration) => {
      delays.push(duration);
      now += duration;
    },
    pollIntervalMs: 60,
    maxWaitMs: 180,
  });

  assert.deepEqual(result, { status: "completed", success: true, exitCode: 0 });
  assert.deepEqual(delays, [60, 60]);
});

test("reports task failures and nonzero completion codes", async (t) => {
  const cases: [Record<string, unknown>, string][] = [
    [{ status: "completed", exitCode: 7 }, "failed (exit code 7)"],
    [{ status: "failed" }, "failed"],
    [{ status: "cancelled" }, "cancelled"],
  ];

  for (const [response, expectedStatus] of cases) {
    await t.test(expectedStatus, async () => {
      const result = await waitForKasekiRun({
        baseUrl,
        token,
        runId,
        fetchImpl: async () => jsonResponse(response),
      });
      assert.equal(result.status, expectedStatus);
      assert.equal(result.success, false);
    });
  }
});

test("uses a deadline and shortens the final sleep to the remaining time", async () => {
  let now = 0;
  const delays: number[] = [];

  const result = await waitForKasekiRun({
    baseUrl,
    token,
    runId,
    fetchImpl: async () => jsonResponse({ status: "running" }),
    now: () => now,
    sleep: async (duration) => {
      delays.push(duration);
      now += duration;
    },
    pollIntervalMs: 60,
    maxWaitMs: 125,
  });

  assert.deepEqual(result, { status: "timed out", success: false });
  assert.deepEqual(delays, [60, 60, 5]);
});

test("retries transient HTTP failures before polling again", async () => {
  let requests = 0;
  let now = 0;
  const delays: number[] = [];

  const result = await waitForKasekiRun({
    baseUrl,
    token,
    runId,
    fetchImpl: async () => {
      requests += 1;
      if (requests === 1) return jsonResponse({ error: "temporary" }, 503);
      return jsonResponse({ status: "completed" });
    },
    now: () => now,
    sleep: async (duration) => {
      delays.push(duration);
      now += duration;
    },
    maxWaitMs: 10_000,
  });

  assert.equal(result.success, true);
  assert.equal(requests, 2);
  assert.deepEqual(delays, [1_000]);
});

test("rejects unexpected remote run states", async () => {
  await assert.rejects(
    waitForKasekiRun({
      baseUrl,
      token,
      runId,
      fetchImpl: async () => jsonResponse({ status: "unknown" }),
    }),
    /unexpected Kaseki run status/,
  );
});
