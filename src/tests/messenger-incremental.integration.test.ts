import { PipelineStatus } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createEstimatedTokenCounter } from '../ingestion/chunking/token-counters';
import { persistMessengerThreads } from '../ingestion/facebook-messenger/persistence';
import {
  buildThreadAggregations,
  MESSENGER_MESSAGE_IDENTITY_V2_PREFIX,
  MessengerMessageIdentityVersion,
} from '../ingestion/facebook-messenger/transform';
import {
  MessengerMessage,
  ParsedConversationFile,
  ThreadAggregation,
} from '../ingestion/facebook-messenger/types';
import { createVectorizationFromConfig } from '../ingestion/vectorization/config';
import { VectorizationService } from '../ingestion/vectorization/types';
import {
  applyMessengerIdentityMigration,
  planMessengerIdentityMigration,
} from '../scripts/migrate-messenger-message-identity';
import { createScratchDatabaseContext } from './support/scratch-database';

const scratchContext = createScratchDatabaseContext('exomem_test_messenger_incremental');
const prisma = scratchContext.createClient();

test.before(async () => {
  await scratchContext.provisionOrThrow();
});

test.after(async () => {
  await prisma.$disconnect();
  await scratchContext.drop();
});

const message = (input: {
  readonly sender: string;
  readonly timestampMs: number;
  readonly content: string;
}): MessengerMessage => ({
  sender_name: input.sender,
  timestamp_ms: input.timestampMs,
  content: input.content,
});

const conversationFile = (input: {
  readonly fileIndex: number;
  readonly threadPath: string;
  readonly title: string;
  readonly participants: readonly string[];
  readonly messages: readonly MessengerMessage[];
}): ParsedConversationFile => ({
  archivePath: `your_facebook_activity/messages/${input.threadPath}/message_${String(input.fileIndex)}.json`,
  fileIndex: input.fileIndex,
  conversation: {
    title: input.title,
    thread_path: input.threadPath,
    participants: input.participants.map((name) => ({ name })),
    messages: input.messages,
    magic_words: [],
    is_still_participant: true,
  },
});

const ALICE_M1 = message({
  sender: 'Alice',
  timestampMs: 1_600_000_100_000,
  content: 'Alice opens the conversation with a long enough first line.',
});
const WINNIE_M2 = message({
  sender: 'Winnie',
  timestampMs: 1_600_000_200_000,
  content: 'Winnie replies with plans for the weekend and beyond.',
});
const ALICE_M3 = message({
  sender: 'Alice',
  timestampMs: 1_600_000_300_000,
  content: 'Alice confirms the plan works for everyone involved.',
});
const WINNIE_M4 = message({
  sender: 'Winnie',
  timestampMs: 1_600_000_400_000,
  content: 'A brand new message that only exists in the second dump.',
});
const BOB_M1 = message({
  sender: 'Bob',
  timestampMs: 1_600_000_150_000,
  content: 'Bob checks in about the shared project milestones.',
});
const BOB_M2 = message({
  sender: 'Winnie',
  timestampMs: 1_600_000_250_000,
  content: 'Winnie sends Bob the latest revision of the notes.',
});

const buildDumpA = (identityVersion: MessengerMessageIdentityVersion): readonly ThreadAggregation[] =>
  buildThreadAggregations(
    [
      conversationFile({
        fileIndex: 1,
        threadPath: 'inbox/alice_1111',
        title: 'Alice',
        participants: ['Winnie', 'Alice'],
        messages: [ALICE_M3, WINNIE_M2, ALICE_M1],
      }),
      conversationFile({
        fileIndex: 1,
        threadPath: 'inbox/bob_2222',
        title: 'Bob',
        participants: ['Winnie', 'Bob'],
        messages: [BOB_M2, BOB_M1],
      }),
    ],
    { messageIdentityVersion: identityVersion }
  );

// Dump B lost Bob's thread entirely; Alice deleted her account, so her thread
// re-paginated, its slug and title tombstoned, and her messages renamed.
const buildDumpB = (identityVersion: MessengerMessageIdentityVersion): readonly ThreadAggregation[] => {
  const tombstone = (original: MessengerMessage): MessengerMessage => ({
    ...original,
    sender_name: 'Facebook User',
  });

  return buildThreadAggregations(
    [
      conversationFile({
        fileIndex: 1,
        threadPath: 'inbox/facebook_user_1111',
        title: 'Facebook User',
        participants: ['Winnie', 'Facebook User'],
        messages: [WINNIE_M4, tombstone(ALICE_M3)],
      }),
      conversationFile({
        fileIndex: 2,
        threadPath: 'inbox/facebook_user_1111',
        title: 'Facebook User',
        participants: ['Winnie', 'Facebook User'],
        messages: [WINNIE_M2, tombstone(ALICE_M1)],
      }),
    ],
    { messageIdentityVersion: identityVersion }
  );
};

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
  readonly messageIdentityVersion: MessengerMessageIdentityVersion;
}) => {
  const importBatch = await prisma.importBatch.create({
    data: {
      sourceId: input.sourceId,
      status: PipelineStatus.SUCCEEDED,
      importLabel: `messenger-incremental-${input.suffix}`,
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
      chunkingVersion: 'messenger_chunking_v6',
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
      messageIdentityVersion: input.messageIdentityVersion,
      tokenCounter: createEstimatedTokenCounter('heuristic_v1'),
      vectorizationVersion: 'embedding_pipeline_v1',
      vectorizationService: createTestVectorizationService(),
    },
    input.threads
  );
};

const createSource = async (key: string): Promise<string> => {
  const source = await prisma.source.create({
    data: {
      key,
      name: 'Messenger Incremental Fixture',
      categoryKey: 'messaging',
      description: 'Fixture source for messenger incremental tests',
    },
    select: { id: true },
  });

  return source.id;
};

void test('a lossy newer dump adds without deleting and keeps author/title continuity', async () => {
  const sourceId = await createSource('messenger_incremental_lossy_dump');

  const firstMetrics = await persistThreads({
    sourceId,
    threads: buildDumpA('v2'),
    suffix: 'dump-a',
    messageIdentityVersion: 'v2',
  });

  assert.equal(firstMetrics.messageCount, 5);

  const alicePersonId = (
    await prisma.person.findFirstOrThrow({
      where: { displayName: 'Alice' },
      select: { id: true },
    })
  ).id;
  const aliceMessageRecords = await prisma.record.findMany({
    where: {
      sourceId,
      recordTypeKey: 'messenger_message',
      authorPersonId: alicePersonId,
    },
    select: { id: true },
  });

  assert.equal(aliceMessageRecords.length, 2);

  const dumpBMetrics = await persistThreads({
    sourceId,
    threads: buildDumpB('v2'),
    suffix: 'dump-b',
    messageIdentityVersion: 'v2',
  });

  // Pagination shift produced zero duplicates: only the genuinely new message
  // was created; Alice's renamed messages became new versions of the same
  // records; Bob's thread was left untouched.
  assert.equal(dumpBMetrics.syncPlan.createdRecordCount, 1);
  assert.equal(dumpBMetrics.syncPlan.staleRecordCount, 0);
  assert.equal(
    await prisma.record.count({ where: { sourceId, recordTypeKey: 'messenger_message' } }),
    6
  );
  assert.equal(
    await prisma.record.count({
      where: { sourceId, recordTypeKey: 'messenger_message', deletedAt: { not: null } },
    }),
    0
  );

  // Bob's thread survives the lossy dump completely.
  const bobCollection = await prisma.collection.findUniqueOrThrow({
    where: {
      sourceId_collectionTypeKey_externalId: {
        sourceId,
        collectionTypeKey: 'messenger_thread',
        externalId: '2222',
      },
    },
    select: { deletedAt: true, title: true },
  });

  assert.equal(bobCollection.deletedAt, null);
  assert.equal(bobCollection.title, 'Bob');

  // Author continuity: the renamed messages keep Alice as their author and do
  // not gain a tombstone author participant.
  const aliceRecordsAfter = await prisma.record.findMany({
    where: {
      sourceId,
      recordTypeKey: 'messenger_message',
      authorPersonId: alicePersonId,
    },
    select: {
      id: true,
      currentVersion: { select: { metadata: true } },
      participants: {
        where: { roleKey: 'author' },
        select: { personId: true },
      },
    },
  });

  assert.equal(aliceRecordsAfter.length, 2);
  aliceRecordsAfter.forEach((record) => {
    assert.deepEqual(
      record.participants.map((participant) => participant.personId),
      [alicePersonId]
    );

    // The raw dump truth is still recorded on the new version.
    const metadata = record.currentVersion?.metadata as Record<string, unknown> | undefined;

    assert.equal(metadata?.sender_display_name, 'Facebook User');
  });

  // Title continuity: the tombstoned thread keeps Alice's name.
  const aliceCollection = await prisma.collection.findUniqueOrThrow({
    where: {
      sourceId_collectionTypeKey_externalId: {
        sourceId,
        collectionTypeKey: 'messenger_thread',
        externalId: '1111',
      },
    },
    select: { title: true, externalPath: true },
  });

  assert.equal(aliceCollection.title, 'Alice');
  assert.equal(aliceCollection.externalPath, 'inbox/facebook_user_1111');

  // Work stays proportional: only Alice's transcript is rebuilt. Bob's thread
  // is absent from the dump, so it is not even part of the chunk sync scope —
  // its transcript chunks stay untouched.
  assert.equal(dumpBMetrics.syncPlan.chunkRebuildOwnerCount, 1);

  const bobTranscript = await prisma.record.findUniqueOrThrow({
    where: {
      sourceId_recordTypeKey_externalId: {
        sourceId,
        recordTypeKey: 'messenger_thread_transcript',
        externalId: 'thread_transcript:2222',
      },
    },
    select: { currentVersionId: true },
  });

  assert.notEqual(bobTranscript.currentVersionId, null);
  assert.ok(
    (await prisma.textChunk.count({
      where: { recordVersionId: bobTranscript.currentVersionId ?? '' },
    })) > 0
  );
});

void test('partial threads keep previously observed text in the searchable transcript', async () => {
  const sourceId = await createSource('messenger_partial_transcript');
  const ingest = (threads: readonly ThreadAggregation[], suffix: string) =>
    persistThreads({ sourceId, threads, suffix, messageIdentityVersion: 'v2' });
  await ingest(buildDumpA('v2'), 'first');
  const newer = buildThreadAggregations([
    conversationFile({
      fileIndex: 1,
      threadPath: 'inbox/facebook_user_1111',
      title: 'Facebook User',
      participants: ['Winnie', 'Facebook User'],
      messages: [
        WINNIE_M4,
        { ...ALICE_M3, sender_name: 'Facebook User' },
        { sender_name: 'Facebook User', timestamp_ms: ALICE_M1.timestamp_ms },
      ],
    }),
  ]);
  await ingest(newer, 'second');
  const transcript = await prisma.record.findFirstOrThrow({
    where: { sourceId, externalId: 'thread_transcript:1111' },
    select: {
      currentVersion: {
        select: {
          bodyText: true,
          startAt: true,
          endAt: true,
          textChunks: {
            select: {
              sources: {
                select: {
                  sourceRecordVersion: {
                    select: { bodyText: true, currentForRecord: { select: { id: true } } },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
  const version = transcript.currentVersion;
  assert.ok(version);
  const expected = [ALICE_M1, WINNIE_M2, ALICE_M3, WINNIE_M4];
  assert.equal(version.bodyText, expected.map((m) => `${m.sender_name}: ${m.content}`).join('\n'));
  assert.equal(version.startAt?.getTime(), ALICE_M1.timestamp_ms);
  assert.equal(version.endAt?.getTime(), WINNIE_M4.timestamp_ms);
  const sources = version.textChunks.flatMap((chunk) =>
    chunk.sources.map((s) => s.sourceRecordVersion)
  );
  assert.ok(sources.every((s) => s.currentForRecord !== null));
  assert.deepEqual(
    new Set(sources.map((s) => s.bodyText)),
    new Set(expected.map((m) => m.content))
  );
  const replay = await ingest(newer, 'replay');
  assert.equal(replay.syncPlan.newVersionCount, 0);
  assert.equal(replay.syncPlan.chunkRowsWrittenCount, 0);
});

void test('v1-era records migrate to identity v2 and converge with a re-paginated v2 dump', async () => {
  const sourceId = await createSource('messenger_incremental_migration');

  await persistThreads({
    sourceId,
    threads: buildDumpA('v1'),
    suffix: 'v1-dump-a',
    messageIdentityVersion: 'v1',
  });

  const v1ExternalIds = await prisma.record.findMany({
    where: { sourceId, recordTypeKey: 'messenger_message' },
    select: { externalId: true },
  });

  assert.equal(v1ExternalIds.length, 5);
  assert.equal(
    v1ExternalIds.every(
      (record) => !(record.externalId ?? '').startsWith(MESSENGER_MESSAGE_IDENTITY_V2_PREFIX)
    ),
    true
  );

  // The guard refuses a v2 ingest before migration (and a v1 ingest after).
  await assert.rejects(
    persistThreads({
      sourceId,
      threads: buildDumpB('v2'),
      suffix: 'premature-v2',
      messageIdentityVersion: 'v2',
    }),
    /migrate:messenger:identity-v2/u
  );

  const plan = await planMessengerIdentityMigration(prisma, sourceId);

  assert.equal(plan.totalMessageRecords, 5);
  assert.equal(plan.alreadyV2Count, 0);
  assert.equal(plan.plannedCount, 5);

  const migratedCount = await applyMessengerIdentityMigration(prisma, plan, 100);

  assert.equal(migratedCount, 5);

  await assert.rejects(
    persistThreads({
      sourceId,
      threads: buildDumpA('v1'),
      suffix: 'stale-v1',
      messageIdentityVersion: 'v1',
    }),
    /already use v2/u
  );

  // Migrated ids equal what a fresh v2 ingest derives: the re-paginated dump B
  // matches every overlapping record and only adds the new message.
  const dumpBMetrics = await persistThreads({
    sourceId,
    threads: buildDumpB('v2'),
    suffix: 'v2-dump-b',
    messageIdentityVersion: 'v2',
  });

  assert.equal(dumpBMetrics.syncPlan.createdRecordCount, 1);
  assert.equal(
    await prisma.record.count({ where: { sourceId, recordTypeKey: 'messenger_message' } }),
    6
  );

  const migrationPlanAfter = await planMessengerIdentityMigration(prisma, sourceId);

  assert.equal(migrationPlanAfter.plannedCount, 0);
  assert.equal(migrationPlanAfter.alreadyV2Count, 6);
});
