import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { runIngestion } from '../ingestion/core/run-ingestion';
import { recordingsIngestor } from '../ingestion/recordings/ingester';
import {
  RecordingsIngestionConfig,
  VOICE_RECORDING_RECORD_TYPE_KEY,
} from '../ingestion/recordings/types';
import { createScratchDatabaseContext } from './support/scratch-database';

const SCRATCH_DATABASE_NAME = 'exomem_test_recordings_ingestion';
const FIXTURES_DIR = 'src/tests/fixtures/recordings';
const CONTAINER_SOURCED_KEY = '2026-05-02/09-15-30';
const WALL_TIME_SOURCED_KEY = '2026-05-03/18-40-05';
const MTIME_SOURCED_KEY = '2026-05-04/07-02-11';

void test('Recordings ingestion converges across initial import, no-op, artifact change, heal, invalid artifacts, and orphans', async (t) => {
  const scratchContext = createScratchDatabaseContext(SCRATCH_DATABASE_NAME);
  const provisioned = await scratchContext.provision();

  if (provisioned.kind === 'skip') {
    t.skip(provisioned.reason);

    return;
  }

  const handoffDir = await mkdtemp(join(tmpdir(), 'exomem-recordings-handoff-'));
  const prisma = scratchContext.createClient();

  try {
    await cp(resolve(process.cwd(), FIXTURES_DIR), handoffDir, { recursive: true });
    await seedObsidianDailyNoteRawItem(prisma, {
      sourcePath: '2026-05-02.md',
      textPayload:
        '- Memo about greenhouse sensors [🎧](file:///Users/tester/Recordings/2026-05-02/09-15-30.m4a)\n',
    });

    const config = buildIngestionConfig(handoffDir);

    const preview = await runIngestion(prisma, recordingsIngestor, config, {
      inputPath: handoffDir,
      dryRun: true,
    });
    assert.equal(preview.metrics.artifactCount, 3);
    assert.equal(await prisma.person.count(), 0);

    // Phase A: initial import on an empty source.
    const initialMetrics = await runRecordingsIngestion(prisma, config);

    const { id: primaryPersonId } = await prisma.person.findFirstOrThrow({
      where: { isPrimaryUser: true, deletedAt: null },
    });
    assert.equal(readNumber(initialMetrics, 'artifactCount'), 3);
    assert.equal(readNumber(initialMetrics, 'invalidArtifactCount'), 0);
    assert.equal(readSyncPlanNumber(initialMetrics, 'createdRecordCount'), 3);
    assert.equal(readNumber(initialMetrics, 'vaultReferencedCount'), 1);
    assert.equal(readNumber(initialMetrics, 'mediaAssetCount'), 3);
    assert.ok(readNumber(initialMetrics, 'chunkCount') >= 3);
    assert.equal(
      readNumber(initialMetrics, 'embeddingCount'),
      readNumber(initialMetrics, 'chunkCount'),
    );

    const records = await prisma.record.findMany({
      where: { recordTypeKey: VOICE_RECORDING_RECORD_TYPE_KEY },
      include: { currentVersion: true },
    });

    assert.equal(records.length, 3);
    records.forEach((record) => {
      assert.equal(record.authorPersonId, primaryPersonId);
      assert.equal(record.modality, 'AUDIO');
    });

    // occurredAt resolution across the three candidate sources.
    assert.equal(
      recordByKey(records, CONTAINER_SOURCED_KEY).occurredAt?.toISOString(),
      '2026-05-02T06:15:30.000Z',
    );
    // 18:40:05 Helsinki summer time (EEST, UTC+3) -> 15:40:05Z.
    assert.equal(
      recordByKey(records, WALL_TIME_SOURCED_KEY).occurredAt?.toISOString(),
      '2026-05-03T15:40:05.000Z',
    );
    assert.equal(
      recordByKey(records, MTIME_SOURCED_KEY).occurredAt?.toISOString(),
      '2026-05-04T04:03:00.000Z',
    );
    assert.equal(
      metadataOf(recordByKey(records, CONTAINER_SOURCED_KEY)).occurred_at_source,
      'container_creation_time',
    );
    assert.equal(
      metadataOf(recordByKey(records, WALL_TIME_SOURCED_KEY)).occurred_at_source,
      'folder_filename_local',
    );
    assert.equal(
      metadataOf(recordByKey(records, MTIME_SOURCED_KEY)).occurred_at_source,
      'file_mtime',
    );

    // Vault-reference detection from the seeded obsidian daily note.
    assert.equal(
      metadataOf(recordByKey(records, CONTAINER_SOURCED_KEY)).vault_referenced,
      true,
    );
    assert.deepEqual(
      metadataOf(recordByKey(records, CONTAINER_SOURCED_KEY)).vault_reference_note_ids,
      ['2026-05-02'],
    );
    assert.equal(
      metadataOf(recordByKey(records, WALL_TIME_SOURCED_KEY)).vault_referenced,
      false,
    );

    // Rendering: title carries local wall time; body carries offsets + speaker
    // display labels (contract v2: name > global "S{id}" > local label).
    const containerVersion = recordByKey(records, CONTAINER_SOURCED_KEY).currentVersion;

    assert.ok(containerVersion, 'container-sourced record must have a current version');
    assert.equal(containerVersion.title, 'Voice memo 2026-05-02 09:15');
    assert.ok(containerVersion.bodyText?.startsWith('[0:00] Sam Sample: Quick thought'));
    assert.equal(containerVersion.languageCode, 'en');
    assert.equal(containerVersion.durationMs, 95200);
    assert.equal(containerVersion.localUtcOffsetMinutes, 180);

    // Version metadata carries the full global-speaker mapping.
    const containerSpeakers = metadataOf({ metadata: containerVersion.metadata })
      .speakers as readonly Record<string, unknown>[];

    assert.equal(containerSpeakers.length, 1);
    assert.equal(containerSpeakers[0].global_speaker_id, 1);
    assert.equal(containerSpeakers[0].global_label, 'S1');
    assert.equal(containerSpeakers[0].name, 'Sam Sample');
    assert.equal(containerSpeakers[0].match_method, 'auto');

    // An unmatched-new global speaker renders its persistent S{id}, not the
    // recording-local label.
    const wallTimeVersion = recordByKey(records, WALL_TIME_SOURCED_KEY).currentVersion;

    assert.ok(wallTimeVersion, 'wall-time-sourced record must have a current version');
    assert.ok(wallTimeVersion.bodyText?.includes('] S7: Before, obviously.'));
    assert.ok(!wallTimeVersion.bodyText?.includes('] S2:'));

    // The 4.8 s memo must still be searchable: >= 1 chunk despite the
    // 80-token window minimum (sole-window keep via merge_previous).
    const shortMemoChunkCount = await chunkCountOfCurrentVersion(
      prisma,
      recordByKey(records, MTIME_SOURCED_KEY).id,
    );

    assert.equal(shortMemoChunkCount, 1);

    // Audio linkage: every version links its m4a with role primary_audio.
    const assetLinkCount = await prisma.recordVersionAsset.count({
      where: { roleKey: 'primary_audio' },
    });

    assert.equal(assetLinkCount, 3);

    // Phase B: immediate re-run is a no-op.
    const noopMetrics = await runRecordingsIngestion(prisma, config);

    assert.equal(readSyncPlanNumber(noopMetrics, 'createdRecordCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'updatedRecordCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'newVersionCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'chunkRebuildOwnerCount'), 0);
    assert.equal(readSyncPlanNumber(noopMetrics, 'embeddingHealChunkCount'), 0);
    assert.equal(readNumber(noopMetrics, 'chunkCount'), 0);
    assert.equal(readNumber(noopMetrics, 'embeddingCount'), 0);
    assert.equal(readNumber(noopMetrics, 'orphanedRecordCount'), 0);

    // Phase C: a re-exported artifact with new content becomes a new version.
    await appendUtteranceToArtifact(join(handoffDir, '2026-05-03/18-40-05.transcript.json'), {
      speakerKey: 'S1',
      text: 'One more thing, the flea market listing goes up on Sunday.',
    });

    const changedMetrics = await runRecordingsIngestion(prisma, config);

    assert.equal(readSyncPlanNumber(changedMetrics, 'updatedRecordCount'), 1);
    assert.equal(readSyncPlanNumber(changedMetrics, 'newVersionCount'), 1);
    assert.equal(readSyncPlanNumber(changedMetrics, 'chunkRebuildOwnerCount'), 1);
    assert.ok(readNumber(changedMetrics, 'chunkCount') > 0);
    assert.equal(
      readNumber(changedMetrics, 'embeddingCount'),
      readNumber(changedMetrics, 'chunkCount'),
    );

    const changedRecord = await prisma.record.findFirstOrThrow({
      where: {
        recordTypeKey: VOICE_RECORDING_RECORD_TYPE_KEY,
        externalId: WALL_TIME_SOURCED_KEY,
      },
      include: { currentVersion: true },
    });

    const changedVersion = changedRecord.currentVersion;

    assert.ok(changedVersion, 'changed record must have a current version');
    assert.equal(changedVersion.version, 2);
    assert.ok(changedVersion.bodyText?.includes('flea market listing'));

    // Phase D: deleted embeddings are healed in place without version churn.
    const healTargetChunk = await prisma.textChunk.findFirstOrThrow({
      where: { recordVersion: { recordId: changedRecord.id } },
    });

    await prisma.chunkEmbedding.deleteMany({ where: { textChunkId: healTargetChunk.id } });

    const healMetrics = await runRecordingsIngestion(prisma, config);

    assert.equal(readSyncPlanNumber(healMetrics, 'embeddingHealChunkCount'), 1);
    assert.equal(readSyncPlanNumber(healMetrics, 'newVersionCount'), 0);
    assert.equal(
      await prisma.chunkEmbedding.count({ where: { textChunkId: healTargetChunk.id } }),
      1,
    );

    // Phase E: invalid artifacts are skipped and reported; valid ones ingest.
    // Superseded schema v1 artifacts are rejected with the re-export hint.
    await mkdir(join(handoffDir, '2026-05-05'), { recursive: true });
    await writeFile(join(handoffDir, '2026-05-05/09-00-00.transcript.json'), '{not json', 'utf8');
    await writeFile(
      join(handoffDir, '2026-05-05/09-30-00.transcript.json'),
      JSON.stringify({ schemaVersion: 1 }),
      'utf8',
    );

    const invalidMetrics = await runRecordingsIngestion(prisma, config);

    assert.equal(readNumber(invalidMetrics, 'artifactCount'), 3);
    assert.equal(readNumber(invalidMetrics, 'invalidArtifactCount'), 2);
    assert.equal(readSyncPlanNumber(invalidMetrics, 'updatedRecordCount'), 0);

    // Phase F: a disappearing artifact is reported as an orphan, never deleted.
    await rm(join(handoffDir, '2026-05-04/07-02-11.transcript.json'));

    const orphanMetrics = await runRecordingsIngestion(prisma, config);

    assert.equal(readNumber(orphanMetrics, 'orphanedRecordCount'), 1);

    const orphanRecord = await prisma.record.findFirstOrThrow({
      where: {
        recordTypeKey: VOICE_RECORDING_RECORD_TYPE_KEY,
        externalId: MTIME_SOURCED_KEY,
      },
    });

    assert.equal(orphanRecord.deletedAt, null);

    // Phase G: the DB-level single-primary guard makes the ambiguous
    // two-primary state unconstructible; explicit authorPersonId still works.
    await assert.rejects(
      () => seedPrimaryUser(prisma, 'Second Primary'),
      /people_single_primary_user_guard|Unique constraint/u,
    );

    const explicitAuthorMetrics = await runRecordingsIngestion(prisma, {
      ...config,
      authorPersonId: primaryPersonId,
    });

    assert.equal(explicitAuthorMetrics.authorPersonId, primaryPersonId);
  } finally {
    await prisma.$disconnect();
    await rm(handoffDir, { recursive: true, force: true });
    await scratchContext.drop();
  }
});

const buildIngestionConfig = (handoffDir: string): RecordingsIngestionConfig => ({
  handoffDir,
  audioRootDir: '/Users/tester/Recordings',
  localTimezone: 'Europe/Helsinki',
  batchSize: 100,
  normalizationVersion: 'recordings_render_v2',
  chunkRefreshMode: 'changed',
  detectVaultReferences: true,
  chunking: {
    chunkingVersion: 'recordings_chunking_v1',
    windowProfiles: [
      {
        profileKey: 'transcript_400_120',
        targetTokenCount: 400,
        overlapTokenCount: 120,
        minimumTokenCount: 80,
      },
    ],
  },
  vectorization: {
    vectorizationVersion: 'embedding_pipeline_v1',
    backend: {
      backendType: 'deterministic',
      modelKey: 'deterministic_hash_v1',
      dimensions: 8,
      normalizeVectors: true,
      batchSize: 32,
      concurrency: 1,
      retryMaxAttempts: 2,
      retryBaseDelayMs: 0,
    },
  },
});

const runRecordingsIngestion = async (
  prisma: PrismaClient,
  config: RecordingsIngestionConfig,
): Promise<Record<string, unknown>> => {
  const result = await runIngestion(prisma, recordingsIngestor, config, {
    inputPath: config.handoffDir,
    dryRun: false,
  });

  return result.metrics;
};

const seedPrimaryUser = async (prisma: PrismaClient, displayName: string): Promise<string> => {
  const person = await prisma.person.create({
    data: {
      displayName,
      isPrimaryUser: true,
    },
  });

  return person.id;
};

const seedObsidianDailyNoteRawItem = async (
  prisma: PrismaClient,
  input: { readonly sourcePath: string; readonly textPayload: string },
): Promise<void> => {
  const source = await prisma.source.create({
    data: {
      key: 'obsidian',
      name: 'Obsidian',
      categoryKey: 'notes',
    },
  });
  const importBatch = await prisma.importBatch.create({
    data: {
      sourceId: source.id,
      status: 'SUCCEEDED',
      inputPath: '/tmp/fixture-vault',
    },
  });

  await prisma.rawItem.create({
    data: {
      importBatchId: importBatch.id,
      sourceId: source.id,
      rawTypeKey: 'obsidian_markdown_file',
      sourcePath: input.sourcePath,
      textPayload: input.textPayload,
      sha256: 'fixture-sha',
    },
  });
};

const appendUtteranceToArtifact = async (
  artifactPath: string,
  input: { readonly speakerKey: string; readonly text: string },
): Promise<void> => {
  const artifact = JSON.parse(await readFile(artifactPath, 'utf8')) as {
    utterances: { index: number; speakerKey: string | null; startMs: number; endMs: number; text: string }[];
    pipeline: { exportedAt: string };
  };
  const lastUtterance = artifact.utterances[artifact.utterances.length - 1];

  artifact.utterances.push({
    index: lastUtterance.index + 1,
    speakerKey: input.speakerKey,
    startMs: lastUtterance.endMs + 400,
    endMs: lastUtterance.endMs + 5400,
    text: input.text,
  });
  artifact.pipeline.exportedAt = new Date().toISOString();

  await writeFile(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
};

const recordByKey = <T extends { externalId: string | null }>(
  records: readonly T[],
  externalKey: string,
): T => {
  const record = records.find((candidate) => candidate.externalId === externalKey);

  assert.ok(record, `Missing record for external key ${externalKey}`);

  return record;
};

const metadataOf = (record: { metadata: unknown }): Record<string, unknown> => {
  assert.ok(
    record.metadata !== null && typeof record.metadata === 'object',
    'record metadata must be an object',
  );

  return record.metadata as Record<string, unknown>;
};

const chunkCountOfCurrentVersion = async (
  prisma: PrismaClient,
  recordId: string,
): Promise<number> => {
  const record = await prisma.record.findUniqueOrThrow({
    where: { id: recordId },
    select: { currentVersionId: true },
  });

  assert.ok(record.currentVersionId, 'record must have a current version');

  return prisma.textChunk.count({
    where: { recordVersionId: record.currentVersionId },
  });
};

const readNumber = (metrics: Record<string, unknown>, key: string): number => {
  const value = metrics[key];

  assert.equal(typeof value, 'number', `metric ${key} must be a number`);

  return value as number;
};

const readSyncPlanNumber = (metrics: Record<string, unknown>, key: string): number => {
  const syncPlan = metrics.syncPlan;

  assert.ok(
    syncPlan !== null && typeof syncPlan === 'object',
    'metrics.syncPlan must be an object',
  );

  const value = (syncPlan as Record<string, unknown>)[key];

  assert.equal(typeof value, 'number', `syncPlan metric ${key} must be a number`);

  return value as number;
};
