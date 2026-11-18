import { ContentModality, PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { resolveRecordRef, resolveRecordWithVersion, resolveVersionFromChunk } from '../query/refs';
import { activeRecordWhere } from '../query/soft-delete';

const RECORD_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '22222222-2222-4222-8222-222222222222';

void test('record refs resolve from external ref and current version', async () => {
  const prisma = {
    record: {
      findFirst: () =>
        Promise.resolve({
          id: RECORD_ID,
          sourceId: 'source-id',
          collectionId: null,
          recordTypeKey: 'note_page',
          modality: 'TEXT' as ContentModality,
          externalId: 'page-1',
          occurredAt: null,
          sourceOrderKey: null,
          metadata: null,
          deletedAt: null,
          currentVersionId: VERSION_ID,
          authorPersonId: null,
          authorIdentityId: null,
          source: {
            key: 'roam',
            deletedAt: null,
          },
        }),
    },
    recordVersion: {
      findUnique: () =>
        Promise.resolve({
          id: VERSION_ID,
          version: 1,
          title: 'Page 1',
          bodyText: 'Body',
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
  } as unknown as PrismaClient;
  const record = await resolveRecordRef(prisma, {
    sourceKey: 'roam',
    recordTypeKey: 'note_page',
    externalId: 'page-1',
  });
  const resolved = await resolveRecordWithVersion(prisma, {
    ref: {
      id: record.id,
    },
    version: 'current',
  });

  assert.equal(record.id, RECORD_ID);
  assert.equal(resolved.version.id, VERSION_ID);
});

void test('resolveVersionFromChunk uses active record scope in chunk lookup', async () => {
  const chunkLookupCalls: unknown[] = [];
  const prisma = {
    textChunk: {
      findFirst: (...args: readonly unknown[]) => {
        chunkLookupCalls.push(...args);
        return Promise.resolve(null);
      },
    },
  } as unknown as PrismaClient;

  await assert.rejects(
    resolveVersionFromChunk(prisma, '33333333-3333-4333-8333-333333333333'),
    /could not be resolved/u,
  );

  assert.equal(chunkLookupCalls.length, 1);
  assert.deepEqual(
    (chunkLookupCalls[0] as { readonly where: unknown }).where,
    {
      id: '33333333-3333-4333-8333-333333333333',
      recordVersion: {
        is: {
          record: {
            is: activeRecordWhere(),
          },
        },
      },
    },
  );
});

void test('resolveVersionFromChunk active scope includes collection visibility rules', async () => {
  const chunkLookupCalls: unknown[] = [];
  const prisma = {
    textChunk: {
      findFirst: (...args: readonly unknown[]) => {
        chunkLookupCalls.push(...args);
        return Promise.resolve(null);
      },
    },
  } as unknown as PrismaClient;

  await assert.rejects(
    resolveVersionFromChunk(prisma, '43333333-3333-4333-8333-333333333333'),
    /could not be resolved/u,
  );

  assert.equal(chunkLookupCalls.length, 1);
  const recordWhere = (
    (chunkLookupCalls[0] as {
      readonly where: {
        readonly recordVersion: {
          readonly is: {
            readonly record: {
              readonly is: {
                readonly OR: readonly unknown[];
              };
            };
          };
        };
      };
    }).where.recordVersion.is.record.is
  );

  assert.equal(Array.isArray(recordWhere.OR), true);
  assert.equal(recordWhere.OR.length, 2);
});

void test('resolveRecordRef excludes records in soft-deleted collections', async () => {
  const recordFindCalls: unknown[] = [];
  const prisma = {
    record: {
      findFirst: (...args: readonly unknown[]) => {
        recordFindCalls.push(...args);
        return Promise.resolve(null);
      },
    },
  } as unknown as PrismaClient;

  await assert.rejects(
    resolveRecordRef(prisma, {
      id: RECORD_ID,
    }),
    /could not be resolved/u,
  );

  assert.equal(recordFindCalls.length, 1);
  assert.deepEqual(
    (recordFindCalls[0] as { readonly where: unknown }).where,
    {
      AND: [
        activeRecordWhere(),
        {
          id: RECORD_ID,
        },
      ],
    },
  );
});

void test('resolveRecordRef external refs exclude records in soft-deleted collections', async () => {
  const recordFindCalls: unknown[] = [];
  const prisma = {
    record: {
      findFirst: (...args: readonly unknown[]) => {
        recordFindCalls.push(...args);
        return Promise.resolve(null);
      },
    },
  } as unknown as PrismaClient;

  await assert.rejects(
    resolveRecordRef(prisma, {
      sourceKey: 'roam',
      recordTypeKey: 'note_page',
      externalId: 'page-1',
    }),
    /could not be resolved/u,
  );

  assert.equal(recordFindCalls.length, 1);
  assert.deepEqual(
    (recordFindCalls[0] as { readonly where: unknown }).where,
    {
      AND: [
        activeRecordWhere(),
        {
          source: {
            is: {
              key: 'roam',
            },
          },
          recordTypeKey: 'note_page',
          externalId: 'page-1',
        },
      ],
    },
  );
});
