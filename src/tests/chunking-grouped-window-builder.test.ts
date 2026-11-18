import { strict as assert } from 'node:assert';
import test from 'node:test';

import { buildOwnerScopedWindowChunks } from '../ingestion/chunking';

const fixedTokenCounter = {
  key: 'fixed',
  countTokens: (text: string): number => text.split(/\s+/u).filter(Boolean).length,
};

void test('buildOwnerScopedWindowChunks keeps window boundaries inside groups', async () => {
  const chunks = await buildOwnerScopedWindowChunks({
    layerKey: 'page_rendered_section',
    units: [
      {
        ownerRecordVersionId: 'rv_page_1',
        windowGroupKey: 'section:0',
        windowGroupOrder: 0,
        unitKey: 'line:0',
        unitOrder: 0,
        sourceRecordVersionId: 'rv_block_a',
        text: '- first section line',
      },
      {
        ownerRecordVersionId: 'rv_page_1',
        windowGroupKey: 'section:1',
        windowGroupOrder: 1,
        unitKey: 'line:0',
        unitOrder: 0,
        sourceRecordVersionId: 'rv_block_b',
        text: '- second section line',
      },
    ],
    profiles: [
      {
        profileKey: 'window_200_100',
        targetTokenCount: 200,
        overlapTokenCount: 100,
        minimumTokenCount: 1,
      },
    ],
    tokenCounter: fixedTokenCounter,
  });

  assert.equal(chunks.length, 2);
  assert.deepEqual(
    chunks.map((chunk) => chunk.metadata.window_group_key),
    ['section:0', 'section:1'],
  );
  assert.equal(chunks[0].sources[0].sourceRecordVersionId, 'rv_block_a');
  assert.equal(chunks[1].sources[0].sourceRecordVersionId, 'rv_block_b');
});

void test('buildOwnerScopedWindowChunks assigns deterministic chunk indexes per owner and profile', async () => {
  const chunks = await buildOwnerScopedWindowChunks({
    layerKey: 'block_rendered',
    units: [
      {
        ownerRecordVersionId: 'rv_block_1',
        windowGroupKey: 'block:1:rendered',
        windowGroupOrder: 0,
        unitKey: 'line:0',
        unitOrder: 0,
        sourceRecordVersionId: 'rv_block_1',
        text: 'first block rendered text',
      },
      {
        ownerRecordVersionId: 'rv_block_1',
        windowGroupKey: 'block:1:rendered',
        windowGroupOrder: 0,
        unitKey: 'line:1',
        unitOrder: 1,
        sourceRecordVersionId: 'rv_block_1',
        text: 'continued',
      },
      {
        ownerRecordVersionId: 'rv_block_1',
        windowGroupKey: 'block:1:rendered:extra',
        windowGroupOrder: 1,
        unitKey: 'line:0',
        unitOrder: 0,
        sourceRecordVersionId: 'rv_block_1',
        text: 'tail',
      },
    ],
    profiles: [
      {
        profileKey: 'window_4_0',
        targetTokenCount: 4,
        overlapTokenCount: 0,
        minimumTokenCount: 1,
      },
    ],
    tokenCounter: fixedTokenCounter,
  });

  assert.deepEqual(
    chunks.map((chunk) => chunk.chunkIndex),
    chunks.map((_, index) => index),
  );
});

void test('buildOwnerScopedWindowChunks suppresses equivalent profile outputs when requested', async () => {
  const chunks = await buildOwnerScopedWindowChunks({
    layerKey: 'block_canonical',
    units: [
      {
        ownerRecordVersionId: 'rv_block_1',
        windowGroupKey: 'block:1:canonical',
        windowGroupOrder: 0,
        unitKey: 'unit:0',
        unitOrder: 0,
        sourceRecordVersionId: 'rv_block_1',
        text: 'short text',
      },
    ],
    profiles: [
      {
        profileKey: 'window_200_100',
        targetTokenCount: 200,
        overlapTokenCount: 100,
        minimumTokenCount: 1,
      },
      {
        profileKey: 'window_400_200',
        targetTokenCount: 400,
        overlapTokenCount: 200,
        minimumTokenCount: 1,
      },
    ],
    tokenCounter: fixedTokenCounter,
    suppressEquivalentProfileOutputs: true,
  });

  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].profileKey, 'window_200_100');
});

void test('buildOwnerScopedWindowChunks forwards short terminal merge strategy', async () => {
  const chunks = await buildOwnerScopedWindowChunks({
    layerKey: 'page_rendered_section',
    units: [
      {
        ownerRecordVersionId: 'rv_page_1',
        windowGroupKey: 'page:1:rendered',
        windowGroupOrder: 0,
        unitKey: 'line:0',
        unitOrder: 0,
        sourceRecordVersionId: 'rv_page_1',
        text: 'one two three four five six seven eight nine ten',
      },
      {
        ownerRecordVersionId: 'rv_page_1',
        windowGroupKey: 'page:1:rendered',
        windowGroupOrder: 0,
        unitKey: 'line:1',
        unitOrder: 1,
        sourceRecordVersionId: 'rv_page_1',
        text: 'eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty',
      },
      {
        ownerRecordVersionId: 'rv_page_1',
        windowGroupKey: 'page:1:rendered',
        windowGroupOrder: 0,
        unitKey: 'line:2',
        unitOrder: 2,
        sourceRecordVersionId: 'rv_page_1',
        text: 'short tail',
      },
    ],
    profiles: [
      {
        profileKey: 'window_20_0',
        targetTokenCount: 20,
        overlapTokenCount: 0,
        minimumTokenCount: 15,
      },
    ],
    tokenCounter: fixedTokenCounter,
    shortFinalChunkStrategy: 'merge_previous',
  });

  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].sourceUnitCount, 3);
  assert.match(chunks[0].text, /tail/u);
});
