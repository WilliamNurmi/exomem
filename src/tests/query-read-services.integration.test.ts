import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createExpandService } from '../query/expand-service';
import { createGetService } from '../query/get-service';
import { createListCollectionsService } from '../query/list-collections-service';
import { createListRecordsService } from '../query/list-records-service';
import { createResolvePersonService } from '../query/resolve-person-service';
import { createSearchService } from '../query/search-service';
import {
  CHUNK_TRANSCRIPT_ID,
  COLLECTION_THREAD_ID,
  PERSON_ALEX_ID,
  RECORD_ACTIVE_REF_TAIL_ID,
  RECORD_BLOCK_CHILD_ID,
  RECORD_BLOCK_PARENT_ID,
  RECORD_DELETED_SECOND_HOP_ID,
  RECORD_MESSAGE_EARLY_ID,
  RECORD_MESSAGE_LATE_ID,
  RECORD_NULL_ORDER_A_ID,
  RECORD_NULL_ORDER_B_ID,
  RECORD_PAGE_ID,
  RECORD_SOFT_DELETED_COLLECTION_ID,
  RECORD_TRANSCRIPT_ID,
  SOURCE_MESSENGER_KEY,
  SOURCE_ROAM_KEY,
  createFixtureVectorizationService,
  seedReadServicesFixture,
} from './fixtures/mcp/read-services-fixture';
import { createScratchDatabaseContext } from './support/scratch-database';

const EXPECTED_MARKDOWN_PATH = resolve(
  process.cwd(),
  'src/tests/fixtures/mcp/expected/record-markdown.md',
);
const EXPECTED_EXPAND_PATH = resolve(
  process.cwd(),
  'src/tests/fixtures/mcp/expected/expand-neighbourhood.json',
);

const scratchContext = createScratchDatabaseContext(
  'exomem_test_query_read_services',
);
const prisma = scratchContext.createClient();

test.before(async () => {
  await scratchContext.provisionOrThrow();
  await seedReadServicesFixture(prisma);
});

test.after(async () => {
  await prisma.$disconnect();
  await scratchContext.drop();
});

void test('search service returns stable record-oriented hits for seeded fixtures', async () => {
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });
  const response = await service({
    query: 'main ideas',
    topK: 2,
    textView: 'rendered',
    filter: {
      sourceKeys: [SOURCE_ROAM_KEY],
    },
  });

  const normalized = {
    hits: response.hits.map((hit) => ({
      recordTypeKey: hit.record.recordTypeKey,
      sourceKey: hit.record.sourceKey,
      versionId: hit.version.id,
      passageCount: hit.passages.length,
      firstPassageRefPrefix: hit.passages[0]?.passageRef.slice(0, 15),
      firstPassageText: hit.passages[0]?.text,
    })),
  };

  assert.equal(normalized.hits.length, 1);
  assert.equal(normalized.hits[0]?.recordTypeKey, 'note_page');
  assert.equal(normalized.hits[0]?.passageCount, 2);
  assert.equal(normalized.hits[0]?.firstPassageRefPrefix, 'passage_ref_v1_');
});

void test('search service defaults include messenger chunks without explicit chunkTypeKeys', async () => {
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });
  const response = await service({
    query: 'ai predictions',
    topK: 5,
    textView: 'rendered',
    filter: {
      sourceKeys: [SOURCE_MESSENGER_KEY],
      recordTypeKeys: ['messenger_thread_transcript'],
    },
  });

  assert.equal(response.hits.length, 1);
  assert.equal(response.hits[0]?.record.id, RECORD_TRANSCRIPT_ID);
  assert.equal(response.hits[0]?.passages.length, 1);
  assert.match(response.hits[0]?.passages[0]?.text ?? '', /AI predictions/u);
});

void test('search service paginates record-oriented passage results', async () => {
  const service = createSearchService({
    prisma,
    vectorizationService: createFixtureVectorizationService(),
  });
  const firstPage = await service({
    query: 'main ideas',
    topK: 1,
    textView: 'rendered',
    filter: {
      sourceKeys: [SOURCE_ROAM_KEY],
    },
  });

  assert.equal(firstPage.hits.length, 1);
  assert.equal(firstPage.hits[0]?.record.id, RECORD_PAGE_ID);
  assert.ok(firstPage.nextCursor !== undefined);
  const firstPassageRef = firstPage.hits[0]?.passages[0]?.passageRef;

  const secondPage = await service({
    query: 'main ideas',
    topK: 1,
    textView: 'rendered',
    filter: {
      sourceKeys: [SOURCE_ROAM_KEY],
    },
    cursor: firstPage.nextCursor,
  });

  assert.equal(secondPage.hits.length, 1);
  assert.equal(secondPage.hits[0]?.record.id, RECORD_PAGE_ID);
  assert.ok(secondPage.nextCursor !== undefined);
  assert.notEqual(secondPage.hits[0]?.passages[0]?.passageRef, firstPassageRef);

  const thirdPage = await service({
    query: 'main ideas',
    topK: 1,
    textView: 'rendered',
    filter: {
      sourceKeys: [SOURCE_ROAM_KEY],
    },
    cursor: secondPage.nextCursor,
  });

  assert.equal(thirdPage.hits.length, 1);
  assert.equal(thirdPage.hits[0]?.record.id, RECORD_BLOCK_CHILD_ID);
  assert.equal(thirdPage.nextCursor, undefined);
});

void test('get service reconstructs markdown read from persisted section chunks', async () => {
  const service = createGetService({
    prisma,
  });
  const response = await service({
    target: {
      ref: {
        id: RECORD_PAGE_ID,
      },
    },
    textView: 'agent',
    format: 'markdown',
    include: {
      participants: true,
      relationsSummary: true,
    },
  });
  const expected = (await readFile(EXPECTED_MARKDOWN_PATH, 'utf8')).trimEnd();

  assert.equal(response.text, expected);
  assert.ok(response.related?.relationsSummary !== undefined);
});

void test('get service opens by textChunkId with focused chunk window', async () => {
  const service = createGetService({
    prisma,
  });
  const response = await service({
    target: {
      textChunkId: CHUNK_TRANSCRIPT_ID,
    },
    includeInternals: true,
    format: 'json',
    chunkWindow: {
      before: 0,
      after: 0,
    },
  });

  assert.ok(response.focusPassageRef !== undefined);
  const sections = response.sections;

  assert.ok(sections !== undefined);
  assert.equal(sections.length, 1);
  assert.match(sections[0].text, /AI prediction/u);
});

void test('expand service returns expected outline/link neighbourhood summary', async () => {
  const service = createExpandService({
    prisma,
  });
  const response = await service({
    ref: {
      id: RECORD_BLOCK_CHILD_ID,
    },
    outline: {
      ancestorsDepth: 2,
      childrenDepth: 0,
      includeSiblings: true,
      siblingLimit: 5,
    },
    links: {
      outgoing: {
        limit: 5,
      },
      incoming: {
        limit: 5,
      },
    },
  });
  const normalized = {
    focus: response.focus.record.recordTypeKey,
    outline: {
      ancestors: response.outline?.ancestors.length ?? 0,
      children: response.outline?.children.length ?? 0,
    },
    links: {
      outgoing: response.links?.outgoing.length ?? 0,
      incoming: response.links?.incoming.length ?? 0,
    },
  };
  const expected = JSON.parse(await readFile(EXPECTED_EXPAND_PATH, 'utf8')) as unknown;

  assert.deepEqual(normalized, expected);
});

void test('expand second-hop subgraph omits edges to nodes excluded from subgraph nodes', async () => {
  const service = createExpandService({
    prisma,
  });
  const response = await service({
    ref: {
      id: RECORD_BLOCK_CHILD_ID,
    },
    links: {
      outgoing: {
        limit: 10,
      },
      incoming: {
        limit: 10,
      },
      hops: 2,
    },
  });

  const subgraph = response.links?.subgraph;

  assert.ok(subgraph !== undefined);
  const nodeIds = new Set(subgraph.nodes.map((node) => node.id));

  assert.equal(nodeIds.has(RECORD_DELETED_SECOND_HOP_ID), false);
  assert.equal(
    subgraph.edges.some(
      (edge) => !nodeIds.has(edge.fromRecordId) || !nodeIds.has(edge.toRecordId),
    ),
    false,
  );
});

void test('expand second-hop subgraph omits nodes from soft-deleted collections', async () => {
  const service = createExpandService({
    prisma,
  });
  const response = await service({
    ref: {
      id: RECORD_BLOCK_CHILD_ID,
    },
    links: {
      outgoing: {
        limit: 10,
      },
      incoming: {
        limit: 10,
      },
      hops: 2,
    },
  });

  const subgraph = response.links?.subgraph;

  assert.ok(subgraph !== undefined);
  const nodeIds = new Set(subgraph.nodes.map((node) => node.id));

  assert.equal(nodeIds.has(RECORD_SOFT_DELETED_COLLECTION_ID), false);
  assert.equal(
    subgraph.edges.some(
      (edge) =>
        edge.fromRecordId === RECORD_SOFT_DELETED_COLLECTION_ID ||
        edge.toRecordId === RECORD_SOFT_DELETED_COLLECTION_ID,
    ),
    false,
  );
});

void test('expand link limits are applied after inactive relation endpoints are filtered', async () => {
  const service = createExpandService({
    prisma,
  });
  const response = await service({
    ref: {
      id: RECORD_BLOCK_PARENT_ID,
    },
    outline: {
      ancestorsDepth: 0,
      childrenDepth: 0,
      includeSiblings: false,
    },
    temporalContext: {
      before: 0,
      after: 0,
    },
    links: {
      outgoing: {
        relationTypeKeys: ['ref_block'],
        limit: 2,
      },
      incoming: {
        relationTypeKeys: ['ref_block'],
        limit: 1,
      },
    },
  });

  assert.ok(response.links !== undefined);
  assert.deepEqual(
    response.links.outgoing.map((item) => item.to.record.id),
    [RECORD_ACTIVE_REF_TAIL_ID],
  );
});

void test('expand temporal context keeps tie-break ordering with null source_order_key', async () => {
  const service = createExpandService({
    prisma,
  });
  const response = await service({
    ref: {
      id: RECORD_NULL_ORDER_B_ID,
    },
    temporalContext: {
      withinCollection: true,
      before: 2,
      after: 1,
    },
  });

  if (response.temporal === undefined) {
    assert.fail('Expected temporal context results for null source order tie-break test.');
  }
  assert.deepEqual(
    response.temporal.before.map((item) => item.record.id),
    [RECORD_NULL_ORDER_A_ID, RECORD_MESSAGE_LATE_ID],
  );
  assert.deepEqual(
    response.temporal.after.map((item) => item.record.id),
    [RECORD_TRANSCRIPT_ID],
  );
});

void test('list_records timeline sorting uses occurred_at and source_order_key', async () => {
  const service = createListRecordsService({
    prisma,
  });
  const response = await service({
    filter: {
      sourceKeys: [SOURCE_MESSENGER_KEY],
      recordTypeKeys: ['messenger_message', 'messenger_thread_transcript'],
    },
    sort: 'occurredAt_asc',
    includeSnippets: true,
    limit: 5,
    textView: 'rendered',
  });

  assert.deepEqual(
    response.records.slice(0, 3).map((record) => record.id),
    [RECORD_MESSAGE_EARLY_ID, RECORD_MESSAGE_LATE_ID, RECORD_TRANSCRIPT_ID],
  );
  assert.ok((response.records[0]?.snippet ?? '').includes('First message'));
});

void test('list_collections and resolve_person return fixture-scoped results', async () => {
  const listCollections = createListCollectionsService({
    prisma,
  });
  const collectionsResponse = await listCollections({
    query: 'Fixture',
    filter: {
      sourceKeys: [SOURCE_MESSENGER_KEY],
      personId: PERSON_ALEX_ID,
    },
    limit: 10,
  });

  assert.equal(collectionsResponse.collections.length, 1);
  assert.equal(collectionsResponse.collections[0]?.id, COLLECTION_THREAD_ID);

  const resolvePerson = createResolvePersonService({
    prisma,
  });
  const peopleResponse = await resolvePerson({
    query: 'alex',
    sourceKey: SOURCE_MESSENGER_KEY,
    limit: 5,
  });

  assert.equal(peopleResponse.matches[0]?.person.id, PERSON_ALEX_ID);
  assert.ok((peopleResponse.matches[0]?.reasons ?? []).includes('prefix_match'));
});
