import { getSourceDefinition } from '../../sources/registry';
import { ChatExportFormat, loadChatExportConversationFiles } from '../chat-exports';
import {
  ChunkLayerConfig,
  createEstimatedTokenCounter,
  ESTIMATED_TOKEN_COUNTER_STAMP,
  createMessengerChunkLayers,
} from '../chunking';
import { IngestionRunContext, SourceIngestor } from '../core/types';
import { performance } from 'node:perf_hooks';
import {
  createVectorizationFromConfig,
  validateVectorizationBackendConfig,
  VectorizationBackendConfig,
} from '../vectorization';

import { discoverMessengerArchive } from './archive';
import { loadConversationFiles } from './load';
import { persistMessengerThreads } from './persistence';
import {
  buildThreadAggregations,
  MESSENGER_MESSAGE_IDENTITY_VERSION,
} from './transform';

export const MESSENGER_DERIVATION = {
  messageIdentityVersion: MESSENGER_MESSAGE_IDENTITY_VERSION,
  chunking: {
    ...ESTIMATED_TOKEN_COUNTER_STAMP,
    chunkingVersion: 'messenger_chunking_v6',
    layers: createMessengerChunkLayers(),
  },
} as const;

const MESSENGER_SOURCE = getSourceDefinition('facebook_messenger');

export interface MessengerChunkingConfig {
  readonly chunkingVersion: string;
  readonly layers: readonly ChunkLayerConfig[];
}

export interface MessengerVectorizationConfig {
  readonly vectorizationVersion: string;
  readonly backend: VectorizationBackendConfig;
}

// Other chat exports (WhatsApp, Telegram, Apple Messages) are converted into
// Messenger conversation files and then share this pipeline under their own source.
export interface ChatExportIngestionConfig {
  readonly format: ChatExportFormat;
  readonly localTimezone: string;
}

export interface FacebookMessengerIngestionConfig {
  readonly sourceDirectoryPath: string;
  readonly chatExport?: ChatExportIngestionConfig;
  readonly messengerMetadataArchivePath?: string;
  readonly threadLimit?: number;
  readonly threadPathPrefix?: string;
  readonly threadPathStartAt?: string;
  readonly maxMessagesPerThread?: number;
  readonly primaryUserName?: string;
  readonly batchSize: number;
  readonly chunking: MessengerChunkingConfig;
  readonly chunkRefreshMode: 'changed' | 'all';
  readonly vectorization: MessengerVectorizationConfig;
  readonly profile: boolean;
}

export const THREAD_SCOPE_PREFIXES = ['inbox/', 'e2ee_cutover/'] as const;

export const facebookMessengerIngestor: SourceIngestor<FacebookMessengerIngestionConfig> = {
  sourceKey: MESSENGER_SOURCE.key,
  sourceName: MESSENGER_SOURCE.displayName,
  sourceCategoryKey: MESSENGER_SOURCE.categoryKey,
  sourceDescription: MESSENGER_SOURCE.description,
  ingesterKey: 'facebook_messenger_ingester',
  ingesterVersion: '0.3.0',
  run: runFacebookMessengerIngestion,
};

export const createChatExportIngestor = (
  format: ChatExportFormat,
): SourceIngestor<FacebookMessengerIngestionConfig> => {
  const source = getSourceDefinition(format);

  return {
    sourceKey: source.key,
    sourceName: source.displayName,
    sourceCategoryKey: source.categoryKey,
    sourceDescription: source.description,
    ingesterKey: `${format}_chat_export_ingester`,
    ingesterVersion: '0.1.0',
    run: runFacebookMessengerIngestion,
  };
};

interface LoadedConversationFiles {
  readonly archivePath: string;
  readonly conversationFiles: Awaited<ReturnType<typeof loadConversationFiles>>;
  readonly archiveDiscoveryMs: number;
  readonly conversationLoadMs: number;
}

const loadMessengerArchiveConversationFiles = async (
  config: FacebookMessengerIngestionConfig,
): Promise<LoadedConversationFiles> => {
  const archiveDiscoveryStartedAtMs = performance.now();
  writeProgress(
    config.messengerMetadataArchivePath === undefined
      ? `Discovering Messenger archive under ${config.sourceDirectoryPath}...`
      : `Discovering Messenger archive under ${config.sourceDirectoryPath} (metadata_archive_path=${config.messengerMetadataArchivePath})...`,
  );
  const archive = await discoverMessengerArchive(
    config.sourceDirectoryPath,
    config.messengerMetadataArchivePath,
  );
  const archiveDiscoveryMs = performance.now() - archiveDiscoveryStartedAtMs;

  const conversationLoadStartedAtMs = performance.now();
  writeProgress(
    `Validating and loading ${archive.messageJsonPaths.length} Messenger message JSON files...`,
  );
  const conversationFiles = await loadConversationFiles(archive);

  return {
    archivePath: archive.archivePath,
    conversationFiles,
    archiveDiscoveryMs,
    conversationLoadMs: performance.now() - conversationLoadStartedAtMs,
  };
};

const loadChatExportFiles = async (
  config: FacebookMessengerIngestionConfig,
  chatExport: ChatExportIngestionConfig,
): Promise<LoadedConversationFiles> => {
  const conversationLoadStartedAtMs = performance.now();
  writeProgress(`Reading the ${chatExport.format} export at ${config.sourceDirectoryPath}...`);
  const conversationFiles = await loadChatExportConversationFiles(chatExport.format, {
    exportPath: config.sourceDirectoryPath,
    localTimezone: chatExport.localTimezone,
    primaryUserName: config.primaryUserName,
  });

  return {
    archivePath: config.sourceDirectoryPath,
    conversationFiles,
    archiveDiscoveryMs: 0,
    conversationLoadMs: performance.now() - conversationLoadStartedAtMs,
  };
};

export async function runFacebookMessengerIngestion(
  context: IngestionRunContext,
  config: FacebookMessengerIngestionConfig,
): Promise<{ readonly metrics: Record<string, unknown> }> {
  validateMessengerIngestionConfig(config);
  const profilingEnabled = config.profile;

  const { archivePath, conversationFiles, archiveDiscoveryMs, conversationLoadMs } =
    config.chatExport === undefined
      ? await loadMessengerArchiveConversationFiles(config)
      : await loadChatExportFiles(config, config.chatExport);

  const aggregationStartedAtMs = performance.now();
  writeProgress('Grouping Messenger conversations into normalized thread structures...');
  const allThreads = buildThreadAggregations(conversationFiles);
  const aggregationMs = performance.now() - aggregationStartedAtMs;
  const scopedThreadCount = countScopedThreads(allThreads);
  const filteredThreads = selectScopedThreadsForIngestion(
    allThreads,
    config.threadPathPrefix,
    config.threadPathStartAt,
    config.threadLimit,
  );
  const maxMessagesPerThread = config.maxMessagesPerThread;
  const threads =
    maxMessagesPerThread === undefined
      ? filteredThreads
      : filteredThreads.map((thread) =>
          applyMaxMessagesPerThread(thread, maxMessagesPerThread),
        );

  if (threads.length === 0) {
    throw new Error('No Messenger threads matched the selected filters.');
  }

  if (profilingEnabled) {
    writeProgress(
      `Profile: archive_discovery_ms=${archiveDiscoveryMs.toFixed(
        0,
      )} conversation_load_ms=${conversationLoadMs.toFixed(
        0,
      )} thread_aggregation_ms=${aggregationMs.toFixed(0)}`,
    );
  }

  const vectorization = createVectorizationFromConfig(config.vectorization.backend);
  writeProgress(
    `Vectorization runtime: backend=${vectorization.provider.backendType} provider=${vectorization.provider.providerKey} model=${vectorization.provider.modelKey} embedding_batch_size=${vectorization.service.config.batchSize} effective_embedding_concurrency=${vectorization.service.config.concurrency}`,
  );
  const tokenCounter = createEstimatedTokenCounter();
  const persistenceStartedAtMs = Date.now();

  writeProgress(
    maxMessagesPerThread === undefined
      ? `Starting incremental sync for ${threads.length} scoped threads...`
      : `Starting incremental sync for ${threads.length} scoped threads (max_messages_per_thread=${maxMessagesPerThread})...`,
  );
  const persistenceMetrics = await persistMessengerThreads(
    {
      prisma: context.prisma,
      sourceId: context.sourceId,
      importBatchId: context.importBatchId,
      ingestionRunId: context.ingestionRunId,
      primaryUserName: config.primaryUserName,
      batchSize: config.batchSize,
      dryRun: context.options.dryRun,
      chunkingVersion: config.chunking.chunkingVersion,
      chunkLayers: config.chunking.layers,
      chunkRefreshMode: config.chunkRefreshMode,
      messageIdentityVersion: MESSENGER_MESSAGE_IDENTITY_VERSION,
      tokenCounter,
      vectorizationVersion: config.vectorization.vectorizationVersion,
      vectorizationService: vectorization.service,
      writeProgress,
    },
    threads,
  );
  const totalElapsedMs = Date.now() - persistenceStartedAtMs;

  writeProgress(
    `Messenger sync finished. threads=${persistenceMetrics.threadCount}, messages=${persistenceMetrics.messageCount}, chunks=${persistenceMetrics.transcriptChunkCount}, embeddings=${persistenceMetrics.embeddingCount} in ${formatDuration(totalElapsedMs)}`,
  );

  return {
    metrics: {
      archivePath,
      discoveredThreadCount: allThreads.length,
      discoveredScopedThreadCount: scopedThreadCount,
      processedThreadCount: persistenceMetrics.threadCount,
      processedMessageCount: persistenceMetrics.messageCount,
      processedParticipantCount: persistenceMetrics.participantCount,
      transcriptChunkCount: persistenceMetrics.transcriptChunkCount,
      chunkCountsByLayer: persistenceMetrics.chunkCountsByLayer,
      embeddingCount: persistenceMetrics.embeddingCount,
      syncPlan: persistenceMetrics.syncPlan,
      threadIngestionElapsedMs: totalElapsedMs,
      ...(profilingEnabled
        ? {
            profileTimingsMs: {
              archiveDiscoveryMs,
              conversationLoadMs,
              aggregationMs,
            },
          }
        : {}),
      config: {
        ...config,
        vectorization: {
          ...config.vectorization,
          backend: {
            ...config.vectorization.backend,
            apiKey:
              config.vectorization.backend.apiKey === undefined
                ? undefined
                : '[redacted]',
          },
        },
      },
    },
  };
}

const formatDuration = (milliseconds: number): string => {
  const totalSeconds = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return `${hours.toString().padStart(2, '0')}:${minutes
    .toString()
    .padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
};

const applyMaxMessagesPerThread = <T extends { readonly messages: readonly unknown[] }>(
  thread: T,
  maxMessagesPerThread: number,
): T => {
  if (maxMessagesPerThread >= thread.messages.length) {
    return thread;
  }

  return {
    ...thread,
    messages: thread.messages.slice(0, maxMessagesPerThread),
  };
};

export const selectScopedThreadsForIngestion = <
  T extends {
    readonly threadPath: string;
    readonly participants: readonly { readonly name: string }[];
  },
>(
  threads: readonly T[],
  threadPathPrefix: string | undefined,
  threadPathStartAt: string | undefined,
  threadLimit: number | undefined,
): readonly T[] => {
  const scopedThreads = threads.filter((thread) =>
    isScopedThreadPath(thread.threadPath),
  );
  validateE2eeThreadShape(scopedThreads);
  const prefixFiltered =
    threadPathPrefix === undefined
      ? scopedThreads
      : scopedThreads.filter((thread) =>
          thread.threadPath.startsWith(threadPathPrefix),
        );
  const startAtFiltered =
    threadPathStartAt === undefined
      ? prefixFiltered
      : prefixFiltered.filter((thread) =>
          thread.threadPath.localeCompare(threadPathStartAt) >= 0,
        );

  if (threadLimit === undefined) {
    return startAtFiltered;
  }

  if (threadLimit <= 0) {
    throw new Error('--thread-limit must be greater than zero when provided.');
  }

  return startAtFiltered.slice(0, threadLimit);
};

const countScopedThreads = (threads: readonly { readonly threadPath: string }[]): number =>
  threads.filter((thread) => isScopedThreadPath(thread.threadPath)).length;

const isScopedThreadPath = (threadPath: string): boolean =>
  THREAD_SCOPE_PREFIXES.some((prefix) => threadPath.startsWith(prefix));

const validateE2eeThreadShape = (
  threads: readonly {
    readonly threadPath: string;
    readonly participants: readonly { readonly name: string }[];
  }[],
): void => {
  const invalidThread = threads.find(
    (thread) =>
      thread.threadPath.startsWith('e2ee_cutover/') && thread.participants.length !== 2,
  );

  if (!invalidThread) {
    return;
  }

  throw new Error(
    `Thread "${invalidThread.threadPath}" is in e2ee_cutover but has ${invalidThread.participants.length} participants. Expected exactly 2.`,
  );
};

const validateMessengerIngestionConfig = (
  config: FacebookMessengerIngestionConfig,
): void => {
  if (config.batchSize <= 0) {
    throw new Error('batchSize must be greater than zero.');
  }

  if (
    config.messengerMetadataArchivePath !== undefined &&
    config.messengerMetadataArchivePath.trim().length === 0
  ) {
    throw new Error('messengerMetadataArchivePath must not be empty when provided.');
  }

  if (
    config.maxMessagesPerThread !== undefined &&
    (!Number.isInteger(config.maxMessagesPerThread) || config.maxMessagesPerThread <= 0)
  ) {
    throw new Error('maxMessagesPerThread must be a positive integer when provided.');
  }

  if (config.chunking.chunkingVersion.trim().length === 0) {
    throw new Error('chunking.chunkingVersion must not be empty.');
  }

  if (config.chunking.layers.length === 0) {
    throw new Error('chunking.layers must contain at least one layer.');
  }

  config.chunking.layers.forEach((layer) => {
    if (layer.layerKey.trim().length === 0) {
      throw new Error('chunking layer key must not be empty.');
    }

    if (layer.mode === 'windowed') {
      if (layer.profiles.length === 0) {
        throw new Error(
          `windowed chunk layer "${layer.layerKey}" must have at least one profile.`,
        );
      }

      layer.profiles.forEach((profile) => {
        if (profile.targetTokenCount <= 0) {
          throw new Error(
            `chunk profile "${profile.profileKey}" targetTokenCount must be greater than zero.`,
          );
        }

        if (profile.minimumTokenCount <= 0) {
          throw new Error(
            `chunk profile "${profile.profileKey}" minimumTokenCount must be greater than zero.`,
          );
        }

        if (profile.overlapTokenCount < 0) {
          throw new Error(
            `chunk profile "${profile.profileKey}" overlapTokenCount must be zero or positive.`,
          );
        }

        if (profile.overlapTokenCount >= profile.targetTokenCount) {
          throw new Error(
            `chunk profile "${profile.profileKey}" overlapTokenCount must be smaller than targetTokenCount.`,
          );
        }
      });
    }
  });

  if (config.vectorization.vectorizationVersion.trim().length === 0) {
    throw new Error('vectorization.vectorizationVersion must not be empty.');
  }

  validateVectorizationBackendConfig(config.vectorization.backend);
};

const writeProgress = (message: string): void => {
  process.stdout.write(`${message}\n`);
};
