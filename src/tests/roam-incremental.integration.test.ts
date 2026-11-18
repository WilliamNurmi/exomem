import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runIngestion } from '../ingestion/core/run-ingestion';
import { roamIngestor } from '../ingestion/roam/ingester';
import {
  createRoamChunkLayers,
  ROAM_BLOCK_CANONICAL_LAYER_KEY,
  ROAM_DEFAULT_CHUNK_LAYER_KEYS,
} from '../ingestion/roam/layers';
import { RoamIngestionConfig } from '../ingestion/roam/types';
import { createScratchDatabaseContext } from './support/scratch-database';

const SCRATCH_DATABASE_NAME = 'exomem_test_roam_incremental';

// Fixture blocks are tiny; window with fixture-sized profiles so nothing is
// dropped by the default 40-token minimum.
const TEST_WINDOW_PROFILES = [
  {
    profileKey: 'window_48_16',
    targetTokenCount: 48,
    overlapTokenCount: 16,
    minimumTokenCount: 1,
  },
] as const;

interface FixtureBlock {
  readonly uid: string;
  readonly text: string;
  readonly editTimeMs: number;
  readonly refUids?: readonly string[];
}

interface FixturePage {
  readonly uid: string;
  readonly title: string;
  readonly editTimeMs: number;
  readonly blocks: readonly FixtureBlock[];
}

const buildExportJson = (pages: readonly FixturePage[]): string =>
  JSON.stringify(
    pages.map((page) => ({
      uid: page.uid,
      title: page.title,
      'edit-time': page.editTimeMs,
      'create-time': page.editTimeMs - 1_000_000,
      children: page.blocks.map((block) => ({
        uid: block.uid,
        string: block.text,
        'edit-time': block.editTimeMs,
        'create-time': block.editTimeMs - 1_000_000,
        ...(block.refUids === undefined
          ? {}
          : {
              refs: block.refUids.map((uid) => ({ uid })),
              ':block/refs': block.refUids.map((uid) => ({ ':block/uid': uid })),
            }),
      })),
    })),
    null,
    2
  );

const exportV1: readonly FixturePage[] = [
  {
    uid: 'page_alpha',
    title: 'Alpha',
    editTimeMs: 1_700_000_000_000,
    blocks: [
      {
        uid: 'block_a1',
        text: 'Alpha intro line referencing [[Beta]] for context.',
        editTimeMs: 1_700_000_001_000,
        refUids: ['page_beta'],
      },
      {
        uid: 'block_a2',
        text: 'Dangling pointer ((missing_block)) stays unresolved.',
        editTimeMs: 1_700_000_002_000,
        refUids: ['missing_block'],
      },
    ],
  },
  {
    uid: 'page_beta',
    title: 'Beta',
    editTimeMs: 1_700_000_003_000,
    blocks: [
      {
        uid: 'block_b1',
        text: 'Beta body line that fills its own canonical chunk.',
        editTimeMs: 1_700_000_004_000,
      },
    ],
  },
];

// A newer export drop: block_a1 edited, page_gamma added, page_beta gone.
const exportV2: readonly FixturePage[] = [
  {
    uid: 'page_alpha',
    title: 'Alpha',
    editTimeMs: 1_700_000_000_000,
    blocks: [
      {
        uid: 'block_a1',
        text: 'Alpha intro line refined, still referencing [[Beta]].',
        editTimeMs: 1_700_000_010_000,
        refUids: ['page_beta'],
      },
      {
        uid: 'block_a2',
        text: 'Dangling pointer ((missing_block)) stays unresolved.',
        editTimeMs: 1_700_000_002_000,
        refUids: ['missing_block'],
      },
    ],
  },
  {
    uid: 'page_gamma',
    title: 'Gamma',
    editTimeMs: 1_700_000_011_000,
    blocks: [
      {
        uid: 'block_g1',
        text: 'Gamma brings brand new content into the graph.',
        editTimeMs: 1_700_000_012_000,
      },
    ],
  },
];

// A third drop restores page_beta unchanged from v1.
const exportV3: readonly FixturePage[] = [...exportV2, exportV1[1]];

void test('Roam incremental ingestion converges across export drops with edits, deletions, and restores', async (t) => {
  const scratchContext = createScratchDatabaseContext(SCRATCH_DATABASE_NAME);
  const provisioned = await scratchContext.provision();

  if (provisioned.kind === 'skip') {
    t.skip(provisioned.reason);

    return;
  }

  const exportDirectory = await mkdtemp(join(tmpdir(), 'exomem-roam-incremental-'));
  const prisma = scratchContext.createClient();

  try {
    const exportPathV1 = join(exportDirectory, 'graph-2026-01-01.json');
    const exportPathV2 = join(exportDirectory, 'graph-2026-02-01.json');
    const exportPathV3 = join(exportDirectory, 'graph-2026-03-01.json');

    await writeFile(exportPathV1, buildExportJson(exportV1));
    await writeFile(exportPathV2, buildExportJson(exportV2));
    await writeFile(exportPathV3, buildExportJson(exportV3));

    // Phase A: initial import degenerates to a full import on an empty source.
    const initialMetrics = await runRoamIngestion(
      prisma,
      buildIngestionConfig(exportDirectory, exportPathV1)
    );

    assert.equal(readSyncPlanNumber(initialMetrics, 'unchangedRecordCount'), 0);
    assert.ok(readNumber(initialMetrics, 'chunkCount') > 0);
    assert.equal(
      readNumber(initialMetrics, 'embeddingCount'),
      readNumber(initialMetrics, 'chunkCount')
    );
    assert.equal(readNumber(initialMetrics, 'placeholderCount'), 1);
    assert.equal(readNumber(initialMetrics, 'staleRecordCount'), 0);

    const placeholderRecord = await prisma.record.findFirstOrThrow({
      where: {
        externalId: 'missing_block',
        recordTypeKey: 'note_block',
      },
      select: {
        id: true,
        deletedAt: true,
      },
    });

    assert.equal(placeholderRecord.deletedAt, null);

    const initialAlphaVersionId = await currentVersionIdOf(prisma, 'note_page', 'page_alpha');
    const initialAlphaChunkIds = await chunkIdsOfVersion(prisma, initialAlphaVersionId);
    const initialBetaRecordId = await recordIdOf(prisma, 'note_page', 'page_beta');
    const initialBetaVersionId = await currentVersionIdOf(prisma, 'note_page', 'page_beta');
    const initialBetaChunkIds = await chunkIdsOfVersion(prisma, initialBetaVersionId);

    assert.ok(initialAlphaChunkIds.length > 0);
    assert.ok(initialBetaChunkIds.length > 0);

    // Phase B: re-running the same export file is a complete no-op.
    const noopMetrics = await runRoamIngestion(
      prisma,
      buildIngestionConfig(exportDirectory, exportPathV1)
    );

    assert.equal(readSyncPlanNumber(noopMetrics, 'createdRecordCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'updatedRecordCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'newVersionCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'chunkRebuildOwnerCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'embeddingHealChunkCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'relationDeleteCount'), 0);
    assert.equal(readNumber(noopMetrics, 'chunkCount'), 0);
    assert.equal(readNumber(noopMetrics, 'staleRecordCount'), 0);
    assert.deepEqual(await chunkIdsOfVersion(prisma, initialAlphaVersionId), initialAlphaChunkIds);

    const rawItemCountAfterNoop = await prisma.rawItem.count();

    // Phase C: newer export drop — edit, addition, and a deleted page.
    const dropMetrics = await runRoamIngestion(
      prisma,
      buildIngestionConfig(exportDirectory, exportPathV2)
    );

    // block_a1 got a new version; page_gamma + block_g1 are new; page_beta and
    // block_b1 were soft-deleted by the mirror sweep.
    assert.equal(readSyncPlanNumber(dropMetrics, 'createdRecordCount'), 2);
    assert.ok(readSyncPlanNumber(dropMetrics, 'newVersionCount') >= 3);
    assert.equal(readNumber(dropMetrics, 'staleRecordCount'), 2);

    const staleBeta = await prisma.record.findFirstOrThrow({
      where: {
        externalId: 'page_beta',
        recordTypeKey: 'note_page',
      },
      select: {
        id: true,
        deletedAt: true,
      },
    });

    assert.equal(staleBeta.id, initialBetaRecordId);
    assert.notEqual(staleBeta.deletedAt, null);

    // The placeholder for missing_block is still referenced and stays active.
    const placeholderAfterDrop = await prisma.record.findUniqueOrThrow({
      where: {
        id: placeholderRecord.id,
      },
      select: {
        deletedAt: true,
      },
    });

    assert.equal(placeholderAfterDrop.deletedAt, null);

    // block_a1's edit rewrites page_alpha's rendered chunks in place on the
    // same page version (cross-record render dependency).
    const alphaVersionAfterDrop = await currentVersionIdOf(prisma, 'note_page', 'page_alpha');
    const alphaChunksAfterDrop = await chunkTextsOfVersion(prisma, alphaVersionAfterDrop);

    assert.equal(alphaVersionAfterDrop, initialAlphaVersionId);
    assert.ok(alphaChunksAfterDrop.some((text) => text.includes('refined')));

    // The reference from block_a1 to the soft-deleted Beta page survives.
    const blockA1RecordId = await recordIdOf(prisma, 'note_block', 'block_a1');

    assert.ok(
      (await prisma.recordRelation.count({
        where: {
          fromRecordId: blockA1RecordId,
          toRecordId: initialBetaRecordId,
          relationTypeKey: 'ref_page',
        },
      })) === 1
    );

    // Soft-deleted records keep their chunks (restores stay cheap).
    assert.deepEqual(await chunkIdsOfVersion(prisma, initialBetaVersionId), initialBetaChunkIds);

    // Phase D: convergence — re-running the same drop is a no-op.
    const convergedMetrics = await runRoamIngestion(
      prisma,
      buildIngestionConfig(exportDirectory, exportPathV2)
    );

    assert.equal(readSyncPlanNumber(convergedMetrics, 'newVersionCount'), 0);
    assert.equal(readSyncPlanNumber(convergedMetrics, 'chunkRebuildOwnerCount'), 0);
    assert.equal(readNumber(convergedMetrics, 'staleRecordCount'), 0);
    assert.equal(await prisma.rawItem.count(), rawItemCountAfterNoop + 1);

    // Phase E: embedding heal restores manually deleted embeddings in place.
    const healTargetChunkIds = (await chunkIdsOfVersion(prisma, alphaVersionAfterDrop)).slice(
      0,
      2
    );

    assert.equal(healTargetChunkIds.length, 2);

    await prisma.chunkEmbedding.deleteMany({
      where: {
        textChunkId: {
          in: [...healTargetChunkIds],
        },
      },
    });

    const healMetrics = await runRoamIngestion(
      prisma,
      buildIngestionConfig(exportDirectory, exportPathV2)
    );

    assert.equal(readSyncPlanNumber(healMetrics, 'chunkRebuildOwnerCount'), 0);
    assert.equal(readSyncPlanNumber(healMetrics, 'embeddingHealChunkCount'), 2);

    // Phase F: a restore drop brings page_beta back on the same record with
    // no chunk rebuilds (chunks were kept through the soft-delete).
    const restoreMetrics = await runRoamIngestion(
      prisma,
      buildIngestionConfig(exportDirectory, exportPathV3)
    );

    assert.ok(readSyncPlanNumber(restoreMetrics, 'restoredRecordCount') >= 2);
    assert.equal(readSyncPlanNumber(restoreMetrics, 'newVersionCount'), 0);
    assert.equal(readSyncPlanNumber(restoreMetrics, 'chunkRebuildOwnerCount'), 0);

    const restoredBeta = await prisma.record.findUniqueOrThrow({
      where: {
        id: initialBetaRecordId,
      },
      select: {
        deletedAt: true,
        currentVersionId: true,
      },
    });

    assert.equal(restoredBeta.deletedAt, null);
    assert.equal(restoredBeta.currentVersionId, initialBetaVersionId);

    // Phase G: chunkRefreshMode=all rebuilds every active owner.
    const refreshAllMetrics = await runRoamIngestion(
      prisma,
      buildIngestionConfig(exportDirectory, exportPathV3, {
        chunkRefreshMode: 'all',
      })
    );

    assert.ok(readSyncPlanNumber(refreshAllMetrics, 'chunkRebuildOwnerCount') > 0);
    assert.equal(readSyncPlanNumber(refreshAllMetrics, 'chunkKeptOwnerCount'), 0);
  } finally {
    await prisma.$disconnect();
    await scratchContext.drop();
    await rm(exportDirectory, {
      recursive: true,
      force: true,
    });
  }
});

const buildIngestionConfig = (
  sourceDirectoryPath: string,
  exportFilePath: string,
  overrides?: {
    readonly chunkRefreshMode?: 'changed' | 'all';
  }
): RoamIngestionConfig => ({
  sourceDirectoryPath,
  exportFilePath,
  importLabel: 'roam_incremental_it',
  batchSize: 100,
  parserVersion: 'roam_parser_v1',
  rendererVersion: 'roam_renderer_v1',
  chunking: {
    chunkingVersion: 'roam_chunking_v1',
    layers: createRoamChunkLayers(
      [...ROAM_DEFAULT_CHUNK_LAYER_KEYS, ROAM_BLOCK_CANONICAL_LAYER_KEY],
      [...TEST_WINDOW_PROFILES]
    ),
    forceRenderAllBlocks: false,
    maxEmbedDepth: 4,
    maxExpandedNodes: 1000,
    maxOutputChars: 100000,
  },
  chunkRefreshMode: overrides?.chunkRefreshMode ?? 'changed',
  vectorization: {
    vectorizationVersion: 'embedding_pipeline_v1',
    backend: {
      backendType: 'deterministic',
      modelKey: 'deterministic_hash_v1',
      dimensions: 8,
      normalizeVectors: true,
      batchSize: 32,
      concurrency: 1,
      retryMaxAttempts: 2,
      retryBaseDelayMs: 0,
    },
  },
  profile: false,
});

const runRoamIngestion = async (
  prisma: PrismaClient,
  config: RoamIngestionConfig
): Promise<Readonly<Record<string, unknown>>> => {
  const result = await runIngestion(prisma, roamIngestor, config, {
    inputPath: config.exportFilePath ?? config.sourceDirectoryPath,
    importLabel: config.importLabel,
    dryRun: false,
  });

  return result.metrics;
};

const recordIdOf = async (
  prisma: PrismaClient,
  recordTypeKey: string,
  externalId: string
): Promise<string> => {
  const record = await prisma.record.findFirstOrThrow({
    where: {
      externalId,
      recordTypeKey,
      deletedAt: null,
    },
    select: {
      id: true,
    },
  });

  return record.id;
};

const currentVersionIdOf = async (
  prisma: PrismaClient,
  recordTypeKey: string,
  externalId: string
): Promise<string> => {
  const record = await prisma.record.findFirstOrThrow({
    where: {
      externalId,
      recordTypeKey,
      deletedAt: null,
    },
    select: {
      currentVersionId: true,
    },
  });

  if (record.currentVersionId === null) {
    throw new Error(`Record "${externalId}" has no current version.`);
  }

  return record.currentVersionId;
};

const chunkIdsOfVersion = async (
  prisma: PrismaClient,
  recordVersionId: string
): Promise<readonly string[]> => {
  const chunks = await prisma.textChunk.findMany({
    where: {
      recordVersionId,
    },
    orderBy: [
      {
        chunkTypeKey: 'asc',
      },
      {
        profileKey: 'asc',
      },
      {
        chunkIndex: 'asc',
      },
    ],
    select: {
      id: true,
    },
  });

  return chunks.map((chunk) => chunk.id);
};

const chunkTextsOfVersion = async (
  prisma: PrismaClient,
  recordVersionId: string
): Promise<readonly string[]> => {
  const chunks = await prisma.textChunk.findMany({
    where: {
      recordVersionId,
    },
    select: {
      text: true,
    },
  });

  return chunks.map((chunk) => chunk.text);
};

const readNumber = (metrics: Readonly<Record<string, unknown>>, key: string): number => {
  const value = metrics[key];

  if (typeof value !== 'number') {
    throw new Error(`Expected numeric metric "${key}", got ${String(value)}.`);
  }

  return value;
};

const readSyncPlanNumber = (
  metrics: Readonly<Record<string, unknown>>,
  key: string
): number => {
  const syncPlan = metrics.syncPlan;

  if (syncPlan === null || typeof syncPlan !== 'object' || Array.isArray(syncPlan)) {
    throw new Error('Expected syncPlan metrics object.');
  }

  return readNumber(syncPlan as Readonly<Record<string, unknown>>, key);
};
