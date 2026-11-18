import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  VectorizationRequest,
  VectorizationService,
} from '../ingestion/vectorization';
import { createSearchService } from '../query/search-service';

const buildRow = (input: {
  readonly textChunkId: string;
  readonly recordId: string;
  readonly externalId: string;
  readonly title: string;
  readonly chunkText: string;
  readonly distance?: number;
  readonly lexicalScore?: number;
  readonly matchKind?: string;
}) => ({
  textChunkId: input.textChunkId,
  chunkTypeKey: 'page_rendered_section',
  profileKey: 'window_200_100',
  chunkIndex: 0,
  chunkText: input.chunkText,
  tokenCount: null,
  charStart: 0,
  charEnd: input.chunkText.length,
  startMs: null,
  endMs: null,
  windowGroupKey: `obsidian:page:${input.externalId}:rendered`,
  windowGroupOrder: 0,
  ...(input.distance === undefined ? {} : { distance: input.distance }),
  ...(input.lexicalScore === undefined
    ? {}
    : { lexicalScore: input.lexicalScore, matchKind: input.matchKind ?? 'exact_title' }),
  recordVersionId: input.recordId.replace('-8', '-9'),
  recordVersion: 1,
  recordId: input.recordId,
  sourceKey: 'obsidian',
  collectionId: null,
  recordTypeKey: 'note_page',
  modality: 'TEXT',
  occurredAt: new Date('2026-01-01T10:00:00.000Z'),
  externalId: input.externalId,
  title: input.title,
  authorPersonId: null,
  authorDisplayName: null,
});

const RECORD_A = '11111111-1111-4111-8111-111111111111';
const RECORD_B = '22222222-2222-4222-8222-222222222222';
const RECORD_C = '33333333-3333-4333-8333-333333333333';

const buildFixturePrisma = (captured: { sql: readonly string[] }): PrismaClient =>
  ({
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const sql = args[0] as string;
      captured.sql = [...captured.sql, sql];

      if (sql.includes('FROM chunk_embeddings ce')) {
        return Promise.resolve([
          buildRow({
            textChunkId: 'aaaaaaaa-0000-4000-8000-000000000001',
            recordId: RECORD_A,
            externalId: 'Semantic Winner',
            title: 'Semantic Winner',
            chunkText: 'closest by embedding distance',
            distance: 0.2,
          }),
          buildRow({
            textChunkId: 'aaaaaaaa-0000-4000-8000-000000000002',
            recordId: RECORD_B,
            externalId: 'Shared Hit',
            title: 'Shared Hit',
            chunkText: 'appears in both lists',
            distance: 0.3,
          }),
        ]);
      }

      if (sql.includes('record_matches')) {
        return Promise.resolve([
          buildRow({
            textChunkId: 'aaaaaaaa-0000-4000-8000-000000000003',
            recordId: RECORD_C,
            externalId: 'Exact Title Note',
            title: 'Exact Title Note',
            chunkText: 'short note body',
            lexicalScore: 1.0,
            matchKind: 'exact_title',
          }),
        ]);
      }

      if (sql.includes('UNION ALL') && sql.includes('exact_phrase')) {
        return Promise.resolve([
          buildRow({
            textChunkId: 'aaaaaaaa-0000-4000-8000-000000000002',
            recordId: RECORD_B,
            externalId: 'Shared Hit',
            title: 'Shared Hit',
            chunkText: 'appears in both lists',
            lexicalScore: 0.5,
            matchKind: 'word_match',
          }),
        ]);
      }

      return Promise.resolve([]);
    },
  }) as unknown as PrismaClient;

const createFixtureVectorization = (captured: {
  vectorizeCallCount: number;
}): VectorizationService =>
  ({
    vectorize: (_request: VectorizationRequest) => {
      captured.vectorizeCallCount += 1;

      return Promise.resolve({
        vectors: [[0.1, 0.2, 0.3]],
        modelKey: 'fixture_model',
        dimensions: 3,
        providerKey: 'fixture-provider',
        backendType: 'deterministic' as const,
      });
    },
  }) as unknown as VectorizationService;

void test('hybrid search pins exact lexical matches above semantic hits and fuses scores', async () => {
  const captured = { sql: [] as readonly string[], vectorizeCallCount: 0 };
  const service = createSearchService({
    prisma: buildFixturePrisma(captured),
    vectorizationService: createFixtureVectorization(captured),
  });

  const response = await service({
    query: 'Exact Title Note',
    mode: 'hybrid',
    topK: 5,
  });

  const orderedExternalIds = response.hits.map(
    (hit) => hit.record.externalRef?.externalId,
  );

  assert.equal(orderedExternalIds[0], 'Exact Title Note');
  assert.equal(response.hits[0].score?.lexical, 1.0);
  assert.equal(response.hits[0].score.matchKind, 'exact_title');
  assert.equal(response.hits[0].passages[0]?.score?.matchKind, 'exact_title');
  // Pinned hits rank by lexical tier; a fusion-derived hybrid value would
  // contradict the ordering, so they report pinned=true and no hybrid.
  assert.equal(response.hits[0].score.pinned, true);
  assert.equal(response.hits[0].score.hybrid, undefined);
  // The shared chunk fuses both rankings and outranks the semantic-only hit.
  assert.deepEqual(orderedExternalIds.slice(1), ['Shared Hit', 'Semantic Winner']);
  const sharedHit = response.hits[1];

  assert.ok((sharedHit.score?.semantic ?? 0) > 0);
  assert.equal(sharedHit.score?.lexical, 0.5);
  assert.equal(sharedHit.score.matchKind, 'word_match');
  assert.equal(sharedHit.score.pinned, undefined);
  assert.ok((sharedHit.score.hybrid ?? 0) > 0);
  // Non-pinned hybrid values stay monotonic with the ordering.
  assert.ok(
    (sharedHit.score.hybrid ?? 0) >= (response.hits[2].score?.hybrid ?? 0),
  );
  assert.equal(response.hits[2].score?.matchKind, undefined);
  assert.equal(captured.vectorizeCallCount, 1);
});

void test('lexical search runs without vectorization and scores by lexical tier', async () => {
  const captured = { sql: [] as readonly string[], vectorizeCallCount: 0 };
  const service = createSearchService({
    prisma: buildFixturePrisma(captured),
    vectorizationService: createFixtureVectorization(captured),
  });

  const response = await service({
    query: 'Exact Title Note',
    mode: 'lexical',
    topK: 5,
  });

  assert.equal(captured.vectorizeCallCount, 0);
  assert.equal(
    response.hits[0].record.externalRef?.externalId,
    'Exact Title Note',
  );
  assert.equal(response.hits[0].score?.lexical, 1.0);
  assert.equal(response.hits[0].score.matchKind, 'exact_title');
  assert.equal(response.hits[0].score.semantic, undefined);
  assert.ok(
    captured.sql.every((sql) => !sql.includes('FROM chunk_embeddings ce')),
  );
});

void test('semantic mode keeps the offset-windowed single-query behavior', async () => {
  const captured = { sql: [] as readonly string[], vectorizeCallCount: 0 };
  const service = createSearchService({
    prisma: buildFixturePrisma(captured),
    vectorizationService: createFixtureVectorization(captured),
  });

  const response = await service({
    query: 'anything',
    mode: 'semantic',
    topK: 5,
  });

  assert.equal(captured.vectorizeCallCount, 1);
  assert.equal(
    response.hits[0].record.externalRef?.externalId,
    'Semantic Winner',
  );
  assert.equal(response.hits[0].score?.lexical, undefined);
  assert.ok(
    captured.sql.some((sql) => sql.includes('FROM chunk_embeddings ce')),
  );
  assert.ok(captured.sql.every((sql) => !sql.includes('record_matches')));
});
