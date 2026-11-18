import { randomUUID } from 'node:crypto';

import { ContentModality, PrismaClient } from '@prisma/client';

import {
  buildTextChunks,
  ChunkLayerConfig,
  ChunkProfile,
  TokenCounter,
  TRANSCRIPT_WINDOW_LAYER_KEY,
} from '../chunking';
import { buildTranscriptTextUnits } from '../chunking/adapters/transcript';
import {
  persistSourceSync,
  SourceSyncBundle,
  SourceSyncResult,
  summarizeWindowProfiles,
  SyncChunkBuildContext,
  SyncChunkRowDraft,
  syncRecordIdentityKey,
  SyncRawItemDraft,
  SyncRecordDraft,
} from '../engine';
import { sha256Hex } from '../shared/hash';
import { getTimeZoneOffsetMinutes } from '../shared/zoned-time';
import { VectorizationService } from '../vectorization/types';

import { artifactContentSha256 } from './artifact';
import {
  renderRecordingTitle,
  renderTranscriptBodyText,
  speakerDisplayLabelByKey,
  utteranceDisplayLabel,
} from './render';
import {
  DiscoveredTranscriptArtifact,
  PRIMARY_AUDIO_ASSET_ROLE_KEY,
  RECORDING_AUDIO_RAW_ITEM_TYPE_KEY,
  RECORDING_TRANSCRIPT_RAW_ITEM_TYPE_KEY,
  RECORDINGS_LIBRARY_COLLECTION_EXTERNAL_ID,
  RECORDINGS_LIBRARY_COLLECTION_KEY,
  RECORDINGS_LIBRARY_COLLECTION_TYPE_KEY,
  ResolvedRecordingOccurredAt,
  VaultReference,
  VOICE_RECORDING_RECORD_TYPE_KEY,
} from './types';

export const createRecordingsChunkLayers = (
  windowProfiles: readonly ChunkProfile[],
): readonly ChunkLayerConfig[] => [
  {
    layerKey: TRANSCRIPT_WINDOW_LAYER_KEY,
    mode: 'windowed',
    profiles: windowProfiles,
    // Short memos must never be invisible to search: a below-minimum sole
    // window is kept, and a short trailing window merges into the previous one.
    shortFinalChunkStrategy: 'merge_previous',
  },
];

export interface PersistRecordingsConfig {
  readonly prisma: PrismaClient;
  readonly sourceId: string;
  readonly importBatchId: string;
  readonly ingestionRunId: string;
  readonly batchSize: number;
  readonly handoffDir: string;
  readonly audioRootDir: string;
  readonly localTimezone: string;
  readonly authorPersonId: string;
  readonly normalizationVersion: string;
  readonly chunkingVersion: string;
  readonly chunkLayers: readonly ChunkLayerConfig[];
  readonly tokenCounterKey: string;
  readonly tokenCounter: TokenCounter;
  readonly vectorizationVersion: string;
  readonly embeddingModelKey: string;
  readonly vectorizationService: VectorizationService;
  readonly chunkRefreshMode: 'changed' | 'all';
  readonly dryRun: boolean;
  readonly writeProgress?: (message: string) => void;
}

export interface PersistRecordingsInput {
  readonly artifacts: readonly DiscoveredTranscriptArtifact[];
  readonly occurredAtByExternalKey: Readonly<
    Record<string, ResolvedRecordingOccurredAt | undefined>
  >;
  readonly vaultReferencesByExternalKey: Readonly<
    Record<string, readonly VaultReference[] | undefined>
  >;
}

export interface RecordingsPersistenceMetrics {
  readonly recordingCount: number;
  readonly vaultReferencedCount: number;
  readonly mediaAssetCount: number;
  readonly createdOrUpdatedVersionCount: number;
  readonly chunkCount: number;
  readonly embeddingCount: number;
  readonly orphanedRecordCount: number;
  readonly syncPlan: SourceSyncResult['syncPlan'];
  readonly chunkProfileSnapshot: Readonly<
    Record<string, readonly Readonly<Record<string, unknown>>[]>
  >;
}

export const persistRecordingsLibrary = async (
  config: PersistRecordingsConfig,
  input: PersistRecordingsInput,
): Promise<RecordingsPersistenceMetrics> => {
  const recordDrafts = input.artifacts.map((artifact) =>
    buildRecordingRecordDraft(config, input, artifact),
  );
  const bundle: SourceSyncBundle = {
    collections: [
      {
        collectionKey: RECORDINGS_LIBRARY_COLLECTION_KEY,
        collectionTypeKey: RECORDINGS_LIBRARY_COLLECTION_TYPE_KEY,
        externalId: RECORDINGS_LIBRARY_COLLECTION_EXTERNAL_ID,
        title: 'Just Press Record library',
        metadata: {
          app: 'Just Press Record',
          audio_root_dir: config.audioRootDir,
          handoff_dir: config.handoffDir,
        },
      },
    ],
    records: recordDrafts,
    relations: [],
    rawItems: input.artifacts.flatMap((artifact) => buildRecordingRawItemDrafts(artifact)),
    mediaAssets: input.artifacts.map((artifact) => ({
      storagePath: artifact.artifact.recording.sourcePath,
      externalId: artifact.externalKey,
      modality: ContentModality.AUDIO,
      mimeType: artifact.artifact.recording.mimeType,
      sha256: audioMetadataSha256(artifact),
      fileSizeBytes: artifact.artifact.recording.fileSizeBytes ?? undefined,
      durationMs: durationMsOf(artifact),
      metadata: {
        external_key: artifact.externalKey,
        date_folder: artifact.artifact.recording.dateFolder,
        basename: artifact.artifact.recording.basename,
        sample_rate: artifact.artifact.recording.sampleRate,
        channels: artifact.artifact.recording.channels,
        // Audio bytes are never read in the PoC (iCloud may not even have them
        // materialized), so sha256 hashes the metadata payload instead.
        sha256_kind: 'metadata_v1',
      },
    })),
    versionAssetLinks: input.artifacts.map((artifact) => ({
      ownerRecordTypeKey: VOICE_RECORDING_RECORD_TYPE_KEY,
      ownerExternalId: artifact.externalKey,
      storagePath: artifact.artifact.recording.sourcePath,
      roleKey: PRIMARY_AUDIO_ASSET_ROLE_KEY,
      sortOrder: 0,
      metadata: {
        external_key: artifact.externalKey,
      },
    })),
    buildDesiredChunkRows: (context) => buildRecordingsChunkRows(config, input, context),
  };

  const result = await persistSourceSync(
    {
      prisma: config.prisma,
      sourceId: config.sourceId,
      importBatchId: config.importBatchId,
      ingestionRunId: config.ingestionRunId,
      batchSize: config.batchSize,
      scope: {
        recordTypeKeys: [VOICE_RECORDING_RECORD_TYPE_KEY],
        chunkOwnerRecordTypeKeys: [VOICE_RECORDING_RECORD_TYPE_KEY],
        managedChunkTypeKeys: [TRANSCRIPT_WINDOW_LAYER_KEY],
        relationTypeKeys: [],
        rawItemTypeKeys: [
          RECORDING_TRANSCRIPT_RAW_ITEM_TYPE_KEY,
          RECORDING_AUDIO_RAW_ITEM_TYPE_KEY,
        ],
      },
      policies: {
        // Recordings are append-only: an artifact disappearing from the handoff
        // dir is reported as an orphan, never deleted.
        staleRecords: 'keep',
        relationReconciliation: 'bundle-from-scope',
        unresolvedRelations: 'skip',
      },
      chunking: {
        tokenCounterKey: config.tokenCounterKey,
        chunkRefreshMode: config.chunkRefreshMode,
      },
      vectorization: {
        vectorizationVersion: config.vectorizationVersion,
        embeddingModelKey: config.embeddingModelKey,
        service: config.vectorizationService,
      },
      dryRun: config.dryRun,
      writeProgress: config.writeProgress,
    },
    bundle,
  );

  return {
    recordingCount: input.artifacts.length,
    vaultReferencedCount: input.artifacts.filter(
      (artifact) => (input.vaultReferencesByExternalKey[artifact.externalKey] ?? []).length > 0,
    ).length,
    mediaAssetCount: result.mediaAssetCount,
    createdOrUpdatedVersionCount: result.createdOrUpdatedVersionCount,
    chunkCount: result.chunkCount,
    embeddingCount: result.embeddingCount,
    orphanedRecordCount:
      result.syncPlan.staleRecordCountByRecordType[VOICE_RECORDING_RECORD_TYPE_KEY] ?? 0,
    syncPlan: result.syncPlan,
    chunkProfileSnapshot: summarizeWindowProfiles(config.chunkLayers),
  };
};

const buildRecordingRecordDraft = (
  config: PersistRecordingsConfig,
  input: PersistRecordingsInput,
  discovered: DiscoveredTranscriptArtifact,
): SyncRecordDraft => {
  const artifact = discovered.artifact;
  const resolved = requireResolvedOccurredAt(input, discovered.externalKey);
  const vaultReferences = input.vaultReferencesByExternalKey[discovered.externalKey] ?? [];
  const contentSha = artifactContentSha256(artifact);
  const occurredAtIso = resolved.occurredAt?.toISOString() ?? null;
  const durationMs = durationMsOf(discovered);
  const signaturePayload = {
    kind: 'voice_recording',
    normalization_version: config.normalizationVersion,
    artifact_content_sha256: contentSha,
    occurred_at: occurredAtIso,
    occurred_at_source: resolved.source,
    local_timezone: config.localTimezone,
    vault_reference_note_ids: vaultReferences.map((reference) => reference.noteExternalId),
  };
  const metadata = {
    source_kind: 'voice_recording',
    external_key: discovered.externalKey,
    date_folder: artifact.recording.dateFolder,
    basename: artifact.recording.basename,
    source_path: artifact.recording.sourcePath,
    artifact_relative_path: discovered.relativePath,
    artifact_sha256: discovered.sha256,
    artifact_content_sha256: contentSha,
    occurred_at_source: resolved.source,
    occurred_at_candidates: {
      container_creation_time_utc: artifact.recording.recordedAt.containerCreationTimeUtc,
      folder_filename_local: artifact.recording.recordedAt.folderFilenameLocal,
      file_mtime_utc: artifact.recording.recordedAt.fileMtimeUtc,
      exporter_recommended_source: artifact.recording.recordedAt.source,
    },
    duration_sec: artifact.recording.durationSec,
    language: artifact.recording.language,
    speaker_count: artifact.speakers.length,
    utterance_count: artifact.utterances.length,
    vault_referenced: vaultReferences.length > 0,
    vault_reference_note_ids: vaultReferences.map((reference) => reference.noteExternalId),
    pipeline: {
      engine: artifact.pipeline.engine,
      asr_model: artifact.pipeline.asrModel,
      diarizer: artifact.pipeline.diarizer,
      exporter_version: artifact.pipeline.exporterVersion,
      run_id: artifact.pipeline.runId,
      run_completed_at: artifact.pipeline.runCompletedAt,
      lid: artifact.pipeline.lid,
      speaker_identity:
        artifact.pipeline.speakerIdentity === null
          ? null
          : {
              embedding_model: artifact.pipeline.speakerIdentity.embeddingModel,
              match_threshold: artifact.pipeline.speakerIdentity.matchThreshold,
            },
    },
  };

  return {
    recordTypeKey: VOICE_RECORDING_RECORD_TYPE_KEY,
    externalId: discovered.externalKey,
    collectionKey: RECORDINGS_LIBRARY_COLLECTION_KEY,
    modality: ContentModality.AUDIO,
    occurredAt: resolved.occurredAt,
    sourceOrderKey: discovered.externalKey,
    authorPersonId: config.authorPersonId,
    metadata,
    contentSignature: sha256Hex(JSON.stringify(signaturePayload)),
    version: {
      title: renderRecordingTitle(artifact, resolved.occurredAt, config.localTimezone),
      bodyText: renderTranscriptBodyText(artifact),
      languageCode: artifact.recording.language,
      startAt: resolved.occurredAt,
      endAt:
        resolved.occurredAt === null || durationMs === undefined
          ? null
          : new Date(resolved.occurredAt.getTime() + durationMs),
      durationMs: durationMs ?? null,
      localTimezone: config.localTimezone,
      localUtcOffsetMinutes:
        resolved.occurredAt === null
          ? null
          : getTimeZoneOffsetMinutes(resolved.occurredAt, config.localTimezone),
      metadata: {
        ...metadata,
        normalization_version: config.normalizationVersion,
        chunking_version: config.chunkingVersion,
        token_counter_key: config.tokenCounterKey,
        speakers: artifact.speakers.map((speaker) => ({
          key: speaker.key,
          label: speaker.label,
          global_speaker_id: speaker.globalSpeakerId ?? null,
          global_label: speaker.globalLabel ?? null,
          name: speaker.name ?? null,
          match_similarity: speaker.matchSimilarity ?? null,
          match_method: speaker.matchMethod ?? null,
        })),
      },
    },
    rawItemLinks: [
      {
        rawTypeKey: RECORDING_TRANSCRIPT_RAW_ITEM_TYPE_KEY,
        sourcePath: discovered.relativePath,
        derivationTypeKey: 'source_transcript_artifact',
      },
      {
        rawTypeKey: RECORDING_AUDIO_RAW_ITEM_TYPE_KEY,
        sourcePath: audioRawItemSourcePath(discovered),
        derivationTypeKey: 'primary_audio_metadata',
      },
    ],
  };
};

const buildRecordingRawItemDrafts = (
  discovered: DiscoveredTranscriptArtifact,
): readonly SyncRawItemDraft[] => {
  const artifact = discovered.artifact;

  return [
    {
      rawTypeKey: RECORDING_TRANSCRIPT_RAW_ITEM_TYPE_KEY,
      sourcePath: discovered.relativePath,
      externalId: discovered.externalKey,
      sha256: discovered.sha256,
      sourceTimestamp: new Date(artifact.pipeline.exportedAt),
      payloadJson: artifact,
      filePath: discovered.absolutePath,
      mimeType: 'application/json',
      fileSizeBytes: discovered.fileSizeBytes,
      metadata: {
        external_key: discovered.externalKey,
        exporter_version: artifact.pipeline.exporterVersion,
        run_id: artifact.pipeline.runId,
      },
    },
    {
      rawTypeKey: RECORDING_AUDIO_RAW_ITEM_TYPE_KEY,
      sourcePath: audioRawItemSourcePath(discovered),
      externalId: discovered.externalKey,
      sha256: audioMetadataSha256(discovered),
      payloadJson: audioMetadataPayload(discovered),
      filePath: artifact.recording.sourcePath,
      mimeType: artifact.recording.mimeType,
      fileSizeBytes: artifact.recording.fileSizeBytes ?? undefined,
      metadata: {
        external_key: discovered.externalKey,
        sha256_kind: 'metadata_v1',
      },
    },
  ];
};

const buildRecordingsChunkRows = async (
  config: PersistRecordingsConfig,
  input: PersistRecordingsInput,
  context: SyncChunkBuildContext,
): Promise<readonly SyncChunkRowDraft[]> => {
  const rowsPerArtifact = await Promise.all(
    input.artifacts.map(async (discovered) => {
      const ownerVersion =
        context.activeVersionByIdentityKey[
          syncRecordIdentityKey({
            recordTypeKey: VOICE_RECORDING_RECORD_TYPE_KEY,
            externalId: discovered.externalKey,
          })
        ];

      if (ownerVersion === undefined) {
        throw new Error(
          `Missing active record version for recording "${discovered.externalKey}".`,
        );
      }

      const labelByKey = speakerDisplayLabelByKey(discovered.artifact);
      const textUnits = buildTranscriptTextUnits(
        discovered.artifact.utterances.map((utterance) => ({
          segmentKey: `${discovered.externalKey}#${utterance.index}`,
          sourceRecordVersionId: ownerVersion.versionId,
          segmentIndex: utterance.index,
          speakerName: utteranceDisplayLabel(labelByKey, utterance.speakerKey),
          text: utterance.text,
          startMs: utterance.startMs,
          endMs: utterance.endMs,
        })),
      );

      if (textUnits.length === 0) {
        return [];
      }

      const chunkBuildResult = await buildTextChunks({
        units: textUnits,
        layers: config.chunkLayers,
        tokenCounter: config.tokenCounter,
      });

      return chunkBuildResult.chunks.map<SyncChunkRowDraft>((chunk) => ({
        id: randomUUID(),
        recordVersionId: ownerVersion.versionId,
        chunkTypeKey: chunk.layerKey,
        profileKey: chunk.profileKey ?? 'atomic',
        chunkingVersion: config.chunkingVersion,
        chunkIndex: chunk.chunkIndex,
        text: chunk.text,
        tokenCount: chunk.tokenCount,
        charStart: chunk.charStart,
        charEnd: chunk.charEnd,
        startMs: chunk.startMs,
        endMs: chunk.endMs,
        metadata: {
          ...chunk.metadata,
          profile_key: chunk.profileKey ?? 'atomic',
          external_key: discovered.externalKey,
        },
        sources: chunk.sources.map((source) => ({
          sourceRecordVersionId: source.sourceRecordVersionId,
          sourceUnitKey: source.sourceUnitKey,
          sourceUnitIndex: source.sourceUnitIndex,
          charStart: source.charStart,
          charEnd: source.charEnd,
          startMs: source.startMs,
          endMs: source.endMs,
          metadata: source.metadata,
        })),
      }));
    }),
  );

  return rowsPerArtifact.flat();
};

const requireResolvedOccurredAt = (
  input: PersistRecordingsInput,
  externalKey: string,
): ResolvedRecordingOccurredAt => {
  const resolved = input.occurredAtByExternalKey[externalKey];

  if (resolved === undefined) {
    throw new Error(`Missing resolved occurredAt for recording "${externalKey}".`);
  }

  return resolved;
};

const audioRawItemSourcePath = (discovered: DiscoveredTranscriptArtifact): string =>
  `${discovered.externalKey}${audioExtension(discovered)}`;

const audioExtension = (discovered: DiscoveredTranscriptArtifact): string => {
  const basename = discovered.artifact.recording.basename;
  const dotIndex = basename.lastIndexOf('.');

  return dotIndex === -1 ? '' : basename.slice(dotIndex);
};

const audioMetadataPayload = (
  discovered: DiscoveredTranscriptArtifact,
): Record<string, unknown> => ({
  external_key: discovered.externalKey,
  source_path: discovered.artifact.recording.sourcePath,
  basename: discovered.artifact.recording.basename,
  date_folder: discovered.artifact.recording.dateFolder,
  mime_type: discovered.artifact.recording.mimeType,
  file_size_bytes: discovered.artifact.recording.fileSizeBytes,
  duration_sec: discovered.artifact.recording.durationSec,
  sample_rate: discovered.artifact.recording.sampleRate,
  channels: discovered.artifact.recording.channels,
  recorded_at: discovered.artifact.recording.recordedAt,
});

const audioMetadataSha256 = (discovered: DiscoveredTranscriptArtifact): string =>
  sha256Hex(JSON.stringify(audioMetadataPayload(discovered)));

const durationMsOf = (discovered: DiscoveredTranscriptArtifact): number | undefined => {
  const durationSec = discovered.artifact.recording.durationSec;

  return durationSec === null ? undefined : Math.round(durationSec * 1000);
};
