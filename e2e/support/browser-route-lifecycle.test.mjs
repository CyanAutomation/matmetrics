import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBrowserRouteLifecycle } from './browser-route-lifecycle.mjs';

function routeFor(path) {
  const aborts = [];
  return {
    aborts,
    request: () => ({ method: () => 'GET', url: () => `https://fixture.test${path}` }),
    async abort(reason) { aborts.push(reason); },
  };
}

test('close stops pages with routing installed, then waits for a running handler', async () => {
  const calls = [];
  const failures = [];
  const drained = Promise.withResolvers();
  const enteredDrain = Promise.withResolvers();
  let handler;
  const context = {
    pages: () => [{ close: async () => { calls.push('page closed'); } }],
    async unrouteAll(options) {
      assert.deepEqual(options, { behavior: 'wait' });
      calls.push('draining routes');
      enteredDrain.resolve();
      await handler;
    },
    async close() { calls.push('context closed'); },
  };
  const routes = createBrowserRouteLifecycle(context, failures);
  handler = routes.handle(routeFor('/pending'), async () => {
    await drained.promise;
    calls.push('route finished');
  });
  const close = routes.close();
  assert.equal(routes.close(), close, 'cleanup is idempotent');
  await enteredDrain.promise;
  assert.deepEqual(calls, ['page closed', 'draining routes']);
  drained.resolve();
  await close;
  assert.deepEqual(calls, ['page closed', 'draining routes', 'route finished', 'context closed']);
  assert.deepEqual(failures, []);
});

test('teardown suppresses an expected page cancellation but records a genuine proxy failure', async () => {
  const failures = [];
  const pending = Promise.withResolvers();
  let handler;
  const context = {
    pages: () => [{
      close: async ({ reason }) => {
        await routes.handle(routeFor('/cancelled'), async () => { throw new Error(`route.fulfill: ${reason}`); });
        pending.reject(new Error('fixture connection refused'));
      },
    }],
    async unrouteAll() { await handler; },
    async close() {},
  };
  const routes = createBrowserRouteLifecycle(context, failures);
  const inFlight = routeFor('/broken');
  handler = routes.handle(inFlight, () => pending.promise);
  await routes.close();
  assert.deepEqual(failures, ['GET /broken']);
  assert.deepEqual(inFlight.aborts, ['failed']);
});

test('a closed target outside teardown is still reported', async () => {
  const failures = [];
  const routes = createBrowserRouteLifecycle({}, failures);
  const error = new Error('Target page, context or browser has been closed');
  error.name = 'TargetClosedError';
  await routes.handle(routeFor('/live'), async () => { throw error; });
  assert.deepEqual(failures, ['GET /live']);
});
