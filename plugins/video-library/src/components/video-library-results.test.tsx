import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// @ts-expect-error Next bundles this parser without publishing type declarations.
import { parse } from 'next/dist/compiled/node-html-parser';

import type { JudoSession } from '@/lib/types';
import type { VideoLibraryRow } from '@/lib/video-library';
import { VideoLibraryResults } from './video-library-results';

function makeSyntheticRow(): VideoLibraryRow {
  const session: JudoSession = {
    id: 'synthetic-session-1',
    date: '2026-04-17',
    effort: 3,
    category: 'Technical',
    techniques: ['uchi-mata'],
  };

  return {
    session,
    entry: {
      session,
      status: 'allowed_unchecked',
      url: 'https://videos.example.test/session-1',
      hostname: 'videos.example.test',
    },
    displayStatus: 'allowed_unchecked',
    needsReview: false,
    isCheckable: true,
    isChecked: false,
    missingVideoExpected: false,
    displayTitle: '2026-04-17 Technical session',
    thumbnailUrl: null,
    provider: 'videos.example.test',
    searchText: '2026-04-17 technical videos.example.test uchi-mata',
  };
}

test('Video Library results retain native table semantics in a named scroll region', () => {
  const document = parse(
    renderToStaticMarkup(
      React.createElement(VideoLibraryResults, {
        presentationMode: 'table',
        playNextEnabled: false,
        showAdvanced: false,
        isCheckingLinks: false,
        sortedFilteredRows: [makeSyntheticRow()],
        loungeRows: [],
        browseState: {
          hasRows: true,
          title: 'No videos',
          description: 'Add a video to a session.',
          ctaLabel: 'Add video',
        },
        getStatusVariant: () => 'outline' as const,
        getEntryStatusLabel: () => 'Needs check',
        onEmptyCta: () => undefined,
        onCheckLinks: () => undefined,
        onEdit: () => undefined,
        onRemove: () => undefined,
      })
    )
  );
  const region = document.querySelector('[role="region"]');
  const table = region?.querySelector('table');

  assert.equal(region?.getAttribute('aria-label'), 'Saved video results');
  assert.equal(region?.getAttribute('tabindex'), '0');
  assert.equal(table?.hasAttribute('role'), false);
  const expectedHeaders = ['Date', 'Status', 'Host', 'Check age', 'Actions'];
  for (const [index, label] of expectedHeaders.entries()) {
    assert.equal(
      table?.querySelector(`thead th:nth-child(${index + 1})`)?.textContent?.trim(),
      label
    );
  }
  assert.equal(table?.querySelector('tbody td')?.textContent?.trim(), '2026-04-17Technical');
  assert.equal(table?.querySelectorAll('tbody td').length, 5);
});
