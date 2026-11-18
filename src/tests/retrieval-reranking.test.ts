import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createRerankedSearchService } from '../retrieval';
import { createPgVectorCandidateRetriever } from '../retrieval/pgvector-candidate-retriever';
import { reciprocalRankFusion } from '../retrieval/fusion';
import { computeLinearBlendWeight, minMaxNormalize } from '../retrieval/scoring';
import { createRerankingService } from '../retrieval/reranking/service';
import { RerankingProvider } from '../retrieval/reranking/types';
import { SearchCandidate } from '../retrieval/types';

import {
  VectorizationRequest,
  VectorizationService,
} from '../ingestion/vectorization/types';

void test('minMaxNormalize returns empty list for empty input', () => {
  assert.deepEqual(minMaxNormalize([]), []);
});

void test('minMaxNormalize returns ones for constant inputs', () => {
  assert.deepEqual(minMaxNormalize([0.5, 0.5, 0.5]), [1, 1, 1]);
});

void test('minMaxNormalize scales to [0, 1]', () => {
  const normalized = minMaxNormalize([2, 4, 6]);

  assert.deepEqual(normalized, [0, 0.5, 1]);
});

void test('minMaxNormalize rejects NaN inputs', () => {
  assert.throws(() => minMaxNormalize([0.2, Number.NaN, 0.9]), /non-finite/u);
});

void test('computeLinearBlendWeight interpolates between min and max', () => {
  assert.equal(
    computeLinearBlendWeight({ rank: 1, total: 3, minWeight: 0.2, maxWeight: 0.8 }),
    0.2,
  );
  assert.equal(
    computeLinearBlendWeight({ rank: 2, total: 3, minWeight: 0.2, maxWeight: 0.8 }),
    0.5,
  );
  assert.equal(
    computeLinearBlendWeight({ rank: 3, total: 3, minWeight: 0.2, maxWeight: 0.8 }),
    0.8,
  );
});

void test('reciprocalRankFusion fuses by chunk id and is deterministic', () => {
  const shared = {
    chunkTypeKey: 'message_window',
    chunkIndex: 0,
    chunkText: 'text',
    tokenCount: null,
    charStart: null,
    charEnd: null,
    startMs: null,
    endMs: null,
    retrieval: {
      modelKey: 'model',
      dimensions: 3,
    },
    provenance: {
      recordId: 'record',
      recordVersionId: 'version',
      recordTypeKey: 'type',
      occurredAt: null,
      authorPersonId: null,
      source: { id: 'source', key: 'source_key' },
      collection: null,
    },
  } satisfies Omit<SearchCandidate, 'textChunkId' | 'profileKey' | 'retrieval'> & {
    readonly retrieval: Omit<SearchCandidate['retrieval'], 'distance'>;
  };

  const makeCandidate = (options: {
    readonly textChunkId: string;
    readonly profileKey: string;
    readonly distance: number;
  }): SearchCandidate => ({
    ...shared,
    textChunkId: options.textChunkId,
    profileKey: options.profileKey,
    retrieval: {
      ...shared.retrieval,
      distance: options.distance,
    },
  });

  const groupA = [
    makeCandidate({ textChunkId: 'chunk-a', profileKey: 'p1', distance: 0.2 }),
    makeCandidate({ textChunkId: 'chunk-b', profileKey: 'p1', distance: 0.3 }),
  ];
  const groupB = [
    makeCandidate({ textChunkId: 'chunk-b', profileKey: 'p2', distance: 0.1 }),
    makeCandidate({ textChunkId: 'chunk-c', profileKey: 'p2', distance: 0.4 }),
  ];

  const fused = reciprocalRankFusion({ groups: [groupA, groupB], k: 60 });

  assert.deepEqual(fused.map((row) => row.candidate.textChunkId), [
    'chunk-b',
    'chunk-a',
    'chunk-c',
  ]);
});

void test('reranking service retries transient provider failures', async () => {
  let mutatingCallCount = 0;

  const provider: RerankingProvider = {
    providerKey: 'flaky',
    backendType: 'test',
    modelKey: 'test-model',
    capabilities: { supportsBatching: true },
    formatter: {
      formatQuery: (text: string): string => text,
      formatDocument: (text: string): string => text,
    },
    rerankBatch: (_query, documents) => {
      mutatingCallCount += 1;

      if (mutatingCallCount === 1) {
        return Promise.reject(new Error('temporary outage'));
      }

      return Promise.resolve(
        documents.map((_, index) => ({ documentIndex: index, score: 1 })),
      );
    },
  };

  const service = createRerankingService(provider, {
    batchSize: 8,
    concurrency: 1,
    retryPolicy: { maxAttempts: 2, baseDelayMs: 0 },
  });

  const rows = await service.rerank({
    queryText: 'hello',
    documents: ['a', 'b'],
  });

  assert.equal(mutatingCallCount, 2);
  assert.equal(rows.length, 2);
});

void test('reranking service falls back to per-item rerank when batch fails', async () => {
  let mutatingCallCount = 0;

  const provider: RerankingProvider = {
    providerKey: 'batch_fallback',
    backendType: 'test',
    modelKey: 'test-model',
    capabilities: { supportsBatching: true },
    formatter: {
      formatQuery: (text: string): string => text,
      formatDocument: (text: string): string => text,
    },
    rerankBatch: (_query, documents) => {
      mutatingCallCount += 1;

      if (documents.length > 1) {
        return Promise.reject(new Error('batch not supported'));
      }

      return Promise.resolve([{ documentIndex: 0, score: 0.5 }]);
    },
  };

  const service = createRerankingService(provider, {
    batchSize: 3,
    concurrency: 1,
    retryPolicy: { maxAttempts: 1, baseDelayMs: 0 },
  });

  const rows = await service.rerank({
    queryText: 'hello',
    documents: ['one', 'two', 'three'],
  });

  assert.equal(mutatingCallCount, 4);
  assert.equal(rows.length, 3);
});

void test('pgvector candidate retriever applies requested filters in SQL', async () => {
  const capture = {
    sql: '',
    params: [] as readonly unknown[],
    statements: [] as string[],
  };

  const prisma = {
    $executeRawUnsafe: (statement: string) => {
      capture.statements.push(statement);
      return Promise.resolve(0);
    },
    $queryRawUnsafe: (sql: string, ...params: readonly unknown[]) => {
      capture.sql = sql;
      capture.params = params;

      return Promise.resolve([
        {
          textChunkId: 'chunk-1',
          chunkTypeKey: 'message_window',
          profileKey: 'window_200_100',
          chunkIndex: 0,
          chunkText: 'hello',
          tokenCount: 3,
          charStart: 0,
          charEnd: 5,
          startMs: 0n,
          endMs: null,
          recordVersionId: 'rv-1',
          recordId: 'r-1',
          recordTypeKey: 'messenger_thread_transcript',
          occurredAt: null,
          authorPersonId: null,
          sourceId: 'source-1',
          sourceKey: 'facebook',
          collectionId: 'collection-1',
          collectionExternalId: 'inbox/thread',
          collectionExternalPath: 'inbox/thread',
          collectionTitle: 'Thread',
          distance: 0.123,
        },
      ]);
    },
    $transaction: <T,>(fn: (tx: PrismaClient) => Promise<T>) => fn(prisma as unknown as PrismaClient),
  } as unknown as PrismaClient;

  const retriever = createPgVectorCandidateRetriever(prisma);

  await retriever.fetchCandidates({
    queryVector: [0, 0, 0],
    modelKey: 'model',
    dimensions: 3,
    candidateLimit: 12,
    filters: {
      sourceIds: ['11111111-1111-1111-1111-111111111111'],
      sourceKeys: ['facebook'],
      collectionExternalPathPrefixes: ['inbox/'],
      personIds: ['22222222-2222-2222-2222-222222222222'],
      occurredAtStart: new Date('2020-01-01T00:00:00.000Z'),
      occurredAtEnd: new Date('2020-01-02T00:00:00.000Z'),
      recordTypeKeys: ['messenger_thread_transcript'],
      chunkTypeKeys: ['message_window'],
      profileKeys: ['window_200_100'],
    },
  });

  assert.ok(capture.sql.includes('r.source_id = ANY('));
  assert.ok(capture.sql.includes('s.key = ANY('));
  assert.ok(capture.sql.includes('c.external_path LIKE ANY('));
  assert.ok(capture.sql.includes('record_participants'));
  assert.ok(capture.sql.includes('r.current_version_id = rv.id'));
  assert.ok(capture.sql.includes('ce.chunk_type_key = ANY('));
  assert.ok(capture.sql.includes('ce.profile_key = ANY('));

  const occurredAtStartIndex = capture.sql.indexOf('>= $');
  assert.ok(occurredAtStartIndex > 0);
  const occurredAtStartWindow = capture.sql.slice(
    Math.max(0, occurredAtStartIndex - 200),
    occurredAtStartIndex + 200,
  );
  assert.ok(occurredAtStartWindow.includes('to_timestamp(tc.end_ms'));
  assert.ok(occurredAtStartWindow.includes('::timestamptz'));

  const occurredAtEndIndex = capture.sql.indexOf('<= $');
  assert.ok(occurredAtEndIndex > 0);
  const occurredAtEndWindow = capture.sql.slice(
    Math.max(0, occurredAtEndIndex - 200),
    occurredAtEndIndex + 200,
  );
  assert.ok(occurredAtEndWindow.includes('to_timestamp(tc.start_ms'));
  assert.ok(occurredAtEndWindow.includes('::timestamptz'));
  assert.ok(capture.sql.includes('ORDER BY candidates.distance, candidates.text_chunk_id'));
  assert.ok(capture.params.length > 0);
  assert.ok(capture.statements.includes('SET LOCAL hnsw.ef_search = 60'));
});

void test('pgvector candidate retriever ignores per-profile limit for single profile', async () => {
  const capture = {
    sql: '',
    params: [] as readonly unknown[],
  };

  const prisma = {
    $executeRawUnsafe: () => Promise.resolve(0),
    $queryRawUnsafe: (sql: string, ...params: readonly unknown[]) => {
      capture.sql = sql;
      capture.params = params;

      return Promise.resolve([]);
    },
    $transaction: <T,>(fn: (tx: PrismaClient) => Promise<T>) => fn(prisma as unknown as PrismaClient),
  } as unknown as PrismaClient;

  const retriever = createPgVectorCandidateRetriever(prisma);

  await retriever.fetchCandidates({
    queryVector: [0, 0, 0],
    modelKey: 'model',
    dimensions: 3,
    candidateLimit: 12,
    perProfileCandidateLimit: 7,
    filters: {
      chunkTypeKeys: ['message_window'],
      profileKeys: ['window_200_100'],
    },
  });

  assert.equal(capture.sql.includes('UNION ALL'), false);
  assert.equal(capture.params.includes(7), false);
});

void test('pgvector candidate retriever supports exact scan mode', async () => {
  const capture = { statements: [] as string[] };

  const prisma = {
    $executeRawUnsafe: (statement: string) => {
      capture.statements.push(statement);
      return Promise.resolve(0);
    },
    $queryRawUnsafe: () => Promise.resolve([]),
    $transaction: <T,>(fn: (tx: PrismaClient) => Promise<T>) => fn(prisma as unknown as PrismaClient),
  } as unknown as PrismaClient;

  const retriever = createPgVectorCandidateRetriever(prisma, {
    vectorSearch: { mode: 'exact' },
  });

  await retriever.fetchCandidates({
    queryVector: [0, 0, 0],
    modelKey: 'model',
    dimensions: 3,
    candidateLimit: 12,
    filters: {
      chunkTypeKeys: ['message_window'],
      profileKeys: ['window_200_100'],
    },
  });

  assert.ok(capture.statements.includes('SET LOCAL enable_indexscan = off'));
  assert.ok(capture.statements.includes('SET LOCAL enable_bitmapscan = off'));
  assert.ok(capture.statements.includes('SET LOCAL enable_indexonlyscan = off'));
  assert.equal(capture.statements.some((statement) => statement.includes('hnsw.ef_search')), false);
});

void test('reranked search service accepts query embedding override', async () => {
  const candidates = [
    buildCandidate({ id: 'chunk-1', profileKey: 'p1', distance: 0.1, text: 'alpha' }),
  ];

  const candidateRetriever = {
    fetchCandidates: () => Promise.resolve(candidates),
  };

  const vectorizationService: VectorizationService = {
    ...buildVectorizationServiceStub(),
    vectorize: () => Promise.reject(new Error('vectorize should not be called')),
  };

  const rerankingService = createRerankingService(
    {
      providerKey: 'test',
      backendType: 'test',
      modelKey: 'test',
      capabilities: { supportsBatching: true },
      formatter: {
        formatQuery: (text: string): string => text,
        formatDocument: (text: string): string => text,
      },
      rerankBatch: (_query, documents) =>
        Promise.resolve(documents.map((_, index) => ({ documentIndex: index, score: 1 }))),
    },
    {
      batchSize: 4,
      concurrency: 1,
      retryPolicy: { maxAttempts: 1, baseDelayMs: 0 },
    },
  );

  const service = createRerankedSearchService({
    candidateRetriever,
    vectorizationService,
    rerankingService,
    rerankScoreNormalization: 'none',
    reciprocalRankFusionK: 60,
    defaultPerProfileCandidateLimit: 10,
    defaultCandidateLimit: 3,
    defaultRerankLimit: 1,
    defaultResultLimit: 1,
    blend: {
      minRerankWeight: 0.2,
      maxRerankWeight: 0.7,
    },
  });

  const response = await service.search({
    queryText: 'test',
    mode: 'strict',
    queryEmbedding: {
      vector: [0, 0, 0],
      modelKey: 'test-model',
      dimensions: 3,
    },
  });

  assert.equal(response.timingsMs.embeddingMs, 0);
  assert.equal(response.results.length, 1);
});

void test('reranked search service forwards queryInstruction to vectorization', async () => {
  const captured = {
    vectorizationRequest: null as VectorizationRequest | null,
  };
  const candidates = [
    buildCandidate({ id: 'chunk-1', profileKey: 'p1', distance: 0.1, text: 'alpha' }),
  ];

  const candidateRetriever = {
    fetchCandidates: () => Promise.resolve(candidates),
  };

  const vectorizationService: VectorizationService = {
    ...buildVectorizationServiceStub(),
    vectorize: (request: VectorizationRequest) => {
      captured.vectorizationRequest = request;

      return Promise.resolve({
        vectors: [[0, 0, 0]],
        modelKey: 'test-model',
        dimensions: 3,
        providerKey: 'test',
        backendType: 'test',
      });
    },
  };

  const rerankingService = createRerankingService(
    {
      providerKey: 'test',
      backendType: 'test',
      modelKey: 'test',
      capabilities: { supportsBatching: true },
      formatter: {
        formatQuery: (text: string): string => text,
        formatDocument: (text: string): string => text,
      },
      rerankBatch: (_query, documents) =>
        Promise.resolve(documents.map((_, index) => ({ documentIndex: index, score: 1 }))),
    },
    {
      batchSize: 4,
      concurrency: 1,
      retryPolicy: { maxAttempts: 1, baseDelayMs: 0 },
    },
  );

  const service = createRerankedSearchService({
    candidateRetriever,
    vectorizationService,
    rerankingService,
    rerankScoreNormalization: 'none',
    reciprocalRankFusionK: 60,
    defaultPerProfileCandidateLimit: 10,
    defaultCandidateLimit: 3,
    defaultRerankLimit: 1,
    defaultResultLimit: 1,
    blend: {
      minRerankWeight: 0.2,
      maxRerankWeight: 0.7,
    },
  });

  await service.search({
    queryText: 'test',
    mode: 'strict',
    queryInstruction: 'Retrieve passages about planning',
  });

  assert.equal(
    captured.vectorizationRequest?.queryInstruction,
    'Retrieve passages about planning',
  );
});

void test('reranked search service fail-opens in interactive mode', async () => {
  const candidates = [
    buildCandidate({ id: 'chunk-1', profileKey: 'p1', distance: 0.1, text: 'alpha' }),
    buildCandidate({ id: 'chunk-2', profileKey: 'p2', distance: 0.05, text: 'beta' }),
    buildCandidate({ id: 'chunk-3', profileKey: 'p1', distance: 0.2, text: 'gamma' }),
  ];

  const candidateRetriever = {
    fetchCandidates: () => Promise.resolve(candidates),
  };

  const vectorizationService = buildVectorizationServiceStub();

  const rerankingService = {
    provider: {
      providerKey: 'broken',
      backendType: 'test',
      modelKey: 'broken',
      capabilities: { supportsBatching: true },
      formatter: {
        formatQuery: (text: string): string => text,
        formatDocument: (text: string): string => text,
      },
      rerankBatch: (_query: string, documents: readonly string[]) =>
        Promise.resolve(documents.map((_, index) => ({ documentIndex: index, score: 0 }))),
    },
    config: {
      batchSize: 8,
      concurrency: 1,
      retryPolicy: { maxAttempts: 1, baseDelayMs: 0 },
    },
    rerank: (): Promise<
      readonly { readonly documentIndex: number; readonly score: number }[]
    > => Promise.reject(new Error('down')),
  };

  const service = createRerankedSearchService({
    candidateRetriever,
    vectorizationService,
    rerankingService: rerankingService as never,
    rerankScoreNormalization: 'min_max',
    reciprocalRankFusionK: 60,
    defaultPerProfileCandidateLimit: 10,
    defaultCandidateLimit: 3,
    defaultRerankLimit: 2,
    defaultResultLimit: 3,
    blend: {
      minRerankWeight: 0.2,
      maxRerankWeight: 0.7,
    },
  });

  const response = await service.search({
    queryText: 'test',
    mode: 'interactive',
  });

  assert.equal(response.rerankedCount, 0);
  assert.equal(response.results[0].candidate.textChunkId, 'chunk-2');
});

void test('reranked search service reranks and blends scores', async () => {
  const candidates = [
    buildCandidate({ id: 'chunk-1', profileKey: 'p1', distance: 0.1, text: 'alpha' }),
    buildCandidate({ id: 'chunk-2', profileKey: 'p2', distance: 0.05, text: 'beta' }),
    buildCandidate({ id: 'chunk-3', profileKey: 'p1', distance: 0.2, text: 'gamma' }),
  ];

  const candidateRetriever = {
    fetchCandidates: () => Promise.resolve(candidates),
  };

  const vectorizationService = buildVectorizationServiceStub();

  const rerankingService = {
    provider: {
      providerKey: 'test',
      backendType: 'test',
      modelKey: 'test',
      capabilities: { supportsBatching: true },
      formatter: {
        formatQuery: (text: string): string => text,
        formatDocument: (text: string): string => text,
      },
      rerankBatch: (_query: string, documents: readonly string[]) =>
        Promise.resolve(documents.map((_, index) => ({ documentIndex: index, score: 0 }))),
    },
    config: {
      batchSize: 8,
      concurrency: 1,
      retryPolicy: { maxAttempts: 1, baseDelayMs: 0 },
    },
    rerank: (): Promise<
      readonly { readonly documentIndex: number; readonly score: number }[]
    > =>
      Promise.resolve([
        { documentIndex: 1, score: 0.9 },
        { documentIndex: 0, score: 0.2 },
      ]),
  };

  const service = createRerankedSearchService({
    candidateRetriever,
    vectorizationService,
    rerankingService: rerankingService as never,
    rerankScoreNormalization: 'min_max',
    reciprocalRankFusionK: 60,
    defaultPerProfileCandidateLimit: 10,
    defaultCandidateLimit: 3,
    defaultRerankLimit: 2,
    defaultResultLimit: 3,
    blend: {
      minRerankWeight: 0.2,
      maxRerankWeight: 0.7,
    },
  });

  const response = await service.search({
    queryText: 'test',
    mode: 'strict',
  });

  assert.equal(response.rerankedCount, 2);
  assert.equal(response.results[0].candidate.textChunkId, 'chunk-1');
  assert.equal(response.results[1].candidate.textChunkId, 'chunk-2');
});

void test('reranked search service fails fast in strict mode when reranker fails', async () => {
  const candidates = [
    buildCandidate({ id: 'chunk-1', profileKey: 'p1', distance: 0.1, text: 'alpha' }),
  ];

  const candidateRetriever = {
    fetchCandidates: () => Promise.resolve(candidates),
  };

  const vectorizationService = buildVectorizationServiceStub();

  const rerankingService = {
    provider: {
      providerKey: 'broken',
      backendType: 'test',
      modelKey: 'broken',
      capabilities: { supportsBatching: true },
      formatter: {
        formatQuery: (text: string): string => text,
        formatDocument: (text: string): string => text,
      },
      rerankBatch: (_query: string, documents: readonly string[]) =>
        Promise.resolve(documents.map((_, index) => ({ documentIndex: index, score: 0 }))),
    },
    config: {
      batchSize: 8,
      concurrency: 1,
      retryPolicy: { maxAttempts: 1, baseDelayMs: 0 },
    },
    rerank: (): Promise<
      readonly { readonly documentIndex: number; readonly score: number }[]
    > => Promise.reject(new Error('down')),
  };

  const service = createRerankedSearchService({
    candidateRetriever,
    vectorizationService,
    rerankingService: rerankingService as never,
    rerankScoreNormalization: 'min_max',
    reciprocalRankFusionK: 60,
    defaultPerProfileCandidateLimit: 10,
    defaultCandidateLimit: 3,
    defaultRerankLimit: 1,
    defaultResultLimit: 1,
    blend: {
      minRerankWeight: 0.2,
      maxRerankWeight: 0.7,
    },
  });

  await assert.rejects(
    () =>
      service.search({
        queryText: 'test',
        mode: 'strict',
      }),
    /down/u,
  );
});

const buildVectorizationServiceStub = (): VectorizationService => ({
  provider: {
    providerKey: 'test',
    backendType: 'test',
    modelKey: 'test-model',
    dimensions: 3,
    capabilities: {
      supportsBatching: true,
      supportsQueryEmbedding: true,
      expectedDimensions: 3,
      l2Normalized: true,
    },
    formatter: {
      formatDocument: (text: string): string => text,
      formatQuery: (text: string): string => text,
    },
    embedBatch: () => Promise.resolve([[0, 0, 0]]),
  },
  config: {
    batchSize: 1,
    concurrency: 1,
    retryPolicy: { maxAttempts: 1, baseDelayMs: 0 },
    normalizeVectors: true,
  },
  vectorize: () =>
    Promise.resolve({
      vectors: [[0, 0, 0]],
      modelKey: 'test-model',
      dimensions: 3,
      providerKey: 'test',
      backendType: 'test',
    }),
});

const buildCandidate = (options: {
  readonly id: string;
  readonly profileKey: string;
  readonly distance: number;
  readonly text: string;
}): SearchCandidate => ({
  textChunkId: options.id,
  chunkTypeKey: 'message_window',
  profileKey: options.profileKey,
  chunkIndex: 0,
  chunkText: options.text,
  tokenCount: null,
  charStart: null,
  charEnd: null,
  startMs: null,
  endMs: null,
  retrieval: {
    distance: options.distance,
    modelKey: 'test-model',
    dimensions: 3,
  },
  provenance: {
    recordId: 'record',
    recordVersionId: 'version',
    recordTypeKey: 'type',
    occurredAt: null,
    authorPersonId: null,
    source: {
      id: 'source',
      key: 'source_key',
    },
    collection: null,
  },
});
