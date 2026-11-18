import { PipelineStatus } from '@prisma/client';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  createDocumentChunkLayers,
  createMessengerChunkLayers,
} from '../ingestion/chunking';
import { createEstimatedTokenCounter } from '../ingestion/chunking/token-counters';
import {
  discoverTwitterArchive,
  loadTwitterArchive,
} from '../ingestion/twitter/archive';
import {
  persistTwitterImportBundle,
} from '../ingestion/twitter/persistence';
import { TwitterImportBundle } from '../ingestion/twitter/types';
import {
  transformTwitterArchive,
} from '../ingestion/twitter/transform';
import { createVectorizationFromConfig } from '../ingestion/vectorization/config';
import { VectorizationService } from '../ingestion/vectorization/types';
import { createGetService } from '../query/get-service';
import {
  cleanupTwitterSource,
  countTwitterRows,
} from '../scripts/db-cleanup-twitter';
import {
  createTwitterFixtureArchive,
  TWITTER_FIXTURE,
} from './fixtures/twitter/archive-fixture';
import { createScratchDatabaseContext } from './support/scratch-database';

const scratchContext = createScratchDatabaseContext(
  'exomem_test_twitter_persistence',
);
const prisma = scratchContext.createClient();

test.before(async () => {
  await scratchContext.provisionOrThrow();
});

test.after(async () => {
  await prisma.$disconnect();
  await scratchContext.drop();
});
const CHUNK_REPAIR_SOURCE_KEY = 'twitter_fixture_test_chunk_repair';
const METADATA_SIGNATURE_SOURCE_KEY = 'twitter_fixture_test_metadata_signature';
const PERSISTENCE_SOURCE_KEY = 'twitter_fixture_test_persistence';
const RECYCLED_USERNAME_SOURCE_KEY = 'twitter_fixture_test_recycled_username';
const PLACEHOLDER_ENRICHMENT_SOURCE_KEY = 'twitter_fixture_test_placeholder_enrichment';
const PARTIAL_RETRY_SOURCE_KEY = 'twitter_fixture_test_partial_retry';
const SPARSE_REINGEST_SOURCE_KEY = 'twitter_fixture_test_sparse_reingest';

void test('twitter persistence is idempotent, invalidates parser changes, reconciles reply relations, and cleans orphan people', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'exomem-twitter-persist-'));

  try {
    await resetFixtureSource(PERSISTENCE_SOURCE_KEY);

    const fixture = await createTwitterFixtureArchive({
      temporaryDirectory,
    });
    const archive = await discoverTwitterArchive(
      fixture.sourceDirectoryPath,
      fixture.archivePath,
    );
    const loadedArchive = await loadTwitterArchive(archive);
    const bundle = transformTwitterArchive(loadedArchive);
    const source = await createFixtureSource(PERSISTENCE_SOURCE_KEY);
    const vectorizationService = createTestVectorizationService();

    const firstMetrics = await persistBundle({
      sourceId: source.id,
      bundle,
      suffix: 'first',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });
    const firstVersionCount = await prisma.recordVersion.count({
      where: {
        record: {
          sourceId: source.id,
        },
      },
    });

    assert.equal(firstMetrics.createdVersionCount, bundle.records.length);
    assert.equal(firstMetrics.mediaAssetCount, 2);
    assert.ok(firstMetrics.chunkCount > 0);
    assert.ok(firstMetrics.embeddingCount > 0);
    assert.equal(
      await countReplyRelations(source.id),
      1,
    );

    const secondMetrics = await persistBundle({
      sourceId: source.id,
      bundle,
      suffix: 'second',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });
    const secondVersionCount = await prisma.recordVersion.count({
      where: {
        record: {
          sourceId: source.id,
        },
      },
    });

    assert.equal(secondMetrics.createdVersionCount, 0);
    assert.equal(secondMetrics.reusedVersionCount, bundle.records.length);
    assert.equal(secondVersionCount, firstVersionCount);
    assert.equal(secondMetrics.chunkCount, 0);
    assert.equal(secondMetrics.embeddingCount, 0);
    assert.equal(secondMetrics.rawItemCount, 0);
    assert.equal(secondMetrics.syncPlan.updatedRecordCount, 0);
    assert.equal(secondMetrics.syncPlan.chunkRebuildOwnerCount, 0);

    const thirdMetrics = await persistBundle({
      sourceId: source.id,
      bundle,
      suffix: 'third',
      parserVersion: 'twitter_parser_v2',
      vectorizationService,
    });
    const thirdVersionCount = await prisma.recordVersion.count({
      where: {
        record: {
          sourceId: source.id,
        },
      },
    });

    assert.equal(thirdMetrics.createdVersionCount, bundle.records.length);
    assert.equal(thirdVersionCount, firstVersionCount + bundle.records.length);

    const byType = await prisma.record.groupBy({
      by: ['recordTypeKey'],
      where: {
        sourceId: source.id,
      },
      _count: {
        _all: true,
      },
    });
    const countByType = byType.reduce<Record<string, number>>(
      (accumulator, row) => ({
        ...accumulator,
        [row.recordTypeKey]: row._count._all,
      }),
      {},
    );

    assert.deepEqual(countByType, {
      twitter_dm_event: 4,
      twitter_dm_message: 3,
      twitter_dm_transcript: 2,
      twitter_like: 1,
      twitter_note_tweet: 1,
      twitter_tweet: 2,
    });

    const tweetRecord = await prisma.record.findUnique({
      where: {
        sourceId_recordTypeKey_externalId: {
          sourceId: source.id,
          recordTypeKey: 'twitter_tweet',
          externalId: TWITTER_FIXTURE.tweetWithMediaId,
        },
      },
      select: {
        id: true,
      },
    });
    const transcriptRecord = await prisma.record.findUnique({
      where: {
        sourceId_recordTypeKey_externalId: {
          sourceId: source.id,
          recordTypeKey: 'twitter_dm_transcript',
          externalId: `dm_transcript:${TWITTER_FIXTURE.directConversationId}`,
        },
      },
      select: {
        id: true,
      },
    });

    if (tweetRecord === null || transcriptRecord === null) {
      throw new Error('Expected Twitter fixture records were not persisted.');
    }

    const getService = createGetService({
      prisma,
    });
    const tweetRead = await getService({
      target: {
        ref: {
          id: tweetRecord.id,
        },
      },
      textView: 'rendered',
      format: 'both',
      include: {
        assets: true,
      },
    });
    const transcriptRead = await getService({
      target: {
        ref: {
          id: transcriptRecord.id,
        },
      },
      textView: 'rendered',
      format: 'both',
      include: {
        participants: true,
      },
    });

    const tweetAssets = tweetRead.related?.assets ?? [];

    assert.equal(tweetAssets.length, 1);
    assert.match(tweetAssets[0]?.uri ?? '', /^exomem:\/\/asset\//u);
    assert.match(tweetAssets[0]?.thumbnailUri ?? '', /variant=thumbnail$/u, 'zip-stored tweet images get a thumbnail URI');
    assert.ok(
      transcriptRead.sections !== undefined &&
        transcriptRead.sections.length > 0,
    );
    assert.match(transcriptRead.text ?? '', /Primary User:/u);
    assert.match(transcriptRead.text ?? '', /Buddy Example:/u);

    const bundleWithoutReplyTarget: TwitterImportBundle = {
      ...bundle,
      records: bundle.records.filter(
        (record) =>
          !(
            record.recordTypeKey === 'twitter_tweet' &&
            record.externalId === TWITTER_FIXTURE.tweetWithMediaId
          ),
      ),
    };

    const fourthMetrics = await persistBundle({
      sourceId: source.id,
      bundle: bundleWithoutReplyTarget,
      suffix: 'fourth',
      parserVersion: 'twitter_parser_v2',
      vectorizationService,
    });

    // Additive contract: an archive that lost an earlier-seen tweet neither
    // deletes the record nor the reply edge that now resolves to the stored
    // record.
    assert.equal(fourthMetrics.createdVersionCount, 0);
    assert.equal(fourthMetrics.syncPlan.staleRecordCount, 0);
    assert.equal(
      await countReplyRelations(source.id),
      1,
    );

    const survivingTweet = await prisma.record.findUnique({
      where: {
        sourceId_recordTypeKey_externalId: {
          sourceId: source.id,
          recordTypeKey: 'twitter_tweet',
          externalId: TWITTER_FIXTURE.tweetWithMediaId,
        },
      },
      select: {
        deletedAt: true,
      },
    });

    assert.notEqual(survivingTweet, null);
    assert.equal(survivingTweet?.deletedAt, null);

    const countsBeforeCleanup = await countTwitterRows(prisma, source.id);
    const trackedPersonIds = Array.from(
      new Set(
        (
          await prisma.personIdentity.findMany({
            where: {
              sourceId: source.id,
            },
            select: {
              personId: true,
            },
          })
        ).map((identity) => identity.personId),
      ),
    );

    assert.equal(countsBeforeCleanup.records, bundle.records.length);
    assert.equal(countsBeforeCleanup.media_assets, 2);
    assert.ok(trackedPersonIds.length > 0);

    await cleanupTwitterSource(prisma, source.id);

    const countsAfterCleanup = await countTwitterRows(prisma, source.id);

    assert.deepEqual(countsAfterCleanup, {
      records: 0,
      collections: 0,
      person_identities: 0,
      media_assets: 0,
      import_batches: 0,
    });
    assert.equal(
      await prisma.person.count({
        where: {
          id: {
            in: trackedPersonIds,
          },
        },
      }),
      0,
    );

    await prisma.source.delete({
      where: {
        id: source.id,
      },
    });
  } finally {
    await resetFixtureSource(PERSISTENCE_SOURCE_KEY);
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
    });
  }
});

void test('twitter persistence repairs reused versions with incomplete chunks or embeddings', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'exomem-twitter-chunk-repair-'));

  try {
    await resetFixtureSource(CHUNK_REPAIR_SOURCE_KEY);

    const fixture = await createTwitterFixtureArchive({
      temporaryDirectory,
    });
    const archive = await discoverTwitterArchive(
      fixture.sourceDirectoryPath,
      fixture.archivePath,
    );
    const loadedArchive = await loadTwitterArchive(archive);
    const bundle = transformTwitterArchive(loadedArchive);
    const source = await createFixtureSource(CHUNK_REPAIR_SOURCE_KEY);
    const vectorizationService = createTestVectorizationService();

    await persistBundle({
      sourceId: source.id,
      bundle,
      suffix: 'initial',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });

    const tweetRecord = await prisma.record.findUnique({
      where: {
        sourceId_recordTypeKey_externalId: {
          sourceId: source.id,
          recordTypeKey: 'twitter_tweet',
          externalId: TWITTER_FIXTURE.tweetWithMediaId,
        },
      },
      select: {
        currentVersionId: true,
      },
    });
    const transcriptRecord = await prisma.record.findUnique({
      where: {
        sourceId_recordTypeKey_externalId: {
          sourceId: source.id,
          recordTypeKey: 'twitter_dm_transcript',
          externalId: `dm_transcript:${TWITTER_FIXTURE.directConversationId}`,
        },
      },
      select: {
        currentVersionId: true,
      },
    });

    if (
      tweetRecord === null ||
      transcriptRecord === null ||
      tweetRecord.currentVersionId === null ||
      transcriptRecord.currentVersionId === null
    ) {
      throw new Error('Expected Twitter fixture records to have current versions.');
    }

    const baselineTweetState = await readChunkPersistenceState(
      tweetRecord.currentVersionId,
      vectorizationService.provider.modelKey,
    );
    const baselineTranscriptState = await readChunkPersistenceState(
      transcriptRecord.currentVersionId,
      vectorizationService.provider.modelKey,
    );
    const tweetChunkIds = (
      await prisma.textChunk.findMany({
        where: {
          recordVersionId: tweetRecord.currentVersionId,
        },
        select: {
          id: true,
        },
      })
    ).map((chunk) => chunk.id);
    const transcriptChunk = await prisma.textChunk.findFirst({
      where: {
        recordVersionId: transcriptRecord.currentVersionId,
      },
      orderBy: {
        chunkIndex: 'asc',
      },
      select: {
        id: true,
      },
    });

    if (transcriptChunk === null) {
      throw new Error('Expected transcript chunks to exist for repair test.');
    }

    assert.ok(baselineTweetState.chunkCount > 0);
    assert.equal(baselineTweetState.chunkCount, baselineTweetState.embeddedChunkCount);
    assert.ok(baselineTranscriptState.chunkCount > 0);
    assert.equal(
      baselineTranscriptState.chunkCount,
      baselineTranscriptState.embeddedChunkCount,
    );

    await prisma.chunkEmbedding.deleteMany({
      where: {
        textChunkId: {
          in: tweetChunkIds,
        },
      },
    });
    await prisma.textChunk.delete({
      where: {
        id: transcriptChunk.id,
      },
    });

    const repairMetrics = await persistBundle({
      sourceId: source.id,
      bundle,
      suffix: 'repair',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });

    assert.equal(repairMetrics.createdVersionCount, 0);
    assert.equal(repairMetrics.reusedVersionCount, bundle.records.length);
    assert.deepEqual(
      await readChunkPersistenceState(
        tweetRecord.currentVersionId,
        vectorizationService.provider.modelKey,
      ),
      baselineTweetState,
    );
    assert.deepEqual(
      await readChunkPersistenceState(
        transcriptRecord.currentVersionId,
        vectorizationService.provider.modelKey,
      ),
      baselineTranscriptState,
    );

    await cleanupTwitterSource(prisma, source.id);
    await prisma.source.delete({
      where: {
        id: source.id,
      },
    });
  } finally {
    await resetFixtureSource(CHUNK_REPAIR_SOURCE_KEY);
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
    });
  }
});

void test('twitter persistence creates a new version when only version metadata changes', async () => {
  try {
    await resetFixtureSource(METADATA_SIGNATURE_SOURCE_KEY);

    const source = await createFixtureSource(METADATA_SIGNATURE_SOURCE_KEY);
    const vectorizationService = createTestVectorizationService();
    const identity = {
      stableKey: 'account:1000',
      externalId: '1000',
      accountId: '1000',
      username: 'fixture_user',
      displayName: 'Fixture User',
      profileUrl: 'https://twitter.com/fixture_user',
      isPrimaryUser: true,
      metadata: {},
    } as const;
    const firstBundle = createEmptyTwitterBundle(
      [identity],
      [
        createFixtureTweetRecord({
          metadata: {
            edit_info: {
              editsRemaining: '5',
            },
          },
        }),
      ],
    );
    const secondBundle = createEmptyTwitterBundle(
      [identity],
      [
        createFixtureTweetRecord({
          metadata: {
            edit_info: {
              editsRemaining: '4',
            },
          },
        }),
      ],
    );

    const firstMetrics = await persistBundle({
      sourceId: source.id,
      bundle: firstBundle,
      suffix: 'metadata-first',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });
    const secondMetrics = await persistBundle({
      sourceId: source.id,
      bundle: secondBundle,
      suffix: 'metadata-second',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });

    assert.equal(firstMetrics.createdVersionCount, 1);
    assert.equal(secondMetrics.createdVersionCount, 1);
    assert.equal(secondMetrics.reusedVersionCount, 0);
    assert.equal(
      await prisma.recordVersion.count({
        where: {
          record: {
            sourceId: source.id,
          },
        },
      }),
      2,
    );

    await cleanupTwitterSource(prisma, source.id);
    await prisma.source.delete({
      where: {
        id: source.id,
      },
    });
  } finally {
    await resetFixtureSource(METADATA_SIGNATURE_SOURCE_KEY);
  }
});

void test('twitter persistence allocates new record versions from max stored version after partial ingests', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'exomem-twitter-partial-retry-'));

  try {
    await resetFixtureSource(PARTIAL_RETRY_SOURCE_KEY);

    const fixture = await createTwitterFixtureArchive({
      temporaryDirectory,
    });
    const archive = await discoverTwitterArchive(
      fixture.sourceDirectoryPath,
      fixture.archivePath,
    );
    const loadedArchive = await loadTwitterArchive(archive);
    const bundle = transformTwitterArchive(loadedArchive);
    const source = await createFixtureSource(PARTIAL_RETRY_SOURCE_KEY);
    const vectorizationService = createTestVectorizationService();

    await persistBundle({
      sourceId: source.id,
      bundle,
      suffix: 'initial',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });

    const record = await prisma.record.findUnique({
      where: {
        sourceId_recordTypeKey_externalId: {
          sourceId: source.id,
          recordTypeKey: 'twitter_tweet',
          externalId: TWITTER_FIXTURE.tweetWithMediaId,
        },
      },
      select: {
        id: true,
        currentVersion: {
          select: {
            version: true,
            title: true,
            bodyText: true,
            languageCode: true,
            startAt: true,
            endAt: true,
            metadata: true,
          },
        },
      },
    });

    if (record === null || record.currentVersion === null) {
      throw new Error('Expected Twitter fixture record to have a current version.');
    }

    const orphanScaffold = await createIngestionScaffold(source.id, 'partial-retry-orphan');

    await prisma.recordVersion.create({
      data: {
        id: randomUUID(),
        recordId: record.id,
        version: record.currentVersion.version + 1,
        ingestionRunId: orphanScaffold.ingestionRunId,
        title: record.currentVersion.title,
        bodyText: record.currentVersion.bodyText,
        languageCode: record.currentVersion.languageCode,
        startAt: record.currentVersion.startAt,
        endAt: record.currentVersion.endAt,
        metadata:
          record.currentVersion.metadata === null
            ? undefined
            : record.currentVersion.metadata,
      },
    });

    await persistBundle({
      sourceId: source.id,
      bundle,
      suffix: 'retry',
      parserVersion: 'twitter_parser_v2',
      vectorizationService,
    });

    const versions = await prisma.recordVersion.findMany({
      where: {
        recordId: record.id,
      },
      orderBy: {
        version: 'asc',
      },
      select: {
        version: true,
      },
    });

    assert.deepEqual(
      versions.map((version) => version.version),
      [1, 2, 3],
    );

    await cleanupTwitterSource(prisma, source.id);
    await prisma.source.delete({
      where: {
        id: source.id,
      },
    });
  } finally {
    await resetFixtureSource(PARTIAL_RETRY_SOURCE_KEY);
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
    });
  }
});

void test('twitter persistence does not merge recycled usernames across distinct account ids', async () => {
  try {
    await resetFixtureSource(RECYCLED_USERNAME_SOURCE_KEY);

    const source = await createFixtureSource(RECYCLED_USERNAME_SOURCE_KEY);
    const vectorizationService = createTestVectorizationService();

    await persistBundle({
      sourceId: source.id,
      bundle: createEmptyTwitterBundle([
        {
          stableKey: 'account:100',
          externalId: '100',
          accountId: '100',
          username: 'recycled_handle',
          displayName: 'First Account',
          profileUrl: 'https://twitter.com/recycled_handle',
          isPrimaryUser: false,
          metadata: {
            fixture: 'first_account',
          },
        },
      ]),
      suffix: 'identity-first',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });

    await persistBundle({
      sourceId: source.id,
      bundle: createEmptyTwitterBundle([
        {
          stableKey: 'account:200',
          externalId: '200',
          accountId: '200',
          username: 'recycled_handle',
          displayName: 'Second Account',
          profileUrl: 'https://twitter.com/recycled_handle',
          isPrimaryUser: false,
          metadata: {
            fixture: 'second_account',
          },
        },
      ]),
      suffix: 'identity-second',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });

    const identities = await prisma.personIdentity.findMany({
      where: {
        sourceId: source.id,
      },
      orderBy: {
        externalId: 'asc',
      },
      select: {
        externalId: true,
        username: true,
        personId: true,
      },
    });

    assert.deepEqual(
      identities.map((identity) => identity.externalId),
      ['100', '200'],
    );
    assert.deepEqual(
      identities.map((identity) => identity.username),
      ['recycled_handle', 'recycled_handle'],
    );
    assert.equal(
      new Set(identities.map((identity) => identity.personId)).size,
      2,
    );

    await cleanupTwitterSource(prisma, source.id);
    await prisma.source.delete({
      where: {
        id: source.id,
      },
    });
  } finally {
    await resetFixtureSource(RECYCLED_USERNAME_SOURCE_KEY);
  }
});

void test('twitter persistence upgrades username placeholders when account ids arrive later', async () => {
  try {
    await resetFixtureSource(PLACEHOLDER_ENRICHMENT_SOURCE_KEY);

    const source = await createFixtureSource(PLACEHOLDER_ENRICHMENT_SOURCE_KEY);
    const vectorizationService = createTestVectorizationService();

    await persistBundle({
      sourceId: source.id,
      bundle: createEmptyTwitterBundle([
        {
          stableKey: 'username:buddy_placeholder',
          externalId: 'username:buddy_placeholder',
          username: 'buddy_placeholder',
          displayName: '@buddy_placeholder',
          profileUrl: 'https://twitter.com/buddy_placeholder',
          isPrimaryUser: false,
          metadata: {
            fixture: 'placeholder_identity',
          },
        },
      ]),
      suffix: 'placeholder',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });

    await persistBundle({
      sourceId: source.id,
      bundle: createEmptyTwitterBundle([
        {
          stableKey: 'account:2000',
          externalId: '2000',
          accountId: '2000',
          username: 'buddy_placeholder',
          displayName: 'Buddy Example',
          profileUrl: 'https://twitter.com/buddy_placeholder',
          isPrimaryUser: false,
          metadata: {
            fixture: 'enriched_identity',
          },
        },
      ]),
      suffix: 'enriched',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });

    const identities = await prisma.personIdentity.findMany({
      where: {
        sourceId: source.id,
      },
      select: {
        externalId: true,
        username: true,
        displayName: true,
        personId: true,
      },
    });

    assert.equal(identities.length, 1);
    const upgradedIdentity = identities[0];

    assert.equal(upgradedIdentity.externalId, '2000');
    assert.equal(upgradedIdentity.username, 'buddy_placeholder');
    assert.equal(upgradedIdentity.displayName, 'Buddy Example');
    assert.equal(
      await prisma.person.count({
        where: {
          id: upgradedIdentity.personId,
        },
      }),
      1,
    );
    assert.equal(
      (
        await prisma.person.findUnique({
          where: {
            id: upgradedIdentity.personId,
          },
          select: {
            displayName: true,
          },
        })
      )?.displayName,
      'Buddy Example',
    );

    await cleanupTwitterSource(prisma, source.id);
    await prisma.source.delete({
      where: {
        id: source.id,
      },
    });
  } finally {
    await resetFixtureSource(PLACEHOLDER_ENRICHMENT_SOURCE_KEY);
  }
});

void test('twitter persistence keeps richer person names on sparse re-ingests', async () => {
  try {
    await resetFixtureSource(SPARSE_REINGEST_SOURCE_KEY);

    const source = await createFixtureSource(SPARSE_REINGEST_SOURCE_KEY);
    const vectorizationService = createTestVectorizationService();

    await persistBundle({
      sourceId: source.id,
      bundle: createEmptyTwitterBundle([
        {
          stableKey: 'account:3000',
          externalId: '3000',
          accountId: '3000',
          username: 'buddy_sparse',
          displayName: 'Buddy Example',
          profileUrl: 'https://twitter.com/buddy_sparse',
          isPrimaryUser: false,
          metadata: {
            fixture: 'rich_identity',
          },
        },
      ]),
      suffix: 'rich',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });

    await persistBundle({
      sourceId: source.id,
      bundle: createEmptyTwitterBundle([
        {
          stableKey: 'account:3000',
          externalId: '3000',
          accountId: '3000',
          isPrimaryUser: false,
          metadata: {
            fixture: 'sparse_identity',
          },
        },
      ]),
      suffix: 'sparse',
      parserVersion: 'twitter_parser_v1',
      vectorizationService,
    });

    const identity = await prisma.personIdentity.findUnique({
      where: {
        sourceId_externalId: {
          sourceId: source.id,
          externalId: '3000',
        },
      },
      select: {
        displayName: true,
        personId: true,
      },
    });

    if (identity === null) {
      throw new Error('Expected sparse re-ingest identity to exist.');
    }

    assert.equal(identity.displayName, 'Buddy Example');
    assert.equal(
      (
        await prisma.person.findUnique({
          where: {
            id: identity.personId,
          },
          select: {
            displayName: true,
          },
        })
      )?.displayName,
      'Buddy Example',
    );

    await cleanupTwitterSource(prisma, source.id);
    await prisma.source.delete({
      where: {
        id: source.id,
      },
    });
  } finally {
    await resetFixtureSource(SPARSE_REINGEST_SOURCE_KEY);
  }
});

const createIngestionScaffold = async (
  sourceId: string,
  suffix: string,
): Promise<{
  readonly importBatchId: string;
  readonly ingestionRunId: string;
}> => {
  const importBatch = await prisma.importBatch.create({
    data: {
      sourceId,
      status: PipelineStatus.SUCCEEDED,
      importLabel: `twitter-fixture-${suffix}`,
      inputPath: `fixture-${suffix}.zip`,
      startedAt: new Date(),
      completedAt: new Date(),
    },
    select: {
      id: true,
    },
  });
  const ingestionRun = await prisma.ingestionRun.create({
    data: {
      importBatchId: importBatch.id,
      ingesterKey: 'twitter_fixture',
      ingesterVersion: 'test_v1',
      status: PipelineStatus.SUCCEEDED,
      config: {},
      metrics: {},
    },
    select: {
      id: true,
    },
  });

  return {
    importBatchId: importBatch.id,
    ingestionRunId: ingestionRun.id,
  };
};

const createFixtureSource = async (sourceKey: string): Promise<{
  readonly id: string;
}> =>
  prisma.source.create({
    data: {
      key: sourceKey,
      name: 'Twitter Fixture Source',
      categoryKey: 'social',
      description: 'Fixture source for Twitter persistence tests',
    },
    select: {
      id: true,
    },
  });

const createTestVectorizationService = (): VectorizationService =>
  createVectorizationFromConfig({
    backendType: 'deterministic',
    modelKey: 'deterministic_hash_v1',
    dimensions: 8,
    normalizeVectors: true,
    batchSize: 32,
    concurrency: 1,
    retryMaxAttempts: 2,
    retryBaseDelayMs: 0,
  }).service;

const persistBundle = async (input: {
  readonly sourceId: string;
  readonly bundle: TwitterImportBundle;
  readonly suffix: string;
  readonly parserVersion: string;
  readonly vectorizationService: VectorizationService;
}) => {
  const scaffold = await createIngestionScaffold(input.sourceId, input.suffix);

  return persistTwitterImportBundle({
    prisma,
    sourceId: input.sourceId,
    importBatchId: scaffold.importBatchId,
    ingestionRunId: scaffold.ingestionRunId,
    dryRun: false,
    batchSize: 25,
    parserVersion: input.parserVersion,
    documentChunkingVersion: 'twitter_document_chunking_v1',
    transcriptChunkingVersion: 'twitter_dm_chunking_v1',
    documentChunkLayers: createDocumentChunkLayers(),
    transcriptChunkLayers: createMessengerChunkLayers(),
    chunkRefreshMode: 'changed',
    tokenCounter: createEstimatedTokenCounter('heuristic_v1'),
    vectorizationVersion: 'embedding_pipeline_v1',
    vectorizationService: input.vectorizationService,
    bundle: input.bundle,
    profile: false,
  });
};

const countReplyRelations = async (sourceId: string): Promise<number> =>
  prisma.recordRelation.count({
    where: {
      relationTypeKey: 'reply_to',
      fromRecord: {
        sourceId,
      },
    },
  });

const createEmptyTwitterBundle = (
  identities: TwitterImportBundle['identities'],
  records: TwitterImportBundle['records'] = [],
): TwitterImportBundle => ({
  archivePath: 'fixture-twitter.zip',
  manifest: {
    userInfo: {
      accountId: 'fixture-account',
      userName: 'fixture_user',
      displayName: 'Fixture User',
    },
    archiveInfo: {
      sizeBytes: '0',
      generationDate: '2026-03-01T12:00:00.000Z',
      isPartialArchive: false,
      maxPartSizeBytes: '0',
    },
    dataTypes: {},
  },
  identities,
  collections: [],
  records,
  rawItems: [],
  warnings: [],
  metrics: {
    tweetCount: records.filter((record) => record.recordTypeKey === 'twitter_tweet').length,
    noteTweetCount: records.filter((record) => record.recordTypeKey === 'twitter_note_tweet')
      .length,
    likeCount: records.filter((record) => record.recordTypeKey === 'twitter_like').length,
    dmConversationCount: 0,
    dmMessageCount: records.filter((record) => record.recordTypeKey === 'twitter_dm_message')
      .length,
    dmEventCount: records.filter((record) => record.recordTypeKey === 'twitter_dm_event').length,
    dmTranscriptCount: records.filter(
      (record) => record.recordTypeKey === 'twitter_dm_transcript',
    ).length,
    identityCount: identities.length,
    mediaReferenceCount: records.reduce(
      (count, record) => count + record.mediaReferences.length,
      0,
    ),
    warningCount: 0,
    rawItemCount: 0,
  },
});

const readChunkPersistenceState = async (
  recordVersionId: string,
  modelKey: string,
): Promise<{
  readonly chunkCount: number;
  readonly embeddedChunkCount: number;
}> => {
  const rows = await prisma.textChunk.findMany({
    where: {
      recordVersionId,
    },
    select: {
      embeddings: {
        where: {
          modelKey,
        },
        select: {
          id: true,
        },
        take: 1,
      },
    },
  });

  return {
    chunkCount: rows.length,
    embeddedChunkCount: rows.filter((row) => row.embeddings.length > 0).length,
  };
};

const createFixtureTweetRecord = (input: {
  readonly metadata: Record<string, unknown>;
}): TwitterImportBundle['records'][number] => {
  const occurredAt = new Date('2026-01-01T00:00:00.000Z');

  return {
    recordTypeKey: 'twitter_tweet',
    modality: 'TEXT',
    externalId: 'fixture-tweet',
    authorStableIdentityKey: 'account:1000',
    occurredAt,
    sourceOrderKey: '2026-01-01T00:00:00.000Z:fixture-tweet',
    recordMetadata: {},
    version: {
      title: 'Fixture Tweet',
      bodyText: 'Fixture tweet body',
      languageCode: 'en',
      startAt: occurredAt,
      endAt: occurredAt,
      metadata: input.metadata,
      contentSignature: 'fixture-tweet-signature',
    },
    participants: [],
    relations: [],
    mediaReferences: [],
  };
};

const resetFixtureSource = async (sourceKey: string): Promise<void> => {
  const source = await prisma.source.findUnique({
    where: {
      key: sourceKey,
    },
    select: {
      id: true,
    },
  });

  if (source === null) {
    return;
  }

  await cleanupTwitterSource(prisma, source.id);
  await prisma.source.delete({
    where: {
      id: source.id,
    },
  });
};
