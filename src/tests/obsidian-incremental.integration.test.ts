import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import { cp, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { runIngestion } from '../ingestion/core/run-ingestion';
import { obsidianIngestor } from '../ingestion/obsidian/ingester';
import {
  OBSIDIAN_DEFAULT_CHUNK_LAYER_KEYS,
  createObsidianChunkLayers,
} from '../ingestion/obsidian/layers';
import { ObsidianIngestionConfig } from '../ingestion/obsidian/types';
import { createScratchDatabaseContext } from './support/scratch-database';

// The default profile drops windows under 40 tokens, which would swallow the
// deliberately tiny fixture notes; tests window with fixture-sized profiles.
const TEST_WINDOW_PROFILES = [
  {
    profileKey: 'window_48_16',
    targetTokenCount: 48,
    overlapTokenCount: 16,
    minimumTokenCount: 1,
  },
] as const;

const SCRATCH_DATABASE_NAME = 'exomem_test_obsidian_incremental';

void test('Obsidian incremental ingestion converges a live database across edit, add, rename, heal, and model-swap cycles', async (t) => {
  const scratchContext = createScratchDatabaseContext(SCRATCH_DATABASE_NAME);
  const provisioned = await scratchContext.provision();

  if (provisioned.kind === 'skip') {
    t.skip(provisioned.reason);

    return;
  }

  const vaultPath = await mkdtemp(join(tmpdir(), 'exomem-obsidian-incremental-'));
  const prisma = scratchContext.createClient();

  try {
    await cp(resolve(process.cwd(), 'src/tests/fixtures/obsidian-vault'), vaultPath, {
      recursive: true,
    });
    await writeFile(
      join(vaultPath, 'Rename Me.md'),
      '---\ntitle: Rename Me\ncreated: 2024-02-01\n---\n\nRenamable content pointing at [[Project Alpha]].\n'
    );

    const config = buildIngestionConfig(vaultPath);

    // Phase A: initial import degenerates to a full import on an empty source.
    const initialMetrics = await runObsidianIngestion(prisma, config);

    assert.equal(readSyncPlanNumber(initialMetrics, 'unchangedRecordCount'), 0);
    assert.equal(readSyncPlanNumber(initialMetrics, 'chunkKeptOwnerCount'), 0);
    assert.ok(readNumber(initialMetrics, 'chunkCount') > 0);
    assert.equal(
      readNumber(initialMetrics, 'embeddingCount'),
      readNumber(initialMetrics, 'chunkCount')
    );

    const initialTotalChunkCount = await prisma.textChunk.count();
    const initialHomeVersionId = await currentVersionIdOf(prisma, 'Home');
    const initialAlphaVersionId = await currentVersionIdOf(prisma, 'Project Alpha');
    const initialHomeChunkIds = await chunkIdsOfVersion(prisma, initialHomeVersionId);
    const initialRenameMeRecordId = await recordIdOf(prisma, 'Rename Me');

    assert.ok(initialHomeChunkIds.length > 0);

    // Phase B: an immediate re-run must be a byte-level no-op.
    const noopMetrics = await runObsidianIngestion(prisma, config);

    assert.equal(readSyncPlanNumber(noopMetrics, 'newFileCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'changedFileCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'createdRecordCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'updatedRecordCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'newVersionCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'chunkRebuildOwnerCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'embeddingHealChunkCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'relationDeleteCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'rawMarkdownItemsWrittenCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'rawAttachmentItemsWrittenCount'), 0);
    assert.equal(readNumber(noopMetrics, 'chunkCount'), 0);
    assert.equal(readNumber(noopMetrics, 'embeddingCount'), 0);
    assert.equal(readNumber(noopMetrics, 'staleRecordCount'), 0);
    assert.deepEqual(
      await chunkIdsOfVersion(prisma, initialHomeVersionId),
      initialHomeChunkIds
    );

    // Phase C: edit the embedded block target, add a note, and rename a note.
    await writeFile(
      join(vaultPath, 'Project Alpha.md'),
      [
        '---',
        'title: Project Alpha',
        'aliases:',
        '  - Alpha',
        'created: 2024-01-03',
        '---',
        '',
        '# Project Alpha',
        '',
        'Key duplicated insight, now refined. ^alpha-block',
        '',
        '## Decisions',
        '',
        '- [ ] Follow up with [[Home]]',
        '',
      ].join('\n')
    );
    await writeFile(
      join(vaultPath, 'Brand New.md'),
      '---\ntitle: Brand New\ncreated: 2026-07-01\n---\n\nFresh note linking [[Home]].\n'
    );
    await rename(join(vaultPath, 'Rename Me.md'), join(vaultPath, 'Renamed.md'));

    const mutationMetrics = await runObsidianIngestion(prisma, config);

    assert.equal(readSyncPlanNumber(mutationMetrics, 'newFileCount'), 2);
    assert.equal(readSyncPlanNumber(mutationMetrics, 'changedFileCount'), 1);
    assert.equal(readSyncPlanNumber(mutationMetrics, 'deletedNoteCount'), 1);
    assert.ok(readSyncPlanNumber(mutationMetrics, 'relationDeleteCount') >= 1);
    assert.ok(readNumber(mutationMetrics, 'staleRecordCount') >= 1);

    // The edited block target gives Project Alpha a new version and cleans up
    // the superseded version's chunks.
    const mutatedAlphaVersionId = await currentVersionIdOf(prisma, 'Project Alpha');

    assert.notEqual(mutatedAlphaVersionId, initialAlphaVersionId);
    assert.deepEqual(await chunkIdsOfVersion(prisma, initialAlphaVersionId), []);
    assert.ok((await chunkIdsOfVersion(prisma, mutatedAlphaVersionId)).length > 0);

    // Home.md was untouched: same version, but its rendered chunks embed the
    // edited block text, so they must have been rebuilt in place.
    const mutatedHomeVersionId = await currentVersionIdOf(prisma, 'Home');
    const mutatedHomeChunkIds = await chunkIdsOfVersion(prisma, mutatedHomeVersionId);

    assert.equal(mutatedHomeVersionId, initialHomeVersionId);
    assert.ok(mutatedHomeChunkIds.length > 0);
    assert.equal(
      mutatedHomeChunkIds.filter((chunkId) => initialHomeChunkIds.includes(chunkId)).length,
      0
    );

    const homeChunkTexts = await chunkTextsOfVersion(prisma, mutatedHomeVersionId);

    assert.ok(homeChunkTexts.some((text) => text.includes('now refined')));

    // Rename produced a soft-deleted old record plus a fresh new one, and the
    // old record's outgoing relations were reconciled away.
    const renamedRecordId = await recordIdOf(prisma, 'Renamed');
    const staleRenameMe = await prisma.record.findFirstOrThrow({
      where: {
        externalId: 'Rename Me',
        recordTypeKey: 'note_page',
      },
      select: {
        id: true,
        deletedAt: true,
      },
    });

    assert.ok(renamedRecordId.length > 0);
    assert.equal(staleRenameMe.id, initialRenameMeRecordId);
    assert.notEqual(staleRenameMe.deletedAt, null);
    assert.equal(
      await prisma.recordRelation.count({
        where: {
          fromRecordId: staleRenameMe.id,
        },
      }),
      0
    );

    // Phase D: convergence — the next run is a no-op again.
    const convergedMetrics = await runObsidianIngestion(prisma, config);

    assert.equal(readSyncPlanNumber(convergedMetrics, 'chunkRebuildOwnerCount'), 0);
    assert.equal(readSyncPlanNumber(convergedMetrics, 'newVersionCount'), 0);
    assert.equal(readNumber(convergedMetrics, 'embeddingCount'), 0);
    assert.equal(readNumber(convergedMetrics, 'staleRecordCount'), 0);

    // Phase E: embedding heal — manually removed embeddings are re-created
    // without rebuilding chunk rows.
    const healTargetChunkIds = (await chunkIdsOfVersion(prisma, mutatedHomeVersionId)).slice(0, 2);

    assert.equal(healTargetChunkIds.length, 2);

    await prisma.chunkEmbedding.deleteMany({
      where: {
        textChunkId: {
          in: [...healTargetChunkIds],
        },
      },
    });

    const healMetrics = await runObsidianIngestion(prisma, config);

    assert.equal(readSyncPlanNumber(healMetrics, 'chunkRebuildOwnerCount'), 0);
    assert.equal(readSyncPlanNumber(healMetrics, 'embeddingHealChunkCount'), 2);
    assert.deepEqual(await chunkIdsOfVersion(prisma, mutatedHomeVersionId), mutatedHomeChunkIds);
    assert.equal(
      await prisma.chunkEmbedding.count({
        where: {
          textChunkId: {
            in: [...healTargetChunkIds],
          },
        },
      }),
      2
    );

    // Phase F: embedding model swap — every chunk owned by an active record's
    // current version gains embeddings for the new model through the heal
    // path, with zero chunk rebuilds. Chunks of the soft-deleted "Rename Me"
    // record are intentionally out of sync scope until a restore.
    const allChunkCount = await prisma.textChunk.count();
    const activeChunkCount = await countActiveRecordChunks(prisma);

    assert.ok(activeChunkCount < allChunkCount);

    const swappedModelMetrics = await runObsidianIngestion(
      prisma,
      buildIngestionConfig(vaultPath, {
        embeddingModelKey: 'deterministic_hash_v2',
      })
    );

    assert.equal(readSyncPlanNumber(swappedModelMetrics, 'chunkRebuildOwnerCount'), 0);
    assert.equal(
      readSyncPlanNumber(swappedModelMetrics, 'embeddingHealChunkCount'),
      activeChunkCount
    );
    assert.equal(
      await prisma.chunkEmbedding.count({
        where: {
          modelKey: 'deterministic_hash_v2',
        },
      }),
      activeChunkCount
    );
    assert.equal(await prisma.textChunk.count(), allChunkCount);

    // Phase G: chunkRefreshMode=all forces a full rebuild of active owners.
    const refreshAllMetrics = await runObsidianIngestion(
      prisma,
      buildIngestionConfig(vaultPath, {
        chunkRefreshMode: 'all',
      })
    );

    assert.ok(readSyncPlanNumber(refreshAllMetrics, 'chunkRebuildOwnerCount') > 0);
    assert.equal(readSyncPlanNumber(refreshAllMetrics, 'chunkKeptOwnerCount'), 0);
    assert.equal(
      readNumber(refreshAllMetrics, 'chunkCount'),
      await countActiveRecordChunks(prisma)
    );
    assert.ok((await prisma.textChunk.count()) >= initialTotalChunkCount);
  } finally {
    await prisma.$disconnect();
    await scratchContext.drop();
    await rm(vaultPath, {
      recursive: true,
      force: true,
    });
  }
});

const buildIngestionConfig = (
  vaultPath: string,
  overrides?: {
    readonly chunkRefreshMode?: 'changed' | 'all';
    readonly embeddingModelKey?: string;
  }
): ObsidianIngestionConfig => ({
  vaultPath,
  vaultKey: 'exomem-incremental-it',
  importLabel: 'obsidian_incremental_it',
  includeGlobs: ['**/*'],
  excludeGlobs: [],
  honorObsidianIgnoreFilters: true,
  includeLlmWiki: false,
  llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
  includeAttachments: true,
  includeUnreferencedAttachments: false,
  batchSize: 100,
  parserVersion: 'obsidian_parser_v4',
  rendererVersion: 'obsidian_renderer_v5',
  localTimezone: 'Europe/Helsinki',
  failOnFileChangeDuringRead: true,
  chunkRefreshMode: overrides?.chunkRefreshMode ?? 'changed',
  chunking: {
    chunkingVersion: 'obsidian_chunking_v2',
    layers: createObsidianChunkLayers([...OBSIDIAN_DEFAULT_CHUNK_LAYER_KEYS], [
      ...TEST_WINDOW_PROFILES,
    ]),
    maxEmbedDepth: 4,
    maxExpandedNodes: 1000,
    maxOutputChars: 100000,
  },
  vectorization: {
    vectorizationVersion: 'embedding_pipeline_v1',
    backend: {
      backendType: 'deterministic',
      modelKey: overrides?.embeddingModelKey ?? 'deterministic_hash_v1',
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

const runObsidianIngestion = async (
  prisma: PrismaClient,
  config: ObsidianIngestionConfig
): Promise<Readonly<Record<string, unknown>>> => {
  const result = await runIngestion(prisma, obsidianIngestor, config, {
    inputPath: config.vaultPath,
    importLabel: config.importLabel,
    dryRun: false,
  });

  return result.metrics;
};

const recordIdOf = async (prisma: PrismaClient, externalId: string): Promise<string> => {
  const record = await prisma.record.findFirstOrThrow({
    where: {
      externalId,
      recordTypeKey: 'note_page',
      deletedAt: null,
    },
    select: {
      id: true,
    },
  });

  return record.id;
};

const currentVersionIdOf = async (prisma: PrismaClient, externalId: string): Promise<string> => {
  const record = await prisma.record.findFirstOrThrow({
    where: {
      externalId,
      recordTypeKey: 'note_page',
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

const countActiveRecordChunks = async (prisma: PrismaClient): Promise<number> =>
  prisma.textChunk.count({
    where: {
      recordVersion: {
        currentForRecord: {
          is: {
            deletedAt: null,
          },
        },
      },
    },
  });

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
