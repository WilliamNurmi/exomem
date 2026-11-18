import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  isReferenceOnlyRoamText,
  parseRoamSyntaxOccurrences,
} from '../ingestion/roam/syntax';

void test('parseRoamSyntaxOccurrences classifies aliases, refs, embeds and tags', () => {
  const text =
    '[Alias]([[Target Page]]) and [B](((block_u1))) plus ((block_u2)) {{embed: ((block_u3))}} #Tag';
  const occurrences = parseRoamSyntaxOccurrences(text);

  assert.ok(occurrences.some((occurrence) => occurrence.kind === 'page_alias'));
  assert.ok(occurrences.some((occurrence) => occurrence.kind === 'block_alias'));
  assert.ok(occurrences.some((occurrence) => occurrence.kind === 'block_ref'));
  assert.ok(occurrences.some((occurrence) => occurrence.kind === 'block_embed'));
  assert.ok(occurrences.some((occurrence) => occurrence.kind === 'tag_ref'));
});

void test('parseRoamSyntaxOccurrences marks non-canonical page embed variant', () => {
  const occurrences = parseRoamSyntaxOccurrences(
    '{{embed: [[Garden]] (seedlings)}}',
  );

  assert.equal(occurrences.length, 1);
  assert.equal(occurrences[0].kind, 'page_embed_variant');
  assert.equal(occurrences[0].pageTitle, 'Garden');
});

void test('isReferenceOnlyRoamText identifies pure reference text', () => {
  const referenceOnlyText = '{{embed: ((abc123))}} ((def456)) [[Page]]';
  const narrativeText = 'Context {{embed: ((abc123))}}';

  assert.equal(
    isReferenceOnlyRoamText(
      referenceOnlyText,
      parseRoamSyntaxOccurrences(referenceOnlyText),
    ),
    true,
  );
  assert.equal(
    isReferenceOnlyRoamText(narrativeText, parseRoamSyntaxOccurrences(narrativeText)),
    false,
  );
});
