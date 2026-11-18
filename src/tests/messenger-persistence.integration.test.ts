import { PipelineStatus } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createEstimatedTokenCounter } from '../ingestion/chunking/token-counters';
import { persistMessengerThreads } from '../ingestion/facebook-messenger/persistence';
import {
  MessengerMessage,
  NormalizedMessage,
  ThreadAggregation,
} from '../ingestion/facebook-messenger/types';
import { sha256Hex } from '../ingestion/shared/hash';
import { createVectorizationFromConfig } from '../ingestion/vectorization/config';
import { VectorizationService } from '../ingestion/vectorization/types';
import { createScratchDatabaseContext } from './support/scratch-database';

const scratchContext = createScratchDatabaseContext('exomem_test_messenger_persistence');
const prisma = scratchContext.createClient();

test.before(async () => {
  await scratchContext.provisionOrThrow();
});

test.after(async () => {
  await prisma.$disconnect();
  await scratchContext.drop();
});

const THREAD_PATH = 'inbox/winnie_and_friend_1234567890';
const THREAD_EXTERNAL_ID = '1234567890';

const buildFixtureMessage = (input: {
  readonly fileIndex: number;
  readonly indexInFile: number;
  readonly timestampMs: number;
  readonly sender: string;
  readonly content: string;
}): NormalizedMessage => {
  const payload: MessengerMessage = {
    sender_name: input.sender,
    timestamp_ms: input.timestampMs,
    content: input.content,
  };
  const keyHash = sha256Hex(
    `${THREAD_PATH}|${String(input.fileIndex)}|${String(input.indexInFile)}|${String(input.timestampMs)}|${input.sender}|${input.content}`
  );

  return {
    sourceMessageKey: `${THREAD_PATH}:${String(input.timestampMs)}:${keyHash.slice(0, 16)}`,
    sourcePath: `your_facebook_activity/messages/${THREAD_PATH}/message_${String(input.fileIndex)}.json#${String(input.indexInFile)}`,
    threadPath: THREAD_PATH,
    threadTitle: 'Winnie and Friend',
    messageFileIndex: input.fileIndex,
    messageIndexInFile: input.indexInFile,
    sourceOrderKey: `${String(input.fileIndex).padStart(5, '0')}:${String(input.indexInFile).padStart(8, '0')}`,
    senderRawName: input.sender,
    senderDisplayName: input.sender,
    occurredAt: new Date(input.timestampMs),
    rawContent: input.content,
    normalizedContent: input.content,
    normalizationSteps: [],
    payload,
  };
};

const buildFixtureThread = (): ThreadAggregation => ({
  threadPath: THREAD_PATH,
  threadTitle: 'Winnie and Friend',
  isPending: false,
  isStillParticipant: true,
  participants: [{ name: 'Winnie' }, { name: 'Friendly Fren' }],
  messages: [
    buildFixtureMessage({
      fileIndex: 1,
      indexInFile: 0,
      timestampMs: 1_600_000_300_000,
      sender: 'Friendly Fren',
      content: 'A closing thought about the demo plans and everything after.',
    }),
    buildFixtureMessage({
      fileIndex: 1,
      indexInFile: 1,
      timestampMs: 1_600_000_200_000,
      sender: 'Winnie',
      content: 'Replying with a much longer message so the window fills nicely.',
    }),
    buildFixtureMessage({
      fileIndex: 1,
      indexInFile: 2,
      timestampMs: 1_600_000_100_000,
      sender: 'Friendly Fren',
      content: 'Opening message of this fixture conversation thread.',
    }),
  ],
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

const persistThreads = async (input: {
  readonly sourceId: string;
  readonly threads: readonly ThreadAggregation[];
  readonly suffix: string;
  readonly chunkingVersion?: string;
}) => {
  const importBatch = await prisma.importBatch.create({
    data: {
      sourceId: input.sourceId,
      status: PipelineStatus.SUCCEEDED,
      importLabel: `messenger-fixture-${input.suffix}`,
      inputPath: `fixture-${input.suffix}.zip`,
      startedAt: new Date(),
      completedAt: new Date(),
    },
    select: { id: true },
  });
  const ingestionRun = await prisma.ingestionRun.create({
    data: {
      importBatchId: importBatch.id,
      ingesterKey: 'messenger_fixture',
      ingesterVersion: 'test_v1',
      status: PipelineStatus.SUCCEEDED,
      config: {},
      metrics: {},
    },
    select: { id: true },
  });

  return persistMessengerThreads(
    {
      prisma,
      sourceId: input.sourceId,
      importBatchId: importBatch.id,
      ingestionRunId: ingestionRun.id,
      primaryUserName: 'Winnie',
      batchSize: 50,
      dryRun: false,
      chunkingVersion: input.chunkingVersion ?? 'messenger_chunking_v6',
      chunkLayers: [
        {
          layerKey: 'message_window',
          mode: 'windowed',
          profiles: [
            {
              profileKey: 'window_48_16',
              targetTokenCount: 48,
              overlapTokenCount: 16,
              minimumTokenCount: 1,
            },
          ],
        },
      ],
      chunkRefreshMode: 'changed',
      messageIdentityVersion: 'v1',
      tokenCounter: createEstimatedTokenCounter('heuristic_v1'),
      vectorizationVersion: 'embedding_pipeline_v1',
      vectorizationService: createTestVectorizationService(),
    },
    input.threads
  );
};

void test('messenger persistence writes windowed chunks with provenance and converges to a no-op', async () => {
  const source = await prisma.source.create({
    data: {
      key: 'messenger_fixture_test_persistence',
      name: 'Messenger Fixture Source',
      categoryKey: 'messaging',
      description: 'Fixture source for messenger persistence tests',
    },
    select: { id: true },
  });

  const thread = buildFixtureThread();
  const firstMetrics = await persistThreads({
    sourceId: source.id,
    threads: [thread],
    suffix: 'first',
  });

  assert.equal(firstMetrics.threadCount, 1);
  assert.equal(firstMetrics.messageCount, 3);
  assert.equal(firstMetrics.participantCount, 2);
  assert.ok(firstMetrics.transcriptChunkCount > 0);
  assert.equal(firstMetrics.embeddingCount, firstMetrics.transcriptChunkCount);

  // People: primary user flagged, both participants tracked.
  const primaryPerson = await prisma.person.findFirstOrThrow({
    where: { displayName: 'Winnie' },
    select: { isPrimaryUser: true },
  });

  assert.equal(primaryPerson.isPrimaryUser, true);

  // Collection with accumulated members.
  const collection = await prisma.collection.findUniqueOrThrow({
    where: {
      sourceId_collectionTypeKey_externalId: {
        sourceId: source.id,
        collectionTypeKey: 'messenger_thread',
        externalId: THREAD_EXTERNAL_ID,
      },
    },
    select: {
      id: true,
      title: true,
      members: { select: { id: true } },
    },
  });

  assert.equal(collection.title, 'Winnie and Friend');
  assert.equal(collection.members.length, 2);

  // Message records with author participants; transcript with participants.
  const messageRecords = await prisma.record.findMany({
    where: { sourceId: source.id, recordTypeKey: 'messenger_message' },
    select: { id: true, authorPersonId: true, currentVersionId: true },
  });

  assert.equal(messageRecords.length, 3);
  assert.equal(
    messageRecords.every((record) => record.authorPersonId !== null),
    true
  );

  const transcriptRecord = await prisma.record.findUniqueOrThrow({
    where: {
      sourceId_recordTypeKey_externalId: {
        sourceId: source.id,
        recordTypeKey: 'messenger_thread_transcript',
        externalId: `thread_transcript:${THREAD_EXTERNAL_ID}`,
      },
    },
    select: { id: true, currentVersionId: true },
  });

  if (transcriptRecord.currentVersionId === null) {
    throw new Error('Expected transcript record to have a current version.');
  }

  const transcriptVersionId = transcriptRecord.currentVersionId;
  const transcriptParticipants = await prisma.recordParticipant.count({
    where: { recordId: transcriptRecord.id, roleKey: 'participant' },
  });

  assert.equal(transcriptParticipants, 2);

  // Chunks carry window groups and provenance to message record versions.
  const chunks = await prisma.textChunk.findMany({
    where: { recordVersionId: transcriptVersionId },
    select: {
      id: true,
      chunkTypeKey: true,
      profileKey: true,
      windowGroupKey: true,
      sources: {
        select: {
          sourceRecordVersionId: true,
          sourceUnitKey: true,
          metadata: true,
        },
      },
    },
  });

  assert.ok(chunks.length > 0);
  assert.equal(
    chunks.every((chunk) => chunk.chunkTypeKey === 'message_window'),
    true
  );
  assert.equal(
    chunks.every((chunk) => chunk.windowGroupKey?.startsWith(`thread:${THREAD_EXTERNAL_ID}:`)),
    true
  );

  const messageVersionIds = new Set(
    messageRecords.flatMap((record) =>
      record.currentVersionId === null ? [] : [record.currentVersionId]
    )
  );

  assert.equal(
    chunks.every((chunk) =>
      chunk.sources.every((chunkSource) =>
        messageVersionIds.has(chunkSource.sourceRecordVersionId)
      )
    ),
    true
  );

  // Raw items are content-addressed now.
  const rawItems = await prisma.rawItem.findMany({
    where: { sourceId: source.id },
    select: { sha256: true },
  });

  assert.equal(rawItems.length, 3);
  assert.equal(
    rawItems.every((rawItem) => rawItem.sha256 !== null),
    true
  );

  // Re-running the same dump is a complete no-op.
  const noopMetrics = await persistThreads({
    sourceId: source.id,
    threads: [thread],
    suffix: 'noop',
  });

  assert.equal(noopMetrics.syncPlan.createdRecordCount, 0);
  assert.equal(noopMetrics.syncPlan.updatedRecordCount, 0);
  assert.equal(noopMetrics.syncPlan.newVersionCount, 0);
  assert.equal(noopMetrics.syncPlan.chunkRebuildOwnerCount, 0);
  assert.equal(noopMetrics.transcriptChunkCount, 0);
  assert.equal(noopMetrics.embeddingCount, 0);
  assert.equal(await prisma.rawItem.count({ where: { sourceId: source.id } }), 3);

  // Embedding heal: deleted embeddings are recreated without chunk rebuilds.
  const healTarget = chunks[0];

  await prisma.chunkEmbedding.deleteMany({
    where: { textChunkId: healTarget.id },
  });

  const healMetrics = await persistThreads({
    sourceId: source.id,
    threads: [thread],
    suffix: 'heal',
  });

  assert.equal(healMetrics.syncPlan.chunkRebuildOwnerCount, 0);
  assert.equal(healMetrics.syncPlan.embeddingHealChunkCount, 1);
  assert.equal(
    await prisma.chunkEmbedding.count({ where: { textChunkId: healTarget.id } }),
    1
  );

  // Chunk repair: a transcript version stripped of its chunks is rebuilt in
  // place via the fingerprint diff (same version, fresh chunk rows).
  await prisma.textChunk.deleteMany({
    where: { recordVersionId: transcriptVersionId },
  });

  const repairMetrics = await persistThreads({
    sourceId: source.id,
    threads: [thread],
    suffix: 'repair',
  });

  assert.equal(repairMetrics.syncPlan.newVersionCount, 0);
  assert.equal(repairMetrics.syncPlan.chunkRebuildOwnerCount, 1);
  assert.ok(repairMetrics.transcriptChunkCount > 0);

  const repairedTranscript = await prisma.record.findUniqueOrThrow({
    where: { id: transcriptRecord.id },
    select: { currentVersionId: true },
  });

  assert.equal(repairedTranscript.currentVersionId, transcriptVersionId);
  assert.ok(
    (await prisma.textChunk.count({ where: { recordVersionId: transcriptVersionId } })) > 0
  );
});
