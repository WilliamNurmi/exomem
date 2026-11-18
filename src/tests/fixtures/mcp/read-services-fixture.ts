import { ContentModality, PrismaClient } from '@prisma/client';

import { VectorizationService } from '../../../ingestion/vectorization';

import { seedMcpFixture } from './seed';

// Shared synthetic corpus for the query read-service integration tests: a
// Roam-shaped notes source and a Messenger-shaped thread, soft-deleted rows
// and 3-d vectors. Callers provision a scratch database first.
export const SOURCE_ROAM_ID = 'a1111111-1111-4111-8111-111111111111';
export const SOURCE_MESSENGER_ID = 'a2222222-2222-4222-8222-222222222222';
export const SOURCE_ROAM_KEY = 'mcp_fixture_roam';
export const SOURCE_MESSENGER_KEY = 'mcp_fixture_messenger';

export const COLLECTION_ROAM_ID = 'b1111111-1111-4111-8111-111111111111';
export const COLLECTION_THREAD_ID = 'b2222222-2222-4222-8222-222222222222';
export const COLLECTION_SOFT_DELETED_ID = 'b3333333-3333-4333-8333-333333333333';

export const PERSON_WINNIE_ID = 'c1111111-1111-4111-8111-111111111111';
export const PERSON_ALEX_ID = 'c2222222-2222-4222-8222-222222222222';
export const PERSON_JORDAN_ID = 'c3333333-3333-4333-8333-333333333333';

export const IDENTITY_ALEX_ID = 'd1111111-1111-4111-8111-111111111111';
export const IDENTITY_JORDAN_ID = 'd2222222-2222-4222-8222-222222222222';

export const RECORD_PAGE_ID = 'e1111111-1111-4111-8111-111111111111';
export const RECORD_BLOCK_PARENT_ID = 'e2222222-2222-4222-8222-222222222222';
export const RECORD_BLOCK_CHILD_ID = 'e3333333-3333-4333-8333-333333333333';
export const RECORD_BLOCK_SIBLING_ID = 'e4444444-4444-4444-8444-444444444444';
export const RECORD_INCOMING_ID = 'e5555555-5555-4555-8555-555555555555';
export const RECORD_TRANSCRIPT_ID = 'e6666666-6666-4666-8666-666666666666';
export const RECORD_MESSAGE_EARLY_ID = 'e7777777-7777-4777-8777-777777777777';
export const RECORD_MESSAGE_LATE_ID = 'e8888888-8888-4888-8888-888888888888';
export const RECORD_NULL_ORDER_A_ID = 'e9999999-9999-4999-8999-999999999999';
export const RECORD_NULL_ORDER_B_ID = 'eaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const RECORD_DELETED_SECOND_HOP_ID = 'ebbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const RECORD_SOFT_DELETED_COLLECTION_ID = 'eccccccc-cccc-4ccc-8ccc-cccccccccccc';
export const RECORD_ACTIVE_REF_TAIL_ID = 'eddddddd-dddd-4ddd-8ddd-dddddddddddd';

export const VERSION_PAGE_ID = 'f1111111-1111-4111-8111-111111111111';
export const VERSION_BLOCK_PARENT_ID = 'f2222222-2222-4222-8222-222222222222';
export const VERSION_BLOCK_CHILD_ID = 'f3333333-3333-4333-8333-333333333333';
export const VERSION_BLOCK_SIBLING_ID = 'f4444444-4444-4444-8444-444444444444';
export const VERSION_INCOMING_ID = 'f5555555-5555-4555-8555-555555555555';
export const VERSION_TRANSCRIPT_ID = 'f6666666-6666-4666-8666-666666666666';
export const VERSION_MESSAGE_EARLY_ID = 'f7777777-7777-4777-8777-777777777777';
export const VERSION_MESSAGE_LATE_ID = 'f8888888-8888-4888-8888-888888888888';
export const VERSION_NULL_ORDER_A_ID = 'f9999999-9999-4999-8999-999999999999';
export const VERSION_NULL_ORDER_B_ID = 'faaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const VERSION_DELETED_SECOND_HOP_ID = 'fbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const VERSION_SOFT_DELETED_COLLECTION_ID = 'fccccccc-cccc-4ccc-8ccc-cccccccccccc';
export const VERSION_ACTIVE_REF_TAIL_ID = 'fddddddd-dddd-4ddd-8ddd-dddddddddddd';

export const CHUNK_PAGE_0_ID = '01111111-1111-4111-8111-111111111111';
export const CHUNK_PAGE_1_ID = '02222222-2222-4222-8222-222222222222';
export const CHUNK_BLOCK_CHILD_ID = '03333333-3333-4333-8333-333333333333';
export const CHUNK_TRANSCRIPT_ID = '04444444-4444-4444-8444-444444444444';

export const VECTOR_MODEL_KEY = 'mcp_fixture_model';
export const VECTOR_DIMENSIONS = 3;

export const FIXTURE_RECORD_IDS = [
  RECORD_PAGE_ID,
  RECORD_BLOCK_PARENT_ID,
  RECORD_BLOCK_CHILD_ID,
  RECORD_BLOCK_SIBLING_ID,
  RECORD_INCOMING_ID,
  RECORD_TRANSCRIPT_ID,
  RECORD_MESSAGE_EARLY_ID,
  RECORD_MESSAGE_LATE_ID,
  RECORD_NULL_ORDER_A_ID,
  RECORD_NULL_ORDER_B_ID,
  RECORD_DELETED_SECOND_HOP_ID,
  RECORD_SOFT_DELETED_COLLECTION_ID,
  RECORD_ACTIVE_REF_TAIL_ID,
] as const;

export const FIXTURE_COLLECTION_IDS = [
  COLLECTION_ROAM_ID,
  COLLECTION_THREAD_ID,
  COLLECTION_SOFT_DELETED_ID,
] as const;

export const FIXTURE_PERSON_IDS = [PERSON_WINNIE_ID, PERSON_ALEX_ID, PERSON_JORDAN_ID] as const;

export const FIXTURE_SOURCE_IDS = [SOURCE_ROAM_ID, SOURCE_MESSENGER_ID] as const;

export const seedReadServicesFixture = async (prisma: PrismaClient): Promise<void> => {

  await prisma.record.deleteMany({
    where: {
      id: {
        in: [...FIXTURE_RECORD_IDS],
      },
    },
  });
  await prisma.collection.deleteMany({
    where: {
      id: {
        in: [...FIXTURE_COLLECTION_IDS],
      },
    },
  });
  await prisma.person.deleteMany({
    where: {
      id: {
        in: [...FIXTURE_PERSON_IDS],
      },
    },
  });
  await prisma.source.deleteMany({
    where: {
      id: {
        in: [...FIXTURE_SOURCE_IDS],
      },
    },
  });

  await seedMcpFixture(prisma, {
    sources: [
      {
        id: SOURCE_ROAM_ID,
        key: SOURCE_ROAM_KEY,
        name: 'Fixture Roam',
        categoryKey: 'notes',
      },
      {
        id: SOURCE_MESSENGER_ID,
        key: SOURCE_MESSENGER_KEY,
        name: 'Fixture Messenger',
        categoryKey: 'messaging',
      },
    ],
    people: [
      {
        id: PERSON_WINNIE_ID,
        displayName: 'Winnie',
        isPrimaryUser: true,
      },
      {
        id: PERSON_ALEX_ID,
        displayName: 'Alex Example',
      },
      {
        id: PERSON_JORDAN_ID,
        displayName: 'Jordan Sample',
      },
    ],
    personIdentities: [
      {
        id: IDENTITY_ALEX_ID,
        personId: PERSON_ALEX_ID,
        sourceId: SOURCE_MESSENGER_ID,
        externalId: 'alex_ext',
        username: 'alex_example',
        displayName: 'Alex Example',
      },
      {
        id: IDENTITY_JORDAN_ID,
        personId: PERSON_JORDAN_ID,
        sourceId: SOURCE_MESSENGER_ID,
        externalId: 'jordan_ext',
        username: 'jordan_sample',
        displayName: 'Jordan Sample',
      },
    ],
    collections: [
      {
        id: COLLECTION_ROAM_ID,
        sourceId: SOURCE_ROAM_ID,
        collectionTypeKey: 'graph',
        externalId: 'fixture-graph',
        externalPath: '/fixture-graph',
        title: 'Fixture Graph Collection',
      },
      {
        id: COLLECTION_THREAD_ID,
        sourceId: SOURCE_MESSENGER_ID,
        collectionTypeKey: 'thread',
        externalId: 'thread-100',
        externalPath: 'inbox/fixture_thread_100',
        title: 'Fixture DM Collection',
      },
      {
        id: COLLECTION_SOFT_DELETED_ID,
        sourceId: SOURCE_ROAM_ID,
        collectionTypeKey: 'graph',
        externalId: 'fixture-deleted-graph',
        externalPath: '/fixture-deleted-graph',
        title: 'Fixture Deleted Collection',
      },
    ],
    collectionMembers: [
      {
        id: '17777777-7777-4777-8777-777777777777',
        collectionId: COLLECTION_THREAD_ID,
        personId: PERSON_WINNIE_ID,
        roleKey: 'participant',
      },
      {
        id: '18888888-8888-4888-8888-888888888888',
        collectionId: COLLECTION_THREAD_ID,
        personId: PERSON_ALEX_ID,
        personIdentityId: IDENTITY_ALEX_ID,
        roleKey: 'participant',
      },
    ],
    records: [
      {
        id: RECORD_PAGE_ID,
        sourceId: SOURCE_ROAM_ID,
        collectionId: COLLECTION_ROAM_ID,
        recordTypeKey: 'note_page',
        modality: ContentModality.TEXT,
        externalId: 'page-main',
        occurredAt: new Date('2025-01-03T10:00:00.000Z'),
        sourceOrderKey: '0001',
        currentVersionId: VERSION_PAGE_ID,
      },
      {
        id: RECORD_BLOCK_PARENT_ID,
        sourceId: SOURCE_ROAM_ID,
        collectionId: COLLECTION_ROAM_ID,
        recordTypeKey: 'note_block',
        modality: ContentModality.TEXT,
        externalId: 'block-parent',
        occurredAt: new Date('2025-01-03T10:01:00.000Z'),
        sourceOrderKey: '0002',
        currentVersionId: VERSION_BLOCK_PARENT_ID,
      },
      {
        id: RECORD_BLOCK_CHILD_ID,
        sourceId: SOURCE_ROAM_ID,
        collectionId: COLLECTION_ROAM_ID,
        recordTypeKey: 'note_block',
        modality: ContentModality.TEXT,
        externalId: 'block-child',
        occurredAt: new Date('2025-01-03T10:02:00.000Z'),
        sourceOrderKey: '0003',
        currentVersionId: VERSION_BLOCK_CHILD_ID,
      },
      {
        id: RECORD_BLOCK_SIBLING_ID,
        sourceId: SOURCE_ROAM_ID,
        collectionId: COLLECTION_ROAM_ID,
        recordTypeKey: 'note_block',
        modality: ContentModality.TEXT,
        externalId: 'block-sibling',
        occurredAt: new Date('2025-01-03T10:03:00.000Z'),
        sourceOrderKey: '0004',
        currentVersionId: VERSION_BLOCK_SIBLING_ID,
      },
      {
        id: RECORD_INCOMING_ID,
        sourceId: SOURCE_ROAM_ID,
        collectionId: COLLECTION_ROAM_ID,
        recordTypeKey: 'note_block',
        modality: ContentModality.TEXT,
        externalId: 'incoming-link',
        occurredAt: new Date('2025-01-03T10:04:00.000Z'),
        sourceOrderKey: '0005',
        currentVersionId: VERSION_INCOMING_ID,
      },
      {
        id: RECORD_DELETED_SECOND_HOP_ID,
        sourceId: SOURCE_ROAM_ID,
        collectionId: COLLECTION_ROAM_ID,
        recordTypeKey: 'note_block',
        modality: ContentModality.TEXT,
        externalId: 'deleted-second-hop',
        occurredAt: new Date('2025-01-03T10:05:00.000Z'),
        sourceOrderKey: '0006',
        currentVersionId: VERSION_DELETED_SECOND_HOP_ID,
      },
      {
        id: RECORD_SOFT_DELETED_COLLECTION_ID,
        sourceId: SOURCE_ROAM_ID,
        collectionId: COLLECTION_SOFT_DELETED_ID,
        recordTypeKey: 'note_block',
        modality: ContentModality.TEXT,
        externalId: 'deleted-collection-node',
        occurredAt: new Date('2025-01-03T10:06:00.000Z'),
        sourceOrderKey: '0007',
        currentVersionId: VERSION_SOFT_DELETED_COLLECTION_ID,
      },
      {
        id: RECORD_ACTIVE_REF_TAIL_ID,
        sourceId: SOURCE_ROAM_ID,
        collectionId: COLLECTION_ROAM_ID,
        recordTypeKey: 'note_block',
        modality: ContentModality.TEXT,
        externalId: 'active-ref-tail',
        occurredAt: new Date('2025-01-03T10:07:00.000Z'),
        sourceOrderKey: '0008',
        currentVersionId: VERSION_ACTIVE_REF_TAIL_ID,
      },
      {
        id: RECORD_TRANSCRIPT_ID,
        sourceId: SOURCE_MESSENGER_ID,
        collectionId: COLLECTION_THREAD_ID,
        recordTypeKey: 'messenger_thread_transcript',
        modality: ContentModality.TEXT,
        externalId: 'thread-100-transcript',
        occurredAt: new Date('2025-01-02T09:00:00.000Z'),
        sourceOrderKey: '0003',
        currentVersionId: VERSION_TRANSCRIPT_ID,
      },
      {
        id: RECORD_MESSAGE_EARLY_ID,
        sourceId: SOURCE_MESSENGER_ID,
        collectionId: COLLECTION_THREAD_ID,
        recordTypeKey: 'messenger_message',
        modality: ContentModality.TEXT,
        externalId: 'msg-early',
        occurredAt: new Date('2025-01-01T10:00:00.000Z'),
        sourceOrderKey: '0001',
        currentVersionId: VERSION_MESSAGE_EARLY_ID,
      },
      {
        id: RECORD_MESSAGE_LATE_ID,
        sourceId: SOURCE_MESSENGER_ID,
        collectionId: COLLECTION_THREAD_ID,
        recordTypeKey: 'messenger_message',
        modality: ContentModality.TEXT,
        externalId: 'msg-late',
        occurredAt: new Date('2025-01-01T10:00:00.000Z'),
        sourceOrderKey: '0002',
        currentVersionId: VERSION_MESSAGE_LATE_ID,
      },
      {
        id: RECORD_NULL_ORDER_A_ID,
        sourceId: SOURCE_MESSENGER_ID,
        collectionId: COLLECTION_THREAD_ID,
        recordTypeKey: 'messenger_event',
        modality: ContentModality.TEXT,
        externalId: 'event-a',
        occurredAt: new Date('2025-01-01T10:00:00.000Z'),
        currentVersionId: VERSION_NULL_ORDER_A_ID,
      },
      {
        id: RECORD_NULL_ORDER_B_ID,
        sourceId: SOURCE_MESSENGER_ID,
        collectionId: COLLECTION_THREAD_ID,
        recordTypeKey: 'messenger_event',
        modality: ContentModality.TEXT,
        externalId: 'event-b',
        occurredAt: new Date('2025-01-01T10:00:00.000Z'),
        currentVersionId: VERSION_NULL_ORDER_B_ID,
      },
    ],
    recordVersions: [
      {
        id: VERSION_PAGE_ID,
        recordId: RECORD_PAGE_ID,
        version: 1,
        title: 'Main Ideas',
      },
      {
        id: VERSION_BLOCK_PARENT_ID,
        recordId: RECORD_BLOCK_PARENT_ID,
        version: 1,
        bodyText: 'Parent bullet',
      },
      {
        id: VERSION_BLOCK_CHILD_ID,
        recordId: RECORD_BLOCK_CHILD_ID,
        version: 1,
        bodyText: 'Child insight',
      },
      {
        id: VERSION_BLOCK_SIBLING_ID,
        recordId: RECORD_BLOCK_SIBLING_ID,
        version: 1,
        bodyText: 'Sibling insight',
      },
      {
        id: VERSION_INCOMING_ID,
        recordId: RECORD_INCOMING_ID,
        version: 1,
        bodyText: 'Incoming link source',
      },
      {
        id: VERSION_DELETED_SECOND_HOP_ID,
        recordId: RECORD_DELETED_SECOND_HOP_ID,
        version: 1,
        bodyText: 'Deleted second hop node',
      },
      {
        id: VERSION_SOFT_DELETED_COLLECTION_ID,
        recordId: RECORD_SOFT_DELETED_COLLECTION_ID,
        version: 1,
        bodyText: 'Node in deleted collection',
      },
      {
        id: VERSION_ACTIVE_REF_TAIL_ID,
        recordId: RECORD_ACTIVE_REF_TAIL_ID,
        version: 1,
        bodyText: 'Active relation target after deleted edges',
      },
      {
        id: VERSION_TRANSCRIPT_ID,
        recordId: RECORD_TRANSCRIPT_ID,
        version: 1,
        title: 'Fixture Transcript',
        bodyText: 'Alex: Want to revisit our AI predictions?\nWinnie: Yes, let us compare notes.',
      },
      {
        id: VERSION_MESSAGE_EARLY_ID,
        recordId: RECORD_MESSAGE_EARLY_ID,
        version: 1,
        bodyText: 'First message at duplicate timestamp',
      },
      {
        id: VERSION_MESSAGE_LATE_ID,
        recordId: RECORD_MESSAGE_LATE_ID,
        version: 1,
        bodyText: 'Second message at duplicate timestamp',
      },
      {
        id: VERSION_NULL_ORDER_A_ID,
        recordId: RECORD_NULL_ORDER_A_ID,
        version: 1,
        bodyText: 'Null source order event A',
      },
      {
        id: VERSION_NULL_ORDER_B_ID,
        recordId: RECORD_NULL_ORDER_B_ID,
        version: 1,
        bodyText: 'Null source order event B',
      },
    ],
    recordParticipants: [
      {
        id: '19999999-9999-4999-8999-999999999999',
        recordId: RECORD_TRANSCRIPT_ID,
        personId: PERSON_ALEX_ID,
        personIdentityId: IDENTITY_ALEX_ID,
        roleKey: 'participant',
      },
      {
        id: '1aaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        recordId: RECORD_TRANSCRIPT_ID,
        personId: PERSON_WINNIE_ID,
        roleKey: 'participant',
      },
      {
        id: '1bbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        recordId: RECORD_PAGE_ID,
        personId: PERSON_ALEX_ID,
        roleKey: 'mentioned',
      },
    ],
    recordRelations: [
      {
        id: '21111111-1111-4111-8111-111111111111',
        fromRecordId: RECORD_PAGE_ID,
        toRecordId: RECORD_BLOCK_PARENT_ID,
        relationTypeKey: 'outline_parent',
        metadata: {
          sibling_index: 0,
        },
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        fromRecordId: RECORD_BLOCK_PARENT_ID,
        toRecordId: RECORD_BLOCK_CHILD_ID,
        relationTypeKey: 'outline_parent',
        metadata: {
          sibling_index: 0,
        },
      },
      {
        id: '23333333-3333-4333-8333-333333333333',
        fromRecordId: RECORD_BLOCK_PARENT_ID,
        toRecordId: RECORD_BLOCK_SIBLING_ID,
        relationTypeKey: 'outline_parent',
        metadata: {
          sibling_index: 1,
        },
      },
      {
        id: '24444444-4444-4444-8444-444444444444',
        fromRecordId: RECORD_PAGE_ID,
        toRecordId: RECORD_BLOCK_CHILD_ID,
        relationTypeKey: 'ref_block',
      },
      {
        id: '25555555-5555-4555-8555-555555555555',
        fromRecordId: RECORD_INCOMING_ID,
        toRecordId: RECORD_PAGE_ID,
        relationTypeKey: 'ref_page',
      },
      {
        id: '2ccccccc-cccc-4ccc-8ccc-cccccccccccc',
        fromRecordId: RECORD_BLOCK_PARENT_ID,
        toRecordId: RECORD_DELETED_SECOND_HOP_ID,
        relationTypeKey: 'ref_block',
      },
      {
        id: '2ddddddd-dddd-4ddd-8ddd-dddddddddddd',
        fromRecordId: RECORD_BLOCK_PARENT_ID,
        toRecordId: RECORD_SOFT_DELETED_COLLECTION_ID,
        relationTypeKey: 'ref_block',
      },
      {
        id: '2eeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        fromRecordId: RECORD_BLOCK_PARENT_ID,
        toRecordId: RECORD_ACTIVE_REF_TAIL_ID,
        relationTypeKey: 'ref_block',
      },
    ],
    textChunks: [
      {
        id: CHUNK_PAGE_0_ID,
        recordVersionId: VERSION_PAGE_ID,
        chunkTypeKey: 'page_rendered_section',
        profileKey: 'window_200_100',
        chunkIndex: 0,
        text: '# Main Ideas\n\nSee Secondary Page.',
        windowGroupKey: 'page:main:0',
        windowGroupOrder: 0,
      },
      {
        id: CHUNK_PAGE_1_ID,
        recordVersionId: VERSION_PAGE_ID,
        chunkTypeKey: 'page_rendered_section',
        profileKey: 'window_200_100',
        chunkIndex: 1,
        text: 'Referenced block: Child insight.',
        windowGroupKey: 'page:main:1',
        windowGroupOrder: 1,
      },
      {
        id: CHUNK_BLOCK_CHILD_ID,
        recordVersionId: VERSION_BLOCK_CHILD_ID,
        chunkTypeKey: 'block_rendered',
        profileKey: 'window_200_100',
        chunkIndex: 0,
        text: 'Child insight',
        windowGroupKey: 'block:child',
        windowGroupOrder: 0,
      },
      {
        id: CHUNK_TRANSCRIPT_ID,
        recordVersionId: VERSION_TRANSCRIPT_ID,
        chunkTypeKey: 'message_window',
        profileKey: 'window_200_100',
        chunkIndex: 0,
        text: 'Alex: Want to revisit our AI predictions?',
        windowGroupKey: 'transcript:thread-100',
        windowGroupOrder: 0,
      },
    ],
    textChunkSources: [
      {
        id: '26666666-6666-4666-8666-666666666666',
        textChunkId: CHUNK_PAGE_0_ID,
        sourceRecordVersionId: VERSION_PAGE_ID,
        sourceUnitKey: 'section:0',
        sourceUnitIndex: 0,
        charStart: 0,
        charEnd: 32,
        metadata: {
          chunk_text_char_start: 0,
          chunk_text_char_end: 32,
          window_group_key: 'page:main:0',
          window_group_order: 0,
        },
      },
      {
        id: '27777777-7777-4777-8777-777777777777',
        textChunkId: CHUNK_PAGE_1_ID,
        sourceRecordVersionId: VERSION_PAGE_ID,
        sourceUnitKey: 'section:1',
        sourceUnitIndex: 1,
        charStart: 0,
        charEnd: 31,
        metadata: {
          chunk_text_char_start: 0,
          chunk_text_char_end: 31,
          window_group_key: 'page:main:1',
          window_group_order: 1,
        },
      },
      {
        id: '28888888-8888-4888-8888-888888888888',
        textChunkId: CHUNK_TRANSCRIPT_ID,
        sourceRecordVersionId: VERSION_TRANSCRIPT_ID,
        sourceUnitKey: 'message:0',
        sourceUnitIndex: 0,
        charStart: 0,
        charEnd: 39,
        metadata: {
          chunk_text_char_start: 0,
          chunk_text_char_end: 39,
          window_group_key: 'transcript:thread-100',
          window_group_order: 0,
        },
      },
    ],
    embeddings: [
      {
        textChunkId: CHUNK_PAGE_0_ID,
        modelKey: VECTOR_MODEL_KEY,
        dimensions: VECTOR_DIMENSIONS,
        chunkTypeKey: 'page_rendered_section',
        profileKey: 'window_200_100',
        embeddingHalfvecLiteral: '[0,0,0]',
      },
      {
        textChunkId: CHUNK_PAGE_1_ID,
        modelKey: VECTOR_MODEL_KEY,
        dimensions: VECTOR_DIMENSIONS,
        chunkTypeKey: 'page_rendered_section',
        profileKey: 'window_200_100',
        embeddingHalfvecLiteral: '[0.2,0,0]',
      },
      {
        textChunkId: CHUNK_BLOCK_CHILD_ID,
        modelKey: VECTOR_MODEL_KEY,
        dimensions: VECTOR_DIMENSIONS,
        chunkTypeKey: 'block_rendered',
        profileKey: 'window_200_100',
        embeddingHalfvecLiteral: '[0.6,0,0]',
      },
      {
        textChunkId: CHUNK_TRANSCRIPT_ID,
        modelKey: VECTOR_MODEL_KEY,
        dimensions: VECTOR_DIMENSIONS,
        chunkTypeKey: 'message_window',
        profileKey: 'window_200_100',
        embeddingHalfvecLiteral: '[0.9,0,0]',
      },
    ],
  });

  await prisma.record.update({
    where: {
      id: RECORD_DELETED_SECOND_HOP_ID,
    },
    data: {
      deletedAt: new Date('2025-01-03T10:06:00.000Z'),
    },
  });
  await prisma.collection.update({
    where: {
      id: COLLECTION_SOFT_DELETED_ID,
    },
    data: {
      deletedAt: new Date('2025-01-03T10:07:00.000Z'),
    },
  });
};

export const createFixtureVectorizationService = (): VectorizationService => ({
  provider: {
    providerKey: 'fixture-provider',
    backendType: 'deterministic',
    modelKey: VECTOR_MODEL_KEY,
    dimensions: VECTOR_DIMENSIONS,
    capabilities: {
      supportsBatching: true,
      supportsQueryEmbedding: true,
      expectedDimensions: VECTOR_DIMENSIONS,
      l2Normalized: true,
    },
    formatter: {
      formatDocument: (value: string): string => value,
      formatQuery: (value: string): string => value,
    },
    embedBatch: (_inputs: readonly string[]) => Promise.resolve([]),
  },
  config: {
    batchSize: 1,
    concurrency: 1,
    retryPolicy: {
      maxAttempts: 1,
      baseDelayMs: 0,
    },
    normalizeVectors: true,
  },
  vectorize: () =>
    Promise.resolve({
      vectors: [[0, 0, 0]],
      modelKey: VECTOR_MODEL_KEY,
      dimensions: VECTOR_DIMENSIONS,
      providerKey: 'fixture-provider',
      backendType: 'deterministic',
    }),
});
