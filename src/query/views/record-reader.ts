import { PrismaClient } from '@prisma/client';

import { assembleChunkReadSections, assembleChunkReadText } from '../../retrieval/chunk-read-view';

import { ResolvedRecordWithVersion } from '../refs';
import { normalizeNullableString } from '../summary';
import { TextViewKey } from '../types';
import { resolveRecordViewMapping } from '../view-registry';

interface PersistedChunk {
  readonly id: string;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly chunkIndex: number;
  readonly text: string;
  readonly metadata: Record<string, unknown>;
  readonly sources: readonly {
    readonly sourceRecordVersionId: string;
    readonly sourceUnitKey: string;
    readonly sourceUnitIndex: number;
    readonly metadata: Record<string, unknown>;
  }[];
}

export interface RecordReadView {
  readonly text?: string;
  readonly sections?: readonly {
    readonly chunkId: string;
    readonly chunkIndex: number;
    readonly text: string;
  }[];
  readonly chunkTypeKey?: string;
  readonly profileKey?: string;
}

export const readRecordView = async (input: {
  readonly prisma: PrismaClient;
  readonly resolved: ResolvedRecordWithVersion;
  readonly textView: Exclude<TextViewKey, 'agent'>;
}): Promise<RecordReadView> => {
  const mapping = resolveRecordViewMapping(input.resolved.record.recordTypeKey);
  const viewConfig = mapping.views[input.textView];

  if (viewConfig?.chunkTypeKey !== undefined) {
    const chunks = await fetchChunksForView({
      prisma: input.prisma,
      recordVersionId: input.resolved.version.id,
      chunkTypeKey: viewConfig.chunkTypeKey,
      profileKey: viewConfig.profileKey,
    });

    if (chunks.length > 0) {
      const sections = buildSections(chunks);
      const text = sections.map((section) => section.text).join('\n\n').trim();

      return {
        text,
        sections,
        chunkTypeKey: chunks[0].chunkTypeKey,
        profileKey: chunks[0].profileKey,
      };
    }
  }

  if (viewConfig?.fallback === 'none') {
    return {};
  }

  const fallbackBody = normalizeNullableString(input.resolved.version.bodyText);

  return fallbackBody === undefined
    ? {}
    : {
        text: fallbackBody,
      };
};

const fetchChunksForView = async (input: {
  readonly prisma: PrismaClient;
  readonly recordVersionId: string;
  readonly chunkTypeKey: string;
  readonly profileKey?: string;
}): Promise<readonly PersistedChunk[]> => {
  const rows = await input.prisma.textChunk.findMany({
    where: {
      recordVersionId: input.recordVersionId,
      chunkTypeKey: input.chunkTypeKey,
      ...(input.profileKey === undefined ? {} : { profileKey: input.profileKey }),
    },
    orderBy: [
      { profileKey: 'asc' },
      { chunkIndex: 'asc' },
      { id: 'asc' },
    ],
    select: {
      id: true,
      chunkTypeKey: true,
      profileKey: true,
      chunkIndex: true,
      text: true,
      metadata: true,
      sources: {
        select: {
          sourceRecordVersionId: true,
          sourceUnitKey: true,
          sourceUnitIndex: true,
          metadata: true,
        },
        orderBy: [
          { sourceUnitIndex: 'asc' },
          { sourceUnitKey: 'asc' },
        ],
      },
    },
  });

  if (rows.length === 0) {
    return [];
  }

  const resolvedProfileKey =
    input.profileKey ??
    selectPrimaryProfile(rows.map((row) => row.profileKey)) ??
    rows[0].profileKey;

  return rows
    .filter((row) => row.profileKey === resolvedProfileKey)
    .map<PersistedChunk>((row) => ({
      id: row.id,
      chunkTypeKey: row.chunkTypeKey,
      profileKey: row.profileKey,
      chunkIndex: row.chunkIndex,
      text: row.text,
      metadata: asMetadataRecord(row.metadata),
      sources: row.sources.map((source) => ({
        sourceRecordVersionId: source.sourceRecordVersionId,
        sourceUnitKey: source.sourceUnitKey,
        sourceUnitIndex: source.sourceUnitIndex,
        metadata: asMetadataRecord(source.metadata),
      })),
    }));
};

const selectPrimaryProfile = (profileKeys: readonly string[]): string | undefined => {
  const counts = profileKeys.reduce<Record<string, number>>(
    (accumulator, profileKey) => ({
      ...accumulator,
      [profileKey]: (accumulator[profileKey] ?? 0) + 1,
    }),
    {},
  );

  const sorted = Object.entries(counts)
    .sort(
      (left, right) =>
        right[1] - left[1] || left[0].localeCompare(right[0]),
    )
    .map(([profileKey]) => profileKey);

  return sorted[0];
};

const buildSections = (
  chunks: readonly PersistedChunk[],
): readonly {
  readonly chunkId: string;
  readonly chunkIndex: number;
  readonly text: string;
}[] => {
  const reconstructionChunks = chunks.map((chunk) => ({
    chunkId: chunk.id,
    chunkIndex: chunk.chunkIndex,
    text: chunk.text,
    metadata: chunk.metadata,
    sources: chunk.sources,
  }));
  const grouped = assembleChunkReadSections({
    chunks: reconstructionChunks,
    fallbackJoinDelimiter: '\n',
    requireExactSourceSpans: true,
  });

  if (grouped.length === 0) {
    return chunks.map((chunk) => ({
      chunkId: chunk.id,
      chunkIndex: chunk.chunkIndex,
      text: chunk.text,
    }));
  }

  const firstChunkByGroup = chunks.reduce<Partial<Record<string, PersistedChunk>>>(
    (accumulator, chunk) => {
      const groupKey = readWindowGroupKey(chunk.metadata) ?? '__default_window_group__';

      if (accumulator[groupKey] !== undefined) {
        return accumulator;
      }

      return {
        ...accumulator,
        [groupKey]: chunk,
      };
    },
    {},
  );

  const sections = grouped.map((group) => {
    const fallbackChunk = chunks[0];
    const chunk = firstChunkByGroup[group.sectionKey] ?? fallbackChunk;

    return {
      chunkId: chunk.id,
      chunkIndex: chunk.chunkIndex,
      text: group.text,
    };
  });

  const sectionText = assembleChunkReadText({
    chunks: reconstructionChunks,
    fallbackJoinDelimiter: '\n',
    sectionJoinDelimiter: '\n\n',
    requireExactSourceSpans: true,
  });

  if (sections.length === 1 && sections[0].text !== sectionText) {
    return [
      {
        ...sections[0],
        text: sectionText,
      },
    ];
  }

  return sections;
};

const readWindowGroupKey = (
  metadata: Record<string, unknown>,
): string | undefined => {
  const raw = metadata.window_group_key;

  if (typeof raw !== 'string') {
    return undefined;
  }

  const normalized = raw.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const asMetadataRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, unknown>;
};
