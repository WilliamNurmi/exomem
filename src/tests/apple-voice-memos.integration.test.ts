import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { appleVoiceMemosIngestor } from '../ingestion/apple-voice-memos/ingester';
import { runIngestion } from '../ingestion/core/run-ingestion';
import {
  createVectorizationFromConfig,
  DEFAULT_EMBEDDING_POLICY,
} from '../ingestion/vectorization';
import { AssetTooLargeError, createAssetService } from '../query/asset-service';
import { createGetService } from '../query/get-service';
import { createSearchService } from '../query/search-service';
import { createScratchDatabaseContext } from './support/scratch-database';

void test('imports original audio, adds searchable dictation and converges after changes and partial exports', async () => {
  const scratch = createScratchDatabaseContext('exomem_test_voice_memos_' + String(process.pid));
  await scratch.provisionOrThrow();
  const prisma = scratch.createClient();
  const dir = await mkdtemp(join(tmpdir(), 'voice-memos-import-'));
  const db = new DatabaseSync(join(dir, 'CloudRecordings.db'));
  const { service } = createVectorizationFromConfig({
    backendType: 'deterministic',
    modelKey: 'deterministic_hash_v1',
    dimensions: 384,
    batchSize: 4,
    concurrency: 1,
    ...DEFAULT_EMBEDDING_POLICY,
  });
  const run = (dryRun = false, directory = dir) =>
    runIngestion(
      prisma,
      appleVoiceMemosIngestor(service, scratch.createClient),
      { sourceDirectoryPath: directory, modelKey: service.provider.modelKey },
      { inputPath: directory, dryRun }
    );
  try {
    db.exec(`CREATE TABLE ZCLOUDRECORDING (ZUNIQUEID TEXT, ZPATH TEXT, ZDATE REAL, ZDURATION REAL, ZCUSTOMLABEL TEXT, ZEVICTIONDATE REAL);
      INSERT INTO ZCLOUDRECORDING VALUES ('10000000000101', 'memo.m4a', 0, 12.5, 'Garden sketch', NULL),
      ('10000000000102', 'missing.m4a', 0, 1, NULL, NULL), ('10000000000103', 'deleted.m4a', 0, 1, NULL, 60);`);
    const audio = Buffer.from([0, 0, 0, 8, 109, 111, 111, 118]);
    const file = join(dir, 'memo.m4a');
    await writeFile(file, audio);
    const preview = await run(true);
    assert.equal(preview.metrics.missingAudioCount, 1);
    assert.equal(await prisma.record.count(), 0);
    const first = await run();
    assert.equal(first.metrics.libraryCount, 2);
    assert.equal(first.metrics.withTranscriptCount, 0);
    const original = await prisma.record.findFirstOrThrow({ include: { currentVersion: true } });
    assert.ok(original.currentVersion);
    assert.equal(original.occurredAt?.toISOString(), '2001-01-01T00:00:00.000Z');
    assert.equal(original.currentVersion.durationMs, 12500);
    const checksum = createHash('sha256').update(audio).digest('hex');
    const sidecar = {
      schemaVersion: 1,
      engine: 'apple_dictation',
      locale: 'en_US',
      text: 'Plant basil in the garden.',
    };
    await writeFile(
      file + '.apple-speech.json',
      JSON.stringify({ ...sidecar, audioSHA256: 'wrong' })
    );
    await assert.rejects(run(), /does not match/u);
    await writeFile(
      file + '.apple-speech.json',
      JSON.stringify({ ...sidecar, audioSHA256: checksum })
    );
    db.exec("UPDATE ZCLOUDRECORDING SET ZCUSTOMLABEL='Seedlings' WHERE ZUNIQUEID='10000000000101'");
    await run();
    const updated = await prisma.record.findUniqueOrThrow({
      where: { id: original.id },
      include: { currentVersion: { include: { assets: true, recordVersionRawItems: true } } },
    });
    assert.equal(updated.currentVersion?.title, 'Seedlings');
    assert.equal(updated.currentVersion.languageCode, 'en');
    assert.equal(updated.currentVersion.bodyText, sidecar.text);
    assert.equal(updated.currentVersion.recordVersionRawItems.length, 3);
    assert.equal(updated.currentVersion.assets.length, 1);
    const query = 'Plant basil';
    const results = await createSearchService({ prisma, vectorizationService: service })({
      query,
      mode: 'hybrid',
      filter: { sourceKeys: ['apple_voice_memos'] },
    });
    const passage = results.hits[0]?.passages[0];
    assert.ok(passage);
    const opened = await createGetService({ prisma })({
      target: { passageRef: passage.passageRef },
      format: 'markdown',
    });
    assert.ok(opened.text?.includes(query));
    await rm(file + '.apple-speech.json');
    const unchanged = await run();
    assert.equal(unchanged.metrics.withTranscriptCount, 1);
    assert.equal(unchanged.metrics.embeddingCount, 0);
    assert.equal(await prisma.recordVersion.count(), 2);
    const chunk = await prisma.textChunk.findFirstOrThrow();
    await prisma.chunkEmbedding.deleteMany({ where: { textChunkId: chunk.id } });
    assert.equal((await run()).metrics.embeddingCount, 1);
    const second = join(dir, 'second');
    await mkdir(second);
    await copyFile(join(dir, 'CloudRecordings.db'), join(second, 'CloudRecordings.db'));
    const secondFile = join(second, 'memo.m4a');
    await copyFile(file, secondFile);
    const readPrimaryAudio = async () => {
      const record = await createGetService({ prisma })({
        target: { ref: { id: original.id } },
        include: { assets: true },
      });
      const assets = record.related?.assets ?? [];
      assert.equal(assets.length, 1);
      const result = await createAssetService({ prisma })({ assetId: assets[0].id });
      assert.deepEqual(result.bytes, audio);
      return assets[0].id;
    };
    const firstAsset = await readPrimaryAudio();
    await run(false, second);
    assert.equal(await readPrimaryAudio(), firstAsset);
    await writeFile(file, Buffer.from([0, 0, 0, 8, 102, 114, 101, 101]));
    assert.equal((await run(false, second)).metrics.withTranscriptCount, 1);
    const secondAsset = await readPrimaryAudio();
    assert.notEqual(secondAsset, firstAsset);
    assert.equal(await prisma.recordVersion.count(), 2);

    await writeFile(file, audio);
    await rm(secondFile);
    await run();
    assert.equal(await readPrimaryAudio(), firstAsset);

    // Replaying also repairs databases with two primary links from an earlier import.
    await prisma.recordVersionAsset.create({
      data: {
        recordVersionId: updated.currentVersion.id,
        mediaAssetId: secondAsset,
        roleKey: 'primary_audio',
      },
    });
    await run();
    assert.equal(await readPrimaryAudio(), firstAsset);
    assert.equal(
      await prisma.recordVersionAsset.count({
        where: { recordVersionId: original.currentVersion.id },
      }),
      1
    );
    await rename(file, file + '.offline');
    assert.equal((await run()).metrics.missingAudioCount, 2);
    assert.equal(
      (await prisma.record.findUniqueOrThrow({ where: { id: original.id } })).deletedAt,
      null
    );

    const size = 2 ** 31;
    // A size-zero mdat atom extends to EOF, so a sparse file can stand in for the audio.
    await writeFile(file, Buffer.concat([audio, Buffer.from([0, 0, 0, 0, 109, 100, 97, 116])]));
    await truncate(file, size);
    await run();
    const asset = await prisma.mediaAsset.findFirstOrThrow({
      where: { externalId: original.externalId, storagePath: await realpath(file) },
    });
    const raw = await prisma.rawItem.findFirstOrThrow({
      where: {
        externalId: asset.externalId,
        rawTypeKey: 'apple_voice_memo_audio',
        sha256: asset.sha256,
      },
    });
    assert.equal(asset.fileSizeBytes, null);
    assert.equal(raw.fileSizeBytes, null);
    assert.deepEqual(asset.metadata, { size_bytes: size });
    assert.deepEqual(raw.metadata, { size_bytes: size });
    await assert.rejects(createAssetService({ prisma })({ assetId: asset.id }), AssetTooLargeError);
  } finally {
    db.close();
    await prisma.$disconnect();
    await scratch.drop();
    await rm(dir, { recursive: true, force: true });
  }
});
