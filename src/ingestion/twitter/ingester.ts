import { performance } from 'node:perf_hooks';

import { getSourceDefinition } from '../../sources/registry';
import {
  createDocumentChunkLayers,
  createEstimatedTokenCounter,
  ESTIMATED_TOKEN_COUNTER_STAMP,
  createMessengerChunkLayers,
  MESSENGER_WINDOW_PROFILES,
} from '../chunking';
import { IngestionRunContext, SourceIngestor } from '../core/types';
import {
  createVectorizationFromConfig,
  validateVectorizationBackendConfig,
  VectorizationBackendConfig,
} from '../vectorization';

import { discoverTwitterArchive, loadTwitterArchive } from './archive';
import { persistTwitterImportBundle } from './persistence';
import { TWITTER_DOCUMENT_CHUNKING_VERSION, TWITTER_DM_CHUNKING_VERSION, transformTwitterArchive } from './transform';

export const TWITTER_DERIVATION = {
  parserVersion: 'twitter_parser_v1',
  chunking: {
    ...ESTIMATED_TOKEN_COUNTER_STAMP,
    documentChunkingVersion: TWITTER_DOCUMENT_CHUNKING_VERSION,
    transcriptChunkingVersion: TWITTER_DM_CHUNKING_VERSION,
    transcriptWindowProfiles: MESSENGER_WINDOW_PROFILES,
  },
} as const;

const TWITTER_SOURCE = getSourceDefinition('twitter');

export interface TwitterChunkingConfig {
  readonly documentChunkingVersion: string;
  readonly transcriptChunkingVersion: string;
  readonly transcriptWindowProfiles: readonly {
    readonly profileKey: string;
    readonly targetTokenCount: number;
    readonly overlapTokenCount: number;
    readonly minimumTokenCount: number;
  }[];
}

export interface TwitterVectorizationConfig {
  readonly vectorizationVersion: string;
  readonly backend: VectorizationBackendConfig;
}

export interface TwitterIngestionConfig {
  readonly sourceDirectoryPath: string;
  readonly archivePath?: string;
  readonly batchSize: number;
  readonly parserVersion: string;
  readonly chunking: TwitterChunkingConfig;
  readonly chunkRefreshMode: 'changed' | 'all';
  readonly vectorization: TwitterVectorizationConfig;
  readonly profile: boolean;
}

export const twitterIngestor: SourceIngestor<TwitterIngestionConfig> = {
  sourceKey: TWITTER_SOURCE.key,
  sourceName: TWITTER_SOURCE.displayName,
  sourceCategoryKey: TWITTER_SOURCE.categoryKey,
  sourceDescription: TWITTER_SOURCE.description,
  ingesterKey: 'twitter_archive_ingester',
  ingesterVersion: '0.1.0',
  run: runTwitterIngestion,
};

export async function runTwitterIngestion(
  context: IngestionRunContext,
  config: TwitterIngestionConfig,
): Promise<{ readonly metrics: Record<string, unknown> }> {
  validateTwitterIngestionConfig(config);
  const startedAtMs = performance.now();
  writeProgress(
    config.archivePath === undefined
      ? `Discovering Twitter archive under ${config.sourceDirectoryPath}...`
      : `Discovering Twitter archive under ${config.sourceDirectoryPath} (archive_path=${config.archivePath})...`,
  );
  const archive = await discoverTwitterArchive(
    config.sourceDirectoryPath,
    config.archivePath,
  );
  writeProgress(`Loading Twitter archive datasets from ${archive.archivePath}...`);
  const loadedArchive = await loadTwitterArchive(archive);
  writeProgress('Transforming Twitter archive into canonical drafts...');
  const bundle = transformTwitterArchive(loadedArchive);
  const vectorization = createVectorizationFromConfig(config.vectorization.backend);
  const tokenCounter = createEstimatedTokenCounter();
  const documentChunkLayers = createDocumentChunkLayers();
  const transcriptChunkLayers = createMessengerChunkLayers(
    config.chunking.transcriptWindowProfiles,
  );
  writeProgress(
    `Persisting Twitter archive bundle with ${bundle.records.length} canonical records and ${bundle.identities.length} identities...`,
  );
  const persistenceMetrics = await persistTwitterImportBundle({
    prisma: context.prisma,
    sourceId: context.sourceId,
    importBatchId: context.importBatchId,
    ingestionRunId: context.ingestionRunId,
    dryRun: context.options.dryRun,
    batchSize: config.batchSize,
    parserVersion: config.parserVersion,
    documentChunkingVersion: config.chunking.documentChunkingVersion,
    transcriptChunkingVersion: config.chunking.transcriptChunkingVersion,
    documentChunkLayers,
    transcriptChunkLayers,
    chunkRefreshMode: config.chunkRefreshMode,
    tokenCounter,
    vectorizationVersion: config.vectorization.vectorizationVersion,
    vectorizationService: vectorization.service,
    bundle,
    profile: config.profile,
    writeProgress,
  });
  const totalMs = performance.now() - startedAtMs;

  return {
    metrics: {
      archivePath: archive.archivePath,
      parserVersion: config.parserVersion,
      totalMs,
      warnings: bundle.warnings,
      ...bundle.metrics,
      ...persistenceMetrics,
    },
  };
}

const validateTwitterIngestionConfig = (
  config: TwitterIngestionConfig,
): void => {
  if (config.sourceDirectoryPath.trim().length === 0) {
    throw new Error('Twitter sourceDirectoryPath must not be empty.');
  }

  if (config.batchSize <= 0) {
    throw new Error('Twitter batchSize must be greater than zero.');
  }

  if (config.parserVersion.trim().length === 0) {
    throw new Error('Twitter parserVersion must not be empty.');
  }

  if (config.chunking.documentChunkingVersion.trim().length === 0) {
    throw new Error('Twitter documentChunkingVersion must not be empty.');
  }

  if (config.chunking.transcriptChunkingVersion.trim().length === 0) {
    throw new Error('Twitter transcriptChunkingVersion must not be empty.');
  }

  validateVectorizationBackendConfig(config.vectorization.backend);
};

const writeProgress = (message: string): void => {
  process.stdout.write(`${message}\n`);
};
