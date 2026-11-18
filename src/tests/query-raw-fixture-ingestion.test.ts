import { strict as assert } from 'node:assert';
import test from 'node:test';

import { ingestRawMcpFixtures } from './fixtures/mcp/raw-ingest';
import { createScratchDatabaseContext } from './support/scratch-database';

void test('raw MCP fixtures ingest successfully through real Messenger and Roam ingesters', async (t) => {
  const scratchContext = createScratchDatabaseContext(
    'exomem_test_query_fixture_ingestion',
  );
  const provisioned = await scratchContext.provision();

  if (provisioned.kind === 'skip') {
    t.skip(provisioned.reason);

    return;
  }

  const prisma = scratchContext.createClient();

  try {
    const result = await ingestRawMcpFixtures(prisma);

    assert.equal(readIntegerMetric(result.messengerMetrics, 'processedThreadCount'), 3);
    assert.equal(readIntegerMetric(result.roamMetrics, 'pageCount'), 3);
    assert.ok(readIntegerMetric(result.roamMetrics, 'chunkCount') > 0);
    assert.ok(readIntegerMetric(result.roamMetrics, 'embeddingCount') > 0);

    const importBatchCount = await prisma.importBatch.count({
      where: {
        importLabel: {
          in: ['mcp_fixture_messenger', 'mcp_fixture_roam'],
        },
      },
    });

    assert.ok(importBatchCount >= 2);
  } finally {
    await prisma.$disconnect();
    await scratchContext.drop();
  }
});

const readIntegerMetric = (
  metrics: Readonly<Record<string, unknown>>,
  key: string,
): number => {
  const raw = metrics[key];

  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw new Error(`Expected integer metric "${key}", got ${String(raw)}.`);
  }

  return raw;
};
