import { randomUUID } from 'node:crypto';

import {
  buildOwnerScopedWindowChunks,
  ChunkLayerConfig,
  ChunkProfile,
  TokenCounter,
} from '../chunking';

import { SyncChunkRowDraft } from './types';

/**
 * A pre-window chunk input unit owned by one record version. The shape matches
 * what obsidian/roam layer definitions emit; `buildWindowedChunkRowsFromUnits`
 * turns these into deterministic windowed chunk rows via the shared chunking
 * engine (owner-scoped windows, duplicate-profile suppression).
 */
export interface SyncChunkUnitDraft {
  readonly ownerRecordVersionId?: string;
  readonly windowGroupKey?: string;
  readonly windowGroupOrder?: number;
  readonly unitKey: string;
  readonly unitOrder: number;
  readonly sourceRecordVersionId?: string;
  readonly text: string;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly metadata: Record<string, unknown>;
}

export const buildWindowedChunkRowsFromUnits = async (input: {
  readonly unitsByLayerKey: Readonly<Record<string, readonly SyncChunkUnitDraft[]>>;
  readonly chunkLayers: readonly ChunkLayerConfig[];
  readonly chunkingVersion: string;
  readonly tokenCounter: TokenCounter;
}): Promise<readonly SyncChunkRowDraft[]> => {
  const windowLayerByChunkType = input.chunkLayers.reduce<
    Readonly<Record<string, Extract<ChunkLayerConfig, { readonly mode: 'windowed' }> | undefined>>
  >(
    (accumulator, layer) => ({
      ...accumulator,
      [layer.layerKey]: layer.mode === 'windowed' ? layer : undefined,
    }),
    {}
  );
  const rowsByType = await Promise.all(
    Object.entries(input.unitsByLayerKey).map(([chunkTypeKey, units]) =>
      buildWindowedChunksForType({
        chunkTypeKey,
        units,
        windowLayer: windowLayerByChunkType[chunkTypeKey],
        chunkingVersion: input.chunkingVersion,
        tokenCounter: input.tokenCounter,
      })
    )
  );

  return rowsByType.flatMap((row) => row.rows);
};

const buildWindowedChunksForType = async (input: {
  readonly chunkTypeKey: string;
  readonly units: readonly SyncChunkUnitDraft[];
  readonly windowLayer: Extract<ChunkLayerConfig, { readonly mode: 'windowed' }> | undefined;
  readonly chunkingVersion: string;
  readonly tokenCounter: TokenCounter;
}): Promise<{
  readonly chunkTypeKey: string;
  readonly rows: readonly SyncChunkRowDraft[];
}> => {
  if (input.units.length === 0) {
    return {
      chunkTypeKey: input.chunkTypeKey,
      rows: [],
    };
  }

  if (input.windowLayer === undefined) {
    throw new Error(
      `Missing windowed chunk layer configuration for sync chunk type "${input.chunkTypeKey}".`
    );
  }

  const profileByKey = input.windowLayer.profiles.reduce<
    Readonly<Record<string, ChunkProfile | undefined>>
  >(
    (accumulator, profile) => ({
      ...accumulator,
      [profile.profileKey]: profile,
    }),
    {}
  );
  const activeProfileSnapshot = input.windowLayer.profiles.map((profile) =>
    serializeChunkProfile(profile)
  );
  const chunkBuild = await buildOwnerScopedWindowChunks({
    layerKey: input.chunkTypeKey,
    units: input.units.map((unit) => {
      const ownerRecordVersionId = resolveOwnerRecordVersionId(unit);
      const windowGroupKey = unit.windowGroupKey ?? `${ownerRecordVersionId}:${unit.unitKey}`;
      const windowGroupOrder = unit.windowGroupOrder ?? unit.unitOrder;

      return {
        ownerRecordVersionId,
        windowGroupKey,
        windowGroupOrder,
        unitKey: unit.unitKey,
        unitOrder: unit.unitOrder,
        sourceRecordVersionId: unit.sourceRecordVersionId ?? ownerRecordVersionId,
        text: unit.text,
        charStart: unit.charStart,
        charEnd: unit.charEnd,
        startMs: unit.startMs,
        endMs: unit.endMs,
        metadata: unit.metadata,
      };
    }),
    profiles: input.windowLayer.profiles,
    tokenCounter: input.tokenCounter,
    suppressEquivalentProfileOutputs: true,
    shortFinalChunkStrategy: input.windowLayer.shortFinalChunkStrategy,
  });

  return {
    chunkTypeKey: input.chunkTypeKey,
    rows: chunkBuild.map((chunk) => {
      const profileKey = chunk.profileKey;

      if (profileKey === null) {
        throw new Error(
          `Unexpected null profile key while building windowed sync chunks for type "${input.chunkTypeKey}".`
        );
      }

      const profile = profileByKey[profileKey];

      if (profile === undefined) {
        throw new Error(
          `Sync chunk type "${input.chunkTypeKey}" produced unknown profile "${profileKey}".`
        );
      }

      return {
        id: randomUUID(),
        recordVersionId: chunk.ownerRecordVersionId,
        chunkTypeKey: input.chunkTypeKey,
        profileKey,
        chunkingVersion: input.chunkingVersion,
        chunkIndex: chunk.chunkIndex,
        windowGroupKey: readMetadataString(chunk.metadata, 'window_group_key'),
        windowGroupOrder: readMetadataInteger(chunk.metadata, 'window_group_order'),
        text: chunk.text,
        tokenCount: chunk.tokenCount,
        charStart: chunk.charStart,
        charEnd: chunk.charEnd,
        startMs: chunk.startMs,
        endMs: chunk.endMs,
        metadata: {
          ...chunk.metadata,
          window_profile: serializeChunkProfile(profile),
          active_window_profiles: activeProfileSnapshot,
          duplicate_profile_suppression_enabled: true,
        },
        sources: chunk.sources,
      };
    }),
  };
};

export const serializeChunkProfile = (
  profile: ChunkProfile
): Readonly<Record<string, unknown>> => ({
  profile_key: profile.profileKey,
  target_token_count: profile.targetTokenCount,
  overlap_token_count: profile.overlapTokenCount,
  minimum_token_count: profile.minimumTokenCount,
});

export const summarizeWindowProfiles = (
  layers: readonly ChunkLayerConfig[]
): Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>> =>
  layers.reduce<Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>>(
    (accumulator, layer) => ({
      ...accumulator,
      [layer.layerKey]:
        layer.mode === 'windowed'
          ? layer.profiles.map((profile) => serializeChunkProfile(profile))
          : [],
    }),
    {}
  );

const resolveOwnerRecordVersionId = (unit: SyncChunkUnitDraft): string => {
  const ownerRecordVersionId = unit.ownerRecordVersionId;

  if (ownerRecordVersionId === undefined) {
    throw new Error(`Sync chunk unit "${unit.unitKey}" is missing ownerRecordVersionId.`);
  }

  return ownerRecordVersionId;
};

const readMetadataString = (value: unknown, key: string): string | undefined => {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const raw = (value as Record<string, unknown>)[key];

  return typeof raw === 'string' ? raw : undefined;
};

const readMetadataInteger = (value: unknown, key: string): number | undefined => {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const raw = (value as Record<string, unknown>)[key];

  if (typeof raw !== 'number') {
    return undefined;
  }

  return Number.isInteger(raw) ? raw : undefined;
};
