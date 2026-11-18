import { buildTextChunks } from './engine';
import {
  ChunkBoundarySelector,
  ChunkBuildOutput,
  ChunkProfile,
  ShortFinalChunkStrategy,
  TokenCounter,
} from './types';

export interface OwnerScopedWindowUnit {
  readonly ownerRecordVersionId: string;
  readonly windowGroupKey: string;
  readonly windowGroupOrder: number;
  readonly unitKey: string;
  readonly unitOrder: number;
  readonly sourceRecordVersionId: string;
  readonly text: string;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly metadata?: Record<string, unknown>;
}

export interface OwnerScopedWindowBuildRequest {
  readonly layerKey: string;
  readonly units: readonly OwnerScopedWindowUnit[];
  readonly profiles: readonly ChunkProfile[];
  readonly tokenCounter: TokenCounter;
  readonly joinDelimiter?: string;
  readonly boundarySelector?: ChunkBoundarySelector;
  readonly shortFinalChunkStrategy?: ShortFinalChunkStrategy;
  readonly suppressEquivalentProfileOutputs?: boolean;
}

export interface OwnerScopedChunkBuildOutput extends ChunkBuildOutput {
  readonly ownerRecordVersionId: string;
}

interface WindowGroup {
  readonly ownerRecordVersionId: string;
  readonly groupKey: string;
  readonly groupOrder: number;
  readonly units: readonly OwnerScopedWindowUnit[];
}

interface ProfileChunkGroup {
  readonly profileKey: string;
  readonly chunks: readonly ChunkBuildOutput[];
}

export const buildOwnerScopedWindowChunks = async (
  request: OwnerScopedWindowBuildRequest,
): Promise<readonly OwnerScopedChunkBuildOutput[]> => {
  const orderedProfiles = orderProfilesBySpecificity(request.profiles);
  const profileOrderByKey = orderedProfiles.reduce<Readonly<Record<string, number>>>(
    (accumulator, profile, index) => ({
      ...accumulator,
      [profile.profileKey]: index,
    }),
    {},
  );
  const groupedUnits = groupOwnerScopedUnits(request.units);
  const chunkGroups = await Promise.all(
    groupedUnits.map(async (group) => {
      const buildResult = await buildChunksForGroup({
        request,
        group,
      });
      const deduplicatedChunks = request.suppressEquivalentProfileOutputs
        ? suppressEquivalentProfileChunks(buildResult, orderedProfiles)
        : buildResult.flatMap((profileGroup) => profileGroup.chunks);

      return deduplicatedChunks.map((chunk) => ({
        ...chunk,
        ownerRecordVersionId: group.ownerRecordVersionId,
        windowGroupKey: group.groupKey,
        windowGroupOrder: group.groupOrder,
        groupChunkIndex: chunk.chunkIndex,
        metadata: {
          ...chunk.metadata,
          owner_record_version_id: group.ownerRecordVersionId,
          window_group_key: group.groupKey,
          window_group_order: group.groupOrder,
        },
      }));
    }),
  );
  const orderedChunks = chunkGroups
    .flat()
    .sort(
      (left, right) =>
        left.ownerRecordVersionId.localeCompare(right.ownerRecordVersionId) ||
        (profileOrderByKey[left.profileKey ?? ''] ?? Number.MAX_SAFE_INTEGER) -
          (profileOrderByKey[right.profileKey ?? ''] ?? Number.MAX_SAFE_INTEGER) ||
        left.windowGroupOrder - right.windowGroupOrder ||
        left.windowGroupKey.localeCompare(right.windowGroupKey) ||
        left.groupChunkIndex - right.groupChunkIndex,
    );

  return orderedChunks.reduce<{
    readonly nextChunkIndexByOwnerAndProfile: Readonly<Record<string, number>>;
    readonly chunks: readonly OwnerScopedChunkBuildOutput[];
  }>(
    (accumulator, chunk) => {
      const profileKey = chunk.profileKey ?? 'atomic';
      const ownerAndProfileKey = `${chunk.ownerRecordVersionId}::${profileKey}`;
      const chunkIndex =
        accumulator.nextChunkIndexByOwnerAndProfile[ownerAndProfileKey] ?? 0;

      return {
        nextChunkIndexByOwnerAndProfile: {
          ...accumulator.nextChunkIndexByOwnerAndProfile,
          [ownerAndProfileKey]: chunkIndex + 1,
        },
        chunks: [
          ...accumulator.chunks,
          {
            ...chunk,
            chunkIndex,
          },
        ],
      };
    },
    {
      nextChunkIndexByOwnerAndProfile: {},
      chunks: [],
    },
  ).chunks;
};

const buildChunksForGroup = async (input: {
  readonly request: OwnerScopedWindowBuildRequest;
  readonly group: WindowGroup;
}): Promise<readonly ProfileChunkGroup[]> => {
  const units = input.group.units
    .slice()
    .sort(
      (left, right) =>
        left.unitOrder - right.unitOrder || left.unitKey.localeCompare(right.unitKey),
    )
    .map((unit, index) => ({
      unitKey: `${input.group.ownerRecordVersionId}:${input.group.groupKey}:${unit.unitKey}`,
      unitIndex: index,
      sourceRecordVersionId: unit.sourceRecordVersionId,
      text: unit.text,
      charStart: unit.charStart,
      charEnd: unit.charEnd,
      startMs: unit.startMs,
      endMs: unit.endMs,
      metadata: unit.metadata,
    }));
  const chunkBuildResult = await buildTextChunks({
    units,
    layers: [
      {
        layerKey: input.request.layerKey,
        mode: 'windowed',
        profiles: input.request.profiles,
        joinDelimiter: input.request.joinDelimiter ?? '\n',
        boundarySelector: input.request.boundarySelector,
        shortFinalChunkStrategy: input.request.shortFinalChunkStrategy,
      },
    ],
    tokenCounter: input.request.tokenCounter,
  });

  return input.request.profiles.map((profile) => ({
    profileKey: profile.profileKey,
    chunks: chunkBuildResult.chunks.filter(
      (chunk) => chunk.profileKey === profile.profileKey,
    ),
  }));
};

const suppressEquivalentProfileChunks = (
  profileChunkGroups: readonly ProfileChunkGroup[],
  orderedProfiles: readonly ChunkProfile[],
): readonly ChunkBuildOutput[] => {
  const signatureByProfile = profileChunkGroups.reduce<
    Readonly<Partial<Record<string, string>>>
  >(
    (accumulator, profileChunkGroup) => ({
      ...accumulator,
      [profileChunkGroup.profileKey]: JSON.stringify(
        profileChunkGroup.chunks.map((chunk) => ({
          text: chunk.text,
          tokenCount: chunk.tokenCount,
          sourceUnitStartKey: chunk.sourceUnitStartKey,
          sourceUnitEndKey: chunk.sourceUnitEndKey,
          sourceUnitCount: chunk.sourceUnitCount,
        })),
      ),
    }),
    {},
  );
  const canonicalProfileBySignature = orderedProfiles.reduce<
    Readonly<Partial<Record<string, string>>>
  >((accumulator, profile) => {
    const signature = signatureByProfile[profile.profileKey] ?? '';

    if (accumulator[signature] !== undefined) {
      return accumulator;
    }

    return {
      ...accumulator,
      [signature]: profile.profileKey,
    };
  }, {});

  return profileChunkGroups.flatMap((profileChunkGroup) => {
    const signature = signatureByProfile[profileChunkGroup.profileKey] ?? '';
    const canonicalProfile = canonicalProfileBySignature[signature];

    if (canonicalProfile !== profileChunkGroup.profileKey) {
      return [];
    }

    return profileChunkGroup.chunks;
  });
};

const groupOwnerScopedUnits = (
  units: readonly OwnerScopedWindowUnit[],
): readonly WindowGroup[] => {
  const grouped = units.reduce<Readonly<Partial<Record<string, WindowGroup>>>>(
    (accumulator, unit) => {
      const key = `${unit.ownerRecordVersionId}::${unit.windowGroupKey}`;
      const existing = accumulator[key];

      if (existing === undefined) {
        return {
          ...accumulator,
          [key]: {
            ownerRecordVersionId: unit.ownerRecordVersionId,
            groupKey: unit.windowGroupKey,
            groupOrder: unit.windowGroupOrder,
            units: [unit],
          },
        };
      }

      if (existing.groupOrder !== unit.windowGroupOrder) {
        throw new Error(
          `Window group "${unit.windowGroupKey}" for owner "${unit.ownerRecordVersionId}" has inconsistent ordering (${existing.groupOrder} vs ${unit.windowGroupOrder}).`,
        );
      }

      return {
        ...accumulator,
        [key]: {
          ...existing,
          units: [...existing.units, unit],
        },
      };
    },
    {},
  );

  return Object.values(grouped)
    .filter((group): group is WindowGroup => group !== undefined)
    .sort(
    (left, right) =>
      left.ownerRecordVersionId.localeCompare(right.ownerRecordVersionId) ||
      left.groupOrder - right.groupOrder ||
      left.groupKey.localeCompare(right.groupKey),
    );
};

const orderProfilesBySpecificity = (
  profiles: readonly ChunkProfile[],
): readonly ChunkProfile[] =>
  profiles.slice().sort(
    (left, right) =>
      left.targetTokenCount - right.targetTokenCount ||
      left.overlapTokenCount - right.overlapTokenCount ||
      left.minimumTokenCount - right.minimumTokenCount ||
      left.profileKey.localeCompare(right.profileKey),
  );
