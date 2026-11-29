import { ContentModality, PrismaClient } from '@prisma/client';
import { stat } from 'node:fs/promises';

import { getSourceDefinition } from '../../sources/registry';
import {
  createEstimatedTokenCounter,
  RECORDING_WINDOW_PROFILES,
  TRANSCRIPT_WINDOW_LAYER_KEY,
} from '../chunking';
import { buildSingleTextWindowUnits } from '../chunking/adapters/single-text';
import { SourceIngestor } from '../core/types';
import {
  buildWindowedChunkRowsFromUnits,
  persistSourceSync,
  SourceSyncBundle,
  SyncRawItemDraft,
  SyncRecordDraft,
  syncRecordIdentityKey,
} from '../engine';
import { createRecordingsChunkLayers } from '../recordings/persistence';
import {
  PRIMARY_AUDIO_ASSET_ROLE_KEY,
  RECORDINGS_LIBRARY_COLLECTION_TYPE_KEY,
  VOICE_RECORDING_RECORD_TYPE_KEY,
} from '../recordings/types';
import { storedFileSizeBytes } from '../shared/file-size';
import { hashFile, sha256Hex } from '../shared/hash';
import { withSourceIngestLock } from '../shared/source-lock';
import { splitIntoBatches } from '../shared/batching';
import { findActivePrimaryUserId } from '../shared/primary-user';
import { VectorizationService, VECTORIZATION_VERSION } from '../vectorization';

import { AppleMemo, readVoiceMemosLibrary } from './library';
import { parseDictationTranscript } from './transcript';

const source = getSourceDefinition('apple_voice_memos');
const rawRow = 'apple_voice_memo_row';
const rawAudio = 'apple_voice_memo_audio';
const rawTranscript = 'apple_voice_memo_transcript';
const normalization = 'apple_voice_memos_v1';
const tokenCounter = createEstimatedTokenCounter();

const rawItemsFor = (memo: AppleMemo): readonly SyncRawItemDraft[] => {
  const externalId = memo.row.ZUNIQUEID;
  return [
    {
      rawTypeKey: rawRow,
      sourcePath: externalId + '/row',
      externalId,
      sha256: sha256Hex(JSON.stringify(memo.row)),
      payloadJson: memo.row,
      metadata: { table: 'ZCLOUDRECORDING' },
    },
    {
      rawTypeKey: rawAudio,
      sourcePath: externalId + '/audio',
      externalId,
      sha256: memo.checksum,
      filePath: memo.file,
      mimeType: memo.mime,
      fileSizeBytes: storedFileSizeBytes(memo.size),
      metadata: { size_bytes: memo.size },
    },
    ...[memo.embedded, memo.dictation].flatMap((transcript) =>
      transcript
        ? [
            {
              rawTypeKey: rawTranscript,
              sourcePath: externalId + '/' + transcript.engine,
              externalId,
              sha256: sha256Hex(transcript.raw),
              textPayload: transcript.raw,
              mimeType: 'application/json',
              metadata: { engine: transcript.engine },
            },
          ]
        : []
    ),
  ];
};

const recordFor = (
  memo: AppleMemo,
  rawItems: readonly SyncRawItemDraft[],
  authorPersonId?: string
): SyncRecordDraft => {
  const row = memo.row;
  const occurredAt =
    row.ZDATE === null ? null : new Date(Date.UTC(2001, 0, 1) + Math.round(row.ZDATE * 1000));
  const durationMs = row.ZDURATION === null ? null : Math.round(row.ZDURATION * 1000);
  const transcript = memo.dictation?.text
    ? memo.dictation
    : memo.embedded?.text
      ? memo.embedded
      : (memo.dictation ?? memo.embedded);
  const title = row.ZCUSTOMLABELFORSORTING || row.ZENCRYPTEDTITLE || row.ZCUSTOMLABEL || null;
  const metadata = {
    normalization_version: normalization,
    transcript_engine: transcript?.engine ?? null,
    transcript_locale: transcript?.locale ?? null,
    transcript_status: transcript ? (transcript.text ? 'available' : 'empty') : 'absent',
  };
  return {
    recordTypeKey: VOICE_RECORDING_RECORD_TYPE_KEY,
    externalId: row.ZUNIQUEID,
    collectionKey: source.key,
    modality: ContentModality.AUDIO,
    authorPersonId,
    occurredAt,
    sourceOrderKey: (occurredAt?.toISOString() ?? '') + '/' + row.ZUNIQUEID,
    metadata,
    contentSignature: sha256Hex(
      JSON.stringify([normalization, authorPersonId ?? null, rawItems.map((item) => item.sha256)])
    ),
    version: {
      title,
      bodyText: transcript?.text || null,
      languageCode:
        transcript?.text && transcript.locale
          ? (/^([a-z]{2,3})(?:[-_@.]|$)/iu.exec(transcript.locale)?.[1]?.toLowerCase() ?? null)
          : null,
      startAt: occurredAt,
      endAt: occurredAt && durationMs !== null ? new Date(occurredAt.getTime() + durationMs) : null,
      durationMs,
      metadata,
    },
    rawItemLinks: rawItems.map(({ rawTypeKey, sourcePath }) => ({
      rawTypeKey,
      sourcePath,
      derivationTypeKey: 'source',
    })),
  };
};

async function verifiedAudioPath(memo: AppleMemo, previousPath: string): Promise<string> {
  if (previousPath === memo.file) return memo.file;
  try {
    const info = await stat(previousPath);
    if (
      info.isFile() &&
      info.size === memo.size &&
      (await hashFile(previousPath)) === memo.checksum
    )
      return previousPath;
  } catch {
    // The incoming snapshot already supplied verified bytes if the older copy is unreadable.
  }
  return memo.file;
}

// A fresh Apple export omits locally generated sidecars. Reuse prior evidence only for
// identical audio bytes, and keep the original asset link while that snapshot is available.
const restoreSnapshotEvidence = async (
  prisma: PrismaClient,
  sourceId: string,
  memos: readonly AppleMemo[]
): Promise<readonly AppleMemo[]> =>
  splitIntoBatches(memos, 128).reduce(async (previous, batch) => {
    const collected = await previous;
    const records = await prisma.record.findMany({
      where: {
        sourceId,
        recordTypeKey: VOICE_RECORDING_RECORD_TYPE_KEY,
        externalId: { in: batch.map((memo) => memo.row.ZUNIQUEID) },
      },
      select: {
        externalId: true,
        currentVersion: {
          select: {
            assets: {
              where: { roleKey: PRIMARY_AUDIO_ASSET_ROLE_KEY },
              select: { mediaAsset: { select: { storagePath: true, sha256: true } } },
            },
            recordVersionRawItems: {
              where: {
                rawItem: {
                  rawTypeKey: rawTranscript,
                  sourcePath: { endsWith: '/apple_dictation' },
                },
              },
              select: { rawItem: { select: { textPayload: true } } },
            },
          },
        },
      },
    });
    const versions = new Map(records.map((record) => [record.externalId, record.currentVersion]));
    const restored = await batch.reduce(async (pending, memo) => {
      // Read older audio files sequentially so verification stays bounded for large libraries.
      const earlier = await pending;
      const version = versions.get(memo.row.ZUNIQUEID);
      const asset = version?.assets.find(
        (link) => link.mediaAsset.sha256 === memo.checksum
      )?.mediaAsset;
      if (!asset) return [...earlier, memo];
      const prior = version.recordVersionRawItems[0]?.rawItem.textPayload;
      return [
        ...earlier,
        {
          ...memo,
          file: await verifiedAudioPath(memo, asset.storagePath),
          dictation:
            memo.dictation ?? (prior ? parseDictationTranscript(prior, memo.checksum) : undefined),
        },
      ];
    }, Promise.resolve<AppleMemo[]>([]));
    return collected.concat(restored);
  }, Promise.resolve<AppleMemo[]>([]));

const bundleFor = (memos: readonly AppleMemo[], authorPersonId?: string): SourceSyncBundle => {
  const items = memos.map((memo) => {
    const rawItems = rawItemsFor(memo);
    return { memo, rawItems, record: recordFor(memo, rawItems, authorPersonId) };
  });
  return {
    collections: [
      {
        collectionKey: source.key,
        collectionTypeKey: RECORDINGS_LIBRARY_COLLECTION_TYPE_KEY,
        externalId: source.key,
        title: source.displayName,
        metadata: {},
      },
    ],
    records: items.map((item) => item.record),
    rawItems: items.flatMap((item) => item.rawItems),
    relations: [],
    mediaAssets: items.map(({ memo, record }) => ({
      storagePath: memo.file,
      externalId: record.externalId,
      modality: ContentModality.AUDIO,
      mimeType: memo.mime,
      sha256: memo.checksum,
      fileSizeBytes: storedFileSizeBytes(memo.size),
      durationMs: record.version.durationMs ?? undefined,
      metadata: { size_bytes: memo.size },
    })),
    versionAssetLinks: items.map(({ memo, record }) => ({
      ownerRecordTypeKey: record.recordTypeKey,
      ownerExternalId: record.externalId,
      storagePath: memo.file,
      roleKey: PRIMARY_AUDIO_ASSET_ROLE_KEY,
      sortOrder: 0,
      metadata: {},
    })),
    buildDesiredChunkRows: (context) => {
      const units = items.flatMap(({ record }) => {
        const owner = context.activeVersionByIdentityKey[syncRecordIdentityKey(record)];
        if (!owner) throw new Error('Missing active Voice Memos record version.');
        return buildSingleTextWindowUnits({
          sourceRecordVersionId: owner.versionId,
          unitKeyPrefix: record.externalId,
          text: record.version.bodyText ?? '',
          maxUnitCharacters: 600,
        }).map((unit) => ({
          ...unit,
          ownerRecordVersionId: owner.versionId,
          windowGroupKey: record.externalId,
          windowGroupOrder: 0,
          unitOrder: unit.unitIndex,
          metadata: unit.metadata ?? {},
        }));
      });
      return buildWindowedChunkRowsFromUnits({
        unitsByLayerKey: { [TRANSCRIPT_WINDOW_LAYER_KEY]: units },
        chunkLayers: createRecordingsChunkLayers(RECORDING_WINDOW_PROFILES),
        tokenCounter,
        chunkingVersion: 'apple_voice_memos_chunks_v1',
      });
    },
  };
};

interface Config {
  readonly sourceDirectoryPath: string;
  readonly modelKey: string;
}

export const appleVoiceMemosIngestor = (
  service: VectorizationService,
  createLockClient: () => PrismaClient
): SourceIngestor<Config> => ({
  sourceKey: source.key,
  sourceName: source.displayName,
  sourceCategoryKey: source.categoryKey,
  sourceDescription: source.description,
  ingesterKey: 'apple_voice_memos_library',
  ingesterVersion: '0.1.0',
  run: async (context, config) => {
    const { memos, libraryCount, missingAudioCount } = await readVoiceMemosLibrary(
      config.sourceDirectoryPath
    );
    return withSourceIngestLock(
      createLockClient,
      context.sourceId,
      source.displayName,
      async () => {
        const recovered = await restoreSnapshotEvidence(context.prisma, context.sourceId, memos);
        const bundle = bundleFor(
          recovered,
          (await findActivePrimaryUserId(context.prisma)) ?? undefined
        );
        const result = await persistSourceSync(
          {
            prisma: context.prisma,
            sourceId: context.sourceId,
            importBatchId: context.importBatchId,
            ingestionRunId: context.ingestionRunId,
            batchSize: 128,
            scope: {
              recordTypeKeys: [VOICE_RECORDING_RECORD_TYPE_KEY],
              chunkOwnerRecordTypeKeys: [VOICE_RECORDING_RECORD_TYPE_KEY],
              managedChunkTypeKeys: [TRANSCRIPT_WINDOW_LAYER_KEY],
              relationTypeKeys: [],
              rawItemTypeKeys: [rawRow, rawAudio, rawTranscript],
            },
            policies: {
              staleRecords: 'keep',
              singleAssetRoleKeys: [PRIMARY_AUDIO_ASSET_ROLE_KEY],
              relationReconciliation: 'bundle-from-scope',
              unresolvedRelations: 'skip',
            },
            chunking: { tokenCounterKey: tokenCounter.key, chunkRefreshMode: 'changed' },
            vectorization: {
              service,
              embeddingModelKey: config.modelKey,
              vectorizationVersion: VECTORIZATION_VERSION,
            },
            dryRun: context.options.dryRun,
          },
          bundle
        );
        return {
          metrics: {
            libraryCount,
            missingAudioCount,
            recordingCount: memos.length,
            withTranscriptCount: bundle.records.filter((record) => record.version.bodyText).length,
            chunkCount: result.chunkCount,
            embeddingCount: result.embeddingCount,
            syncPlan: result.syncPlan,
          },
        };
      }
    );
  },
});
