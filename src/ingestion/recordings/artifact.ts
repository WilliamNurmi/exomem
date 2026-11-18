import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { z } from 'zod';

import { sha256Hex } from '../shared/hash';
import { parseNaiveWallTime, zonedWallTimeToUtc } from '../shared/zoned-time';

import {
  DiscoveredTranscriptArtifact,
  InvalidTranscriptArtifact,
  ResolvedRecordingOccurredAt,
  SUPPORTED_ARTIFACT_SCHEMA_VERSION,
  TranscriptArtifact,
} from './types';

const TRANSCRIPT_ARTIFACT_SUFFIX = '.transcript.json';

const recordedAtSourceSchema = z.enum([
  'container_creation_time',
  'folder_filename_local',
  'file_mtime',
  'none',
]);

const isoTimestampSchema = z
  .string()
  .refine((value) => !Number.isNaN(new Date(value).getTime()), {
    message: 'must be an ISO-8601 timestamp',
  });

const transcriptArtifactSchema = z.object({
  schemaVersion: z.literal(SUPPORTED_ARTIFACT_SCHEMA_VERSION),
  recording: z.object({
    externalKey: z.string().min(1),
    dateFolder: z.string().min(1),
    basename: z.string().min(1),
    sourcePath: z.string().min(1),
    recordedAt: z.object({
      source: recordedAtSourceSchema,
      containerCreationTimeUtc: isoTimestampSchema.nullable(),
      folderFilenameLocal: z.string().nullable(),
      fileMtimeUtc: isoTimestampSchema.nullable(),
    }),
    durationSec: z.number().nonnegative().nullable(),
    sampleRate: z.number().positive().nullable(),
    channels: z.number().positive().nullable(),
    mimeType: z.string().nullable(),
    fileSizeBytes: z.number().nonnegative().nullable(),
    language: z.string().nullable(),
    classHint: z.string().nullable().optional(),
    bulletDecoration: z.string().min(1).optional(),
    liveCapture: z.literal(true).optional(),
  }),
  pipeline: z.object({
    engine: z.string().min(1),
    asrModel: z.string().min(1),
    diarizer: z.string().nullable(),
    exporterVersion: z.string().min(1),
    runId: z.number().int(),
    runCompletedAt: isoTimestampSchema.nullable(),
    runtimeMs: z.number().nullable(),
    lid: z
      .object({
        language: z.string().nullable(),
        probability: z.number().nullable(),
        probeModel: z.string().nullable(),
        confirmModel: z.string().nullable(),
      })
      .nullable(),
    speakerIdentity: z
      .object({
        embeddingModel: z.string().min(1),
        matchThreshold: z.number(),
      })
      .nullable(),
    exportedAt: isoTimestampSchema,
  }),
  quality: z
    .object({
      meanAvgLogprob: z.number().nullable(),
      badSegmentShare: z.number().nullable(),
      speechDensity: z.number().nullable(),
      override: z.enum(['publish', 'quarantine']).nullable(),
    })
    .nullable()
    .optional(),
  speakers: z.array(
    z.object({
      key: z.string().min(1),
      label: z.string().min(1),
      globalSpeakerId: z.number().int().positive().nullable(),
      globalLabel: z.string().min(1).nullable(),
      name: z.string().min(1).nullable(),
      matchSimilarity: z.number().nullable(),
      matchMethod: z.enum(['auto', 'manual', 'new']).nullable(),
    }),
  ),
  utterances: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      speakerKey: z.string().nullable(),
      startMs: z.number().int().nonnegative(),
      endMs: z.number().int().nonnegative(),
      text: z.string(),
    }),
  ),
});

export const discoverTranscriptArtifactPaths = (
  handoffDir: string,
): readonly string[] => {
  const entries = readdirSync(handoffDir, { recursive: true, encoding: 'utf8' });

  return entries
    .filter((relativePath) =>
      relativePath
        .split(sep)
        .every((segment) => !segment.startsWith('.') && !segment.startsWith('_')),
    )
    .filter((relativePath) => relativePath.endsWith(TRANSCRIPT_ARTIFACT_SUFFIX))
    .map((relativePath) => relativePath.split(sep).join('/'))
    .sort();
};

export const readTranscriptArtifacts = (input: {
  readonly handoffDir: string;
  readonly artifactLimit?: number;
}): {
  readonly artifacts: readonly DiscoveredTranscriptArtifact[];
  readonly invalidArtifacts: readonly InvalidTranscriptArtifact[];
} => {
  const relativePaths = discoverTranscriptArtifactPaths(input.handoffDir);
  const limitedPaths =
    input.artifactLimit === undefined
      ? relativePaths
      : relativePaths.slice(0, input.artifactLimit);

  const results = limitedPaths.map((relativePath) =>
    readTranscriptArtifact(input.handoffDir, relativePath),
  );

  return {
    artifacts: results.flatMap((result) => (result.kind === 'valid' ? [result.artifact] : [])),
    invalidArtifacts: results.flatMap((result) =>
      result.kind === 'invalid' ? [result.invalid] : [],
    ),
  };
};

const readTranscriptArtifact = (
  handoffDir: string,
  relativePath: string,
):
  | { readonly kind: 'valid'; readonly artifact: DiscoveredTranscriptArtifact }
  | { readonly kind: 'invalid'; readonly invalid: InvalidTranscriptArtifact } => {
  const absolutePath = join(handoffDir, relativePath);

  try {
    const rawJson = readFileSync(absolutePath, 'utf8');
    const rawParsed: unknown = JSON.parse(rawJson);

    assertNotSupersededSchemaVersion(rawParsed);
    const parsed = transcriptArtifactSchema.parse(rawParsed);
    const pathDerivedKey = relativePath
      .slice(0, -TRANSCRIPT_ARTIFACT_SUFFIX.length)
      .normalize('NFC');
    const artifactKey = parsed.recording.externalKey.normalize('NFC');

    if (artifactKey !== pathDerivedKey) {
      throw new Error(
        `recording.externalKey "${artifactKey}" does not match artifact path key "${pathDerivedKey}"`,
      );
    }

    return {
      kind: 'valid',
      artifact: {
        relativePath,
        absolutePath,
        externalKey: pathDerivedKey,
        sha256: sha256Hex(rawJson),
        fileSizeBytes: Buffer.byteLength(rawJson, 'utf8'),
        artifact: parsed as TranscriptArtifact,
      },
    };
  } catch (error) {
    return {
      kind: 'invalid',
      invalid: {
        relativePath,
        error: describeArtifactError(error),
      },
    };
  }
};

const assertNotSupersededSchemaVersion = (rawParsed: unknown): void => {
  const schemaVersion =
    rawParsed !== null && typeof rawParsed === 'object'
      ? (rawParsed as { schemaVersion?: unknown }).schemaVersion
      : undefined;

  if (schemaVersion === 1) {
    throw new Error(
      'artifact is schema v1; this exomem version requires schema v2 (global speaker identity) — ' +
        're-export the handoff directory with your transcription pipeline',
    );
  }
};

const describeArtifactError = (error: unknown): string => {
  if (error instanceof z.ZodError) {
    return error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
  }

  return error instanceof Error ? error.message : String(error);
};

export const resolveRecordingOccurredAt = (
  artifact: TranscriptArtifact,
  localTimezone: string,
): ResolvedRecordingOccurredAt => {
  const candidates = artifact.recording.recordedAt;

  if (candidates.containerCreationTimeUtc !== null) {
    return {
      occurredAt: new Date(candidates.containerCreationTimeUtc),
      source: 'container_creation_time',
    };
  }

  const wallTime =
    candidates.folderFilenameLocal === null
      ? null
      : parseNaiveWallTime(candidates.folderFilenameLocal);

  if (wallTime !== null) {
    return {
      occurredAt: zonedWallTimeToUtc(wallTime, localTimezone),
      source: 'folder_filename_local',
    };
  }

  if (candidates.fileMtimeUtc !== null) {
    return {
      occurredAt: new Date(candidates.fileMtimeUtc),
      source: 'file_mtime',
    };
  }

  return {
    occurredAt: null,
    source: 'none',
  };
};

// Exporter idempotency guarantees exportedAt only moves on content changes, but
// the record signature must not depend on that guarantee holding.
export const artifactContentSha256 = (artifact: TranscriptArtifact): string => {
  // classHint and quality are routing/publication inputs, not transcript
  // content. Exclude each from the content identity when unset, so recordings
  // ingested before they were schema-carried do not all re-version at once; a
  // *set* value still changes the hash so exactly its recording re-versions
  // and its note reroutes/regenerates on the new decision.
  const { classHint, ...recordingWithoutHint } = artifact.recording;
  const recording = classHint == null ? recordingWithoutHint : artifact.recording;
  const { quality, ...artifactWithoutQuality } = artifact;
  const base = quality == null ? artifactWithoutQuality : artifact;
  return sha256Hex(
    JSON.stringify({
      ...base,
      recording,
      pipeline: { ...artifact.pipeline, exportedAt: null },
    }),
  );
};
