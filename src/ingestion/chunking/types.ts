export type ChunkLayerKey = string;

export interface TextUnit {
  readonly unitKey: string;
  readonly unitIndex: number;
  readonly sourceRecordVersionId: string;
  readonly text: string;
  readonly tokenCount?: number;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly metadata?: Record<string, unknown>;
}

export interface ChunkProfile {
  readonly profileKey: string;
  readonly targetTokenCount: number;
  readonly overlapTokenCount: number;
  readonly minimumTokenCount: number;
}

export type ShortFinalChunkStrategy = 'keep' | 'drop' | 'merge_previous';

export interface ChunkBoundarySelectionRequest {
  readonly units: readonly TextUnit[];
  readonly tokenCounts: readonly number[];
  readonly startUnitIndex: number;
  readonly candidateEndUnitIndex: number;
  readonly profile: ChunkProfile;
}

export interface ChunkBoundarySelector {
  readonly key: string;
  readonly selectEndUnitIndex: (
    request: ChunkBoundarySelectionRequest,
  ) => number;
}

export interface AtomicChunkLayerConfig {
  readonly layerKey: ChunkLayerKey;
  readonly mode: 'atomic';
  readonly profileKey?: string;
  readonly includeEmptyUnits?: boolean;
}

export interface WindowChunkLayerConfig {
  readonly layerKey: ChunkLayerKey;
  readonly mode: 'windowed';
  readonly profiles: readonly ChunkProfile[];
  readonly joinDelimiter?: string;
  readonly boundarySelector?: ChunkBoundarySelector;
  readonly shortFinalChunkStrategy?: ShortFinalChunkStrategy;
}

export type ChunkLayerConfig = AtomicChunkLayerConfig | WindowChunkLayerConfig;

export interface TokenCounter {
  readonly key: string;
  readonly countTokens: (text: string) => Promise<number> | number;
}

export interface ChunkBuildRequest {
  readonly units: readonly TextUnit[];
  readonly layers: readonly ChunkLayerConfig[];
  readonly tokenCounter: TokenCounter;
}

export interface ChunkSourceProvenance {
  readonly sourceRecordVersionId: string;
  readonly sourceUnitKey: string;
  readonly sourceUnitIndex: number;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly metadata?: Record<string, unknown>;
}

export interface ChunkBuildOutput {
  readonly layerKey: ChunkLayerKey;
  readonly profileKey: string | null;
  readonly chunkIndex: number;
  readonly text: string;
  readonly tokenCount: number;
  readonly sourceUnitIndexStart: number;
  readonly sourceUnitIndexEnd: number;
  readonly sourceUnitStartKey: string;
  readonly sourceUnitEndKey: string;
  readonly sourceUnitCount: number;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly metadata: Record<string, unknown>;
  readonly sources: readonly ChunkSourceProvenance[];
}

export interface ChunkLayerBuildSummary {
  readonly layerKey: ChunkLayerKey;
  readonly profileKey: string | null;
  readonly chunkCount: number;
}

export interface ChunkBuildResult {
  readonly chunks: readonly ChunkBuildOutput[];
  readonly layerSummaries: readonly ChunkLayerBuildSummary[];
}
