export const CHUNK_JOIN_DELIMITER_METADATA_KEY = 'chunk_join_delimiter';
export const CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY = 'chunk_text_char_start';
export const CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY = 'chunk_text_char_end';
export const WINDOW_GROUP_KEY_METADATA_KEY = 'window_group_key';
export const WINDOW_GROUP_ORDER_METADATA_KEY = 'window_group_order';

export interface ChunkSourceTextSpan {
  readonly chunkTextCharStart: number;
  readonly chunkTextCharEnd: number;
}

export interface ChunkTextComposition {
  readonly text: string;
  readonly sourceSpans: readonly ChunkSourceTextSpan[];
}

export interface ChunkSourceForReconstruction {
  readonly sourceRecordVersionId: string;
  readonly sourceUnitKey: string;
  readonly sourceUnitIndex: number;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export interface ChunkForReconstruction {
  readonly chunkId?: string;
  readonly chunkIndex: number;
  readonly text: string;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
  readonly sources: readonly ChunkSourceForReconstruction[];
}

export interface ReconstructedTextUnit {
  readonly sourceRecordVersionId: string;
  readonly sourceUnitKey: string;
  readonly sourceUnitIndex: number;
  readonly text: string;
  readonly windowGroupKey?: string;
  readonly windowGroupOrder?: number;
}

export interface ReconstructedTextGroup {
  readonly groupKey: string;
  readonly groupOrder: number;
  readonly text: string;
  readonly units: readonly ReconstructedTextUnit[];
}

interface TrackedReconstructedTextUnit extends ReconstructedTextUnit {
  readonly firstChunkIndex: number;
  readonly firstSourcePosition: number;
}

export const composeChunkText = (
  unitTexts: readonly string[],
  joinDelimiter: string,
): ChunkTextComposition => {
  // Mutating buffers keep chunk composition linear for long unit sequences.
  const mutatingFragments: string[] = [];
  const mutatingSourceSpans: ChunkSourceTextSpan[] = [];
  let mutatingCursor = 0;

  unitTexts.forEach((unitText, index) => {
    const delimiter = index === 0 ? '' : joinDelimiter;

    if (delimiter.length > 0) {
      mutatingFragments.push(delimiter);
      mutatingCursor += delimiter.length;
    }

    const chunkTextCharStart = mutatingCursor;
    mutatingFragments.push(unitText);
    mutatingCursor += unitText.length;
    mutatingSourceSpans.push({
      chunkTextCharStart,
      chunkTextCharEnd: mutatingCursor,
    });
  });

  return {
    text: mutatingFragments.join(''),
    sourceSpans: mutatingSourceSpans,
  };
};

export const withChunkJoinDelimiterMetadata = (
  metadata: Readonly<Record<string, unknown>>,
  joinDelimiter: string,
): Readonly<Record<string, unknown>> => ({
  ...metadata,
  [CHUNK_JOIN_DELIMITER_METADATA_KEY]: joinDelimiter,
});

export const withChunkSourceTextSpanMetadata = (
  metadata: Readonly<Record<string, unknown>> | undefined,
  span: ChunkSourceTextSpan,
): Readonly<Record<string, unknown>> => ({
  ...(metadata ?? {}),
  [CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY]: span.chunkTextCharStart,
  [CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY]: span.chunkTextCharEnd,
});

export const reconstructChunkTextGroups = (input: {
  readonly chunks: readonly ChunkForReconstruction[];
  readonly fallbackJoinDelimiter?: string;
  readonly requireExactSourceSpans?: boolean;
}): readonly ReconstructedTextGroup[] => {
  const orderedChunks = input.chunks
    .slice()
    .sort(
      (left, right) =>
        left.chunkIndex - right.chunkIndex ||
        (left.chunkId ?? '').localeCompare(right.chunkId ?? ''),
    );

  if (orderedChunks.length === 0) {
    return [];
  }

  const joinDelimiter = resolveJoinDelimiter({
    chunks: orderedChunks,
    fallbackJoinDelimiter: input.fallbackJoinDelimiter ?? '\n',
  });
  const requireExactSourceSpans = input.requireExactSourceSpans ?? true;
  // Mutating map tracks first-seen order while preserving duplicate consistency checks.
  const mutatingUnitByKey = new Map<string, TrackedReconstructedTextUnit>();
  const mutatingEncounterOrder: string[] = [];

  orderedChunks.forEach((chunk) => {
    const orderedSources = chunk.sources
      .map((source, sourcePosition) => ({
        source,
        sourcePosition,
      }))
      .sort(
        (left, right) =>
          left.source.sourceUnitIndex - right.source.sourceUnitIndex ||
          left.source.sourceRecordVersionId.localeCompare(
            right.source.sourceRecordVersionId,
          ) ||
          left.source.sourceUnitKey.localeCompare(right.source.sourceUnitKey) ||
          left.sourcePosition - right.sourcePosition,
      );
    const chunkWindowGroupKey =
      readMetadataString(chunk.metadata, WINDOW_GROUP_KEY_METADATA_KEY) ?? undefined;
    const chunkWindowGroupOrder =
      readMetadataInteger(chunk.metadata, WINDOW_GROUP_ORDER_METADATA_KEY) ?? undefined;

    orderedSources.forEach(({ source }, orderedSourcePosition) => {
      const sourceText = readSourceTextFromChunk({
        chunk,
        source,
        requireExactSourceSpans,
      });
      const windowGroupKey =
        readMetadataString(source.metadata, WINDOW_GROUP_KEY_METADATA_KEY) ??
        chunkWindowGroupKey;
      const windowGroupOrder =
        readMetadataInteger(source.metadata, WINDOW_GROUP_ORDER_METADATA_KEY) ??
        chunkWindowGroupOrder;
      const compositeKey = sourceKey(source.sourceRecordVersionId, source.sourceUnitKey);
      const existing = mutatingUnitByKey.get(compositeKey);

      if (existing !== undefined) {
        if (existing.text !== sourceText) {
          throw new Error(
            `Inconsistent reconstructed text for source unit "${source.sourceUnitKey}" (${source.sourceRecordVersionId}).`,
          );
        }

        if (existing.windowGroupKey !== windowGroupKey) {
          throw new Error(
            `Inconsistent window group key for source unit "${source.sourceUnitKey}" (${source.sourceRecordVersionId}).`,
          );
        }

        if (
          existing.windowGroupOrder !== undefined &&
          windowGroupOrder !== undefined &&
          existing.windowGroupOrder !== windowGroupOrder
        ) {
          throw new Error(
            `Inconsistent window group order for source unit "${source.sourceUnitKey}" (${source.sourceRecordVersionId}).`,
          );
        }

        return;
      }

      mutatingUnitByKey.set(compositeKey, {
        sourceRecordVersionId: source.sourceRecordVersionId,
        sourceUnitKey: source.sourceUnitKey,
        sourceUnitIndex: source.sourceUnitIndex,
        text: sourceText,
        windowGroupKey,
        windowGroupOrder,
        firstChunkIndex: chunk.chunkIndex,
        firstSourcePosition: orderedSourcePosition,
      });
      mutatingEncounterOrder.push(compositeKey);
    });
  });

  const orderedUnits = mutatingEncounterOrder
    .map((key) => mutatingUnitByKey.get(key))
    .filter(
      (value): value is TrackedReconstructedTextUnit => value !== undefined,
    )
    .sort(
      (left, right) =>
        left.firstChunkIndex - right.firstChunkIndex ||
        left.firstSourcePosition - right.firstSourcePosition ||
        left.sourceRecordVersionId.localeCompare(right.sourceRecordVersionId) ||
        left.sourceUnitKey.localeCompare(right.sourceUnitKey),
    );
  // Mutating groups keep grouping linear and deterministic over ordered units.
  const mutatingGroups = new Map<
    string,
    {
      readonly groupKey: string;
      readonly firstChunkIndex: number;
      readonly units: ReconstructedTextUnit[];
      readonly orderSource: 'explicit' | 'inferred';
      groupOrder: number;
    }
  >();

  orderedUnits.forEach((unit) => {
    const groupKey = unit.windowGroupKey ?? '__default_window_group__';
    const existing = mutatingGroups.get(groupKey);
    const fallbackGroupOrder = existing?.groupOrder ?? unit.firstChunkIndex;
    const groupOrder = unit.windowGroupOrder ?? fallbackGroupOrder;

    if (existing === undefined) {
      mutatingGroups.set(groupKey, {
        groupKey,
        groupOrder,
        firstChunkIndex: unit.firstChunkIndex,
        orderSource: unit.windowGroupOrder === undefined ? 'inferred' : 'explicit',
        units: [stripTracking(unit)],
      });

      return;
    }

    if (unit.windowGroupOrder !== undefined) {
      if (existing.orderSource === 'inferred') {
        mutatingGroups.set(groupKey, {
          ...existing,
          groupOrder: unit.windowGroupOrder,
          orderSource: 'explicit',
        });
      } else if (existing.groupOrder !== unit.windowGroupOrder) {
        throw new Error(`Inconsistent ordering for window group "${groupKey}".`);
      }
    }

    const resolvedExisting = mutatingGroups.get(groupKey);

    if (resolvedExisting === undefined) {
      throw new Error(`Missing reconstructed group "${groupKey}" after update.`);
    }

    if (resolvedExisting.groupOrder !== groupOrder) {
      throw new Error(`Inconsistent ordering for window group "${groupKey}".`);
    }

    resolvedExisting.units.push(stripTracking(unit));
  });

  return Array.from(mutatingGroups.values())
    .sort(
      (left, right) =>
        left.groupOrder - right.groupOrder ||
        left.firstChunkIndex - right.firstChunkIndex ||
        left.groupKey.localeCompare(right.groupKey),
    )
    .map((group) => ({
      groupKey: group.groupKey,
      groupOrder: group.groupOrder,
      text: composeChunkText(
        group.units.map((unit) => unit.text),
        joinDelimiter,
      ).text,
      units: group.units,
    }));
};

export const reconstructChunkText = (input: {
  readonly chunks: readonly ChunkForReconstruction[];
  readonly fallbackJoinDelimiter?: string;
  readonly groupJoinDelimiter?: string;
  readonly requireExactSourceSpans?: boolean;
}): string =>
  reconstructChunkTextGroups({
    chunks: input.chunks,
    fallbackJoinDelimiter: input.fallbackJoinDelimiter,
    requireExactSourceSpans: input.requireExactSourceSpans,
  })
    .map((group) => group.text)
    .join(input.groupJoinDelimiter ?? '\n\n');

const readSourceTextFromChunk = (input: {
  readonly chunk: ChunkForReconstruction;
  readonly source: ChunkSourceForReconstruction;
  readonly requireExactSourceSpans: boolean;
}): string => {
  const span = readSourceSpan(input.source.metadata);

  if (span !== undefined) {
    if (
      span.chunkTextCharStart > input.chunk.text.length ||
      span.chunkTextCharEnd > input.chunk.text.length
    ) {
      throw new Error(
        `Source text span (${span.chunkTextCharStart}, ${span.chunkTextCharEnd}) exceeds chunk text bounds (length=${input.chunk.text.length}) for source unit "${input.source.sourceUnitKey}" (${input.source.sourceRecordVersionId}) in chunk index ${input.chunk.chunkIndex}.`,
      );
    }

    return input.chunk.text.slice(span.chunkTextCharStart, span.chunkTextCharEnd);
  }

  if (input.requireExactSourceSpans) {
    throw new Error(
      `Missing source text span metadata for source unit "${input.source.sourceUnitKey}" (${input.source.sourceRecordVersionId}) in chunk index ${input.chunk.chunkIndex}.`,
    );
  }

  if (input.chunk.sources.length === 1) {
    return input.chunk.text;
  }

  throw new Error(
    `Cannot reconstruct source unit "${input.source.sourceUnitKey}" (${input.source.sourceRecordVersionId}) without source text span metadata when chunk contains multiple sources.`,
  );
};

const readSourceSpan = (
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): ChunkSourceTextSpan | undefined => {
  const chunkTextCharStart = readMetadataInteger(
    metadata,
    CHUNK_SOURCE_TEXT_CHAR_START_METADATA_KEY,
  );
  const chunkTextCharEnd = readMetadataInteger(
    metadata,
    CHUNK_SOURCE_TEXT_CHAR_END_METADATA_KEY,
  );

  if (chunkTextCharStart === undefined || chunkTextCharEnd === undefined) {
    return undefined;
  }

  if (chunkTextCharStart < 0 || chunkTextCharEnd < chunkTextCharStart) {
    throw new Error(
      `Invalid source text span metadata (${chunkTextCharStart}, ${chunkTextCharEnd}).`,
    );
  }

  return {
    chunkTextCharStart,
    chunkTextCharEnd,
  };
};

const resolveJoinDelimiter = (input: {
  readonly chunks: readonly ChunkForReconstruction[];
  readonly fallbackJoinDelimiter: string;
}): string => {
  const explicitDelimiters = input.chunks
    .map((chunk) =>
      readMetadataString(chunk.metadata, CHUNK_JOIN_DELIMITER_METADATA_KEY),
    )
    .filter((value): value is string => value !== undefined);

  if (explicitDelimiters.length === 0) {
    return input.fallbackJoinDelimiter;
  }

  const firstExplicitDelimiter = explicitDelimiters[0];

  const conflictingDelimiter = explicitDelimiters.find(
    (delimiter) => delimiter !== firstExplicitDelimiter,
  );

  if (conflictingDelimiter !== undefined) {
    throw new Error(
      `Inconsistent chunk join delimiters encountered ("${firstExplicitDelimiter}" vs "${conflictingDelimiter}").`,
    );
  }

  return firstExplicitDelimiter;
};

const readMetadataString = (
  metadata: Readonly<Record<string, unknown>> | null | undefined,
  key: string,
): string | undefined => {
  const objectValue = asObject(metadata);

  if (objectValue === undefined) {
    return undefined;
  }

  const raw = objectValue[key];

  return typeof raw === 'string' ? raw : undefined;
};

const readMetadataInteger = (
  metadata: Readonly<Record<string, unknown>> | null | undefined,
  key: string,
): number | undefined => {
  const objectValue = asObject(metadata);

  if (objectValue === undefined) {
    return undefined;
  }

  const raw = objectValue[key];

  return typeof raw === 'number' && Number.isInteger(raw) ? raw : undefined;
};

const asObject = (
  value: Readonly<Record<string, unknown>> | null | undefined,
): Readonly<Record<string, unknown>> | undefined =>
  value === null || value === undefined ? undefined : value;

const sourceKey = (sourceRecordVersionId: string, sourceUnitKey: string): string =>
  `${sourceRecordVersionId}::${sourceUnitKey}`;

const stripTracking = (
  unit: TrackedReconstructedTextUnit,
): ReconstructedTextUnit => ({
  sourceRecordVersionId: unit.sourceRecordVersionId,
  sourceUnitKey: unit.sourceUnitKey,
  sourceUnitIndex: unit.sourceUnitIndex,
  text: unit.text,
  windowGroupKey: unit.windowGroupKey,
  windowGroupOrder: unit.windowGroupOrder,
});
