import {
  ChunkForReconstruction,
  reconstructChunkText,
  reconstructChunkTextGroups,
} from '../ingestion/chunking';

export interface ChunkReadSection {
  readonly sectionKey: string;
  readonly sectionOrder: number;
  readonly text: string;
  readonly sourceUnitCount: number;
}

export const assembleChunkReadSections = (input: {
  readonly chunks: readonly ChunkForReconstruction[];
  readonly fallbackJoinDelimiter?: string;
  readonly requireExactSourceSpans?: boolean;
}): readonly ChunkReadSection[] =>
  reconstructChunkTextGroups({
    chunks: input.chunks,
    fallbackJoinDelimiter: input.fallbackJoinDelimiter,
    requireExactSourceSpans: input.requireExactSourceSpans,
  }).map((group) => ({
    sectionKey: group.groupKey,
    sectionOrder: group.groupOrder,
    text: group.text,
    sourceUnitCount: group.units.length,
  }));

export const assembleChunkReadText = (input: {
  readonly chunks: readonly ChunkForReconstruction[];
  readonly fallbackJoinDelimiter?: string;
  readonly sectionJoinDelimiter?: string;
  readonly requireExactSourceSpans?: boolean;
}): string =>
  reconstructChunkText({
    chunks: input.chunks,
    fallbackJoinDelimiter: input.fallbackJoinDelimiter,
    groupJoinDelimiter: input.sectionJoinDelimiter,
    requireExactSourceSpans: input.requireExactSourceSpans,
  });
