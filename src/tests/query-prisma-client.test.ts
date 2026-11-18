import { Prisma, PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createQueryPrismaClient } from '../query/query-prisma-client';
import { activeRecordWhere } from '../query/soft-delete';

void test('query prisma client forwards raw SQL operations without enforcing active views', async () => {
  const rawUnsafeCalls: unknown[][] = [];
  const rawCalls: unknown[][] = [];
  const rawTypedCalls: unknown[][] = [];
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      rawUnsafeCalls.push([...args]);
      return Promise.resolve([]);
    },
    $queryRaw: (...args: readonly unknown[]) => {
      rawCalls.push([...args]);
      return Promise.resolve([]);
    },
    $queryRawTyped: (...args: readonly unknown[]) => {
      rawTypedCalls.push([...args]);
      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const guarded = createQueryPrismaClient(prisma);

  await guarded.$queryRawUnsafe('SELECT id FROM records');
  await guarded.$queryRaw`SELECT id FROM ${Prisma.raw('records')}`;

  const queryRawTyped = (guarded as unknown as { readonly $queryRawTyped?: unknown })
    .$queryRawTyped;
  assert.equal(typeof queryRawTyped, 'function');
  await (queryRawTyped as (...args: readonly unknown[]) => Promise<readonly unknown[]>)({
    sql: 'SELECT id FROM records',
  });

  assert.equal(rawUnsafeCalls.length, 1);
  assert.equal(rawCalls.length, 1);
  assert.equal(rawTypedCalls.length, 1);
});

void test('query prisma guard auto-scopes soft-deletable model reads', async () => {
  const findManyCalls: unknown[] = [];
  const prisma = {
    record: {
      findMany: (...args: readonly unknown[]) => {
        findManyCalls.push(...args);
        return Promise.resolve([]);
      },
    },
  } as unknown as PrismaClient;
  const guarded = createQueryPrismaClient(prisma);

  await guarded.record.findMany({
    where: {
      recordTypeKey: 'note_page',
    },
  });

  assert.equal(findManyCalls.length, 1);
  assert.deepEqual(findManyCalls[0], {
    where: {
      AND: [
        activeRecordWhere(),
        {
          recordTypeKey: 'note_page',
        },
      ],
    },
  });
});

void test('query prisma guard blocks unique reads on soft-deletable roots', () => {
  const prisma = {
    record: {
      findUnique: () => Promise.resolve(null),
    },
  } as unknown as PrismaClient;
  const guarded = createQueryPrismaClient(prisma);

  assert.throws(
    () =>
      guarded.record.findUnique({
        where: {
          id: '11111111-1111-4111-8111-111111111111',
        },
      }),
    /must not call record\.findUnique/u,
  );
});
