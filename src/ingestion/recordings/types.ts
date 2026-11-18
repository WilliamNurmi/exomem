import { ChunkProfile } from '../chunking';
import { VectorizationBackendConfig } from '../vectorization';

export const RECORDINGS_SOURCE_KEY = 'personal_recordings';
export const VOICE_RECORDING_RECORD_TYPE_KEY = 'voice_recording';
export const RECORDING_TRANSCRIPT_RAW_ITEM_TYPE_KEY = 'recording_transcript_json';
export const RECORDING_AUDIO_RAW_ITEM_TYPE_KEY = 'recording_audio_file';
export const RECORDINGS_LIBRARY_COLLECTION_TYPE_KEY = 'recordings_library';
export const RECORDINGS_LIBRARY_COLLECTION_EXTERNAL_ID = 'just_press_record';
export const RECORDINGS_LIBRARY_COLLECTION_KEY = 'recordings_library:just_press_record';
export const PRIMARY_AUDIO_ASSET_ROLE_KEY = 'primary_audio';
export const SUPPORTED_ARTIFACT_SCHEMA_VERSION = 2;

export type RecordingRecordedAtSource =
  | 'container_creation_time'
  | 'folder_filename_local'
  | 'file_mtime'
  | 'none';

export type SpeakerMatchMethod = 'auto' | 'manual' | 'new';

export type RecordingQualityOverride = 'publish' | 'quarantine';

// Run-level ASR quality metrics from the transcriber. Ingestion stores them;
// consumers that publish transcripts elsewhere can gate on them. Additive to
// schema v2 like classHint; absent on artifacts exported before it existed.
export interface TranscriptArtifactQuality {
  readonly meanAvgLogprob: number | null;
  readonly badSegmentShare: number | null;
  readonly speechDensity: number | null;
  readonly override: RecordingQualityOverride | null;
}

// Global-speaker resolution of one recording-local speaker.
// globalSpeakerId is the transcriber's own speaker id; globalLabel renders it as
// "S{id}"; name is set only once a human confirmed the identity.
export interface TranscriptArtifactSpeaker {
  readonly key: string;
  readonly label: string;
  readonly globalSpeakerId: number | null;
  readonly globalLabel: string | null;
  readonly name: string | null;
  readonly matchSimilarity: number | null;
  readonly matchMethod: SpeakerMatchMethod | null;
}

// Mirror of transcript artifact schema v2 (contract: docs/sources/recordings/recordings.md).
export interface TranscriptArtifact {
  readonly schemaVersion: number;
  readonly recording: {
    readonly externalKey: string;
    readonly dateFolder: string;
    readonly basename: string;
    readonly sourcePath: string;
    readonly recordedAt: {
      readonly source: RecordingRecordedAtSource;
      readonly containerCreationTimeUtc: string | null;
      readonly folderFilenameLocal: string | null;
      readonly fileMtimeUtc: string | null;
    };
    readonly durationSec: number | null;
    readonly sampleRate: number | null;
    readonly channels: number | null;
    readonly mimeType: string | null;
    readonly fileSizeBytes: number | null;
    readonly language: string | null;
    // Opaque classification hint set in the transcriber; stored, not interpreted.
    // Absent on artifacts exported before it existed.
    readonly classHint?: string | null;
    // Opaque hints for downstream consumers that write transcripts into notes;
    // stored, not interpreted. bulletDecoration: presentation text chosen at
    // capture time. liveCapture: published right after capture rather than in a
    // backfill. Both are omitted otherwise.
    readonly bulletDecoration?: string;
    readonly liveCapture?: true;
  };
  readonly pipeline: {
    readonly engine: string;
    readonly asrModel: string;
    readonly diarizer: string | null;
    readonly exporterVersion: string;
    readonly runId: number;
    readonly runCompletedAt: string | null;
    readonly runtimeMs: number | null;
    readonly lid: {
      readonly language: string | null;
      readonly probability: number | null;
      readonly probeModel: string | null;
      readonly confirmModel: string | null;
    } | null;
    readonly speakerIdentity: {
      readonly embeddingModel: string;
      readonly matchThreshold: number;
    } | null;
    readonly exportedAt: string;
  };
  readonly quality?: TranscriptArtifactQuality | null;
  readonly speakers: readonly TranscriptArtifactSpeaker[];
  readonly utterances: readonly {
    readonly index: number;
    readonly speakerKey: string | null;
    readonly startMs: number;
    readonly endMs: number;
    readonly text: string;
  }[];
}

export interface DiscoveredTranscriptArtifact {
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly externalKey: string;
  readonly sha256: string;
  readonly fileSizeBytes: number;
  readonly artifact: TranscriptArtifact;
}

export interface InvalidTranscriptArtifact {
  readonly relativePath: string;
  readonly error: string;
}

export interface ResolvedRecordingOccurredAt {
  readonly occurredAt: Date | null;
  readonly source: RecordingRecordedAtSource;
}

export interface VaultReference {
  readonly noteExternalId: string;
  readonly noteSourcePath: string;
}

export interface RecordingsChunkingConfig {
  readonly chunkingVersion: string;
  readonly windowProfiles: readonly ChunkProfile[];
}

export interface RecordingsVectorizationConfig {
  readonly vectorizationVersion: string;
  readonly backend: VectorizationBackendConfig;
}

export interface RecordingsIngestionConfig {
  readonly handoffDir: string;
  readonly audioRootDir: string;
  readonly localTimezone: string;
  readonly authorPersonId?: string;
  readonly importLabel?: string;
  readonly artifactLimit?: number;
  readonly batchSize: number;
  readonly normalizationVersion: string;
  readonly chunkRefreshMode: 'changed' | 'all';
  readonly detectVaultReferences: boolean;
  readonly chunking: RecordingsChunkingConfig;
  readonly vectorization: RecordingsVectorizationConfig;
}
