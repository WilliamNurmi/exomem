import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  resolveRecordViewMapping,
  resolveSearchChunkDefaults,
  resolveSearchChunkTypes,
} from '../query/view-registry';

void test('view registry maps note_page rendered view to section chunks', () => {
  const mapping = resolveRecordViewMapping('note_page');

  assert.equal(mapping.views.rendered?.chunkTypeKey, 'page_rendered_section');
  assert.equal(mapping.views.rendered.fallback, 'bodyText');
});

void test('view registry provides bodyText fallback for unknown record types', () => {
  const mapping = resolveRecordViewMapping('unknown_record_type');

  assert.equal(mapping.views.canonical?.fallback, 'bodyText');
  assert.equal(mapping.views.rendered?.fallback, 'bodyText');
});

void test('search chunk defaults include rendered chunk types for note records', () => {
  const defaults = resolveSearchChunkDefaults('rendered');

  assert.ok(defaults.includes('block_rendered'));
  assert.ok(defaults.includes('page_rendered_section'));
  assert.ok(defaults.includes('message_window'));
});

void test('search chunk defaults include canonical chunk types and fallback message window', () => {
  const defaults = resolveSearchChunkDefaults('canonical');

  assert.ok(defaults.includes('block_canonical'));
  assert.ok(defaults.includes('message_window'));
  assert.equal(defaults.includes('block_rendered'), false);
});

void test('search chunk types infer rendered note layers from note-scoped filters', () => {
  const expectedChunkTypes = [
    'page_rendered_section',
    'page_outline_rendered',
    'block_rendered',
  ];

  assert.deepEqual(
    resolveSearchChunkTypes({
      textView: 'rendered',
      filter: {
        sourceKeys: ['obsidian'],
      },
    }),
    expectedChunkTypes,
  );
  assert.deepEqual(
    resolveSearchChunkTypes({
      textView: 'rendered',
      filter: {
        sourceCategoryKeys: ['notes'],
      },
    }),
    expectedChunkTypes,
  );
  assert.deepEqual(
    resolveSearchChunkTypes({
      textView: 'rendered',
      filter: {
        recordTypeKeys: ['note_page', 'note_block'],
      },
    }),
    expectedChunkTypes,
  );
});

void test('search chunk types keep explicit debug chunk overrides', () => {
  assert.deepEqual(
    resolveSearchChunkTypes({
      textView: 'rendered',
      filter: {
        sourceKeys: ['obsidian'],
      },
      requestedChunkTypeKeys: ['message_window'],
    }),
    ['message_window'],
  );
});
