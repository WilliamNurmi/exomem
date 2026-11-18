import { strict as assert } from 'node:assert';
import test from 'node:test';

import { buildPassagePreview } from '../query/passage-preview';

const FILLER = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod. ';

void test('short passages return whole text with highlight offsets', () => {
  const preview = buildPassagePreview({
    text: 'A note mentioning Lighthouse once.',
    query: 'lighthouse',
    maxCharacters: 360,
    includeHighlights: true,
  });

  assert.equal(preview.text, 'A note mentioning Lighthouse once.');
  assert.ok(preview.highlights !== undefined);
  const highlight = preview.highlights[0];
  assert.equal(preview.text.slice(highlight.start, highlight.end), 'Lighthouse');
});

void test('previews center on a match that head truncation would drop', () => {
  const text = `${FILLER.repeat(10)}The Lighthouse festival was unforgettable. ${FILLER.repeat(4)}`;
  const preview = buildPassagePreview({
    text,
    query: 'Lighthouse',
    maxCharacters: 200,
    includeHighlights: true,
  });

  assert.ok(preview.text.length <= 200);
  assert.ok(preview.text.startsWith('…'));
  assert.ok(preview.text.endsWith('…'));
  assert.ok(preview.text.includes('Lighthouse'));
  assert.ok(preview.highlights !== undefined);
  const highlight = preview.highlights[0];
  assert.equal(preview.text.slice(highlight.start, highlight.end), 'Lighthouse');
});

void test('previews without a locatable match keep head truncation', () => {
  const text = FILLER.repeat(10);
  const preview = buildPassagePreview({
    text,
    query: 'nothing matches this query',
    maxCharacters: 200,
    includeHighlights: true,
  });

  assert.equal(preview.text.length, 200);
  assert.ok(preview.text.endsWith('…'));
  assert.ok(!preview.text.startsWith('…'));
  assert.equal(preview.highlights, undefined);
});

void test('multi-word queries fall back to token matches for centering', () => {
  const text = `${FILLER.repeat(10)}A 180 km ride went well. ${FILLER.repeat(4)}`;
  const preview = buildPassagePreview({
    text,
    query: 'training log about a 180 km ride',
    maxCharacters: 200,
    includeHighlights: true,
  });

  assert.ok(preview.text.includes('180 km ride'));
  assert.ok(preview.highlights !== undefined);
  assert.ok(preview.highlights.length > 0);
});

void test('NFC queries match NFD-stored text', () => {
  const nfdWord = 'jalapeño'.normalize('NFD');
  const text = `${FILLER.repeat(6)}The word ${nfdWord} appears here. ${FILLER.repeat(4)}`;
  const preview = buildPassagePreview({
    text,
    query: 'jalapeño'.normalize('NFC'),
    maxCharacters: 160,
    includeHighlights: true,
  });

  assert.ok(preview.highlights !== undefined);
  const highlight = preview.highlights[0];
  assert.equal(
    preview.text.slice(highlight.start, highlight.end).normalize('NFC'),
    'jalapeño',
  );
});

void test('highlights are omitted when not requested', () => {
  const preview = buildPassagePreview({
    text: 'A note mentioning Lighthouse once.',
    query: 'lighthouse',
    maxCharacters: 360,
    includeHighlights: false,
  });

  assert.equal(preview.highlights, undefined);
});
