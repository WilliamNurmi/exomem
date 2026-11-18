import { PrismaClient } from '@prisma/client';

import { getSourceDefinition } from '../../sources/registry';
import {
  createEstimatedTokenCounter,
  ESTIMATED_TOKEN_COUNTER_STAMP,
  RECORDING_WINDOW_PROFILES,
  validateWindowProfileDefinitions,
} from '../chunking';
import { IngestionRunContext, SourceIngestor } from '../core/types';
import {
  createVectorizationFromConfig,
  validateVectorizationBackendConfig,
} from '../vectorization';

import { readTranscriptArtifacts, resolveRecordingOccurredAt } from './artifact';
import {
  createRecordingsChunkLayers,
  persistRecordingsLibrary,
} from './persistence';
import {
  RecordingsIngestionConfig,
  RECORDINGS_SOURCE_KEY,
  ResolvedRecordingOccurredAt,
} from './types';
import { detectVaultReferences } from './vault-references';

export const RECORDINGS_DERIVATION = {
  normalizationVersion: 'recordings_render_v2',
  chunking: {
    ...ESTIMATED_TOKEN_COUNTER_STAMP,
    chunkingVersion: 'recordings_chunking_v1',
    windowProfiles: RECORDING_WINDOW_PROFILES,
  },
} as const;

const RECORDINGS_SOURCE = getSourceDefinition(RECORDINGS_SOURCE_KEY);

export const recordingsIngestor: SourceIngestor<RecordingsIngestionConfig> = {
  sourceKey: RECORDINGS_SOURCE.key,
  sourceName: RECORDINGS_SOURCE.displayName,
  sourceCategoryKey: RECORDINGS_SOURCE.categoryKey,
  sourceDescription: RECORDINGS_SOURCE.description,
  ingesterKey: 'recordings_transcript_artifacts',
  ingesterVersion: '0.1.0',
  run: runRecordingsIngestion,
};

export async function runRecordingsIngestion(
  context: IngestionRunContext,
  config: RecordingsIngestionConfig,
): Promise<{ readonly metrics: Record<string, unknown> }> {
  validateRecordingsIngestionConfig(config);

  writeProgress(`Discovering transcript artifacts under ${config.handoffDir}...`);
  const { artifacts, invalidArtifacts } = readTranscriptArtifacts({
    handoffDir: config.handoffDir,
    artifactLimit: config.artifactLimit,
  });
  invalidArtifacts.forEach((invalid) => {
    writeProgress(`Skipping invalid artifact ${invalid.relativePath}: ${invalid.error}`);
  });

  const occurredAtByExternalKey = Object.fromEntries(
    artifacts.map((discovered) => [
      discovered.externalKey,
      resolveRecordingOccurredAt(discovered.artifact, config.localTimezone),
    ]),
  );

  writeProgress(
    config.detectVaultReferences
      ? 'Matching recordings against 🎧 links in ingested Obsidian daily notes...'
      : 'Vault-reference detection disabled.',
  );
  const vaultReferencesByExternalKey = config.detectVaultReferences
    ? await detectVaultReferences(
        context.prisma,
        artifacts.map((discovered) => discovered.externalKey),
      )
    : {};

  const authorPersonId = await resolveAuthorPersonId(context.prisma, config.authorPersonId);

  const vectorization = createVectorizationFromConfig(config.vectorization.backend);
  const tokenCounter = createEstimatedTokenCounter();
  const chunkLayers = createRecordingsChunkLayers(config.chunking.windowProfiles);

  writeProgress(`Persisting ${artifacts.length} recordings...`);
  const persistenceMetrics = await persistRecordingsLibrary(
    {
      prisma: context.prisma,
      sourceId: context.sourceId,
      importBatchId: context.importBatchId,
      ingestionRunId: context.ingestionRunId,
      batchSize: config.batchSize,
      handoffDir: config.handoffDir,
      audioRootDir: config.audioRootDir,
      localTimezone: config.localTimezone,
      authorPersonId,
      normalizationVersion: config.normalizationVersion,
      chunkingVersion: config.chunking.chunkingVersion,
      chunkLayers,
      tokenCounterKey: tokenCounter.key,
      tokenCounter,
      vectorizationVersion: config.vectorization.vectorizationVersion,
      embeddingModelKey: config.vectorization.backend.modelKey,
      vectorizationService: vectorization.service,
      chunkRefreshMode: config.chunkRefreshMode,
      dryRun: context.options.dryRun,
      writeProgress,
    },
    {
      artifacts,
      occurredAtByExternalKey,
      vaultReferencesByExternalKey,
    },
  );

  return {
    metrics: {
      handoffDir: config.handoffDir,
      artifactCount: artifacts.length,
      invalidArtifactCount: invalidArtifacts.length,
      invalidArtifacts: invalidArtifacts.map((invalid) => ({
        relativePath: invalid.relativePath,
        error: invalid.error,
      })),
      occurredAtSourceCounts: countOccurredAtSources(Object.values(occurredAtByExternalKey)),
      authorPersonId,
      ...persistenceMetrics,
      config: redactRecordingsConfig(config),
    },
  };
}

// A database can hold several is_primary_user rows; attributing every memo to
// the wrong person silently would be worse than failing.
const resolveAuthorPersonId = async (
  prisma: PrismaClient,
  configuredAuthorPersonId: string | undefined,
): Promise<string> => {
  if (configuredAuthorPersonId !== undefined) {
    const person = await prisma.person.findFirst({
      where: { id: configuredAuthorPersonId, deletedAt: null },
      select: { id: true },
    });

    if (person === null) {
      throw new Error(
        `Configured authorPersonId "${configuredAuthorPersonId}" does not match an active person.`,
      );
    }

    return person.id;
  }

  const primaryUsers = await prisma.person.findMany({
    where: { isPrimaryUser: true, deletedAt: null },
    select: { id: true, displayName: true },
    orderBy: { createdAt: 'asc' },
  });

  if (primaryUsers.length !== 1) {
    throw new Error(
      `Expected exactly one active primary-user person to attribute recordings to, found ${primaryUsers.length} ` +
        `(${primaryUsers.map((person) => `${person.displayName ?? 'unnamed'}:${person.id}`).join(', ') || 'none'}). ` +
        'Pass --author-person-id explicitly.',
    );
  }

  return primaryUsers[0].id;
};

const countOccurredAtSources = (
  resolved: readonly ResolvedRecordingOccurredAt[],
): Readonly<Record<string, number>> =>
  resolved.reduce<Readonly<Record<string, number>>>(
    (accumulator, entry) => ({
      ...accumulator,
      [entry.source]: (accumulator[entry.source] ?? 0) + 1,
    }),
    {},
  );

const validateRecordingsIngestionConfig = (config: RecordingsIngestionConfig): void => {
  if (config.handoffDir.trim().length === 0) {
    throw new Error('handoffDir must not be empty.');
  }

  if (config.audioRootDir.trim().length === 0) {
    throw new Error('audioRootDir must not be empty.');
  }

  if (config.localTimezone.trim().length === 0) {
    throw new Error('localTimezone must not be empty.');
  }

  if (config.batchSize <= 0) {
    throw new Error('batchSize must be greater than zero.');
  }

  if (config.normalizationVersion.trim().length === 0) {
    throw new Error('normalizationVersion must not be empty.');
  }

  if (config.chunking.chunkingVersion.trim().length === 0) {
    throw new Error('chunking.chunkingVersion must not be empty.');
  }

  validateWindowProfileDefinitions(
    config.chunking.windowProfiles,
    'recordings_ingest.chunkWindowProfiles',
  );
  validateVectorizationBackendConfig(config.vectorization.backend);
};

const redactRecordingsConfig = (config: RecordingsIngestionConfig): Record<string, unknown> => ({
  ...config,
  vectorization: {
    ...config.vectorization,
    backend: {
      ...config.vectorization.backend,
      apiKey: config.vectorization.backend.apiKey === undefined ? undefined : '[redacted]',
    },
  },
});

const writeProgress = (message: string): void => {
  process.stderr.write(`[recordings] ${message}\n`);
};
