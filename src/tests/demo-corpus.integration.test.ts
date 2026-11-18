import { strict as assert } from 'node:assert';
import test from 'node:test';

import { DEMO_OWNER_NAME, DEMO_PEOPLE } from '../demo/corpus';

import { ingestDemoCorpus } from './fixtures/demo/ingest-demo-corpus';
import { createScratchDatabaseContext } from './support/scratch-database';

void test('demo corpus ingests through the real Messenger, Obsidian and recordings ingesters', async (t) => {
  const scratchContext = createScratchDatabaseContext('exomem_test_demo_corpus');
  const provisioned = await scratchContext.provision();

  if (provisioned.kind === 'skip') {
    t.skip(provisioned.reason);

    return;
  }

  const prisma = scratchContext.createClient();

  try {
    const metrics = await ingestDemoCorpus(prisma);

    assert.equal(readNumber(metrics.messenger, 'processedThreadCount'), 4);
    assert.equal(readNumber(metrics.recordings, 'artifactCount'), 3);
    assert.equal(readNumber(metrics.recordings, 'vaultReferencedCount'), 1);

    const recordCounts = await prisma.$queryRaw<readonly { key: string; record_count: bigint }[]>`
      SELECT s.key, COUNT(r.id) AS record_count
      FROM active_sources s
      JOIN active_records r ON r.source_id = s.id
      GROUP BY s.key
    `;
    const countBySource = new Map(recordCounts.map((row) => [row.key, Number(row.record_count)]));
    const describeCounts = JSON.stringify(Object.fromEntries(countBySource));

    assert.ok((countBySource.get('facebook_messenger') ?? 0) >= 50, describeCounts);
    assert.ok((countBySource.get('obsidian') ?? 0) >= 12, describeCounts);
    assert.equal(countBySource.get('personal_recordings'), 3);

    const primaryUsers = await prisma.person.findMany({ where: { isPrimaryUser: true }, select: { displayName: true } });

    assert.deepEqual(primaryUsers.map((person) => person.displayName), [DEMO_OWNER_NAME]);

    const people = await prisma.person.findMany({ select: { displayName: true } });

    people.forEach((person) => { assert.ok(DEMO_PEOPLE.includes(person.displayName as (typeof DEMO_PEOPLE)[number]), person.displayName ?? 'unnamed'); });

    const rerun = await ingestDemoCorpus(prisma);

    assert.equal(readNumber(rerun.recordings, 'artifactCount'), 3);
  } finally {
    await prisma.$disconnect();
    await scratchContext.drop();
  }
});

const readNumber = (metrics: Readonly<Record<string, unknown>>, key: string): number => {
  const value = metrics[key];

  if (typeof value !== 'number') {
    throw new Error(`Expected numeric metric ${key}, got ${JSON.stringify(value)}.`);
  }

  return value;
};
