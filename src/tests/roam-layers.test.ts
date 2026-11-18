import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  ROAM_BLOCK_CANONICAL_LAYER_KEY,
  ROAM_BLOCK_RENDERED_LAYER_KEY,
  ROAM_DEFAULT_CHUNK_LAYER_KEYS,
  ROAM_PAGE_OUTLINE_RENDERED_LAYER_KEY,
  ROAM_PAGE_RENDERED_SECTION_LAYER_KEY,
  buildRoamChunkDraftBundle,
  createRoamChunkLayers,
} from '../ingestion/roam/layers';

void test('createRoamChunkLayers defaults to page rendered Roam layers', () => {
  assert.deepEqual(
    createRoamChunkLayers().map((layer) => layer.layerKey),
    ROAM_DEFAULT_CHUNK_LAYER_KEYS,
  );
});

void test('createRoamChunkLayers enforces shared window profile invariants', () => {
  assert.throws(
    () =>
      createRoamChunkLayers([ROAM_BLOCK_CANONICAL_LAYER_KEY], [
        {
          profileKey: 'window_200_200',
          targetTokenCount: 200,
          overlapTokenCount: 200,
          minimumTokenCount: 40,
        },
      ]),
    /must have overlapTokenCount < targetTokenCount/,
  );

  assert.throws(
    () =>
      createRoamChunkLayers([ROAM_BLOCK_CANONICAL_LAYER_KEY], [
        {
          profileKey: 'window_200_100',
          targetTokenCount: 200,
          overlapTokenCount: 100,
          minimumTokenCount: 220,
        },
      ]),
    /must have minimumTokenCount <= targetTokenCount/,
  );

  assert.throws(
    () =>
      createRoamChunkLayers([ROAM_BLOCK_CANONICAL_LAYER_KEY], [
        {
          profileKey: 'Invalid-Key',
          targetTokenCount: 200,
          overlapTokenCount: 100,
          minimumTokenCount: 40,
        },
      ]),
    /must match \^\[a-z0-9_\]\+\$/,
  );
});

void test('buildRoamChunkDraftBundle cleans disabled layers and emits only enabled layer units', () => {
  const bundle = buildRoamChunkDraftBundle({
    pages: [
      {
        uid: 'page_1',
        titleRaw: 'Home',
        titleNormalized: 'Home',
        normalizationSteps: [],
        occurredAt: new Date('2024-01-01T00:00:00.000Z'),
        editTimeMs: 1704067200000,
        createTimeMs: 1704067200000,
        topLevelBlockUids: ['block_1'],
        rawMetadata: {},
      },
    ],
    blocks: [
      {
        uid: 'block_1',
        pageUid: 'page_1',
        parentUid: 'page_1',
        parentType: 'page',
        siblingIndex: 0,
        outlineIndex: 0,
        childBlockUids: [],
        textRaw: 'Body',
        textNormalized: 'Body',
        normalizationSteps: [],
        isReferenceOnlyText: false,
        occurredAt: new Date('2024-01-01T00:00:01.000Z'),
        editTimeMs: 1704067201000,
        createTimeMs: 1704067201000,
        refsUids: [],
        syntaxOccurrences: [],
        rawMetadata: {},
      },
    ],
    renderedViews: {
      blockViews: [
        {
          blockUid: 'block_1',
          canonicalText: 'Body',
          renderedText: 'Body rendered',
          shouldPersistRendered: true,
          metadata: {},
        },
      ],
      pageSections: [
        {
          pageUid: 'page_1',
          sectionKey: 'page_1:section:0',
          sectionIndex: 0,
          sourceBlockUid: 'block_1',
          text: 'Section body',
          metadata: {},
        },
      ],
      pageOutlines: [],
      warnings: [],
    },
    activeVersionByUid: {
      page_1: {
        versionId: 'rv_page_1',
      },
      block_1: {
        versionId: 'rv_block_1',
      },
    },
    chunkLayers: createRoamChunkLayers([ROAM_BLOCK_CANONICAL_LAYER_KEY]),
  });

  assert.deepEqual(bundle.cleanupScopes, [
    {
      chunkTypeKey: ROAM_BLOCK_CANONICAL_LAYER_KEY,
      recordVersionIds: ['rv_block_1'],
    },
    {
      chunkTypeKey: ROAM_BLOCK_RENDERED_LAYER_KEY,
      recordVersionIds: ['rv_block_1'],
    },
    {
      chunkTypeKey: ROAM_PAGE_RENDERED_SECTION_LAYER_KEY,
      recordVersionIds: ['rv_page_1'],
    },
    {
      chunkTypeKey: ROAM_PAGE_OUTLINE_RENDERED_LAYER_KEY,
      recordVersionIds: ['rv_page_1'],
    },
  ]);
  assert.equal(bundle.unitsByLayerKey.block_canonical.length, 1);
  assert.equal(bundle.unitsByLayerKey.block_rendered.length, 0);
  assert.equal(bundle.unitsByLayerKey.page_rendered_section.length, 0);
  assert.equal(bundle.unitsByLayerKey.page_outline_rendered.length, 0);
});

void test('buildRoamChunkDraftBundle maps page section line provenance to block versions', () => {
  const bundle = buildRoamChunkDraftBundle({
    pages: [
      {
        uid: 'page_1',
        titleRaw: 'Home',
        titleNormalized: 'Home',
        normalizationSteps: [],
        occurredAt: new Date('2024-01-01T00:00:00.000Z'),
        editTimeMs: 1704067200000,
        createTimeMs: 1704067200000,
        topLevelBlockUids: ['block_1'],
        rawMetadata: {},
      },
    ],
    blocks: [
      {
        uid: 'block_1',
        pageUid: 'page_1',
        parentUid: 'page_1',
        parentType: 'page',
        siblingIndex: 0,
        outlineIndex: 0,
        childBlockUids: ['block_2'],
        textRaw: 'Parent',
        textNormalized: 'Parent',
        normalizationSteps: [],
        isReferenceOnlyText: false,
        occurredAt: new Date('2024-01-01T00:00:01.000Z'),
        editTimeMs: 1704067201000,
        createTimeMs: 1704067201000,
        refsUids: [],
        syntaxOccurrences: [],
        rawMetadata: {},
      },
      {
        uid: 'block_2',
        pageUid: 'page_1',
        parentUid: 'block_1',
        parentType: 'block',
        siblingIndex: 0,
        outlineIndex: 1,
        childBlockUids: [],
        textRaw: 'Child',
        textNormalized: 'Child',
        normalizationSteps: [],
        isReferenceOnlyText: false,
        occurredAt: new Date('2024-01-01T00:00:02.000Z'),
        editTimeMs: 1704067202000,
        createTimeMs: 1704067202000,
        refsUids: [],
        syntaxOccurrences: [],
        rawMetadata: {},
      },
    ],
    renderedViews: {
      blockViews: [],
      pageSections: [
        {
          pageUid: 'page_1',
          sectionKey: 'page_1:section:0',
          sectionIndex: 0,
          rootBlockUid: 'block_1',
          text: '- Parent\n  - Child',
          lines: [
            {
              lineKey: 'page_1:section:0:line:0',
              lineIndex: 0,
              depth: 0,
              sourceBlockUid: 'block_1',
              text: '- Parent',
              metadata: {},
            },
            {
              lineKey: 'page_1:section:0:line:1',
              lineIndex: 1,
              depth: 1,
              sourceBlockUid: 'block_2',
              text: '  - Child',
              metadata: {},
            },
          ],
          metadata: {},
        },
      ],
      pageOutlines: [],
      warnings: [],
    },
    activeVersionByUid: {
      page_1: {
        versionId: 'rv_page_1',
      },
      block_1: {
        versionId: 'rv_block_1',
      },
      block_2: {
        versionId: 'rv_block_2',
      },
    },
    chunkLayers: createRoamChunkLayers([ROAM_PAGE_RENDERED_SECTION_LAYER_KEY]),
  });

  assert.equal(bundle.unitsByLayerKey.page_rendered_section.length, 2);
  assert.equal(
    bundle.unitsByLayerKey.page_rendered_section[0].ownerRecordVersionId,
    'rv_page_1',
  );
  assert.equal(
    bundle.unitsByLayerKey.page_rendered_section[0].sourceRecordVersionId,
    'rv_block_1',
  );
  assert.equal(
    bundle.unitsByLayerKey.page_rendered_section[1].sourceRecordVersionId,
    'rv_block_2',
  );
});

void test('buildRoamChunkDraftBundle maps page outline top-level line provenance to block versions', () => {
  const bundle = buildRoamChunkDraftBundle({
    pages: [
      {
        uid: 'page_1',
        titleRaw: 'Home',
        titleNormalized: 'Home',
        normalizationSteps: [],
        occurredAt: new Date('2024-01-01T00:00:00.000Z'),
        editTimeMs: 1704067200000,
        createTimeMs: 1704067200000,
        topLevelBlockUids: ['block_1', 'block_3'],
        rawMetadata: {},
      },
    ],
    blocks: [
      {
        uid: 'block_1',
        pageUid: 'page_1',
        parentUid: 'page_1',
        parentType: 'page',
        siblingIndex: 0,
        outlineIndex: 0,
        childBlockUids: ['block_2'],
        textRaw: 'Parent',
        textNormalized: 'Parent',
        normalizationSteps: [],
        isReferenceOnlyText: false,
        occurredAt: new Date('2024-01-01T00:00:01.000Z'),
        editTimeMs: 1704067201000,
        createTimeMs: 1704067201000,
        refsUids: [],
        syntaxOccurrences: [],
        rawMetadata: {},
      },
      {
        uid: 'block_2',
        pageUid: 'page_1',
        parentUid: 'block_1',
        parentType: 'block',
        siblingIndex: 0,
        outlineIndex: 1,
        childBlockUids: [],
        textRaw: 'Child',
        textNormalized: 'Child',
        normalizationSteps: [],
        isReferenceOnlyText: false,
        occurredAt: new Date('2024-01-01T00:00:02.000Z'),
        editTimeMs: 1704067202000,
        createTimeMs: 1704067202000,
        refsUids: [],
        syntaxOccurrences: [],
        rawMetadata: {},
      },
      {
        uid: 'block_3',
        pageUid: 'page_1',
        parentUid: 'page_1',
        parentType: 'page',
        siblingIndex: 1,
        outlineIndex: 2,
        childBlockUids: [],
        textRaw: 'Sibling',
        textNormalized: 'Sibling',
        normalizationSteps: [],
        isReferenceOnlyText: false,
        occurredAt: new Date('2024-01-01T00:00:03.000Z'),
        editTimeMs: 1704067203000,
        createTimeMs: 1704067203000,
        refsUids: [],
        syntaxOccurrences: [],
        rawMetadata: {},
      },
    ],
    renderedViews: {
      blockViews: [],
      pageSections: [],
      pageOutlines: [
        {
          pageUid: 'page_1',
          outlineKey: 'page_1:outline',
          text: 'Home\n- Parent\n- Sibling',
          lines: [
            {
              lineKey: 'page_1:outline:line:0',
              lineIndex: 0,
              depth: 0,
              sourceBlockUid: undefined,
              text: 'Home',
              metadata: {},
            },
            {
              lineKey: 'page_1:outline:line:1',
              lineIndex: 1,
              depth: 1,
              sourceBlockUid: 'block_1',
              text: '- Parent',
              metadata: {},
            },
            {
              lineKey: 'page_1:outline:line:2',
              lineIndex: 2,
              depth: 1,
              sourceBlockUid: 'block_3',
              text: '- Sibling',
              metadata: {},
            },
          ],
          metadata: {},
        },
      ],
      warnings: [],
    },
    activeVersionByUid: {
      page_1: {
        versionId: 'rv_page_1',
      },
      block_1: {
        versionId: 'rv_block_1',
      },
      block_2: {
        versionId: 'rv_block_2',
      },
      block_3: {
        versionId: 'rv_block_3',
      },
    },
    chunkLayers: createRoamChunkLayers([ROAM_PAGE_OUTLINE_RENDERED_LAYER_KEY]),
  });

  assert.equal(bundle.unitsByLayerKey.page_outline_rendered.length, 3);
  assert.equal(
    bundle.unitsByLayerKey.page_outline_rendered[0].sourceRecordVersionId,
    'rv_page_1',
  );
  assert.equal(
    bundle.unitsByLayerKey.page_outline_rendered[1].sourceRecordVersionId,
    'rv_block_1',
  );
  assert.equal(
    bundle.unitsByLayerKey.page_outline_rendered[2].sourceRecordVersionId,
    'rv_block_3',
  );
});
