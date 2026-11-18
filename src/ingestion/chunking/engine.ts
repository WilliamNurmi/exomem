import {
  ChunkBuildOutput,
  ChunkBuildRequest,
  ChunkBuildResult,
  ChunkBoundarySelector,
  ChunkLayerBuildSummary,
  ChunkProfile,
  ShortFinalChunkStrategy,
  TextUnit,
} from './types';
import {
  composeChunkText,
  withChunkJoinDelimiterMetadata,
  withChunkSourceTextSpanMetadata,
} from './reconstruction';

interface UnitContext {
  readonly unit: TextUnit;
  readonly tokenCount: number;
}

interface PendingWindowChunk {
  readonly startContextIndex: number;
  readonly endContextIndex: number;
  readonly chunk: ChunkBuildOutput;
}

export const buildTextChunks = async (
  request: ChunkBuildRequest,
): Promise<ChunkBuildResult> => {
  validateBuildRequest(request);

  const orderedUnits = orderUnitsDeterministically(request.units);
  const tokenCounts = await Promise.all(
    orderedUnits.map((unit) => resolveUnitTokenCount(unit, request)),
  );
  const unitContexts = orderedUnits.map((unit, index) => ({
    unit,
    tokenCount: tokenCounts[index],
  }));

  const chunks = request.layers.flatMap((layer) => {
    if (layer.mode === 'atomic') {
      return buildAtomicChunks(layer.layerKey, layer.profileKey ?? null, unitContexts, layer.includeEmptyUnits ?? false);
    }

    const chunkableContexts = unitContexts.filter(
      (context) => context.unit.text.trim().length > 0,
    );

    if (chunkableContexts.length === 0) {
      return [];
    }

    return layer.profiles.flatMap((profile) =>
      buildWindowChunksForProfile(
        layer.layerKey,
        profile,
        chunkableContexts,
        layer.joinDelimiter ?? '\n',
        layer.boundarySelector,
        layer.shortFinalChunkStrategy ?? 'keep',
      ),
    );
  });

  const layerSummaries = buildLayerSummaries(request, chunks);

  return {
    chunks,
    layerSummaries,
  };
};

const buildLayerSummaries = (
  request: ChunkBuildRequest,
  chunks: readonly ChunkBuildOutput[],
): readonly ChunkLayerBuildSummary[] =>
  request.layers.flatMap((layer) => {
    if (layer.mode === 'atomic') {
      return [
        {
          layerKey: layer.layerKey,
          profileKey: layer.profileKey ?? null,
          chunkCount: countChunks(chunks, layer.layerKey, layer.profileKey ?? null),
        },
      ];
    }

    return layer.profiles.map((profile) => ({
      layerKey: layer.layerKey,
      profileKey: profile.profileKey,
      chunkCount: countChunks(chunks, layer.layerKey, profile.profileKey),
    }));
  });

const countChunks = (
  chunks: readonly ChunkBuildOutput[],
  layerKey: string,
  profileKey: string | null,
): number =>
  chunks.filter(
    (chunk) => chunk.layerKey === layerKey && chunk.profileKey === profileKey,
  ).length;

const buildAtomicChunks = (
  layerKey: string,
  profileKey: string | null,
  unitContexts: readonly UnitContext[],
  includeEmptyUnits: boolean,
): readonly ChunkBuildOutput[] => {
  const chunkableContexts = includeEmptyUnits
    ? unitContexts
    : unitContexts.filter((context) => context.unit.text.trim().length > 0);

  return chunkableContexts.map((context, chunkIndex) =>
    buildChunk(
      layerKey,
      profileKey,
      chunkIndex,
      [context],
      context.tokenCount,
      '',
    ),
  );
};

const buildWindowChunksForProfile = (
  layerKey: string,
  profile: ChunkProfile,
  unitContexts: readonly UnitContext[],
  joinDelimiter: string,
  boundarySelector: ChunkBoundarySelector | undefined,
  shortFinalChunkStrategy: ShortFinalChunkStrategy,
): readonly ChunkBuildOutput[] => {
  const tokenCounts = unitContexts.map((context) => context.tokenCount);
  const cumulativeTokenCounts = buildCumulativeTokenCounts(tokenCounts);
  const chunks: PendingWindowChunk[] = [];

  // Mutating cursors are required for linear chunk construction on long conversations.
  let mutatingStartUnitIndex = 0;
  let mutatingChunkIndex = 0;

  while (mutatingStartUnitIndex < unitContexts.length) {
    const candidateEndUnitIndex = selectEndUnitIndex(
      tokenCounts,
      profile,
      mutatingStartUnitIndex,
    );
    const endUnitIndex =
      boundarySelector === undefined
        ? candidateEndUnitIndex
        : selectBoundaryEndUnitIndex(
            boundarySelector,
            unitContexts,
            tokenCounts,
            mutatingStartUnitIndex,
            candidateEndUnitIndex,
            profile,
          );

    const chunkUnitContexts = unitContexts.slice(
      mutatingStartUnitIndex,
      endUnitIndex + 1,
    );
    const chunkTokenCount =
      cumulativeTokenCounts[endUnitIndex + 1] -
      cumulativeTokenCounts[mutatingStartUnitIndex];
    const isLastChunk = endUnitIndex >= unitContexts.length - 1;
    const shouldKeep = chunkTokenCount >= profile.minimumTokenCount;

    if (shouldKeep) {
      chunks.push({
        startContextIndex: mutatingStartUnitIndex,
        endContextIndex: endUnitIndex,
        chunk: buildChunk(
          layerKey,
          profile.profileKey,
          mutatingChunkIndex,
          chunkUnitContexts,
          chunkTokenCount,
          joinDelimiter,
        ),
      });
      mutatingChunkIndex += 1;
    } else if (isLastChunk && shortFinalChunkStrategy === 'keep') {
      chunks.push({
        startContextIndex: mutatingStartUnitIndex,
        endContextIndex: endUnitIndex,
        chunk: buildChunk(
          layerKey,
          profile.profileKey,
          mutatingChunkIndex,
          chunkUnitContexts,
          chunkTokenCount,
          joinDelimiter,
        ),
      });
      mutatingChunkIndex += 1;
    } else if (isLastChunk && shortFinalChunkStrategy === 'merge_previous') {
      if (chunks.length > 0) {
        const previousChunk = chunks[chunks.length - 1];
        const mergedContexts = unitContexts.slice(
          previousChunk.startContextIndex,
          endUnitIndex + 1,
        );
        const mergedTokenCount =
          cumulativeTokenCounts[endUnitIndex + 1] -
          cumulativeTokenCounts[previousChunk.startContextIndex];

        chunks[chunks.length - 1] = {
          startContextIndex: previousChunk.startContextIndex,
          endContextIndex: endUnitIndex,
          chunk: buildChunk(
            layerKey,
            profile.profileKey,
            previousChunk.chunk.chunkIndex,
            mergedContexts,
            mergedTokenCount,
            joinDelimiter,
          ),
        };
      } else {
        // Nothing to merge into: keep the short window rather than dropping
        // the owner's only chunk, which would make the record unreachable by
        // both semantic and lexical search.
        chunks.push({
          startContextIndex: mutatingStartUnitIndex,
          endContextIndex: endUnitIndex,
          chunk: buildChunk(
            layerKey,
            profile.profileKey,
            mutatingChunkIndex,
            chunkUnitContexts,
            chunkTokenCount,
            joinDelimiter,
          ),
        });
        mutatingChunkIndex += 1;
      }
    }

    if (isLastChunk) {
      break;
    }

    const overlapStartIndex = selectOverlapStartIndex(
      tokenCounts,
      profile,
      endUnitIndex,
    );
    mutatingStartUnitIndex = Math.max(
      mutatingStartUnitIndex + 1,
      overlapStartIndex,
    );
  }

  return chunks.map((chunk) => chunk.chunk);
};

const selectBoundaryEndUnitIndex = (
  boundarySelector: ChunkBoundarySelector,
  unitContexts: readonly UnitContext[],
  tokenCounts: readonly number[],
  startUnitIndex: number,
  candidateEndUnitIndex: number,
  profile: ChunkProfile,
): number => {
  const selectedEndUnitIndex = boundarySelector.selectEndUnitIndex({
    units: unitContexts.map((context) => context.unit),
    tokenCounts,
    startUnitIndex,
    candidateEndUnitIndex,
    profile,
  });

  if (selectedEndUnitIndex < startUnitIndex) {
    throw new Error(
      `Boundary selector "${boundarySelector.key}" selected end index ${selectedEndUnitIndex}, below start index ${startUnitIndex}.`,
    );
  }

  if (selectedEndUnitIndex > candidateEndUnitIndex) {
    throw new Error(
      `Boundary selector "${boundarySelector.key}" selected end index ${selectedEndUnitIndex}, above candidate end index ${candidateEndUnitIndex}.`,
    );
  }

  return selectedEndUnitIndex;
};

const buildChunk = (
  layerKey: string,
  profileKey: string | null,
  chunkIndex: number,
  contexts: readonly UnitContext[],
  tokenCount: number,
  joinDelimiter: string,
): ChunkBuildOutput => {
  const firstContext = contexts[0];
  const lastContext = contexts[contexts.length - 1];
  const composition = composeChunkText(
    contexts.map((context) => context.unit.text),
    joinDelimiter,
  );

  return {
    layerKey,
    profileKey,
    chunkIndex,
    text: composition.text,
    tokenCount,
    sourceUnitIndexStart: firstContext.unit.unitIndex,
    sourceUnitIndexEnd: lastContext.unit.unitIndex,
    sourceUnitStartKey: firstContext.unit.unitKey,
    sourceUnitEndKey: lastContext.unit.unitKey,
    sourceUnitCount: contexts.length,
    charStart: firstContext.unit.charStart,
    charEnd: lastContext.unit.charEnd,
    startMs: firstContext.unit.startMs,
    endMs: lastContext.unit.endMs,
    metadata: withChunkJoinDelimiterMetadata(
      {
        source_unit_start_key: firstContext.unit.unitKey,
        source_unit_end_key: lastContext.unit.unitKey,
        source_unit_count: contexts.length,
        source_unit_index_start: firstContext.unit.unitIndex,
        source_unit_index_end: lastContext.unit.unitIndex,
      },
      joinDelimiter,
    ),
    sources: contexts.map((context, index) => ({
        sourceRecordVersionId: context.unit.sourceRecordVersionId,
        sourceUnitKey: context.unit.unitKey,
        sourceUnitIndex: context.unit.unitIndex,
        charStart: context.unit.charStart,
        charEnd: context.unit.charEnd,
        startMs: context.unit.startMs,
        endMs: context.unit.endMs,
        metadata: withChunkSourceTextSpanMetadata(
          context.unit.metadata,
          composition.sourceSpans[index],
        ),
      })),
  };
};

const selectEndUnitIndex = (
  tokenCounts: readonly number[],
  profile: ChunkProfile,
  startUnitIndex: number,
): number => {
  if (startUnitIndex >= tokenCounts.length - 1) {
    return tokenCounts.length - 1;
  }

  // Mutating counters are required for linear token accumulation.
  let mutatingIndex = startUnitIndex;
  let mutatingTokenTotal = 0;

  while (mutatingIndex < tokenCounts.length - 1) {
    mutatingTokenTotal += tokenCounts[mutatingIndex];

    if (mutatingTokenTotal >= profile.targetTokenCount) {
      return mutatingIndex;
    }

    mutatingIndex += 1;
  }

  return tokenCounts.length - 1;
};

const selectOverlapStartIndex = (
  tokenCounts: readonly number[],
  profile: ChunkProfile,
  fromUnitIndex: number,
): number => {
  if (profile.overlapTokenCount === 0 || fromUnitIndex <= 0) {
    return fromUnitIndex;
  }

  // Mutating counters are required for backward overlap scan.
  let mutatingIndex = fromUnitIndex;
  let mutatingTokenTotal = 0;

  while (mutatingIndex > 0) {
    mutatingTokenTotal += tokenCounts[mutatingIndex];

    if (mutatingTokenTotal >= profile.overlapTokenCount) {
      return mutatingIndex;
    }

    mutatingIndex -= 1;
  }

  return 0;
};

const buildCumulativeTokenCounts = (
  tokenCounts: readonly number[],
): readonly number[] =>
  tokenCounts.reduce<number[]>((accumulator, tokenCount) => {
    accumulator.push(accumulator[accumulator.length - 1] + tokenCount);

    return accumulator;
  }, [0]);

const orderUnitsDeterministically = (
  units: readonly TextUnit[],
): readonly TextUnit[] => {
  const ordered = units
    .slice()
    .sort(
      (left, right) =>
        left.unitIndex - right.unitIndex ||
        left.unitKey.localeCompare(right.unitKey),
    );

  const duplicateUnitKey = findDuplicate(
    ordered.map((unit) => unit.unitKey),
  );

  if (duplicateUnitKey !== undefined) {
    throw new Error(`Duplicate text unit key found: "${duplicateUnitKey}".`);
  }

  const duplicateUnitIndex = findDuplicate(
    ordered.map((unit) => unit.unitIndex),
  );

  if (duplicateUnitIndex !== undefined) {
    throw new Error(
      `Duplicate text unit index found: ${duplicateUnitIndex}. Unit indices must be unique for deterministic chunk ordering.`,
    );
  }

  return ordered;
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

const resolveUnitTokenCount = async (
  unit: TextUnit,
  request: ChunkBuildRequest,
): Promise<number> => {
  if (unit.tokenCount !== undefined) {
    return unit.tokenCount;
  }

  return request.tokenCounter.countTokens(unit.text);
};

const validateBuildRequest = (request: ChunkBuildRequest): void => {
  if (request.layers.length === 0) {
    throw new Error('Chunk build request must contain at least one chunk layer.');
  }

  if (request.tokenCounter.key.trim().length === 0) {
    throw new Error('Token counter key must not be empty.');
  }

  const duplicateLayerKey = findDuplicate(
    request.layers.map((layer) => layer.layerKey),
  );

  if (duplicateLayerKey !== undefined) {
    throw new Error(`Duplicate chunk layer key found: "${duplicateLayerKey}".`);
  }

  request.layers.forEach((layer) => {
    if (layer.layerKey.trim().length === 0) {
      throw new Error('Chunk layer key must not be empty.');
    }

    if (layer.mode === 'windowed') {
      if (layer.profiles.length === 0) {
        throw new Error(
          `Windowed chunk layer "${layer.layerKey}" must declare at least one profile.`,
        );
      }

      const duplicateProfileKey = findDuplicate(
        layer.profiles.map((profile) => profile.profileKey),
      );

      if (duplicateProfileKey !== undefined) {
        throw new Error(
          `Duplicate profile key "${duplicateProfileKey}" in chunk layer "${layer.layerKey}".`,
        );
      }

      layer.profiles.forEach((profile) => {
        validateChunkProfile(layer.layerKey, profile);
      });
    }
  });
};

const validateChunkProfile = (
  layerKey: string,
  profile: ChunkProfile,
): void => {
  if (profile.profileKey.trim().length === 0) {
    throw new Error(`Chunk profile in layer "${layerKey}" has empty profileKey.`);
  }

  if (profile.targetTokenCount <= 0) {
    throw new Error(
      `Chunk profile "${profile.profileKey}" in layer "${layerKey}" must have targetTokenCount > 0.`,
    );
  }

  if (profile.minimumTokenCount <= 0) {
    throw new Error(
      `Chunk profile "${profile.profileKey}" in layer "${layerKey}" must have minimumTokenCount > 0.`,
    );
  }

  if (profile.overlapTokenCount < 0) {
    throw new Error(
      `Chunk profile "${profile.profileKey}" in layer "${layerKey}" must have overlapTokenCount >= 0.`,
    );
  }

  if (profile.overlapTokenCount >= profile.targetTokenCount) {
    throw new Error(
      `Chunk profile "${profile.profileKey}" in layer "${layerKey}" must have overlapTokenCount < targetTokenCount.`,
    );
  }
};
