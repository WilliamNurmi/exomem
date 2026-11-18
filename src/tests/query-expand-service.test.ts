import { ContentModality, PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createExpandService } from '../query/expand-service';
import { activeRelationEndpointWhere } from '../query/soft-delete';

const FOCUS_RECORD_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '22222222-2222-4222-8222-222222222222';

void test('expand temporal context does not short-circuit when withinCollection is false', async () => {
  const rawCalls: unknown[][] = [];
  const prisma = {
    record: {
      findFirst: () =>
        Promise.resolve({
          id: FOCUS_RECORD_ID,
          sourceId: 'source-id',
          collectionId: 'collection-id',
          recordTypeKey: 'messenger_message',
          modality: 'TEXT' as ContentModality,
          externalId: 'focus',
          occurredAt: new Date('2025-01-01T10:00:00.000Z'),
          sourceOrderKey: '0002',
          metadata: null,
          deletedAt: null,
          currentVersionId: VERSION_ID,
          authorPersonId: null,
          authorIdentityId: null,
          source: {
            key: 'mcp_fixture_messenger',
            deletedAt: null,
          },
          collection: {
            deletedAt: null,
          },
        }),
    },
    recordVersion: {
      findUnique: () =>
        Promise.resolve({
          id: VERSION_ID,
          version: 1,
          title: null,
          bodyText: null,
          languageCode: null,
          startAt: null,
          endAt: null,
          durationMs: null,
          localTimezone: null,
          localUtcOffsetMinutes: null,
          metadata: null,
          ingestionRunId: null,
        }),
    },
    recordRelation: {
      findMany: () => Promise.resolve([]),
    },
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      rawCalls.push([...args]);
      const sql = String(args[0] ?? '');

      if (sql.includes('WHERE r.id = ANY($1::uuid[])')) {
        return Promise.resolve([
          {
            id: FOCUS_RECORD_ID,
            sourceKey: 'mcp_fixture_messenger',
            collectionId: 'collection-id',
            recordTypeKey: 'messenger_message',
            modality: 'TEXT' as ContentModality,
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'focus',
            title: null,
            authorPersonId: null,
            authorDisplayName: null,
            snippet: 'focus',
            sourceOrderKey: '0002',
          },
        ]);
      }

      if (sql.includes('timelineRank" <')) {
        return Promise.resolve([
          {
            id: '33333333-3333-4333-8333-333333333333',
            sourceKey: 'mcp_fixture_messenger',
            collectionId: 'collection-id',
            recordTypeKey: 'messenger_message',
            modality: 'TEXT' as ContentModality,
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'msg-early',
            title: null,
            authorPersonId: null,
            authorDisplayName: null,
            snippet: 'before',
            sourceOrderKey: '0001',
          },
        ]);
      }

      if (sql.includes('timelineRank" >')) {
        return Promise.resolve([
          {
            id: '44444444-4444-4444-8444-444444444444',
            sourceKey: 'mcp_fixture_roam',
            collectionId: 'other-collection-id',
            recordTypeKey: 'note_block',
            modality: 'TEXT' as ContentModality,
            occurredAt: new Date('2025-01-02T10:00:00.000Z'),
            externalId: 'outside-collection',
            title: null,
            authorPersonId: null,
            authorDisplayName: null,
            snippet: 'after',
            sourceOrderKey: '0001',
          },
        ]);
      }

      throw new Error(`Unexpected raw query in test: ${sql}`);
    },
  } as unknown as PrismaClient;
  const service = createExpandService({
    prisma,
  });
  const response = await service({
    ref: {
      id: FOCUS_RECORD_ID,
    },
    outline: {
      ancestorsDepth: 0,
      childrenDepth: 0,
      includeSiblings: false,
    },
    temporalContext: {
      withinCollection: false,
      before: 1,
      after: 1,
    },
  });

  assert.ok(response.temporal !== undefined);
  assert.equal(response.temporal.before.length, 1);
  assert.equal(response.temporal.after.length, 1);
  assert.equal(response.temporal.after[0]?.record.collectionId, 'other-collection-id');

  const temporalSql = rawCalls.slice(1).map((call) => String(call[0] ?? ''));
  const focusSql = String(rawCalls[0]?.[0] ?? '');

  assert.equal(
    temporalSql.some((sql) => sql.includes('AND r.collection_id = $1::uuid')),
    false,
  );
  assert.match(focusSql, /FROM active_records r/u);
  assert.match(focusSql, /LEFT JOIN active_people p/u);
  assert.match(focusSql, /p\.id::text AS "authorPersonId"/u);
  assert.doesNotMatch(focusSql, /r\.author_person_id::text AS "authorPersonId"/u);
  assert.equal(
    temporalSql.every((sql) => sql.includes('LEFT JOIN active_people p')),
    true,
  );
  assert.equal(
    temporalSql.every((sql) => sql.includes('p.id::text AS "authorPersonId"')),
    true,
  );
  assert.equal(
    temporalSql.every((sql) => !sql.includes('r.author_person_id::text AS "authorPersonId"')),
    true,
  );
});

void test('expand links exclude outline edges by default, compact edge metadata, and honor recordSnippets', async () => {
  const NEIGHBOR_SINGLE = '55555555-5555-4555-8555-555555555555';
  const NEIGHBOR_MULTI = '66666666-6666-4666-8666-666666666666';
  const relationWhereClauses: unknown[] = [];
  const neighborRow = (id: string, externalId: string) => ({
    id,
    sourceKey: 'mcp_fixture_roam',
    collectionId: 'collection-id',
    recordTypeKey: 'note_block',
    modality: 'TEXT' as ContentModality,
    occurredAt: new Date('2025-01-01T10:00:00.000Z'),
    externalId,
    title: null,
    authorPersonId: null,
    authorDisplayName: null,
    snippet: `${externalId} snippet`,
    sourceOrderKey: '0001',
  });
  const prisma = {
    record: {
      findFirst: () =>
        Promise.resolve({
          id: FOCUS_RECORD_ID,
          sourceId: 'source-id',
          collectionId: 'collection-id',
          recordTypeKey: 'note_block',
          modality: 'TEXT' as ContentModality,
          externalId: 'focus',
          occurredAt: new Date('2025-01-01T10:00:00.000Z'),
          sourceOrderKey: '0002',
          metadata: null,
          deletedAt: null,
          currentVersionId: VERSION_ID,
          authorPersonId: null,
          authorIdentityId: null,
          source: {
            key: 'mcp_fixture_roam',
            deletedAt: null,
          },
          collection: {
            deletedAt: null,
          },
        }),
    },
    recordVersion: {
      findUnique: () =>
        Promise.resolve({
          id: VERSION_ID,
          version: 1,
          title: null,
          bodyText: null,
          languageCode: null,
          startAt: null,
          endAt: null,
          durationMs: null,
          localTimezone: null,
          localUtcOffsetMinutes: null,
          metadata: null,
          ingestionRunId: null,
        }),
    },
    recordRelation: {
      findMany: (args: { readonly where: Record<string, unknown> }) => {
        relationWhereClauses.push(args.where);

        if ('fromRecordId' in args.where) {
          return Promise.resolve([
            {
              fromRecordId: FOCUS_RECORD_ID,
              toRecordId: NEIGHBOR_SINGLE,
              relationTypeKey: 'ref_block',
              metadata: {
                line_start: 1,
                source_path: 'Note.md',
                occurrence_count: 1,
                occurrences: [
                  {
                    line_start: 1,
                    source_path: 'Note.md',
                  },
                ],
              },
            },
            {
              fromRecordId: FOCUS_RECORD_ID,
              toRecordId: NEIGHBOR_MULTI,
              relationTypeKey: 'ref_block',
              metadata: {
                line_start: 1,
                source_path: 'Note.md',
                occurrence_count: 2,
                occurrences: [
                  {
                    line_start: 1,
                    source_path: 'Note.md',
                  },
                  {
                    line_start: 9,
                    source_path: 'Note.md',
                  },
                ],
              },
            },
          ]);
        }

        return Promise.resolve([]);
      },
    },
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const sql = String(args[0] ?? '');

      if (sql.includes('WHERE r.id = ANY($1::uuid[])')) {
        const ids = args[1] as readonly string[];

        return Promise.resolve(
          [
            neighborRow(FOCUS_RECORD_ID, 'focus'),
            neighborRow(NEIGHBOR_SINGLE, 'neighbor-single'),
            neighborRow(NEIGHBOR_MULTI, 'neighbor-multi'),
          ].filter((row) => ids.includes(row.id)),
        );
      }

      throw new Error(`Unexpected raw query in test: ${sql}`);
    },
  } as unknown as PrismaClient;
  const service = createExpandService({
    prisma,
  });
  const response = await service({
    ref: {
      id: FOCUS_RECORD_ID,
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
    include: {
      recordSnippets: true,
      edgeMetadata: true,
    },
  });

  const outlineExcludingClauses = relationWhereClauses.filter((where) => {
    const relationTypeKey = (where as { relationTypeKey?: { notIn?: readonly string[] } })
      .relationTypeKey;

    return relationTypeKey?.notIn?.includes('outline_parent') ?? false;
  });

  assert.equal(outlineExcludingClauses.length, 2);
  assert.ok(response.links !== undefined);
  assert.equal(response.links.outgoing.length, 2);

  const single = response.links.outgoing.find(
    (edge) => edge.to.record.id === NEIGHBOR_SINGLE,
  );
  const multi = response.links.outgoing.find(
    (edge) => edge.to.record.id === NEIGHBOR_MULTI,
  );

  assert.ok(single !== undefined);
  assert.equal(single.to.record.snippet, 'neighbor-single snippet');
  assert.deepEqual(single.metadata, {
    line_start: 1,
    source_path: 'Note.md',
    occurrence_count: 1,
  });
  assert.ok(multi !== undefined);
  assert.deepEqual(multi.metadata, {
    occurrence_count: 2,
    occurrences: [
      {
        line_start: 1,
        source_path: 'Note.md',
      },
      {
        line_start: 9,
        source_path: 'Note.md',
      },
    ],
  });
});

void test('expand relation fetch applies active endpoint filters before limits', async () => {
  const relationCalls: unknown[] = [];
  const prisma = {
    record: {
      findFirst: () =>
        Promise.resolve({
          id: FOCUS_RECORD_ID,
          sourceId: 'source-id',
          collectionId: 'collection-id',
          recordTypeKey: 'note_block',
          modality: 'TEXT' as ContentModality,
          externalId: 'focus',
          occurredAt: new Date('2025-01-01T10:00:00.000Z'),
          sourceOrderKey: '0002',
          metadata: null,
          deletedAt: null,
          currentVersionId: VERSION_ID,
          authorPersonId: null,
          authorIdentityId: null,
          source: {
            key: 'mcp_fixture_roam',
            deletedAt: null,
          },
          collection: {
            deletedAt: null,
          },
        }),
    },
    recordVersion: {
      findUnique: () =>
        Promise.resolve({
          id: VERSION_ID,
          version: 1,
          title: null,
          bodyText: null,
          languageCode: null,
          startAt: null,
          endAt: null,
          durationMs: null,
          localTimezone: null,
          localUtcOffsetMinutes: null,
          metadata: null,
          ingestionRunId: null,
        }),
    },
    recordRelation: {
      findMany: (...args: readonly unknown[]) => {
        relationCalls.push(...args);
        return Promise.resolve([]);
      },
    },
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const sql = String(args[0] ?? '');

      if (sql.includes('WHERE r.id = ANY($1::uuid[])')) {
        return Promise.resolve([
          {
            id: FOCUS_RECORD_ID,
            sourceKey: 'mcp_fixture_roam',
            collectionId: 'collection-id',
            recordTypeKey: 'note_block',
            modality: 'TEXT' as ContentModality,
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: 'focus',
            title: null,
            authorPersonId: null,
            authorDisplayName: null,
            snippet: 'focus',
            sourceOrderKey: '0002',
          },
        ]);
      }

      throw new Error(`Unexpected raw query in test: ${sql}`);
    },
  } as unknown as PrismaClient;
  const service = createExpandService({
    prisma,
  });
  const response = await service({
    ref: {
      id: FOCUS_RECORD_ID,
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
        limit: 2,
      },
    },
  });

  assert.equal(response.links, undefined);
  assert.equal(relationCalls.length, 2);

  const firstCall = relationCalls[0] as {
    readonly take: number | undefined;
    readonly where: {
      readonly fromRecord?: {
        readonly is?: {
          readonly deletedAt: null;
          readonly source: { readonly deletedAt: null };
          readonly OR: readonly unknown[];
        };
      };
      readonly toRecord?: {
        readonly is?: {
          readonly deletedAt: null;
          readonly source: { readonly deletedAt: null };
          readonly OR: readonly unknown[];
        };
      };
    };
  };

  assert.equal(firstCall.take, 2);
  const fromRecordFilter = firstCall.where.fromRecord;
  const toRecordFilter = firstCall.where.toRecord;
  const expectedEndpointWhere = activeRelationEndpointWhere();

  assert.ok(fromRecordFilter?.is !== undefined);
  assert.ok(toRecordFilter?.is !== undefined);
  assert.deepEqual(fromRecordFilter.is, expectedEndpointWhere);
  assert.deepEqual(toRecordFilter.is, expectedEndpointWhere);
});
