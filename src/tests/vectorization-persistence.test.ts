import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { persistChunkEmbeddings } from '../ingestion/vectorization/persistence';

const createDeferred = <T,>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} => {
  let mutatingResolve: ((value: T) => void) | undefined;
  // Promise executor requires imperative capture of resolve.
  const promise = new Promise<T>((resolve) => {
    mutatingResolve = resolve;
  });

  if (mutatingResolve === undefined) {
    throw new Error('Failed to capture deferred resolver.');
  }

  return {
    promise,
    resolve: mutatingResolve,
  };
};

const flushAsyncWork = async (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

void test('persistChunkEmbeddings materializes embedding payloads one batch at a time', async () => {
  const payloads: string[] = [];
  const accessedRows: string[] = [];
  const firstInsert = createDeferred<number>();
  const secondInsert = createDeferred<number>();
  const prisma = {
    $executeRawUnsafe: (_sql: string, payload: string) => {
      payloads.push(payload);

      return payloads.length === 1 ? firstInsert.promise : secondInsert.promise;
    },
  } as unknown as PrismaClient;

  const rows = ['a', 'b', 'c', 'd'].map((rowId, index) => ({
    id: `embedding_${rowId}`,
    textChunkId: `chunk_${rowId}`,
    modelKey: 'test_model',
    dimensions: 2,
    chunkTypeKey: 'message_window',
    profileKey: 'window_200_100',
    get values(): readonly number[] {
      accessedRows.push(rowId);

      return [index + 0.1, index + 0.2];
    },
    metadata: {
      row_id: rowId,
    },
  }));

  const persistencePromise = persistChunkEmbeddings(prisma, rows, 2);
  await flushAsyncWork();

  assert.equal(payloads.length, 1);
  assert.deepEqual(accessedRows, ['a', 'b']);

  firstInsert.resolve(1);
  await flushAsyncWork();

  assert.equal(payloads.length, 2);
  assert.deepEqual(accessedRows, ['a', 'b', 'c', 'd']);

  secondInsert.resolve(1);
  await persistencePromise;
});
