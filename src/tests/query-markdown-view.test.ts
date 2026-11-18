import { strict as assert } from 'node:assert';
import test from 'node:test';

import { renderMarkdownDocument, renderSectionsAsMarkdown } from '../query/views/markdown';

void test('markdown view renderer combines header, title, and body predictably', () => {
  const rendered = renderMarkdownDocument({
    header: '- source: roam',
    title: 'Demo Page',
    body: 'Line A\nLine B',
  });

  assert.equal(rendered, '- source: roam\n\n# Demo Page\n\nLine A\nLine B');
});

void test('markdown view renderer joins sections with blank lines', () => {
  const rendered = renderSectionsAsMarkdown([
    { text: 'Section one' },
    { text: 'Section two' },
  ]);

  assert.equal(rendered, 'Section one\n\nSection two');
});

