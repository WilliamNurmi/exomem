import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createResolvePersonService } from '../query/resolve-person-service';

void test('resolve person ranks exact matches above prefix and token matches', async () => {
  const prisma = {
    $queryRawUnsafe: () =>
      Promise.resolve([
        {
          personId: '11111111-1111-4111-8111-111111111111',
          personDisplayName: 'Alice',
          isPrimaryUser: false,
          identityId: '21111111-1111-4111-8111-111111111111',
          sourceKey: 'roam',
          externalId: 'alice-id',
          username: 'alice',
          identityDisplayName: 'Alice',
          profileUrl: null,
        },
        {
          personId: '22222222-2222-4222-8222-222222222222',
          personDisplayName: 'Alice Cooper',
          isPrimaryUser: false,
          identityId: null,
          sourceKey: null,
          externalId: null,
          username: null,
          identityDisplayName: null,
          profileUrl: null,
        },
        {
          personId: '33333333-3333-4333-8333-333333333333',
          personDisplayName: 'Example Person',
          isPrimaryUser: false,
          identityId: '23333333-3333-4333-8333-333333333333',
          sourceKey: 'messenger',
          externalId: null,
          username: 'the-alice-notes',
          identityDisplayName: null,
          profileUrl: null,
        },
      ]),
  } as unknown as PrismaClient;
  const service = createResolvePersonService({
    prisma,
  });
  const response = await service({
    query: 'alice',
  });

  assert.equal(response.matches.length, 3);
  assert.equal(response.matches[0].person.displayName, 'Alice');
  assert.deepEqual(response.matches[0].reasons, ['exact_match']);
  assert.equal(response.matches[1].person.displayName, 'Alice Cooper');
  assert.deepEqual(response.matches[1].reasons, ['prefix_match']);
  assert.equal(response.matches[2].person.displayName, 'Example Person');
  assert.deepEqual(response.matches[2].reasons, ['token_match']);
});

void test('resolve person ranks identity-bearing people above identity-less duplicates', async () => {
  const prisma = {
    $queryRawUnsafe: () =>
      Promise.resolve([
        {
          personId: '11111111-1111-4111-8111-111111111111',
          personDisplayName: 'Alice',
          isPrimaryUser: false,
          identityId: null,
          sourceKey: null,
          externalId: null,
          username: null,
          identityDisplayName: null,
          profileUrl: null,
        },
        {
          personId: '22222222-2222-4222-8222-222222222222',
          personDisplayName: 'Alice',
          isPrimaryUser: false,
          identityId: '32222222-2222-4222-8222-222222222222',
          sourceKey: 'messenger',
          externalId: 'alice-external',
          username: null,
          identityDisplayName: 'Alice',
          profileUrl: null,
        },
      ]),
  } as unknown as PrismaClient;
  const service = createResolvePersonService({
    prisma,
  });
  const response = await service({
    query: 'Alice',
  });

  assert.equal(response.matches.length, 2);
  assert.equal(response.matches[0].person.id, '22222222-2222-4222-8222-222222222222');
  assert.equal(response.matches[0].identities.length, 1);
  assert.equal(response.matches[1].identities.length, 0);
});

void test('resolve person scores external-id exact matches as exact_match', async () => {
  const prisma = {
    $queryRawUnsafe: () =>
      Promise.resolve([
        {
          personId: '11111111-1111-4111-8111-111111111111',
          personDisplayName: 'First Person',
          isPrimaryUser: false,
          identityId: '21111111-1111-4111-8111-111111111111',
          sourceKey: 'messenger',
          externalId: 'alice-42',
          username: null,
          identityDisplayName: null,
          profileUrl: null,
        },
        {
          personId: '22222222-2222-4222-8222-222222222222',
          personDisplayName: 'Alice-4200',
          isPrimaryUser: false,
          identityId: null,
          sourceKey: null,
          externalId: null,
          username: null,
          identityDisplayName: null,
          profileUrl: null,
        },
      ]),
  } as unknown as PrismaClient;
  const service = createResolvePersonService({
    prisma,
  });
  const response = await service({
    query: 'alice-42',
  });

  assert.equal(response.matches.length, 2);
  assert.equal(response.matches[0].person.id, '11111111-1111-4111-8111-111111111111');
  assert.deepEqual(response.matches[0].reasons, ['exact_match']);
  assert.equal(response.matches[0].score, 1);
  assert.equal(response.matches[1].person.id, '22222222-2222-4222-8222-222222222222');
  assert.deepEqual(response.matches[1].reasons, ['prefix_match']);
});

void test('resolve person keeps strongest score when later identity row is a better match', async () => {
  const prisma = {
    $queryRawUnsafe: () =>
      Promise.resolve([
        {
          personId: '11111111-1111-4111-8111-111111111111',
          personDisplayName: 'Example Person',
          isPrimaryUser: false,
          identityId: '21111111-1111-4111-8111-111111111111',
          sourceKey: 'messenger',
          externalId: null,
          username: 'notes-about-alice',
          identityDisplayName: null,
          profileUrl: null,
        },
        {
          personId: '11111111-1111-4111-8111-111111111111',
          personDisplayName: 'Example Person',
          isPrimaryUser: false,
          identityId: '22222222-2222-4222-8222-222222222222',
          sourceKey: 'messenger',
          externalId: null,
          username: null,
          identityDisplayName: 'Alice',
          profileUrl: null,
        },
      ]),
  } as unknown as PrismaClient;
  const service = createResolvePersonService({
    prisma,
  });
  const response = await service({
    query: 'alice',
  });

  assert.equal(response.matches.length, 1);
  assert.deepEqual(response.matches[0].reasons, ['exact_match']);
  assert.equal(response.matches[0].score, 1);
});

void test('resolve person omits sourceKey bind when source filter is not provided', async () => {
  const captured = {
    params: [] as readonly unknown[],
  };
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      captured.params = args.slice(1);
      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createResolvePersonService({
    prisma,
  });

  await service({
    query: 'alice',
  });

  assert.deepEqual(captured.params, ['%alice%']);
});

void test('resolve person excludes deleted-source identities from SQL match predicate', async () => {
  const captured = {
    sql: '',
  };
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      captured.sql = String(args[0] ?? '');
      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createResolvePersonService({
    prisma,
  });

  await service({
    query: 'alice',
  });

  assert.match(captured.sql, /FROM active_people p/u);
  assert.match(captured.sql, /LEFT JOIN active_person_identities pi/u);
  assert.match(captured.sql, /LEFT JOIN active_sources s/u);
  assert.match(captured.sql, /pi\.id IS NOT NULL/u);
  assert.match(captured.sql, /CASE\s+WHEN pi\.id IS NULL THEN NULL/u);
});
