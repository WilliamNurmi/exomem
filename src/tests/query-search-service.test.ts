import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  VectorizationRequest,
  VectorizationService,
} from '../ingestion/vectorization';
import { createSearchService, resolveOrientingLabel } from '../query/search-service';

const VECTOR_MODEL_KEY = 'search_test_model';
const VECTOR_DIMENSIONS = 3;

void test('search service forwards queryInstruction to vectorization', async () => {
  const captured = {
    vectorizationRequest: null as VectorizationRequest | null,
  };
  const prisma = {
    $queryRawUnsafe: () => Promise.resolve([]),
  } as unknown as PrismaClient;
  const service = createSearchService({
    prisma,
    vectorizationService: {
      ...createFixtureVectorizationService(),
      vectorize: (request: VectorizationRequest) => {
        captured.vectorizationRequest = request;

        return Promise.resolve({
          vectors: [[0, 0, 0]],
          modelKey: VECTOR_MODEL_KEY,
          dimensions: VECTOR_DIMENSIONS,
          providerKey: 'fixture-provider',
          backendType: 'deterministic',
        });
      },
    },
  });

  await service({
    query: 'find planning memories',
    queryInstruction: 'Retrieve passages about travel planning',
  });

  assert.equal(
    captured.vectorizationRequest?.queryInstruction,
    'Retrieve passages about travel planning',
  );
});

void test('search service applies rendered defaults when chunkTypeKeys are omitted', async () => {
  const captured = {
    params: [] as readonly unknown[],
  };
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      captured.params = args.slice(1);
      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });

  await service({
    query: 'hello',
    textView: 'rendered',
  });

  const chunkTypes = findChunkTypesParam(captured.params);

  assert.ok(chunkTypes !== undefined);
  assert.ok(chunkTypes.includes('block_rendered'));
  assert.ok(chunkTypes.includes('page_rendered_section'));
  assert.ok(chunkTypes.includes('message_window'));
  assert.equal(chunkTypes.includes('block_canonical'), false);
});

void test('search service infers rendered note chunks from note-scoped filters', async () => {
  const cases = [
    {
      filter: {
        sourceKeys: ['obsidian'],
      },
    },
    {
      filter: {
        sourceCategoryKeys: ['notes'],
      },
    },
    {
      filter: {
        recordTypeKeys: ['note_page', 'note_block'],
      },
    },
  ] as const;

  await Promise.all(
    cases.map(async (fixture) => {
      const captured = {
        params: [] as readonly unknown[],
      };
      const prisma = {
        $queryRawUnsafe: (...args: readonly unknown[]) => {
          captured.params = args.slice(1);
          return Promise.resolve([]);
        },
      } as unknown as PrismaClient;
      const service = createSearchService({
        prisma,
        vectorizationService: createFixtureVectorizationService(),
      });

      await service({
        query: 'daily note',
        textView: 'rendered',
        filter: fixture.filter,
      });

      const chunkTypes = findChunkTypesParamContaining(
        captured.params,
        'page_outline_rendered',
      );

      assert.deepEqual(chunkTypes, [
        'page_rendered_section',
        'page_outline_rendered',
        'block_rendered',
      ]);
    }),
  );
});

void test('search service applies canonical defaults when chunkTypeKeys are omitted', async () => {
  const captured = {
    params: [] as readonly unknown[],
  };
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      captured.params = args.slice(1);
      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });

  await service({
    query: 'hello',
    textView: 'canonical',
  });

  const chunkTypes = findChunkTypesParam(captured.params);

  assert.ok(chunkTypes !== undefined);
  assert.ok(chunkTypes.includes('block_canonical'));
  assert.ok(chunkTypes.includes('message_window'));
  assert.equal(chunkTypes.includes('block_rendered'), false);
  assert.equal(chunkTypes.includes('page_rendered_section'), false);
});

void test('search service excludes soft-deleted people from participant preview query', async () => {
  const captured = {
    sql: [] as readonly string[],
  };
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const sql = args[0] as string;
      captured.sql = [...captured.sql, sql];

      if (sql.includes('FROM chunk_embeddings ce')) {
        return Promise.resolve([
          {
            textChunkId: '11111111-1111-4111-8111-111111111111',
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: 0,
            chunkText: 'hello world',
            tokenCount: null,
            charStart: 0,
            charEnd: 100,
            startMs: null,
            endMs: null,
            windowGroupKey: null,
            windowGroupOrder: null,
            distance: 0.1,
            recordVersionId: '22222222-2222-4222-8222-222222222222',
            recordVersion: 1,
            recordId: '33333333-3333-4333-8333-333333333333',
            sourceKey: 'facebook_messenger',
            collectionId: null,
            recordTypeKey: 'messenger_thread_transcript',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'thread-42',
            title: 'Thread',
            authorPersonId: null,
            authorDisplayName: null,
          },
        ]);
      }

      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });

  await service({
    query: 'hello',
    textView: 'rendered',
    topK: 1,
  });

  const participantSql =
    captured.sql.find((sql) => sql.includes('FROM record_participants rp')) ?? '';

  assert.match(participantSql, /FROM record_participants rp/u);
  assert.match(participantSql, /JOIN active_people p/u);
});

void test('search service excludes soft-deleted authors from result enrichment query', async () => {
  const captured = {
    sql: [] as readonly string[],
  };
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const sql = args[0] as string;
      captured.sql = [...captured.sql, sql];
      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });

  await service({
    query: 'hello',
    textView: 'rendered',
    topK: 1,
  });

  const mainSql = captured.sql[0] ?? '';

  assert.match(mainSql, /LEFT JOIN active_people ap/u);
  assert.match(mainSql, /ap\.id::text AS "authorPersonId"/u);
  assert.doesNotMatch(mainSql, /r\.author_person_id::text AS "authorPersonId"/u);
});

void test('search service avoids text_chunk_sources fetches and returns record-oriented passages', async () => {
  const captured = {
    sql: [] as readonly string[],
  };
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const sql = String(args[0] ?? '');
      captured.sql = [...captured.sql, sql];

      if (captured.sql.length === 1) {
        return Promise.resolve([
          {
            textChunkId: '11111111-1111-4111-8111-111111111111',
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: 0,
            chunkText: 'Alex: hello world',
            tokenCount: null,
            charStart: 0,
            charEnd: 16,
            startMs: BigInt(1735725600000),
            endMs: BigInt(1735725600000),
            windowGroupKey: 'thread:42:2025-01',
            windowGroupOrder: 1,
            distance: 0.1,
            recordVersionId: '22222222-2222-4222-8222-222222222222',
            recordVersion: 3,
            recordId: '33333333-3333-4333-8333-333333333333',
            sourceKey: 'facebook_messenger',
            collectionId: null,
            recordTypeKey: 'messenger_thread_transcript',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'thread-42',
            title: 'Thread',
            authorPersonId: null,
            authorDisplayName: null,
          },
        ]);
      }

      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });
  const response = await service({
    query: 'hello',
    topK: 1,
    textView: 'rendered',
  });

  assert.equal(
    captured.sql.some((sql) => sql.includes('text_chunk_sources')),
    false,
  );
  assert.equal(response.hits.length, 1);
  assert.equal(response.hits[0].hitType, 'record');
  assert.equal(response.hits[0].version.id, '22222222-2222-4222-8222-222222222222');
  assert.equal(response.hits[0].passages.length, 1);
  assert.match(response.hits[0].passages[0].passageRef, /^passage_ref_v1_/u);
  assert.equal(response.hits[0].internals, undefined);
});

void test('search service returns internals when requested', async () => {
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const sql = String(args[0] ?? '');

      if (sql.includes('FROM chunk_embeddings')) {
        return Promise.resolve([
          {
            textChunkId: '11111111-1111-4111-8111-111111111111',
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: 0,
            chunkText: 'Alex: hello world',
            tokenCount: null,
            charStart: 0,
            charEnd: 16,
            startMs: null,
            endMs: null,
            windowGroupKey: null,
            windowGroupOrder: null,
            distance: 0.1,
            recordVersionId: '22222222-2222-4222-8222-222222222222',
            recordVersion: 1,
            recordId: '33333333-3333-4333-8333-333333333333',
            sourceKey: 'facebook_messenger',
            collectionId: null,
            recordTypeKey: 'messenger_thread_transcript',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'thread-42',
            title: 'Thread',
            authorPersonId: null,
            authorDisplayName: null,
          },
        ]);
      }

      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });
  const response = await service({
    query: 'hello',
    topK: 1,
    includeInternals: true,
    chunkTypeKeys: ['message_window'],
    profileKey: 'window_200_100',
  });

  assert.ok(response.hits[0].internals !== undefined);
});

void test('search service advances nextCursor when merged page has no visible passages', async () => {
  const recordId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const recordVersionId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const sql = String(args[0] ?? '');

      if (sql.includes('FROM chunk_embeddings')) {
        return Promise.resolve(
          Array.from({ length: 20 }, (_, index) => ({
            textChunkId: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: index,
            chunkText: `message ${index}`,
            tokenCount: null,
            charStart: index * 10,
            charEnd: index * 10 + 9,
            startMs: null,
            endMs: null,
            windowGroupKey: 'thread:1:2025-01',
            windowGroupOrder: 1,
            distance: 0.1 + index * 0.001,
            recordVersionId,
            recordVersion: 1,
            recordId,
            sourceKey: 'facebook_messenger',
            collectionId: null,
            recordTypeKey: 'messenger_thread_transcript',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'thread-42',
            title: 'Thread',
            authorPersonId: null,
            authorDisplayName: null,
          })),
        );
      }

      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });
  const firstPage = await service({
    query: 'hello',
    topK: 1,
    textView: 'rendered',
  });

  assert.equal(firstPage.hits.length, 1);
  assert.ok(firstPage.nextCursor !== undefined);

  const secondPage = await service({
    query: 'hello',
    topK: 1,
    textView: 'rendered',
    cursor: firstPage.nextCursor,
  });

  assert.equal(secondPage.hits.length, 0);
  assert.ok(secondPage.nextCursor !== undefined);
  assert.ok(
    decodeCursorOffset(secondPage.nextCursor) >
      decodeCursorOffset(firstPage.nextCursor),
  );
});

void test('search service paginates by emitted anchor rank to avoid stale intermediate pages', async () => {
  const recordAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const recordBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const recordCId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const sql = String(args[0] ?? '');

      if (sql.includes('FROM chunk_embeddings')) {
        return Promise.resolve([
          {
            textChunkId: '10000000-0000-4000-8000-000000000001',
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: 0,
            chunkText: 'Alpha',
            tokenCount: null,
            charStart: 0,
            charEnd: 5,
            startMs: null,
            endMs: null,
            windowGroupKey: 'thread:1:2025-01',
            windowGroupOrder: 1,
            distance: 0.1,
            recordVersionId: '20000000-0000-4000-8000-000000000001',
            recordVersion: 1,
            recordId: recordAId,
            sourceKey: 'facebook_messenger',
            collectionId: null,
            recordTypeKey: 'messenger_thread_transcript',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'thread-1',
            title: 'Thread A',
            authorPersonId: null,
            authorDisplayName: null,
          },
          {
            textChunkId: '10000000-0000-4000-8000-000000000002',
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: 1,
            chunkText: 'Beta',
            tokenCount: null,
            charStart: 6,
            charEnd: 10,
            startMs: null,
            endMs: null,
            windowGroupKey: 'thread:1:2025-01',
            windowGroupOrder: 1,
            distance: 0.2,
            recordVersionId: '20000000-0000-4000-8000-000000000001',
            recordVersion: 1,
            recordId: recordAId,
            sourceKey: 'facebook_messenger',
            collectionId: null,
            recordTypeKey: 'messenger_thread_transcript',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'thread-1',
            title: 'Thread A',
            authorPersonId: null,
            authorDisplayName: null,
          },
          {
            textChunkId: '10000000-0000-4000-8000-000000000003',
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: 2,
            chunkText: 'Gamma',
            tokenCount: null,
            charStart: 11,
            charEnd: 16,
            startMs: null,
            endMs: null,
            windowGroupKey: 'thread:1:2025-01',
            windowGroupOrder: 1,
            distance: 0.3,
            recordVersionId: '20000000-0000-4000-8000-000000000001',
            recordVersion: 1,
            recordId: recordAId,
            sourceKey: 'facebook_messenger',
            collectionId: null,
            recordTypeKey: 'messenger_thread_transcript',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'thread-1',
            title: 'Thread A',
            authorPersonId: null,
            authorDisplayName: null,
          },
          {
            textChunkId: '10000000-0000-4000-8000-000000000004',
            chunkTypeKey: 'block_rendered',
            profileKey: 'window_200_100',
            chunkIndex: 0,
            chunkText: 'Delta',
            tokenCount: null,
            charStart: 0,
            charEnd: 5,
            startMs: null,
            endMs: null,
            windowGroupKey: 'block:b',
            windowGroupOrder: 1,
            distance: 0.4,
            recordVersionId: '20000000-0000-4000-8000-000000000002',
            recordVersion: 1,
            recordId: recordBId,
            sourceKey: 'mcp_fixture_roam',
            collectionId: null,
            recordTypeKey: 'note_block',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:01:00.000Z'),
            externalId: 'block-b',
            title: 'Block B',
            authorPersonId: null,
            authorDisplayName: null,
          },
          {
            textChunkId: '10000000-0000-4000-8000-000000000005',
            chunkTypeKey: 'block_rendered',
            profileKey: 'window_200_100',
            chunkIndex: 0,
            chunkText: 'Epsilon',
            tokenCount: null,
            charStart: 0,
            charEnd: 7,
            startMs: null,
            endMs: null,
            windowGroupKey: 'block:c',
            windowGroupOrder: 1,
            distance: 0.5,
            recordVersionId: '20000000-0000-4000-8000-000000000003',
            recordVersion: 1,
            recordId: recordCId,
            sourceKey: 'mcp_fixture_roam',
            collectionId: null,
            recordTypeKey: 'note_block',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:02:00.000Z'),
            externalId: 'block-c',
            title: 'Block C',
            authorPersonId: null,
            authorDisplayName: null,
          },
        ]);
      }

      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
    candidateLimitMultiplier: 1,
  });
  const firstPage = await service({
    query: 'hello',
    topK: 2,
    textView: 'rendered',
  });

  assert.equal(firstPage.hits.length, 2);
  assert.equal(firstPage.hits[0].record.id, recordAId);
  assert.equal(firstPage.hits[1].record.id, recordBId);
  assert.equal(decodeCursorOffset(firstPage.nextCursor), 4);

  const secondPage = await service({
    query: 'hello',
    topK: 2,
    textView: 'rendered',
    cursor: firstPage.nextCursor,
  });

  assert.equal(secondPage.hits.length, 1);
  assert.equal(secondPage.hits[0].record.id, recordCId);
  assert.equal(secondPage.nextCursor, undefined);
});

void test('search service merges bridge chunks transitively when ranked out of order', async () => {
  const recordId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const sql = String(args[0] ?? '');

      if (sql.includes('FROM chunk_embeddings')) {
        return Promise.resolve([
          {
            textChunkId: '30000000-0000-4000-8000-000000000001',
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: 1,
            chunkText: 'first',
            tokenCount: null,
            charStart: 0,
            charEnd: 5,
            startMs: null,
            endMs: null,
            windowGroupKey: 'thread:bridge:2025-01',
            windowGroupOrder: 1,
            distance: 0.1,
            recordVersionId: '40000000-0000-4000-8000-000000000001',
            recordVersion: 1,
            recordId,
            sourceKey: 'facebook_messenger',
            collectionId: null,
            recordTypeKey: 'messenger_thread_transcript',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'thread-bridge',
            title: 'Bridge Thread',
            authorPersonId: null,
            authorDisplayName: null,
          },
          {
            textChunkId: '30000000-0000-4000-8000-000000000003',
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: 3,
            chunkText: 'third',
            tokenCount: null,
            charStart: 12,
            charEnd: 17,
            startMs: null,
            endMs: null,
            windowGroupKey: 'thread:bridge:2025-01',
            windowGroupOrder: 1,
            distance: 0.2,
            recordVersionId: '40000000-0000-4000-8000-000000000001',
            recordVersion: 1,
            recordId,
            sourceKey: 'facebook_messenger',
            collectionId: null,
            recordTypeKey: 'messenger_thread_transcript',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'thread-bridge',
            title: 'Bridge Thread',
            authorPersonId: null,
            authorDisplayName: null,
          },
          {
            textChunkId: '30000000-0000-4000-8000-000000000002',
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: 2,
            chunkText: 'second',
            tokenCount: null,
            charStart: 6,
            charEnd: 11,
            startMs: null,
            endMs: null,
            windowGroupKey: 'thread:bridge:2025-01',
            windowGroupOrder: 1,
            distance: 0.3,
            recordVersionId: '40000000-0000-4000-8000-000000000001',
            recordVersion: 1,
            recordId,
            sourceKey: 'facebook_messenger',
            collectionId: null,
            recordTypeKey: 'messenger_thread_transcript',
            modality: 'TEXT',
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'thread-bridge',
            title: 'Bridge Thread',
            authorPersonId: null,
            authorDisplayName: null,
          },
        ]);
      }

      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });
  const response = await service({
    query: 'hello',
    topK: 5,
    textView: 'rendered',
  });

  assert.equal(response.hits.length, 1);
  assert.equal(response.hits[0].passages.length, 1);
  assert.match(response.hits[0].passages[0].text, /first/u);
  assert.match(response.hits[0].passages[0].text, /second/u);
  assert.match(response.hits[0].passages[0].text, /third/u);
  assert.equal(response.hits[0].passages[0].additionalMatchesCount, 2);
});

void test(
  'search service keeps non-overlapping cross-type chunks with identical text as separate passages',
  async () => {
    const recordId = 'abababab-abab-4bab-8bab-abababababab';
    const recordVersionId = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
    const prisma = {
      $queryRawUnsafe: (...args: readonly unknown[]) => {
        const sql = String(args[0] ?? '');

        if (sql.includes('FROM chunk_embeddings')) {
          return Promise.resolve([
            {
              textChunkId: '50000000-0000-4000-8000-000000000001',
              chunkTypeKey: 'block_rendered',
              profileKey: 'window_200_100',
              chunkIndex: 0,
              chunkText: 'Repeated snippet',
              tokenCount: null,
              charStart: 0,
              charEnd: 20,
              startMs: null,
              endMs: null,
              windowGroupKey: null,
              windowGroupOrder: null,
              distance: 0.1,
              recordVersionId,
              recordVersion: 1,
              recordId,
              sourceKey: 'mcp_fixture_roam',
              collectionId: null,
              recordTypeKey: 'note_block',
              modality: 'TEXT',
              occurredAt: new Date('2025-01-01T10:00:00.000Z'),
              externalId: 'note-1',
              title: 'Note 1',
              authorPersonId: null,
              authorDisplayName: null,
            },
            {
              textChunkId: '50000000-0000-4000-8000-000000000002',
              chunkTypeKey: 'page_rendered_section',
              profileKey: 'window_400_200',
              chunkIndex: 999,
              chunkText: 'Repeated snippet',
              tokenCount: null,
              charStart: 2000,
              charEnd: 2020,
              startMs: null,
              endMs: null,
              windowGroupKey: null,
              windowGroupOrder: null,
              distance: 0.2,
              recordVersionId,
              recordVersion: 1,
              recordId,
              sourceKey: 'mcp_fixture_roam',
              collectionId: null,
              recordTypeKey: 'note_block',
              modality: 'TEXT',
              occurredAt: new Date('2025-01-01T10:00:00.000Z'),
              externalId: 'note-1',
              title: 'Note 1',
              authorPersonId: null,
              authorDisplayName: null,
            },
          ]);
        }

        return Promise.resolve([]);
      },
    } as unknown as PrismaClient;
    const service = createSearchService({
      prisma,
      vectorizationService: createFixtureVectorizationService(),
    });
    const response = await service({
      query: 'repeated',
      topK: 5,
      textView: 'rendered',
    });

    assert.equal(response.hits.length, 1);
    assert.equal(response.hits[0].passages.length, 2);
    assert.equal(response.hits[0].passages[0].additionalMatchesCount, 0);
    assert.equal(response.hits[0].passages[1].additionalMatchesCount, 0);
    assert.notEqual(
      response.hits[0].passages[0].passageRef,
      response.hits[0].passages[1].passageRef,
    );
  },
);

const findChunkTypesParam = (params: readonly unknown[]): readonly string[] | undefined =>
  params.find(
    (value): value is readonly string[] =>
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((item) => typeof item === 'string'),
  );

const findChunkTypesParamContaining = (
  params: readonly unknown[],
  chunkTypeKey: string,
): readonly string[] | undefined =>
  params.find(
    (value): value is readonly string[] =>
      Array.isArray(value) &&
      value.some((item) => item === chunkTypeKey) &&
      value.every((item) => typeof item === 'string'),
  );

const decodeCursorOffset = (cursor: string | undefined): number => {
  if (cursor === undefined) {
    throw new Error('Expected cursor to be present.');
  }

  const parsed = JSON.parse(
    Buffer.from(cursor, 'base64url').toString('utf8'),
  ) as {
    readonly offset: number;
  };

  return parsed.offset;
};

const createFixtureVectorizationService = (): VectorizationService => ({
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

void test('orienting labels anchor chats on chunk epoch bounds and other records on their date', () => {
  const occurredAt = new Date('2026-04-02T16:05:40.000Z');

  assert.equal(
    resolveOrientingLabel({
      recordTypeKey: 'voice_recording',
      occurredAt,
      startMs: BigInt(0),
      windowKey: undefined,
    }),
    '2026-04-02',
  );
  assert.equal(
    resolveOrientingLabel({
      recordTypeKey: 'messenger_thread_transcript',
      occurredAt,
      startMs: BigInt(Date.parse('2026-02-06T09:00:00.000Z')),
      windowKey: 'thread:1:2026-02',
    }),
    'Chat 2026-02-06 (thread:1:2026-02)',
  );
});
