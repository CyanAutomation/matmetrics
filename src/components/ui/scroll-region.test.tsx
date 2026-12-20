import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// @ts-expect-error Next bundles this parser without publishing type declarations.
import { parse } from 'next/dist/compiled/node-html-parser';

import { ScrollRegion } from './scroll-region';

test('ScrollRegion names a keyboard-focusable native scrolling region', () => {
  const document = parse(
    renderToStaticMarkup(
      React.createElement(
        ScrollRegion,
        { label: 'Saved video results', id: 'saved-video-results' },
        React.createElement('table', null, 'Synthetic video row')
      )
    )
  );
  const region = document.querySelector('[role="region"]');

  assert.ok(region);
  assert.equal(region.getAttribute('aria-label'), 'Saved video results');
  assert.equal(region.getAttribute('tabindex'), '0');
  assert.equal(region.getAttribute('id'), 'saved-video-results');
  assert.match(region.getAttribute('class') ?? '', /overflow-x-auto/);
  assert.equal(region.querySelector('table')?.hasAttribute('role'), false);
});
