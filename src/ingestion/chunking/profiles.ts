import {
  ChunkLayerConfig,
  ChunkProfile,
} from './types';

export const MESSAGE_ATOMIC_LAYER_KEY = 'message_atomic';
export const MESSAGE_WINDOW_LAYER_KEY = 'message_window';
export const TRANSCRIPT_ATOMIC_LAYER_KEY = 'transcript_segment_atomic';
export const TRANSCRIPT_WINDOW_LAYER_KEY = 'transcript_window';
export const BLOCK_ATOMIC_LAYER_KEY = 'block_atomic';
export const BLOCK_WINDOW_LAYER_KEY = 'block_window';
export const DOCUMENT_ATOMIC_LAYER_KEY = 'document_atomic';
export const DOCUMENT_WINDOW_LAYER_KEY = 'document_window';

export const DEFAULT_WINDOW_PROFILE_DEFINITIONS: readonly ChunkProfile[] = [
  {
    profileKey: 'window_200_100',
    targetTokenCount: 200,
    overlapTokenCount: 100,
    minimumTokenCount: 40,
  },
];

export const MESSENGER_WINDOW_PROFILES: readonly ChunkProfile[] =
  DEFAULT_WINDOW_PROFILE_DEFINITIONS;

export const ROAM_WINDOW_PROFILES: readonly ChunkProfile[] = [
  {
    profileKey: 'window_400_200',
    targetTokenCount: 400,
    overlapTokenCount: 200,
    minimumTokenCount: 80,
  },
];

export const DOCUMENT_WINDOW_PROFILES: readonly ChunkProfile[] = [
  {
    profileKey: 'doc_700_120',
    targetTokenCount: 700,
    overlapTokenCount: 120,
    minimumTokenCount: 120,
  },
  {
    profileKey: 'doc_1200_200',
    targetTokenCount: 1200,
    overlapTokenCount: 200,
    minimumTokenCount: 180,
  },
];

export const RECORDING_WINDOW_PROFILES: readonly ChunkProfile[] = [
  {
    profileKey: 'transcript_400_120',
    targetTokenCount: 400,
    overlapTokenCount: 120,
    minimumTokenCount: 80,
  },
];

export const TRANSCRIPT_WINDOW_PROFILES: readonly ChunkProfile[] = [
  ...RECORDING_WINDOW_PROFILES,
  {
    profileKey: 'transcript_900_180',
    targetTokenCount: 900,
    overlapTokenCount: 180,
    minimumTokenCount: 160,
  },
];

export const validateWindowProfileDefinitions = (
  profiles: readonly ChunkProfile[],
  contextLabel: string,
): void => {
  if (profiles.length === 0) {
    throw new Error(`${contextLabel} must define at least one chunk profile.`);
  }

  const duplicateProfileKey = findDuplicate(profiles.map((profile) => profile.profileKey));

  if (duplicateProfileKey !== undefined) {
    throw new Error(
      `${contextLabel} contains duplicate profile key "${duplicateProfileKey}".`,
    );
  }

  profiles.forEach((profile) => {
    if (!/^[a-z0-9_]+$/u.test(profile.profileKey)) {
      throw new Error(
        `${contextLabel} profile key "${profile.profileKey}" must match ^[a-z0-9_]+$.`,
      );
    }

    if (profile.targetTokenCount <= 0) {
      throw new Error(
        `${contextLabel} profile "${profile.profileKey}" must have targetTokenCount > 0.`,
      );
    }

    if (profile.overlapTokenCount < 0) {
      throw new Error(
        `${contextLabel} profile "${profile.profileKey}" must have overlapTokenCount >= 0.`,
      );
    }

    if (profile.minimumTokenCount <= 0) {
      throw new Error(
        `${contextLabel} profile "${profile.profileKey}" must have minimumTokenCount > 0.`,
      );
    }

    if (profile.minimumTokenCount > profile.targetTokenCount) {
      throw new Error(
        `${contextLabel} profile "${profile.profileKey}" must have minimumTokenCount <= targetTokenCount.`,
      );
    }

    if (profile.overlapTokenCount >= profile.targetTokenCount) {
      throw new Error(
        `${contextLabel} profile "${profile.profileKey}" must have overlapTokenCount < targetTokenCount.`,
      );
    }
  });
};

const findDuplicate = <T>(values: readonly T[]): T | undefined => {
  const seen = new Set<T>();

  return values.find((value) => {
    if (seen.has(value)) {
      return true;
    }

    seen.add(value);

    return false;
  });
};

export const createMessengerChunkLayers = (
  profiles: readonly ChunkProfile[] = MESSENGER_WINDOW_PROFILES,
): readonly ChunkLayerConfig[] => [
  {
    layerKey: MESSAGE_WINDOW_LAYER_KEY,
    mode: 'windowed',
    profiles,
  },
];

export const createTranscriptChunkLayers = (): readonly ChunkLayerConfig[] => [
  {
    layerKey: TRANSCRIPT_ATOMIC_LAYER_KEY,
    mode: 'atomic',
  },
  {
    layerKey: TRANSCRIPT_WINDOW_LAYER_KEY,
    mode: 'windowed',
    profiles: TRANSCRIPT_WINDOW_PROFILES,
  },
];

export const createDocumentChunkLayers = (): readonly ChunkLayerConfig[] => [
  {
    layerKey: DOCUMENT_ATOMIC_LAYER_KEY,
    mode: 'atomic',
  },
  {
    layerKey: DOCUMENT_WINDOW_LAYER_KEY,
    mode: 'windowed',
    profiles: DOCUMENT_WINDOW_PROFILES,
  },
];
