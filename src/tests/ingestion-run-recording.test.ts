import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { runIngestion } from '../ingestion/core/run-ingestion';
import { SourceIngestor } from '../ingestion/core/types';

interface CapturedWrites {
  importBatchCreate?: { readonly importLabel?: string; readonly metadata?: Record<string, unknown> };
  ingestionRunUpdates: { readonly metrics?: Record<string, unknown>; readonly errorMessage?: string }[];
}

const buildCapturingPrisma = (captured: CapturedWrites): PrismaClient =>
  ({
    source: {
      upsert: () =>
        Promise.resolve({
          id: 'aaaaaaaa-0000-4000-8000-000000000001',
        }),
    },
    importBatch: {
      create: (input: { readonly data: CapturedWrites['importBatchCreate'] }) => {
        captured.importBatchCreate = input.data;
        return Promise.resolve({
          id: 'aaaaaaaa-0000-4000-8000-000000000002',
        });
      },
      update: () => Promise.resolve({}),
    },
    ingestionRun: {
      create: () =>
        Promise.resolve({
          id: 'aaaaaaaa-0000-4000-8000-000000000003',
        }),
      update: (input: { readonly data: CapturedWrites['ingestionRunUpdates'][number] }) => {
        captured.ingestionRunUpdates.push(input.data);
        return Promise.resolve({});
      },
    },
  }) as unknown as PrismaClient;

const stubIngestor: SourceIngestor<Record<string, never>> = {
  sourceKey: 'stub',
  sourceName: 'Stub',
  sourceCategoryKey: 'notes',
  sourceDescription: 'Stub ingestor',
  ingesterKey: 'stub',
  ingesterVersion: '0.0.1',
  run: () =>
    Promise.resolve({
      metrics: {
        itemCount: 3,
      },
    }),
};

void test('dry runs label the import batch and mark run metrics', async () => {
  const captured: CapturedWrites = { ingestionRunUpdates: [] };

  await runIngestion(buildCapturingPrisma(captured), stubIngestor, {}, {
    dryRun: true,
    importLabel: 'sample import',
    inputPath: '/tmp/input',
  });

  assert.equal(captured.importBatchCreate?.importLabel, '[dry-run] sample import');
  assert.equal(captured.ingestionRunUpdates[0]?.metrics?.dryRun, true);
  assert.equal(captured.ingestionRunUpdates[0]?.metrics?.itemCount, 3);
});

void test('dry runs without a label still get the dry-run import label', async () => {
  const captured: CapturedWrites = { ingestionRunUpdates: [] };

  await runIngestion(buildCapturingPrisma(captured), stubIngestor, {}, {
    dryRun: true,
    inputPath: '/tmp/input',
  });

  assert.equal(captured.importBatchCreate?.importLabel, '[dry-run]');
});

void test('real runs keep the plain import label and unmarked metrics', async () => {
  const captured: CapturedWrites = { ingestionRunUpdates: [] };

  await runIngestion(buildCapturingPrisma(captured), stubIngestor, {}, {
    dryRun: false,
    importLabel: 'sample import',
    inputPath: '/tmp/input',
  });

  assert.equal(captured.importBatchCreate?.importLabel, 'sample import');
  assert.equal(captured.ingestionRunUpdates[0]?.metrics?.dryRun, undefined);
});
