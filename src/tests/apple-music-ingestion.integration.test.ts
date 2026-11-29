import { strict as assert } from 'node:assert';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { resolveDemoCorpusPaths } from '../demo/corpus';
import { appleMusicIngestor } from '../ingestion/apple-music/ingester';
import { runIngestion } from '../ingestion/core/run-ingestion';
import {
  createVectorizationFromConfig,
  DEFAULT_EMBEDDING_POLICY,
} from '../ingestion/vectorization';
import { createSearchService } from '../query/search-service';
import { createScratchDatabaseContext } from './support/scratch-database';

void test('Apple Music indexes plays and counters, retains earlier evidence, and converges', async () => {
  const scratch = createScratchDatabaseContext('exomem_test_apple_music_' + String(process.pid));
  await scratch.provisionOrThrow();
  const prisma = scratch.createClient();
  const directory = await mkdtemp(join(tmpdir(), 'apple-music-'));
  const { service } = createVectorizationFromConfig({
    backendType: 'deterministic',
    modelKey: 'deterministic_hash_v1',
    dimensions: 384,
    batchSize: 4,
    concurrency: 1,
    ...DEFAULT_EMBEDDING_POLICY,
  });
  const run = (dryRun = false) =>
    runIngestion(
      prisma,
      appleMusicIngestor(service, scratch.createClient),
      { sourceDirectoryPath: directory, modelKey: service.provider.modelKey },
      { inputPath: directory, dryRun }
    );
  const library = join(directory, 'library-' + '0'.repeat(64) + '.json');
  const csvName = 'Apple Music Play Activity.csv';
  const csv = join(directory, csvName);
  const snapshot = {
    format: 'apple_music_library_v1',
    libraryId: '1000000000000001',
    libraryTrackCount: 2,
    tracks: [],
  };
  try {
    await writeFile(library, JSON.stringify(snapshot));
    await run(true);
    assert.equal(await prisma.rawItem.count(), 0);
    await run();
    assert.equal(await prisma.rawItem.count(), 1);
    assert.equal(await prisma.record.count(), 0);
    const original = await readFile(
      join(resolveDemoCorpusPaths().appleMusicExportDirectory, csvName),
      'utf8'
    );
    await writeFile(csv, original);
    await writeFile(
      library,
      JSON.stringify({
        ...snapshot,
        tracks: [
          {
            trackId: '1000000000000002',
            title: 'Paper Moons',
            artist: 'Robin Halden',
            album: null,
            playCount: 3,
            lastPlayedAt: '2020-01-01T12:03:00Z',
          },
        ],
      })
    );
    await run();
    assert.equal(await prisma.record.count(), 2);
    assert.equal(await prisma.rawItem.count(), 3);
    const search = createSearchService({ prisma, vectorizationService: service });
    for (const type of ['music_track_play', 'apple_music_library_play_summary']) {
      const result = await search({
        query: 'Paper Moons',
        mode: 'hybrid',
        filter: { sourceKeys: ['apple_music'], recordTypeKeys: [type] },
      });
      assert.ok(result.hits[0]?.passages.length);
    }
    assert.equal((await run()).metrics.embeddings, 0);
    assert.equal(await prisma.recordVersion.count(), 2);
    await rm(library);
    await writeFile(csv, original.replace('Paper Moons', 'Paper Moons Reprise'));
    await run();
    assert.equal(await prisma.recordVersion.count(), 3);
    assert.equal(await prisma.record.count({ where: { deletedAt: null } }), 2);
    const play = await prisma.record.findFirstOrThrow({
      where: { recordTypeKey: 'music_track_play' },
      include: { currentVersion: { include: { recordVersionRawItems: true } } },
    });
    assert.ok(play.currentVersion);
    assert.equal(play.currentVersion.title, 'Paper Moons Reprise');
    assert.equal(play.currentVersion.recordVersionRawItems.length, 2);
    await prisma.chunkEmbedding.deleteMany({
      where: { textChunk: { recordVersionId: play.currentVersion.id } },
    });
    assert.equal((await run()).metrics.embeddings, 1);
    await run();
    assert.equal(await prisma.recordVersion.count(), 3);
    const colliding = (titles: readonly string[]) =>
      [
        'Song Name,Event Start Timestamp,Play Duration Milliseconds',
        ...titles.map((title) => title + ',2020-01-02T12:00:00Z,30000'),
      ].join('\n');
    await writeFile(csv, colliding(['Glass Rivers', 'Winter Garden']));
    await run();
    const readCollision = () =>
      prisma.record.findMany({
        where: { occurredAt: new Date('2020-01-02T12:00:00Z') },
        select: { id: true, currentVersion: { select: { title: true, id: true } } },
        orderBy: { externalId: 'asc' },
      });
    const beforePartial = await readCollision();
    assert.equal(beforePartial.length, 2);
    await writeFile(csv, colliding(['Winter Garden']));
    await run();
    assert.deepEqual(await readCollision(), beforePartial);
    const removed = original
      .replace('10000000000101', '10000000000109')
      .replace('Paper Moons', 'Glass Harbor');
    await writeFile(csv, removed);
    await run();
    const raw = await prisma.rawItem.findFirstOrThrow({ where: { textPayload: removed } });
    const record = await prisma.record.findFirstOrThrow({
      where: { currentVersion: { title: 'Glass Harbor' } },
    });
    await prisma.rawItem.update({ where: { id: raw.id }, data: { deletedAt: new Date() } });
    await prisma.record.update({ where: { id: record.id }, data: { deletedAt: new Date() } });
    await writeFile(csv, colliding(['Winter Garden']));
    await run();
    assert.equal(await prisma.rawItem.count({ where: { textPayload: removed } }), 1);
    assert.ok((await prisma.record.findUniqueOrThrow({ where: { id: record.id } })).deletedAt);
  } finally {
    await prisma.$disconnect();
    await scratch.drop();
    await rm(directory, { recursive: true, force: true });
  }
});
