import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test, { after, afterEach } from 'node:test';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost',
  pretendToBeVisual: true,
});
const domGlobalNames = [
  'window',
  'document',
  'navigator',
  'Element',
  'HTMLElement',
  'Node',
  'NodeFilter',
  'Event',
  'EventTarget',
  'CustomEvent',
  'MutationObserver',
  'getComputedStyle',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;
const originalDomGlobals = new Map(
  domGlobalNames.map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ])
);
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  Node: dom.window.Node,
  NodeFilter: dom.window.NodeFilter,
  Event: dom.window.Event,
  EventTarget: dom.window.EventTarget,
  CustomEvent: dom.window.CustomEvent,
  MutationObserver: dom.window.MutationObserver,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});

const React = require('react') as typeof import('react');
const { cleanup, fireEvent, render, screen } =
  require('@testing-library/react') as typeof import('@testing-library/react');
const { waitFor } =
  require('@testing-library/react') as typeof import('@testing-library/react');
const { useToast } = require('./use-toast') as typeof import('./use-toast');
const { Toaster } =
  require('../components/ui/toaster') as typeof import('../components/ui/toaster');

afterEach(cleanup);
after(() => {
  cleanup();
  dom.window.close();
  for (const name of domGlobalNames) {
    const descriptor = originalDomGlobals.get(name);
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

test('toast DOM globals expose native members from the fixture window', () => {
  const element = document.createElement('button');
  element.setAttribute('aria-label', 'Save session');
  assert.equal(
    Element.prototype.getAttribute.call(element, 'aria-label'),
    'Save session'
  );

  let called = false;
  EventTarget.prototype.addEventListener.call(element, 'toast-fixture', () => {
    called = true;
  });
  EventTarget.prototype.dispatchEvent.call(element, new Event('toast-fixture'));
  assert.equal(called, true);
});

test('useToast displays a toast after a user action', async () => {
  function Harness() {
    const { toast } = useToast();

    return React.createElement(
      'button',
      {
        onClick: () =>
          toast({
            title: 'Session saved',
            description: 'Your training session is ready.',
          }),
      },
      'Save session'
    );
  }

  render(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(Harness),
      React.createElement(Toaster)
    )
  );

  fireEvent.click(screen.getByRole('button', { name: 'Save session' }));

  assert.equal(
    (await screen.findByText('Session saved')).textContent,
    'Session saved'
  );
  assert.equal(document.body.dataset.snackbarVisible, 'true');
  assert.equal(
    (await screen.findByText('Your training session is ready.')).textContent,
    'Your training session is ready.'
  );
  assert.ok(screen.getByRole('button', { name: 'Dismiss notification' }));

  const viewport = screen
    .getByRole('region', { name: 'Notifications (F8)' })
    .querySelector('ol');
  assert.ok(viewport);
  assert.match(viewport.className, /bottom-\[/);
  assert.match(viewport.className, /left-1\/2/);
  assert.match(viewport.className, /-translate-x-1\/2/);
  assert.doesNotMatch(viewport.className, /top-0/);

  fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
  assert.equal(document.body.dataset.snackbarVisible, 'true');
  await waitFor(() => {
    assert.equal(document.body.dataset.snackbarVisible, undefined);
  }, { timeout: 2000 });
  await waitFor(() => {
    assert.equal(screen.queryByText('Session saved'), null);
  }, { timeout: 2000 });
});
