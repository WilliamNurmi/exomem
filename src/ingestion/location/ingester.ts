import { SourceIngestor } from '../core/types';
import { persistSourceSync, SourceSyncBundle, SyncRecordDraft } from '../engine';
import { groupByKey, uniqueStrings } from '../engine/grouping';
import { sha256Hex } from '../shared/hash';
import { getSourceDefinition } from '../../sources/registry';

import { LocationExport, readLocationExports } from './files';
import { LocationObservation } from './observation';

const RECORD_TYPE = 'location_fix';
const RAW_TYPE = 'location_export';
const COLLECTION = 'location_history';
const NORMALIZATION_VERSION = 'location_fix_v1';

const pointIdentity = (point: LocationObservation): string =>
  'fix_v1:' +
  sha256Hex(JSON.stringify([point.capturedAt.getTime(), point.latitude, point.longitude]));

const rawPath = (file: LocationExport): string => `sha256/${file.sha256}`;

const buildBundle = (files: readonly LocationExport[], pointTitle: string): SourceSyncBundle => {
  const samples = files.flatMap((file) =>
    file.observations.map((point) => ({
      point,
      externalId: pointIdentity(point),
      sourcePath: rawPath(file),
    }))
  );
  const byIdentity = groupByKey(samples, (sample) => sample.externalId);
  const records = Object.values(byIdentity).flatMap((group): SyncRecordDraft[] => {
    if (!group?.length) return [];
    const { point, externalId } = group[0];
    const timestamp = point.capturedAt.toISOString();
    return [
      {
        recordTypeKey: RECORD_TYPE,
        externalId,
        collectionKey: COLLECTION,
        modality: 'LOCATION',
        occurredAt: point.capturedAt,
        sourceOrderKey: `${timestamp}/${externalId}`,
        metadata: {},
        contentSignature: sha256Hex(JSON.stringify([NORMALIZATION_VERSION, externalId])),
        version: {
          title: `${pointTitle} at ${timestamp}`,
          bodyText: `${timestamp} · Latitude ${point.latitude}, longitude ${point.longitude}.`,
          startAt: point.capturedAt,
          endAt: point.capturedAt,
          metadata: { normalization_version: NORMALIZATION_VERSION },
          locations: [point],
        },
        rawItemLinks: uniqueStrings(group.map((sample) => sample.sourcePath)).map((sourcePath) => ({
          rawTypeKey: RAW_TYPE,
          sourcePath,
          derivationTypeKey: 'observed_in',
        })),
      },
    ];
  });
  return {
    collections: [
      {
        collectionKey: COLLECTION,
        collectionTypeKey: COLLECTION,
        externalId: COLLECTION,
        title: 'Location history',
        metadata: {},
      },
    ],
    rawItems: files.map((file) => ({
      rawTypeKey: RAW_TYPE,
      sourcePath: rawPath(file),
      sha256: file.sha256,
      textPayload: file.text,
      mimeType: file.mimeType,
      fileSizeBytes: file.byteLength,
      metadata: { filename: file.filename },
    })),
    records,
    mediaAssets: [],
    versionAssetLinks: [],
    relations: [],
    buildDesiredChunkRows: () => [],
  };
};

export type LocationIngestor = SourceIngestor<{ readonly inputPath: string }>;

export const createLocationIngestor = (
  sourceKey: string,
  readFiles: (inputPath: string) => Promise<readonly LocationExport[]>,
  pointTitle: string
): LocationIngestor => {
  const source = getSourceDefinition(sourceKey);
  return {
    sourceKey: source.key,
    sourceName: source.displayName,
    sourceCategoryKey: source.categoryKey,
    sourceDescription: source.description,
    ingesterKey: source.key,
    ingesterVersion: '1',
    run: async (context, config) => {
      const files = await readFiles(config.inputPath);
      const bundle = buildBundle(files, pointTitle);
      const result = await context.prisma.$transaction(
        async (transaction) => {
          // Serialize overlapping imports of this source through commit, including their raw evidence.
          await transaction.$queryRaw`SELECT id FROM sources WHERE id = ${context.sourceId}::uuid FOR UPDATE`;
          return persistSourceSync(
            {
              prisma: transaction,
              sourceId: context.sourceId,
              importBatchId: context.importBatchId,
              ingestionRunId: context.ingestionRunId,
              dryRun: context.options.dryRun,
              batchSize: 500,
              scope: {
                recordTypeKeys: [RECORD_TYPE],
                rawItemTypeKeys: [RAW_TYPE],
                chunkOwnerRecordTypeKeys: [],
                managedChunkTypeKeys: [],
                relationTypeKeys: [],
              },
              policies: {
                staleRecords: 'keep',
                relationReconciliation: 'bundle-from-scope',
                unresolvedRelations: 'throw',
                accumulateRawItemLinks: true,
              },
              chunking: { tokenCounterKey: 'none', chunkRefreshMode: 'changed' },
            },
            bundle
          );
        },
        { maxWait: 30_000, timeout: 30 * 60_000 }
      );
      return {
        metrics: {
          fileCount: files.length,
          observationCount: files.reduce((total, file) => total + file.observations.length, 0),
          distinctFixCount: bundle.records.length,
          syncPlan: result.syncPlan,
          embeddingCount: result.embeddingCount,
        },
      };
    },
  };
};

export const locationIngestor = createLocationIngestor(
  'location_log',
  readLocationExports,
  'GPS fix'
);
