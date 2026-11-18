import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createMarkdownAwareBoundarySelector } from '../ingestion/chunking/boundary-selector';
import { buildTextChunks } from '../ingestion/chunking/engine';
import { ChunkLayerConfig, TextUnit } from '../ingestion/chunking/types';

const fixedTokenCounter = {
  key: 'fixed',
  countTokens: (text: string): number => text.split(/\s+/u).filter(Boolean).length,
};

void test('buildTextChunks keeps deterministic order and atomic provenance', async () => {
  const units: readonly TextUnit[] = [
    {
      unitKey: 'unit-2',
      unitIndex: 2,
      sourceRecordVersionId: 'rv-2',
      text: 'third message',
      tokenCount: 2,
    },
    {
      unitKey: 'unit-0',
      unitIndex: 0,
      sourceRecordVersionId: 'rv-0',
      text: 'first message',
      tokenCount: 2,
    },
    {
      unitKey: 'unit-1',
      unitIndex: 1,
      sourceRecordVersionId: 'rv-1',
      text: 'second message',
      tokenCount: 2,
    },
  ];
  const layers: readonly ChunkLayerConfig[] = [
    {
      layerKey: 'message_atomic',
      mode: 'atomic',
    },
  ];

  const result = await buildTextChunks({
    units,
    layers,
    tokenCounter: fixedTokenCounter,
  });

  assert.deepEqual(
    result.chunks.map((chunk) => chunk.sourceUnitStartKey),
    ['unit-0', 'unit-1', 'unit-2'],
  );
  assert.equal(result.chunks[0].sources.length, 1);
  assert.equal(result.chunks[0].sources[0].sourceRecordVersionId, 'rv-0');
});

void test('buildTextChunks creates overlapping window chunks', async () => {
  const units: readonly TextUnit[] = Array.from({ length: 4 }, (_, index) => ({
    unitKey: `u-${index}`,
    unitIndex: index,
    sourceRecordVersionId: `rv-${index}`,
    text: `segment ${index}`,
    tokenCount: 3,
  }));
  const layers: readonly ChunkLayerConfig[] = [
    {
      layerKey: 'message_window',
      mode: 'windowed',
      profiles: [
        {
          profileKey: 'test_profile',
          targetTokenCount: 6,
          overlapTokenCount: 3,
          minimumTokenCount: 1,
        },
      ],
    },
  ];

  const result = await buildTextChunks({
    units,
    layers,
    tokenCounter: fixedTokenCounter,
  });

  assert.ok(result.chunks.length >= 2);
  assert.equal(result.chunks[0].sourceUnitEndKey, 'u-1');
  assert.equal(result.chunks[1].sourceUnitStartKey, 'u-1');
});

void test('buildTextChunks enforces minimum token threshold except for terminal chunk', async () => {
  const units: readonly TextUnit[] = Array.from({ length: 3 }, (_, index) => ({
    unitKey: `u-${index}`,
    unitIndex: index,
    sourceRecordVersionId: `rv-${index}`,
    text: `tiny ${index}`,
    tokenCount: 1,
  }));
  const layers: readonly ChunkLayerConfig[] = [
    {
      layerKey: 'message_window',
      mode: 'windowed',
      profiles: [
        {
          profileKey: 'min_skip',
          targetTokenCount: 2,
          overlapTokenCount: 0,
          minimumTokenCount: 3,
        },
      ],
    },
  ];

  const result = await buildTextChunks({
    units,
    layers,
    tokenCounter: fixedTokenCounter,
  });

  assert.equal(result.chunks.length, 1);
  assert.equal(result.chunks[0].sourceUnitStartKey, 'u-1');
  assert.equal(result.chunks[0].sourceUnitEndKey, 'u-2');
});

void test('buildTextChunks can merge a short terminal chunk into the previous chunk', async () => {
  const units: readonly TextUnit[] = [
    {
      unitKey: 'u-0',
      unitIndex: 0,
      sourceRecordVersionId: 'rv-0',
      text: 'alpha',
      tokenCount: 10,
    },
    {
      unitKey: 'u-1',
      unitIndex: 1,
      sourceRecordVersionId: 'rv-1',
      text: 'beta',
      tokenCount: 10,
    },
    {
      unitKey: 'u-2',
      unitIndex: 2,
      sourceRecordVersionId: 'rv-2',
      text: 'tail',
      tokenCount: 4,
    },
  ];
  const layers: readonly ChunkLayerConfig[] = [
    {
      layerKey: 'page_rendered_section',
      mode: 'windowed',
      shortFinalChunkStrategy: 'merge_previous',
      profiles: [
        {
          profileKey: 'merge_tail',
          targetTokenCount: 20,
          overlapTokenCount: 0,
          minimumTokenCount: 15,
        },
      ],
    },
  ];

  const result = await buildTextChunks({
    units,
    layers,
    tokenCounter: fixedTokenCounter,
  });

  assert.equal(result.chunks.length, 1);
  assert.equal(result.chunks[0].sourceUnitStartKey, 'u-0');
  assert.equal(result.chunks[0].sourceUnitEndKey, 'u-2');
  assert.equal(result.chunks[0].tokenCount, 24);
});

void test('buildTextChunks keeps a short terminal chunk when merge has no previous chunk', async () => {
  // Dropping the owner's only window would leave the record without any
  // chunk, making it unreachable by both semantic and lexical search.
  const units: readonly TextUnit[] = [
    {
      unitKey: 'u-0',
      unitIndex: 0,
      sourceRecordVersionId: 'rv-0',
      text: 'tiny',
      tokenCount: 1,
    },
  ];
  const layers: readonly ChunkLayerConfig[] = [
    {
      layerKey: 'page_rendered_section',
      mode: 'windowed',
      shortFinalChunkStrategy: 'merge_previous',
      profiles: [
        {
          profileKey: 'merge_tail',
          targetTokenCount: 20,
          overlapTokenCount: 0,
          minimumTokenCount: 15,
        },
      ],
    },
  ];

  const result = await buildTextChunks({
    units,
    layers,
    tokenCounter: fixedTokenCounter,
  });

  assert.equal(result.chunks.length, 1);
  assert.equal(result.chunks[0].text, 'tiny');
  assert.equal(result.chunks[0].chunkIndex, 0);
});

void test('buildTextChunks returns multi-layer results with per-profile chunk indexes', async () => {
  const units: readonly TextUnit[] = Array.from({ length: 5 }, (_, index) => ({
    unitKey: `u-${index}`,
    unitIndex: index,
    sourceRecordVersionId: `rv-${index}`,
    text: `msg ${index}`,
    tokenCount: 2,
  }));
  const layers: readonly ChunkLayerConfig[] = [
    {
      layerKey: 'message_atomic',
      mode: 'atomic',
    },
    {
      layerKey: 'message_window',
      mode: 'windowed',
      profiles: [
        {
          profileKey: 'short',
          targetTokenCount: 4,
          overlapTokenCount: 2,
          minimumTokenCount: 1,
        },
        {
          profileKey: 'long',
          targetTokenCount: 8,
          overlapTokenCount: 2,
          minimumTokenCount: 1,
        },
      ],
    },
  ];

  const result = await buildTextChunks({
    units,
    layers,
    tokenCounter: fixedTokenCounter,
  });

  const atomic = result.chunks.filter((chunk) => chunk.layerKey === 'message_atomic');
  const short = result.chunks.filter(
    (chunk) =>
      chunk.layerKey === 'message_window' && chunk.profileKey === 'short',
  );
  const long = result.chunks.filter(
    (chunk) =>
      chunk.layerKey === 'message_window' && chunk.profileKey === 'long',
  );

  assert.equal(atomic.length, 5);
  assert.ok(short.length > long.length);
  assert.deepEqual(
    short.map((chunk) => chunk.chunkIndex),
    short.map((_, index) => index),
  );
  assert.deepEqual(
    long.map((chunk) => chunk.chunkIndex),
    long.map((_, index) => index),
  );
});

void test('markdown boundary selector prefers heading breakpoints', async () => {
  const units: readonly TextUnit[] = [
    {
      unitKey: 'u-0',
      unitIndex: 0,
      sourceRecordVersionId: 'rv-0',
      text: 'Intro line',
      tokenCount: 10,
    },
    {
      unitKey: 'u-1',
      unitIndex: 1,
      sourceRecordVersionId: 'rv-1',
      text: '# Section Heading',
      tokenCount: 10,
    },
    {
      unitKey: 'u-2',
      unitIndex: 2,
      sourceRecordVersionId: 'rv-2',
      text: 'Details continue here',
      tokenCount: 10,
    },
    {
      unitKey: 'u-3',
      unitIndex: 3,
      sourceRecordVersionId: 'rv-3',
      text: 'More details.',
      tokenCount: 10,
    },
  ];

  const result = await buildTextChunks({
    units,
    layers: [
      {
        layerKey: 'document_window',
        mode: 'windowed',
        boundarySelector: createMarkdownAwareBoundarySelector(),
        profiles: [
          {
            profileKey: 'doc_profile',
            targetTokenCount: 25,
            overlapTokenCount: 0,
            minimumTokenCount: 1,
          },
        ],
      },
    ],
    tokenCounter: fixedTokenCounter,
  });

  assert.equal(result.chunks[0].sourceUnitEndKey, 'u-1');
});
