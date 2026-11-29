import { strict as assert } from 'node:assert';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { resolveDemoCorpusPaths } from '../demo/corpus';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { spotifyIngestor } from '../ingestion/spotify/ingester';
import {
  createVectorizationFromConfig,
  DEFAULT_EMBEDDING_POLICY,
} from '../ingestion/vectorization';
import { createGetService } from '../query/get-service';
import { createListRecordsService } from '../query/list-records-service';
import { createSearchService } from '../query/search-service';
import { createScratchDatabaseContext } from './support/scratch-database';

void test('Spotify promotes basic plays, keeps earlier evidence, heals and serves searchable plays', async () => {
  const scratch = createScratchDatabaseContext('exomem_test_spotify_' + String(process.pid));
  await scratch.provisionOrThrow();
  const prisma = scratch.createClient();
  const directory = await mkdtemp(join(tmpdir(), 'spotify-history-'));
  const { service } = createVectorizationFromConfig({
    backendType: 'deterministic',
    modelKey: 'deterministic_hash_v1',
    dimensions: 384,
    batchSize: 4,
    concurrency: 1,
    ...DEFAULT_EMBEDDING_POLICY,
  });
  const config = { sourceDirectoryPath: directory, modelKey: service.provider.modelKey };
  const run = (dryRun = false, embedding = service) =>
    runIngestion(prisma, spotifyIngestor(embedding, scratch.createClient), config, {
      inputPath: directory,
      dryRun,
    });
  try {
    const basic = join(directory, 'StreamingHistory_music_0.json');
    await writeFile(
      basic,
      JSON.stringify([
        {
          endTime: '2020-01-01 12:00',
          artistName: 'Robin Halden',
          trackName: 'Paper Moons',
          msPlayed: 30000,
        },
      ])
    );
    await run(true);
    assert.equal(await prisma.record.count(), 0);
    await run();
    const source = await prisma.source.findUniqueOrThrow({ where: { key: 'spotify' } });
    await prisma.$transaction(
      async (lock) => {
        await lock.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtextextended(${source.id}::text,0)) AS locked`;
        await assert.rejects(run(), /Another Spotify ingest is running/u);
      },
      { maxWait: 10000, timeout: 30000 }
    );
    const original = await prisma.record.findFirstOrThrow();
    await rm(basic);
    const rich = await readFile(
      join(resolveDemoCorpusPaths().spotifyExportDirectory, 'Streaming_History_Audio_0.json'),
      'utf8'
    );
    const path = join(directory, 'Streaming_History_Video_0.json');
    await writeFile(path, rich);
    const failing = { ...service, vectorize: () => Promise.reject(new Error('test interruption')) };
    await assert.rejects(run(false, failing), /test interruption/u);
    await run();
    const updated = await prisma.record.findUniqueOrThrow({
      where: { id: original.id },
      include: { currentVersion: { include: { recordVersionRawItems: true } } },
    });
    assert.equal(updated.externalId, original.externalId);
    assert.equal(updated.modality, 'VIDEO');
    assert.equal(updated.occurredAt?.toISOString(), '2020-01-01T12:00:30.000Z');
    assert.equal(updated.currentVersion?.recordVersionRawItems.length, 2);
    assert.equal(await prisma.record.count(), 2);
    const list = createListRecordsService({ prisma });
    const request = {
      filter: {
        sourceKeys: ['spotify'],
        occurredAt: { gte: '2020-01-01T12:00:00Z', lte: '2020-01-01T12:05:00Z' },
      },
      sort: 'occurredAt_asc',
      limit: 1,
    } as const;
    const first = await list(request);
    assert.equal(first.records[0].id, original.id);
    assert.ok(first.nextCursor);
    const second = await list({ ...request, cursor: first.nextCursor });
    assert.equal(second.records[0].recordTypeKey, 'podcast_episode_play');
    const limited = await list({
      ...request,
      filter: { ...request.filter, occurredAt: { lte: '2020-01-01T12:04:59Z' } },
    });
    assert.equal(limited.nextCursor, undefined);
    for (const [query, type] of [
      ['Paper Moons', 'music_track_play'],
      ['A Winter Walk', 'podcast_episode_play'],
    ]) {
      const response = await createSearchService({ prisma, vectorizationService: service })({
        query,
        mode: 'hybrid',
        filter: { sourceKeys: ['spotify'], recordTypeKeys: [type] },
      });
      const passage = response.hits[0]?.passages[0];
      assert.ok(passage);
      const opened = await createGetService({ prisma })({
        target: { passageRef: passage.passageRef },
        format: 'markdown',
      });
      assert.ok(opened.text?.includes(query));
    }
    const versions = await prisma.recordVersion.count();
    await rename(path, join(directory, 'Streaming_History_Video_1.json'));
    const noOp = await run();
    assert.equal(noOp.metrics.embeddings, 0);
    assert.equal(await prisma.recordVersion.count(), versions);
    assert.equal(await prisma.rawItem.count(), 2);
    const chunk = await prisma.textChunk.findFirstOrThrow();
    await prisma.chunkEmbedding.deleteMany({ where: { textChunkId: chunk.id } });
    const healed = await run();
    assert.equal(healed.metrics.embeddings, 1);
    // A byte-distinct export can cite the same rows in a different order.
    const reordered = [...(JSON.parse(rich) as unknown[])].reverse();
    await writeFile(join(directory, 'Streaming_History_Video_1.json'), JSON.stringify(reordered));
    assert.equal((await run(false, failing)).metrics.embeddings, 0);
    assert.ok(updated.currentVersionId);
    const supported = await prisma.recordVersion.findUniqueOrThrow({
      where: { id: updated.currentVersionId },
      include: { recordVersionRawItems: true },
    });
    assert.equal(supported.recordVersionRawItems.length, 3);
    const locators = (supported.metadata as { locators: { path: string; index: number }[] })
      .locators;
    assert.deepEqual(locators.map((l) => l.index).sort(), [0, 0, 1]);
    assert.equal(await prisma.recordVersion.count(), versions);
    await run(false, failing);
    assert.equal(
      await prisma.recordVersionRawItem.count({ where: { recordVersionId: supported.id } }),
      3
    );
  } finally {
    await prisma.$disconnect();
    await scratch.drop();
    await rm(directory, { recursive: true, force: true });
  }
});
