import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createListCollectionsService } from '../query/list-collections-service';

void test('list collections requires active person when filtering by personId', async () => {
  const calls: unknown[] = [];
  const personId = '11111111-1111-4111-8111-111111111111';
  const prisma = {
    collection: {
      findMany: (...args: readonly unknown[]) => {
        calls.push(...args);
        return Promise.resolve([]);
      },
    },
  } as unknown as PrismaClient;
  const service = createListCollectionsService({
    prisma,
  });

  await service({
    filter: {
      personId,
    },
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(
    ((calls[0] as { readonly where: { readonly members?: unknown } }).where
      .members ?? null),
    {
      some: {
        personId,
        person: {
          is: {
            deletedAt: null,
          },
        },
      },
    },
  );
});
