import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY,
  CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY,
  ChunkForReconstruction,
  buildOwnerScopedWindowChunks,
  buildTextChunks,
  reconstructChunkText,
  reconstructChunkTextGroups,
} from '../ingestion/chunking';
import {
  assembleChunkReadSections,
  assembleChunkReadText,
} from '../retrieval/chunk-read-view';

const fixedTokenCounter = {
  key: 'fixed',
  countTokens: (text: string): number => text.split(/\s+/u).filter(Boolean).length,
};

void test('reconstructChunkText rebuilds exact text from shuffled overlapping chunks', async () => {
  const joinDelimiter = '\n\t';
  const units = [
    'Alpha line',
    'Beta\tline',
    'Gamma line',
    'Delta line',
  ];
  const chunkBuild = await buildTextChunks({
    units: units.map((text, index) => ({
      unitKey: `unit-${index}`,
      unitIndex: index,
      sourceRecordVersionId: `rv-${index}`,
      text,
      tokenCount: 2,
    })),
    layers: [
      {
        layerKey: 'message_window',
        mode: 'windowed',
        joinDelimiter,
        profiles: [
          {
            profileKey: 'window_4_2',
            targetTokenCount: 4,
            overlapTokenCount: 2,
            minimumTokenCount: 1,
          },
        ],
      },
    ],
    tokenCounter: fixedTokenCounter,
  });
  const reconstructionChunks = chunkBuild.chunks
    .map<ChunkForReconstruction>((chunk, index) => ({
      chunkId: `chunk-${index}`,
      chunkIndex: chunk.chunkIndex,
      text: chunk.text,
      metadata: chunk.metadata,
      sources: chunk.sources,
    }))
    .reverse()
    .map((chunk) => ({
      ...chunk,
      sources: chunk.sources.slice().reverse(),
    }));

  assert.equal(
    reconstructChunkText({
      chunks: reconstructionChunks,
      fallbackJoinDelimiter: joinDelimiter,
    }),
    units.join(joinDelimiter),
  );
});

void test('assembleChunkReadSections reconstructs exact grouped section text', async () => {
  const chunks = await buildOwnerScopedWindowChunks({
    layerKey: 'page_rendered_section',
    units: [
      {
        ownerRecordVersionId: 'rv_page_1',
        windowGroupKey: 'page:1:section:0',
        windowGroupOrder: 0,
        unitKey: 'line:0',
        unitOrder: 0,
        sourceRecordVersionId: 'rv_block_1',
        text: '- Root A',
      },
      {
        ownerRecordVersionId: 'rv_page_1',
        windowGroupKey: 'page:1:section:0',
        windowGroupOrder: 0,
        unitKey: 'line:1',
        unitOrder: 1,
        sourceRecordVersionId: 'rv_block_2',
        text: '  - Child A',
      },
      {
        ownerRecordVersionId: 'rv_page_1',
        windowGroupKey: 'page:1:section:1',
        windowGroupOrder: 1,
        unitKey: 'line:0',
        unitOrder: 0,
        sourceRecordVersionId: 'rv_block_3',
        text: '- Root B',
      },
      {
        ownerRecordVersionId: 'rv_page_1',
        windowGroupKey: 'page:1:section:1',
        windowGroupOrder: 1,
        unitKey: 'line:1',
        unitOrder: 1,
        sourceRecordVersionId: 'rv_block_4',
        text: '  - Child B',
      },
    ],
    profiles: [
      {
        profileKey: 'window_4_2',
        targetTokenCount: 4,
        overlapTokenCount: 2,
        minimumTokenCount: 1,
      },
    ],
    tokenCounter: fixedTokenCounter,
  });
  const sections = assembleChunkReadSections({
    chunks: chunks.map((chunk, index) => ({
      chunkId: `chunk-${index}`,
      chunkIndex: chunk.chunkIndex,
      text: chunk.text,
      metadata: chunk.metadata,
      sources: chunk.sources,
    })),
    fallbackJoinDelimiter: '\n',
  });

  assert.deepEqual(
    sections.map((section) => ({
      sectionKey: section.sectionKey,
      text: section.text,
    })),
    [
      {
        sectionKey: 'page:1:section:0',
        text: '- Root A\n  - Child A',
      },
      {
        sectionKey: 'page:1:section:1',
        text: '- Root B\n  - Child B',
      },
    ],
  );
  assert.equal(
    assembleChunkReadText({
      chunks: chunks.map((chunk, index) => ({
        chunkId: `chunk-${index}`,
        chunkIndex: chunk.chunkIndex,
        text: chunk.text,
        metadata: chunk.metadata,
        sources: chunk.sources,
      })),
      fallbackJoinDelimiter: '\n',
      sectionJoinDelimiter: '\n\n',
    }),
    '- Root A\n  - Child A\n\n- Root B\n  - Child B',
  );
});

void test('reconstructChunkTextGroups rejects inconsistent duplicated source unit text', async () => {
  const chunkBuild = await buildTextChunks({
    units: [
      {
        unitKey: 'unit-0',
        unitIndex: 0,
        sourceRecordVersionId: 'rv-1',
        text: 'A',
        tokenCount: 1,
      },
      {
        unitKey: 'unit-1',
        unitIndex: 1,
        sourceRecordVersionId: 'rv-1',
        text: 'B',
        tokenCount: 1,
      },
      {
        unitKey: 'unit-2',
        unitIndex: 2,
        sourceRecordVersionId: 'rv-1',
        text: 'C',
        tokenCount: 1,
      },
    ],
    layers: [
      {
        layerKey: 'message_window',
        mode: 'windowed',
        profiles: [
          {
            profileKey: 'window_2_1',
            targetTokenCount: 2,
            overlapTokenCount: 1,
            minimumTokenCount: 1,
          },
        ],
      },
    ],
    tokenCounter: fixedTokenCounter,
  });
  const chunks = chunkBuild.chunks.map<ChunkForReconstruction>((chunk, index) => ({
    chunkId: `chunk-${index}`,
    chunkIndex: chunk.chunkIndex,
    text: chunk.text,
    metadata: chunk.metadata,
    sources: chunk.sources,
  }));
  const tamperedChunks = chunks.map((chunk, index) =>
    index === 1
      ? {
          ...chunk,
          text: `X${chunk.text}`,
        }
      : chunk,
  );

  assert.throws(
    () => reconstructChunkTextGroups({ chunks: tamperedChunks }),
    /Inconsistent reconstructed text/,
  );
});

void test('reconstructChunkTextGroups fails fast when source span metadata is missing', () => {
  const chunk: ChunkForReconstruction = {
    chunkId: 'chunk-0',
    chunkIndex: 0,
    text: 'One\nTwo',
    metadata: {},
    sources: [
      {
        sourceRecordVersionId: 'rv-1',
        sourceUnitKey: 'unit-0',
        sourceUnitIndex: 0,
        metadata: {
          [CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY]: 3,
        },
      },
      {
        sourceRecordVersionId: 'rv-1',
        sourceUnitKey: 'unit-1',
        sourceUnitIndex: 1,
        metadata: {
          [CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY]: 4,
          [CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY]: 7,
        },
      },
    ],
  };

  assert.throws(
    () => reconstructChunkTextGroups({ chunks: [chunk] }),
    /Missing source text span metadata/,
  );
});

void test('reconstructChunkTextGroups keeps stable fallback order per group when order metadata is absent', () => {
  const groups = reconstructChunkTextGroups({
    chunks: [
      {
        chunkId: 'chunk-0',
        chunkIndex: 0,
        text: '- Parent\n  - Child',
        metadata: {},
        sources: [
          {
            sourceRecordVersionId: 'rv-page-1',
            sourceUnitKey: 'line-0',
            sourceUnitIndex: 0,
            metadata: {
              [CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY]: 0,
              [CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY]: 8,
              window_group_key: 'page:1:section:0',
            },
          },
          {
            sourceRecordVersionId: 'rv-page-1',
            sourceUnitKey: 'line-1',
            sourceUnitIndex: 1,
            metadata: {
              [CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY]: 9,
              [CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY]: 18,
              window_group_key: 'page:1:section:0',
            },
          },
        ],
      },
    ],
    fallbackJoinDelimiter: '\n',
  });

  assert.deepEqual(groups, [
    {
      groupKey: 'page:1:section:0',
      groupOrder: 0,
      text: '- Parent\n  - Child',
      units: [
        {
          sourceRecordVersionId: 'rv-page-1',
          sourceUnitKey: 'line-0',
          sourceUnitIndex: 0,
          text: '- Parent',
          windowGroupKey: 'page:1:section:0',
          windowGroupOrder: undefined,
        },
        {
          sourceRecordVersionId: 'rv-page-1',
          sourceUnitKey: 'line-1',
          sourceUnitIndex: 1,
          text: '  - Child',
          windowGroupKey: 'page:1:section:0',
          windowGroupOrder: undefined,
        },
      ],
    },
  ]);
});

void test('reconstructChunkTextGroups treats first explicit group order as authoritative', () => {
  const chunk: ChunkForReconstruction = {
    chunkId: 'chunk-0',
    chunkIndex: 0,
    text: 'A\nB\nC',
    metadata: {},
    sources: [
      {
        sourceRecordVersionId: 'rv-page-1',
        sourceUnitKey: 'line-0',
        sourceUnitIndex: 0,
        metadata: {
          [CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY]: 0,
          [CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY]: 1,
          window_group_key: 'page:1:section:0',
        },
      },
      {
        sourceRecordVersionId: 'rv-page-1',
        sourceUnitKey: 'line-1',
        sourceUnitIndex: 1,
        metadata: {
          [CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY]: 2,
          [CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY]: 3,
          window_group_key: 'page:1:section:0',
          window_group_order: 0,
        },
      },
      {
        sourceRecordVersionId: 'rv-page-1',
        sourceUnitKey: 'line-2',
        sourceUnitIndex: 2,
        metadata: {
          [CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY]: 4,
          [CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY]: 5,
          window_group_key: 'page:1:section:0',
          window_group_order: 1,
        },
      },
    ],
  };

  assert.throws(
    () => reconstructChunkTextGroups({ chunks: [chunk], fallbackJoinDelimiter: '\n' }),
    /Inconsistent ordering for window group "page:1:section:0"/,
  );
});

void test('reconstructChunkTextGroups fails fast when source span exceeds chunk text bounds', () => {
  const chunk: ChunkForReconstruction = {
    chunkId: 'chunk-0',
    chunkIndex: 0,
    text: 'abc',
    metadata: {},
    sources: [
      {
        sourceRecordVersionId: 'rv-1',
        sourceUnitKey: 'unit-0',
        sourceUnitIndex: 0,
        metadata: {
          [CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY]: 0,
          [CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY]: 4,
        },
      },
    ],
  };

  assert.throws(
    () => reconstructChunkTextGroups({ chunks: [chunk] }),
    /exceeds chunk text bounds/,
  );
});
