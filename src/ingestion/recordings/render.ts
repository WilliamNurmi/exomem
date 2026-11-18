import { getTimeZoneOffsetMs } from '../shared/zoned-time';

import { TranscriptArtifact, TranscriptArtifactSpeaker } from './types';

export const UNATTRIBUTED_SPEAKER_LABEL = 'S?';

// Speaker display preference (contract v2): human-confirmed name over the
// persistent global "S{id}" over the recording-local label. Old v1 payloads
// (still present on not-yet-re-ingested records) lack the global fields, so
// both fall back through undefined as well as null.
export const speakerDisplayLabel = (speaker: TranscriptArtifactSpeaker): string =>
  speaker.name ?? speaker.globalLabel ?? speaker.label;

export const speakerDisplayLabelByKey = (
  artifact: TranscriptArtifact,
): ReadonlyMap<string, string> =>
  new Map(artifact.speakers.map((speaker) => [speaker.key, speakerDisplayLabel(speaker)]));

export const utteranceDisplayLabel = (
  labelByKey: ReadonlyMap<string, string>,
  speakerKey: string | null,
): string =>
  speakerKey === null
    ? UNATTRIBUTED_SPEAKER_LABEL
    : labelByKey.get(speakerKey) ?? speakerKey;

// Readable transcript for record_versions.body_text: one turn per line with an
// m:ss offset and the speaker display label, mirroring the vault turn-bullet
// convention.
export const renderTranscriptBodyText = (artifact: TranscriptArtifact): string => {
  const labelByKey = speakerDisplayLabelByKey(artifact);

  return artifact.utterances
    .slice()
    .sort((left, right) => left.index - right.index)
    .filter((utterance) => utterance.text.trim().length > 0)
    .map(
      (utterance) =>
        `[${formatMsOffset(utterance.startMs)}] ${utteranceDisplayLabel(labelByKey, utterance.speakerKey)}: ${utterance.text.trim()}`,
    )
    .join('\n');
};

export const renderRecordingTitle = (
  artifact: TranscriptArtifact,
  occurredAt: Date | null,
  localTimezone: string,
): string => {
  const wallLabel = resolveWallClockLabel(artifact, occurredAt, localTimezone);

  return wallLabel === null
    ? `Voice memo ${artifact.recording.externalKey}`
    : `Voice memo ${wallLabel}`;
};

const resolveWallClockLabel = (
  artifact: TranscriptArtifact,
  occurredAt: Date | null,
  localTimezone: string,
): string | null => {
  const folderFilenameLocal = artifact.recording.recordedAt.folderFilenameLocal;

  if (folderFilenameLocal !== null) {
    return `${folderFilenameLocal.slice(0, 10)} ${folderFilenameLocal.slice(11, 16)}`;
  }

  if (occurredAt === null) {
    return null;
  }

  const zonedMs = occurredAt.getTime() + getTimeZoneOffsetMs(occurredAt, localTimezone);
  const zonedIso = new Date(zonedMs).toISOString();

  return `${zonedIso.slice(0, 10)} ${zonedIso.slice(11, 16)}`;
};

export const formatMsOffset = (offsetMs: number): string => {
  const totalSeconds = Math.max(0, Math.floor(offsetMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const paddedSeconds = String(seconds).padStart(2, '0');

  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${paddedSeconds}`
    : `${minutes}:${paddedSeconds}`;
};
