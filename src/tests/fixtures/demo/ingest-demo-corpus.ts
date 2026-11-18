import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PrismaClient } from '@prisma/client';

import {
  DEMO_AUDIO_ROOT_DIR,
  DEMO_IMPORT_LABEL,
  DEMO_LOCAL_TIMEZONE,
  DEMO_OBSIDIAN_VAULT_KEY,
  DEMO_OWNER_NAME,
  resolveDemoCorpusPaths,
  stageDemoMessengerArchive,
} from '../../../demo/corpus';
import {
  createMessengerChunkLayers,
  MESSENGER_WINDOW_PROFILES,
} from '../../../ingestion/chunking';
import { runIngestion } from '../../../ingestion/core/run-ingestion';
import { facebookMessengerIngestor } from '../../../ingestion/facebook-messenger/ingester';
import { obsidianIngestor } from '../../../ingestion/obsidian/ingester';
import {
  createObsidianChunkLayers,
  OBSIDIAN_DEFAULT_CHUNK_LAYER_KEYS,
} from '../../../ingestion/obsidian/layers';
import { recordingsIngestor } from '../../../ingestion/recordings/ingester';
import { VectorizationBackendConfig } from '../../../ingestion/vectorization';
import { assertScratchDatabase } from '../../support/scratch-database';

export interface DemoCorpusIngestionMetrics {
  readonly messenger: Readonly<Record<string, unknown>>;
  readonly obsidian: Readonly<Record<string, unknown>>;
  readonly recordings: Readonly<Record<string, unknown>>;
}

const DETERMINISTIC_BACKEND: VectorizationBackendConfig = {
  backendType: 'deterministic',
  modelKey: 'demo_corpus_embeddings_v1',
  dimensions: 8,
  normalizeVectors: true,
  batchSize: 32,
  concurrency: 1,
  retryMaxAttempts: 1,
  retryBaseDelayMs: 0,
};

const VECTORIZATION = {
  vectorizationVersion: 'demo_corpus_v1',
  backend: DETERMINISTIC_BACKEND,
} as const;

// Same order and identity settings as `pnpm demo:seed` (src/demo/seed-plan.ts),
// with deterministic embeddings so tests run without the embedding service.
export const ingestDemoCorpus = async (prisma: PrismaClient): Promise<DemoCorpusIngestionMetrics> => {
  await assertScratchDatabase(prisma);

  const paths = resolveDemoCorpusPaths();
  const stagingDirectory = await mkdtemp(join(tmpdir(), 'exomem-demo-corpus-'));

  try {
    const messengerArchive = await stageDemoMessengerArchive(paths, stagingDirectory);
    const messenger = await runIngestion(
      prisma,
      facebookMessengerIngestor,
      {
        sourceDirectoryPath: messengerArchive.sourceDirectory,
        messengerMetadataArchivePath: messengerArchive.archivePath,
        primaryUserName: DEMO_OWNER_NAME,
        batchSize: 50,
        chunking: {
          chunkingVersion: 'demo_corpus_v1',
          layers: createMessengerChunkLayers(MESSENGER_WINDOW_PROFILES),
        },
        chunkRefreshMode: 'changed',
        vectorization: VECTORIZATION,
        profile: false,
      },
      { inputPath: messengerArchive.archivePath, importLabel: DEMO_IMPORT_LABEL, dryRun: false },
    );
    const obsidian = await runIngestion(
      prisma,
      obsidianIngestor,
      {
        vaultPath: paths.obsidianVaultDirectory,
        vaultKey: DEMO_OBSIDIAN_VAULT_KEY,
        importLabel: DEMO_IMPORT_LABEL,
        includeGlobs: ['**/*'],
        excludeGlobs: [],
        honorObsidianIgnoreFilters: true,
        includeLlmWiki: false,
        llmOwnedPathPrefixes: [],
        includeExomemGenerated: false,
        includeAttachments: true,
        includeUnreferencedAttachments: false,
        batchSize: 50,
        parserVersion: 'demo_corpus_v1',
        rendererVersion: 'demo_corpus_v1',
        localTimezone: DEMO_LOCAL_TIMEZONE,
        failOnFileChangeDuringRead: true,
        chunkRefreshMode: 'changed',
        chunking: {
          chunkingVersion: 'demo_corpus_v1',
          layers: createObsidianChunkLayers([...OBSIDIAN_DEFAULT_CHUNK_LAYER_KEYS], MESSENGER_WINDOW_PROFILES),
          maxEmbedDepth: 4,
          maxExpandedNodes: 1_000,
          maxOutputChars: 100_000,
        },
        vectorization: VECTORIZATION,
        profile: false,
      },
      { inputPath: paths.obsidianVaultDirectory, importLabel: DEMO_IMPORT_LABEL, dryRun: false },
    );
    const recordings = await runIngestion(
      prisma,
      recordingsIngestor,
      {
        handoffDir: paths.recordingsHandoffDirectory,
        audioRootDir: DEMO_AUDIO_ROOT_DIR,
        localTimezone: DEMO_LOCAL_TIMEZONE,
        batchSize: 50,
        normalizationVersion: 'demo_corpus_v1',
        chunkRefreshMode: 'changed',
        detectVaultReferences: true,
        chunking: {
          chunkingVersion: 'demo_corpus_v1',
          windowProfiles: MESSENGER_WINDOW_PROFILES,
        },
        vectorization: VECTORIZATION,
      },
      { inputPath: paths.recordingsHandoffDirectory, importLabel: DEMO_IMPORT_LABEL, dryRun: false },
    );

    return {
      messenger: messenger.metrics,
      obsidian: obsidian.metrics,
      recordings: recordings.metrics,
    };
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
};
