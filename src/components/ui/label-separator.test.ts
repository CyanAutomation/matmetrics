import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost',
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  HTMLLabelElement: dom.window.HTMLLabelElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLDivElement: dom.window.HTMLDivElement,
  Node: dom.window.Node,
  Event: dom.window.Event,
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
const { Label } = require('./label') as typeof import('./label');
const { Separator } = require('./separator') as typeof import('./separator');

test.afterEach(() => cleanup());

test('Label keeps native association, ref, peer-disabled styles, classes, and click delegation', () => {
  const ref = React.createRef<HTMLLabelElement>();
  const onInputClick = test.mock.fn();
  render(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(
        Label,
        {
          ref,
          htmlFor: 'member-name',
          className: 'custom-caption font-semibold text-muted-foreground',
          'data-testid': 'member-name-label',
          'aria-describedby': 'member-name-help',
        } as React.ComponentProps<typeof Label>,
        'Member name'
      ),
      React.createElement(
        Label,
        { 'data-testid': 'default-label' } as React.ComponentProps<typeof Label>,
        'Email address'
      ),
      React.createElement('input', { id: 'member-name', onClick: onInputClick })
    )
  );

  const label = screen.getByTestId('member-name-label');
  const input = screen.getByLabelText('Member name');
  assert.equal(label.tagName, 'LABEL');
  assert.equal(label.getAttribute('for'), 'member-name');
  assert.equal((label as HTMLLabelElement).control, input);
  assert.equal(label.getAttribute('aria-describedby'), 'member-name-help');
  assert.equal(ref.current, label);
  assert.equal(ref.current?.tagName, 'LABEL');
  assert.ok(label.classList.contains('text-sm'));
  assert.ok(label.classList.contains('font-semibold'));
  assert.equal(label.classList.contains('font-medium'), false);
  assert.ok(label.classList.contains('leading-none'));
  assert.ok(label.classList.contains('peer-disabled:cursor-not-allowed'));
  assert.ok(label.classList.contains('peer-disabled:opacity-70'));
  assert.ok(label.classList.contains('custom-caption'));
  assert.ok(label.classList.contains('text-muted-foreground'));
  const defaultLabel = screen.getByTestId('default-label');
  assert.ok(defaultLabel.classList.contains('text-sm'));
  assert.ok(defaultLabel.classList.contains('font-medium'));
  assert.ok(defaultLabel.classList.contains('leading-none'));
  assert.ok(defaultLabel.classList.contains('peer-disabled:cursor-not-allowed'));
  assert.ok(defaultLabel.classList.contains('peer-disabled:opacity-70'));

  fireEvent.click(label);
  assert.equal(onInputClick.mock.callCount(), 1);
});

test('Separator defaults to a decorative horizontal divider with its existing size and styles', () => {
  const ref = React.createRef<HTMLDivElement>();
  const { getByTestId } = render(
    React.createElement(
      Separator,
      { ref, 'data-testid': 'separator' } as React.ComponentProps<typeof Separator>
    )
  );
  const separator = getByTestId('separator');

  assert.equal(separator.tagName, 'DIV');
  assert.equal(separator.getAttribute('role'), 'none');
  assert.equal(separator.getAttribute('data-orientation'), 'horizontal');
  assert.equal(separator.hasAttribute('aria-orientation'), false);
  assert.equal(screen.queryByRole('separator'), null);
  assert.ok(separator.classList.contains('shrink-0'));
  assert.ok(separator.classList.contains('bg-[hsl(var(--border)/0.15)]'));
  assert.ok(separator.classList.contains('h-[1px]'));
  assert.ok(separator.classList.contains('w-full'));
  assert.equal(ref.current, separator);
});

test('Separator preserves vertical orientation, decorative behavior, caller classes, and data props', () => {
  const { getByTestId } = render(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(Separator, {
        orientation: 'vertical',
        className: 'custom-divider',
        'data-testid': 'vertical-separator',
        'data-section': 'navigation',
      } as React.ComponentProps<typeof Separator>),
      React.createElement(Separator, {
        orientation: 'vertical',
        className: 'h-8 w-auto',
        'data-testid': 'custom-sized-separator',
      } as React.ComponentProps<typeof Separator>)
    )
  );
  const separator = getByTestId('vertical-separator');

  assert.equal(separator.getAttribute('role'), 'none');
  assert.equal(separator.getAttribute('data-orientation'), 'vertical');
  assert.equal(separator.hasAttribute('aria-orientation'), false);
  assert.equal(separator.getAttribute('data-section'), 'navigation');
  assert.ok(separator.classList.contains('h-full'));
  assert.ok(separator.classList.contains('w-[1px]'));
  assert.ok(separator.classList.contains('custom-divider'));
  assert.equal(getByTestId('custom-sized-separator').classList.contains('h-full'), false);
  assert.ok(getByTestId('custom-sized-separator').classList.contains('h-8'));
  assert.ok(getByTestId('custom-sized-separator').classList.contains('w-auto'));
});

test('Separator preserves the sidebar divider size and color class composition', () => {
  const { getByTestId } = render(
    React.createElement(Separator, {
      'data-sidebar': 'separator',
      className: 'mx-2 w-auto bg-sidebar-border',
      'data-testid': 'sidebar-separator',
    } as React.ComponentProps<typeof Separator>)
  );
  const separator = getByTestId('sidebar-separator');

  assert.ok(separator.classList.contains('h-[1px]'));
  assert.ok(separator.classList.contains('mx-2'));
  assert.ok(separator.classList.contains('w-auto'));
  assert.ok(separator.classList.contains('bg-sidebar-border'));
  assert.equal(separator.classList.contains('w-full'), false);
  assert.equal(separator.getAttribute('data-sidebar'), 'separator');
});

test('meaningful Separators expose separator role and vertical orientation while honoring ARIA overrides', () => {
  const { getByTestId } = render(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(Separator, {
        decorative: false,
        orientation: 'vertical',
        'aria-label': 'Navigation groups',
        'data-testid': 'meaningful-vertical',
      } as React.ComponentProps<typeof Separator>),
      React.createElement(Separator, {
        decorative: false,
        orientation: 'horizontal',
        role: 'presentation',
        'data-orientation': 'custom',
        'data-testid': 'overridden-horizontal',
      } as React.ComponentProps<typeof Separator>),
      React.createElement(Separator, {
        decorative: false,
        orientation: 'horizontal',
        'aria-orientation': 'vertical',
        'data-testid': 'aria-overridden-horizontal',
      } as React.ComponentProps<typeof Separator>)
    )
  );
  const vertical = getByTestId('meaningful-vertical');
  const overriddenHorizontal = getByTestId('overridden-horizontal');
  const ariaOverriddenHorizontal = getByTestId('aria-overridden-horizontal');

  assert.equal(vertical.getAttribute('role'), 'separator');
  assert.equal(vertical.getAttribute('aria-orientation'), 'vertical');
  assert.equal(vertical.getAttribute('aria-label'), 'Navigation groups');
  assert.equal(vertical.getAttribute('data-orientation'), 'vertical');
  assert.equal(screen.getByRole('separator', { name: 'Navigation groups' }), vertical);
  assert.equal(overriddenHorizontal.getAttribute('role'), 'presentation');
  assert.equal(overriddenHorizontal.hasAttribute('aria-orientation'), false);
  assert.equal(overriddenHorizontal.getAttribute('data-orientation'), 'custom');
  assert.equal(ariaOverriddenHorizontal.getAttribute('role'), 'separator');
  assert.equal(ariaOverriddenHorizontal.getAttribute('aria-orientation'), 'vertical');
});
