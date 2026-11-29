import { reuseIdenticalTexts } from './embeddings';
import { PrismaClient } from '@prisma/client';
import { SourceDefinition } from '../../sources/registry';
import {
  createDocumentChunkLayers,
  createEstimatedTokenCounter,
  DOCUMENT_WINDOW_LAYER_KEY,
} from '../chunking';
import { IngestionRunContext, SourceIngestor } from '../core/types';
import {
  buildWindowedChunkRowsFromUnits,
  persistSourceSync,
  SourceSyncBundle,
  SyncChunkRowDraft,
  SyncRawItemDraft,
  SyncRecordDraft,
  SyncStaleRecordPolicy,
  syncRecordIdentityKey,
} from '../engine';
import { splitIntoBatches } from '../shared/batching';
import { withSourceIngestLock } from '../shared/source-lock';
import { VectorizationService, VECTORIZATION_VERSION } from '../vectorization';

interface ListeningHistoryInput {
  readonly records: readonly SyncRecordDraft[];
  readonly rawItems: readonly SyncRawItemDraft[];
  readonly metrics: Record<string, unknown>;
}
interface ListeningHistoryConfig {
  readonly source: SourceDefinition;
  readonly recordTypes: readonly string[];
  readonly rawType: string;
  readonly ingesterKey: string;
  readonly ingesterVersion: string;
  readonly chunkingVersion: string;
  readonly staleRecords: SyncStaleRecordPolicy;
  readonly load: (root: string, context: IngestionRunContext) => Promise<ListeningHistoryInput>;
}

const tokenCounter = createEstimatedTokenCounter();
const batchSize = 250;

export function listeningHistoryIngestor(
  config: ListeningHistoryConfig,
  service: VectorizationService,
  createClient: () => PrismaClient
): SourceIngestor<{ readonly sourceDirectoryPath: string; readonly modelKey: string }> {
  const { source, recordTypes, rawType } = config;
  return {
    sourceKey: source.key,
    sourceName: source.displayName,
    sourceCategoryKey: source.categoryKey,
    sourceDescription: source.description,
    ingesterKey: config.ingesterKey,
    ingesterVersion: config.ingesterVersion,
    run: (context, options) =>
      withSourceIngestLock(createClient, context.sourceId, source.displayName, async () => {
        const { records, rawItems, metrics } = await config.load(
          options.sourceDirectoryPath,
          context
        );
        const bundle: SourceSyncBundle = {
          collections: [
            {
              collectionKey: source.key,
              externalId: source.key,
              collectionTypeKey: 'listening_history',
              title: source.displayName + ' listening history',
              metadata: {},
            },
          ],
          records,
          rawItems,
          relations: [],
          mediaAssets: [],
          versionAssetLinks: [],
          buildDesiredChunkRows: async ({ activeVersionByIdentityKey }) => {
            const chunkLayers = createDocumentChunkLayers();
            // Each listening record owns its windows. Process independent owners in batches to bound intermediate work.
            const mutatingChunks: SyncChunkRowDraft[] = [];
            for (const batch of splitIntoBatches(records, batchSize)) {
              const units = batch.map((record) => {
                const owner = activeVersionByIdentityKey[syncRecordIdentityKey(record)];
                if (!owner) throw new Error('Missing active listening history version.');
                return {
                  ownerRecordVersionId: owner.versionId,
                  unitKey: 'catalog',
                  unitOrder: 0,
                  text: record.version.bodyText ?? '',
                  metadata: {},
                };
              });
              const rows = await buildWindowedChunkRowsFromUnits({
                unitsByLayerKey: { [DOCUMENT_WINDOW_LAYER_KEY]: units },
                chunkLayers,
                chunkingVersion: config.chunkingVersion,
                tokenCounter,
              });
              rows.forEach((row) => mutatingChunks.push(row));
            }
            return mutatingChunks;
          },
        };
        const result = await persistSourceSync(
          {
            prisma: context.prisma,
            sourceId: context.sourceId,
            importBatchId: context.importBatchId,
            ingestionRunId: context.ingestionRunId,
            batchSize,
            scope: {
              recordTypeKeys: recordTypes,
              chunkOwnerRecordTypeKeys: recordTypes,
              managedChunkTypeKeys: [DOCUMENT_WINDOW_LAYER_KEY],
              relationTypeKeys: [],
              rawItemTypeKeys: [rawType],
            },
            policies: {
              staleRecords: config.staleRecords,
              accumulateRawItemLinks: true,
              relationReconciliation: 'bundle-from-scope',
              unresolvedRelations: 'skip',
            },
            chunking: { tokenCounterKey: tokenCounter.key, chunkRefreshMode: 'changed' },
            vectorization: {
              vectorizationVersion: VECTORIZATION_VERSION,
              embeddingModelKey: service.provider.modelKey,
              service: reuseIdenticalTexts(service),
            },
            dryRun: context.options.dryRun,
          },
          bundle
        );
        return {
          metrics: {
            ...metrics,
            syncPlan: result.syncPlan,
            chunks: result.chunkCount,
            embeddings: result.embeddingCount,
          },
        };
      }),
  };
}
