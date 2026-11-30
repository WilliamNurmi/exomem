import { getChatReactions, type ReactionSummary } from './chat-reactions';
import { PrismaClient } from '@prisma/client';
import { posix } from 'node:path';

import { assembleChunkReadSections } from '../retrieval/chunk-read-view';

import { summarizeAsset } from './asset-service';
import { decodeOffsetCursor, encodeOffsetCursor } from './cursor';
import { decodePassageRef, encodePassageRef } from './passage-ref';
import {
  resolveRecordWithVersion,
  resolveVersionFromChunk,
  type ResolvedRecordWithVersion,
} from './refs';
import { formatRecordResourceUri } from './resource-uri';
import {
  activeMediaAssetWhere,
  activePersonWhere,
  activeRawItemWhere,
  activeRecordWhere,
  activeRelationEndpointWhere,
} from './soft-delete';
import { normalizeNullableString } from './summary';
import {
  GetRequest,
  GetResponse,
  PassageRef,
  RecordRef,
  TextViewKey,
} from './types';
import { resolveRecordViewMapping } from './view-registry';
import { renderAgentHeader } from './views/agent-header';
import { renderMarkdownDocument, renderSectionsAsMarkdown } from './views/markdown';
import { readRecordView } from './views/record-reader';

interface PassageSection {
  readonly passageRef: PassageRef;
  readonly text: string;
  readonly orientingLabel?: string;
}

interface PersistedWindowChunk {
  readonly id: string;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly chunkIndex: number;
  readonly text: string;
  readonly charStart: number | null;
  readonly charEnd: number | null;
  readonly startMs: bigint | null;
  readonly endMs: bigint | null;
  readonly windowGroupKey: string | null;
  readonly metadata: Record<string, unknown>;
  readonly sources: readonly {
    readonly sourceRecordVersionId: string;
    readonly sourceUnitKey: string;
    readonly sourceUnitIndex: number;
    readonly startMs: bigint | null;
    readonly endMs: bigint | null;
    readonly metadata: Record<string, unknown>;
  }[];
}

const DEFAULT_MAX_CHARS = 20_000;
const MAX_MAX_CHARS = 100_000;
const DEFAULT_PASSAGE_WINDOW_BEFORE = 2;
const DEFAULT_PASSAGE_WINDOW_AFTER = 2;
const DEFAULT_WINDOW_SECTION_KEY = '__default_window_group__';

interface GroupedWindowSection extends PassageSection {
  readonly sectionKey: string;
}

export const createGetService = (input: {
  readonly prisma: PrismaClient;
}): ((request: GetRequest) => Promise<GetResponse>) => {
  return async (request: GetRequest): Promise<GetResponse> => {
    if ('textChunkId' in request.target) {
      if (!(request.includeInternals ?? false)) {
        throw new Error(
          'target.textChunkId is debug-only. Re-run with includeInternals=true, or prefer target.passageRef.',
        );
      }

      return openByTextChunkId({
        prisma: input.prisma,
        request,
        textChunkId: request.target.textChunkId,
      });
    }

    if (request.chunkWindow !== undefined) {
      throw new Error(
        'chunkWindow is debug-only and only supported with target.textChunkId + includeInternals=true.',
      );
    }

    if ('passageRef' in request.target) {
      return openByPassageRef({
        prisma: input.prisma,
        request,
        passageRef: request.target.passageRef,
      });
    }

    return openByRecordRef({
      prisma: input.prisma,
      request,
      ref: request.target.ref,
    });
  };
};

const visibleRecordMetadata = async (
  prisma: PrismaClient,
  record: { readonly id: string; readonly recordTypeKey: string; readonly metadata: unknown },
  request: GetRequest,
  relatedReactions?: ReactionSummary
): Promise<unknown> => {
  if (!request.include?.metadata) return undefined;
  const metadata = toMetadataRecord(record.metadata);
  if (record.recordTypeKey !== 'apple_message' || metadata.has_reactions !== true)
    return record.metadata;
  // The record flag describes current reactions even when the caller opens an older snapshot.
  const current =
    (request.include.reactionSnapshot ? undefined : relatedReactions) ??
    (await getChatReactions(prisma, record.id, undefined, request.exclude?.collectionIds));
  return { ...metadata, has_reactions: Boolean(current?.items.length) };
};

const visibleAttachmentMetadata = (attachment: unknown): unknown => {
  if (attachment === null || typeof attachment !== 'object' || Array.isArray(attachment)) {
    return attachment;
  }
  return Object.fromEntries(
    Object.entries(attachment).map(([key, value]) => [
      key,
      (key === 'filename' || key === 'name') && typeof value === 'string'
        ? posix.basename(value)
        : value,
    ]),
  );
};

const visibleVersionMetadata = (
  resolved: ResolvedRecordWithVersion,
  request: GetRequest,
): unknown => {
  if (!request.include?.metadata) return undefined;
  const metadata = resolved.version.metadata;
  if (resolved.record.recordTypeKey !== 'apple_message') return metadata;
  // Historical Apple Messages versions can carry full native paths in both attachment names.
  const fields = toMetadataRecord(metadata);
  return Array.isArray(fields.attachments)
    ? { ...fields, attachments: fields.attachments.map(visibleAttachmentMetadata) }
    : metadata;
};

const openByRecordRef = async (input: {
  readonly prisma: PrismaClient;
  readonly request: GetRequest;
  readonly ref: RecordRef;
}): Promise<GetResponse> => {
  const resolved = await resolveRecordWithVersion(input.prisma, {
    ref: input.ref,
    version: input.request.version ?? 'current',
  });
  const textView = input.request.textView ?? 'agent';
  const maxChars = normalizeMaxChars(input.request.maxChars);
  const baseView = await resolveReadView({
    prisma: input.prisma,
    resolved,
    textView,
  });
  const allSections = resolveRecordSections({
    resolved,
    sections: baseView.sections,
  });
  const paginatedSections = paginateSections({
    sections: allSections,
    cursor: input.request.sectionCursor,
    maxChars,
  });
  const related = await buildRelatedBlock({
    prisma: input.prisma,
    recordId: resolved.record.id,
    recordVersionId: resolved.version.id,
    include: input.request.include,
    exclude: input.request.exclude,
  });
  const format = normalizeReadFormat(input.request.format);
  const responseText = format.includeText
    ? renderMarkdownForView({
        textView,
        title: resolved.version.title,
        bodyText: renderSectionsAsMarkdown(
          paginatedSections.sections.map((section) => ({
            text: section.text,
          })),
        ),
        agentHeader: await buildAgentHeaderForRecord({
          prisma: input.prisma,
          recordId: resolved.record.id,
          resolved,
        }),
      })
    : undefined;

  return {
    record: {
      id: resolved.record.id,
      externalRef:
        resolved.record.externalId === null
          ? undefined
          : {
              sourceKey: resolved.record.source.key,
              recordTypeKey: resolved.record.recordTypeKey,
              externalId: resolved.record.externalId,
            },
      sourceKey: resolved.record.source.key,
      collectionId: resolved.record.collectionId ?? undefined,
      recordTypeKey: resolved.record.recordTypeKey,
      modality: resolved.record.modality,
      occurredAt: resolved.record.occurredAt?.toISOString(),
      metadata: await visibleRecordMetadata(input.prisma, resolved.record, input.request, related?.reactions),
    },
    version: {
      id: resolved.version.id,
      version: resolved.version.version,
      title: normalizeNullableString(resolved.version.title),
      languageCode: normalizeNullableString(resolved.version.languageCode),
      startAt: resolved.version.startAt?.toISOString(),
      endAt: resolved.version.endAt?.toISOString(),
      durationMs: resolved.version.durationMs ?? undefined,
      localTimezone: normalizeNullableString(resolved.version.localTimezone),
      localUtcOffsetMinutes: resolved.version.localUtcOffsetMinutes ?? undefined,
      metadata: visibleVersionMetadata(resolved, input.request),
    },
    text: responseText,
    sections: format.includeSections ? paginatedSections.sections : undefined,
    nextSectionCursor: paginatedSections.nextCursor,
    internals:
      input.request.includeInternals ?? false
        ? {
            view: {
              textView,
              chunkTypeKey: baseView.chunkTypeKey,
              profileKey: baseView.profileKey,
            },
          }
        : undefined,
    related,
    resources: {
      recordMarkdownUri: formatRecordResourceUri({
        recordId: resolved.record.id,
        view: 'agent',
        version: resolved.version.version,
      }),
    },
  };
};

const openByPassageRef = async (input: {
  readonly prisma: PrismaClient;
  readonly request: GetRequest;
  readonly passageRef: PassageRef;
}): Promise<GetResponse> => {
  const decoded = decodePassageRef(input.passageRef);
  const resolved = await resolveRecordWithVersionId({
    prisma: input.prisma,
    recordId: decoded.recordId,
    recordVersionId: decoded.recordVersionId,
  });
  const maxChars = normalizeMaxChars(input.request.maxChars);
  const format = normalizeReadFormat(input.request.format);
  const sectionData =
    decoded.anchor.textChunkId === undefined
      ? await resolveFallbackSectionsForPassageRef({
          prisma: input.prisma,
          resolved,
          textView: input.request.textView ?? 'agent',
        })
      : await readChunkWindowSections({
          prisma: input.prisma,
          recordId: resolved.record.id,
          recordVersionId: resolved.version.id,
          recordTypeKey: resolved.record.recordTypeKey,
          anchorChunkId: decoded.anchor.textChunkId,
          before: DEFAULT_PASSAGE_WINDOW_BEFORE,
          after: DEFAULT_PASSAGE_WINDOW_AFTER,
        });
  const paginatedSections = paginateSections({
    sections: sectionData.sections,
    cursor: input.request.sectionCursor,
    maxChars,
  });
  const textView = input.request.textView ?? 'agent';
  const related = await buildRelatedBlock({
    prisma: input.prisma,
    recordId: resolved.record.id,
    recordVersionId: resolved.version.id,
    include: input.request.include,
    exclude: input.request.exclude,
  });
  const responseText = format.includeText
    ? renderMarkdownForView({
        textView,
        title: resolved.version.title,
        bodyText: renderSectionsAsMarkdown(
          paginatedSections.sections.map((section) => ({
            text: section.text,
          })),
        ),
        agentHeader: await buildAgentHeaderForRecord({
          prisma: input.prisma,
          recordId: resolved.record.id,
          resolved,
        }),
      })
    : undefined;

  return {
    record: {
      id: resolved.record.id,
      externalRef:
        resolved.record.externalId === null
          ? undefined
          : {
              sourceKey: resolved.record.source.key,
              recordTypeKey: resolved.record.recordTypeKey,
              externalId: resolved.record.externalId,
            },
      sourceKey: resolved.record.source.key,
      collectionId: resolved.record.collectionId ?? undefined,
      recordTypeKey: resolved.record.recordTypeKey,
      modality: resolved.record.modality,
      occurredAt: resolved.record.occurredAt?.toISOString(),
      metadata: await visibleRecordMetadata(input.prisma, resolved.record, input.request, related?.reactions),
    },
    version: {
      id: resolved.version.id,
      version: resolved.version.version,
      title: normalizeNullableString(resolved.version.title),
      languageCode: normalizeNullableString(resolved.version.languageCode),
      startAt: resolved.version.startAt?.toISOString(),
      endAt: resolved.version.endAt?.toISOString(),
      durationMs: resolved.version.durationMs ?? undefined,
      localTimezone: normalizeNullableString(resolved.version.localTimezone),
      localUtcOffsetMinutes: resolved.version.localUtcOffsetMinutes ?? undefined,
      metadata: visibleVersionMetadata(resolved, input.request),
    },
    text: responseText,
    focusPassageRef: input.passageRef,
    sections: format.includeSections ? paginatedSections.sections : undefined,
    nextSectionCursor: paginatedSections.nextCursor,
    internals:
      input.request.includeInternals ?? false
        ? {
            resolvedPassageRef: decoded,
            ...(sectionData.internals ?? {}),
          }
        : undefined,
    related,
    resources: {
      recordMarkdownUri: formatRecordResourceUri({
        recordId: resolved.record.id,
        view: 'agent',
        version: resolved.version.version,
      }),
    },
  };
};

const openByTextChunkId = async (input: {
  readonly prisma: PrismaClient;
  readonly request: GetRequest;
  readonly textChunkId: string;
}): Promise<GetResponse> => {
  const resolved = await resolveVersionFromChunk(input.prisma, input.textChunkId);
  const before = input.request.chunkWindow?.before ?? DEFAULT_PASSAGE_WINDOW_BEFORE;
  const after = input.request.chunkWindow?.after ?? DEFAULT_PASSAGE_WINDOW_AFTER;
  const sectionData = await readChunkWindowSections({
    prisma: input.prisma,
    recordId: resolved.record.id,
    recordVersionId: resolved.version.id,
    recordTypeKey: resolved.record.recordTypeKey,
    anchorChunkId: input.textChunkId,
    before,
    after,
  });
  const maxChars = normalizeMaxChars(input.request.maxChars);
  const paginatedSections = paginateSections({
    sections: sectionData.sections,
    cursor: input.request.sectionCursor,
    maxChars,
  });
  const format = normalizeReadFormat(input.request.format);
  const textView = input.request.textView ?? 'agent';
  const related = await buildRelatedBlock({
    prisma: input.prisma,
    recordId: resolved.record.id,
    recordVersionId: resolved.version.id,
    include: input.request.include,
    exclude: input.request.exclude,
  });
  const responseText = format.includeText
    ? renderMarkdownForView({
        textView,
        title: resolved.version.title,
        bodyText: renderSectionsAsMarkdown(
          paginatedSections.sections.map((section) => ({
            text: section.text,
          })),
        ),
        agentHeader: await buildAgentHeaderForRecord({
          prisma: input.prisma,
          recordId: resolved.record.id,
          resolved: {
            record: resolved.record,
            version: resolved.version,
          },
        }),
      })
    : undefined;

  return {
    record: {
      id: resolved.record.id,
      externalRef:
        resolved.record.externalId === null
          ? undefined
          : {
              sourceKey: resolved.record.source.key,
              recordTypeKey: resolved.record.recordTypeKey,
              externalId: resolved.record.externalId,
            },
      sourceKey: resolved.record.source.key,
      collectionId: resolved.record.collectionId ?? undefined,
      recordTypeKey: resolved.record.recordTypeKey,
      modality: resolved.record.modality,
      occurredAt: resolved.record.occurredAt?.toISOString(),
      metadata: await visibleRecordMetadata(input.prisma, resolved.record, input.request, related?.reactions),
    },
    version: {
      id: resolved.version.id,
      version: resolved.version.version,
      title: normalizeNullableString(resolved.version.title),
      languageCode: normalizeNullableString(resolved.version.languageCode),
      startAt: resolved.version.startAt?.toISOString(),
      endAt: resolved.version.endAt?.toISOString(),
      durationMs: resolved.version.durationMs ?? undefined,
      localTimezone: normalizeNullableString(resolved.version.localTimezone),
      localUtcOffsetMinutes: resolved.version.localUtcOffsetMinutes ?? undefined,
      metadata: visibleVersionMetadata(resolved, input.request),
    },
    text: responseText,
    focusPassageRef:
      sectionData.focusPassageRef ??
      encodePassageRef({
        recordId: resolved.record.id,
        recordVersionId: resolved.version.id,
        anchor: {
          textChunkId: input.textChunkId,
        },
      }),
    sections: format.includeSections ? paginatedSections.sections : undefined,
    nextSectionCursor: paginatedSections.nextCursor,
    internals: {
      ...(sectionData.internals ?? {}),
      anchorTextChunkId: input.textChunkId,
    },
    related,
    resources: {
      recordMarkdownUri: formatRecordResourceUri({
        recordId: resolved.record.id,
        view: 'agent',
        version: resolved.version.version,
      }),
    },
  };
};

const resolveRecordWithVersionId = async (input: {
  readonly prisma: PrismaClient;
  readonly recordId: string;
  readonly recordVersionId: string;
}): Promise<Awaited<ReturnType<typeof resolveRecordWithVersion>>> => {
  const record = await input.prisma.record.findFirst({
    where: {
      AND: [
        activeRecordWhere(),
        {
          id: input.recordId,
        },
      ],
    },
    select: {
      id: true,
      sourceId: true,
      collectionId: true,
      recordTypeKey: true,
      modality: true,
      externalId: true,
      occurredAt: true,
      sourceOrderKey: true,
      metadata: true,
      deletedAt: true,
      currentVersionId: true,
      authorPersonId: true,
      authorIdentityId: true,
      source: {
        select: {
          key: true,
          deletedAt: true,
        },
      },
      collection: {
        select: {
          deletedAt: true,
        },
      },
    },
  });

  if (record === null) {
    throw new Error(
      `passageRef points to record "${input.recordId}", but it is not available anymore. Re-run search and use a fresh passageRef.`,
    );
  }

  const version = await input.prisma.recordVersion.findFirst({
    where: {
      id: input.recordVersionId,
      recordId: input.recordId,
    },
    select: {
      id: true,
      version: true,
      title: true,
      bodyText: true,
      languageCode: true,
      startAt: true,
      endAt: true,
      durationMs: true,
      localTimezone: true,
      localUtcOffsetMinutes: true,
      metadata: true,
      ingestionRunId: true,
    },
  });

  if (version === null) {
    throw new Error(
      `passageRef points to recordVersion "${input.recordVersionId}", but it is not available anymore. Re-run search and open a fresh hit.`,
    );
  }

  return {
    record,
    version,
  };
};

const resolveFallbackSectionsForPassageRef = async (input: {
  readonly prisma: PrismaClient;
  readonly resolved: Awaited<ReturnType<typeof resolveRecordWithVersion>>;
  readonly textView: TextViewKey;
}): Promise<{
  readonly sections: readonly PassageSection[];
  readonly internals?: Record<string, unknown>;
}> => {
  const baseView = await resolveReadView({
    prisma: input.prisma,
    resolved: input.resolved,
    textView: input.textView,
  });

  return {
    sections: resolveRecordSections({
      resolved: input.resolved,
      sections: baseView.sections,
    }),
    internals: {
      fallbackView: {
        textView: input.textView,
        chunkTypeKey: baseView.chunkTypeKey,
        profileKey: baseView.profileKey,
      },
    },
  };
};

const readChunkWindowSections = async (input: {
  readonly prisma: PrismaClient;
  readonly recordId: string;
  readonly recordVersionId: string;
  readonly recordTypeKey: string;
  readonly anchorChunkId: string;
  readonly before: number;
  readonly after: number;
}): Promise<{
  readonly sections: readonly PassageSection[];
  readonly focusPassageRef?: PassageRef;
  readonly internals?: Record<string, unknown>;
}> => {
  const anchorChunk = await input.prisma.textChunk.findFirst({
    where: {
      id: input.anchorChunkId,
      recordVersionId: input.recordVersionId,
      recordVersion: {
        is: {
          record: {
            is: activeRecordWhere(),
          },
        },
      },
    },
    select: {
      id: true,
      chunkTypeKey: true,
      profileKey: true,
      chunkIndex: true,
      recordVersionId: true,
    },
  });

  if (anchorChunk === null) {
    throw new Error(
      `passage anchor chunk "${input.anchorChunkId}" no longer exists. Re-run search and open a fresh passageRef.`,
    );
  }

  const chunks = await input.prisma.textChunk.findMany({
    where: {
      recordVersionId: anchorChunk.recordVersionId,
      chunkTypeKey: anchorChunk.chunkTypeKey,
      profileKey: anchorChunk.profileKey,
      chunkIndex: {
        gte: Math.max(0, anchorChunk.chunkIndex - input.before),
        lte: anchorChunk.chunkIndex + input.after,
      },
    },
    orderBy: [
      { chunkIndex: 'asc' },
      { id: 'asc' },
    ],
    select: {
      id: true,
      chunkTypeKey: true,
      profileKey: true,
      chunkIndex: true,
      text: true,
      charStart: true,
      charEnd: true,
      startMs: true,
      endMs: true,
      windowGroupKey: true,
      metadata: true,
      sources: {
        select: {
          sourceRecordVersionId: true,
          sourceUnitKey: true,
          sourceUnitIndex: true,
          startMs: true,
          endMs: true,
          metadata: true,
        },
        orderBy: [
          { sourceUnitIndex: 'asc' },
          { sourceUnitKey: 'asc' },
        ],
      },
    },
  });

  const normalizedChunks = chunks.map<PersistedWindowChunk>((chunk) => ({
    id: chunk.id,
    chunkTypeKey: chunk.chunkTypeKey,
    profileKey: chunk.profileKey,
    chunkIndex: chunk.chunkIndex,
    text: chunk.text,
    charStart: chunk.charStart,
    charEnd: chunk.charEnd,
    startMs: chunk.startMs,
    endMs: chunk.endMs,
    windowGroupKey: chunk.windowGroupKey,
    metadata: toMetadataRecord(chunk.metadata),
    sources: chunk.sources.map((source) => ({
      sourceRecordVersionId: source.sourceRecordVersionId,
      sourceUnitKey: source.sourceUnitKey,
      sourceUnitIndex: source.sourceUnitIndex,
      startMs: source.startMs,
      endMs: source.endMs,
      metadata: toMetadataRecord(source.metadata),
    })),
  }));

  const groupedSections = buildGroupedWindowSections({
    recordId: input.recordId,
    recordVersionId: input.recordVersionId,
    recordTypeKey: input.recordTypeKey,
    chunks: normalizedChunks,
  });
  const anchorSectionKey = resolveChunkWindowSectionKey(
    normalizedChunks.find((chunk) => chunk.id === input.anchorChunkId)
      ?.windowGroupKey,
  );
  const focusPassageRef = groupedSections.find(
    (section) => section.sectionKey === anchorSectionKey,
  )?.passageRef;

  return {
    sections: groupedSections.map((section) => ({
      passageRef: section.passageRef,
      text: section.text,
      orientingLabel: section.orientingLabel,
    })),
    focusPassageRef,
    internals: {
      chunkWindow: {
        anchorChunkId: anchorChunk.id,
        chunkTypeKey: anchorChunk.chunkTypeKey,
        profileKey: anchorChunk.profileKey,
        before: input.before,
        after: input.after,
        chunkIds: normalizedChunks.map((chunk) => chunk.id),
      },
    },
  };
};

const buildGroupedWindowSections = (input: {
  readonly recordId: string;
  readonly recordVersionId: string;
  readonly recordTypeKey: string;
  readonly chunks: readonly PersistedWindowChunk[];
}): readonly GroupedWindowSection[] => {
  if (input.chunks.length === 0) {
    return [];
  }

  const reconstructionChunks = input.chunks.map((chunk) => ({
    chunkId: chunk.id,
    chunkIndex: chunk.chunkIndex,
    text: chunk.text,
    metadata: chunk.metadata,
    sources: chunk.sources.map((source) => ({
      sourceRecordVersionId: source.sourceRecordVersionId,
      sourceUnitKey: source.sourceUnitKey,
      sourceUnitIndex: source.sourceUnitIndex,
      metadata: source.metadata,
    })),
  }));
  const grouped = assembleChunkReadSections({
    chunks: reconstructionChunks,
    fallbackJoinDelimiter: '\n',
    requireExactSourceSpans: true,
  });
  const firstChunkByGroup = input.chunks.reduce<
    Readonly<Partial<Record<string, PersistedWindowChunk>>>
  >(
    (accumulator, chunk) => {
      const groupKey = resolveChunkWindowSectionKey(chunk.windowGroupKey);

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
  const statsByGroup = input.chunks.reduce<
    Readonly<Partial<Record<string, { readonly startMs?: bigint; readonly endMs?: bigint }>>>
  >(
    (accumulator, chunk) => {
      const groupKey = resolveChunkWindowSectionKey(chunk.windowGroupKey);
      const previous = accumulator[groupKey];

      return {
        ...accumulator,
        [groupKey]: {
          startMs: minOptionalBigInt(
            previous?.startMs,
            chunk.startMs ?? undefined,
          ),
          endMs: maxOptionalBigInt(previous?.endMs, chunk.endMs ?? undefined),
        },
      };
    },
    {},
  );

  if (grouped.length === 0) {
    return input.chunks.map((chunk) => ({
      sectionKey: resolveChunkWindowSectionKey(chunk.windowGroupKey),
      passageRef: encodePassageRef({
        recordId: input.recordId,
        recordVersionId: input.recordVersionId,
        anchor: {
          textChunkId: chunk.id,
          chunkIndex: chunk.chunkIndex,
          charStart: chunk.charStart ?? undefined,
          charEnd: chunk.charEnd ?? undefined,
          startMs: chunk.startMs === null ? undefined : String(chunk.startMs),
          endMs: chunk.endMs === null ? undefined : String(chunk.endMs),
          windowKey: normalizeWindowKey(chunk.windowGroupKey),
        },
      }),
      text: chunk.text,
      orientingLabel: buildCitationLabel({
        recordTypeKey: input.recordTypeKey,
        windowKey: normalizeWindowKey(chunk.windowGroupKey),
        startMs: chunk.startMs ?? undefined,
        endMs: chunk.endMs ?? undefined,
      }),
    }));
  }

  return grouped.map((section) => {
    const firstChunk =
      firstChunkByGroup[section.sectionKey] ??
      input.chunks[0];
    const stats = statsByGroup[section.sectionKey];

    return {
      sectionKey: section.sectionKey,
      passageRef: encodePassageRef({
        recordId: input.recordId,
        recordVersionId: input.recordVersionId,
        anchor: {
          textChunkId: firstChunk.id,
          chunkIndex: firstChunk.chunkIndex,
          charStart: firstChunk.charStart ?? undefined,
          charEnd: firstChunk.charEnd ?? undefined,
          startMs:
            stats?.startMs === undefined
              ? undefined
              : String(stats.startMs),
          endMs:
            stats?.endMs === undefined ? undefined : String(stats.endMs),
          windowKey: normalizeWindowKey(section.sectionKey),
        },
      }),
      text: section.text,
      orientingLabel: buildCitationLabel({
        recordTypeKey: input.recordTypeKey,
        windowKey: normalizeWindowKey(section.sectionKey),
        startMs: stats?.startMs,
        endMs: stats?.endMs,
      }),
    };
  });
};

const resolveChunkWindowSectionKey = (
  windowGroupKey: string | null | undefined,
): string =>
  windowGroupKey ?? DEFAULT_WINDOW_SECTION_KEY;

const normalizeWindowKey = (sectionKey: string | null | undefined): string | undefined =>
  sectionKey === DEFAULT_WINDOW_SECTION_KEY
    ? undefined
    : normalizeNullableString(sectionKey);

const buildCitationLabel = (input: {
  readonly recordTypeKey: string;
  readonly windowKey: string | undefined;
  readonly startMs: bigint | undefined;
  readonly endMs: bigint | undefined;
}): string | undefined => {
  const normalizedWindowKey = normalizeNullableString(input.windowKey);
  const startDate =
    input.startMs === undefined
      ? undefined
      : new Date(Number(input.startMs)).toISOString();
  const endDate =
    input.endMs === undefined
      ? undefined
      : new Date(Number(input.endMs)).toISOString();
  const messengerLike =
    input.recordTypeKey === 'telegram_chat_transcript' ||
    input.recordTypeKey === 'whatsapp_chat_transcript' ||
    input.recordTypeKey === 'messenger_thread_transcript' ||
    input.recordTypeKey === 'messenger_message' ||
    input.recordTypeKey === 'twitter_dm_transcript' ||
    input.recordTypeKey === 'twitter_dm_message' ||
    input.recordTypeKey === 'twitter_dm_event';

  if (messengerLike) {
    if (startDate !== undefined && endDate !== undefined) {
      return `Chat ${startDate} -> ${endDate}`;
    }
    if (startDate !== undefined) {
      return `Chat ${startDate}`;
    }
    if (normalizedWindowKey !== undefined) {
      return `Chat ${normalizedWindowKey}`;
    }
  }

  if (normalizedWindowKey !== undefined) {
    return `Section ${normalizedWindowKey}`;
  }

  return startDate;
};

const buildAgentHeaderForRecord = async (input: {
  readonly prisma: PrismaClient;
  readonly recordId: string;
  readonly resolved: Awaited<ReturnType<typeof resolveRecordWithVersion>>;
}): Promise<string> => {
  const participants = await input.prisma.recordParticipant.findMany({
    where: {
      recordId: input.recordId,
      person: {
        is: activePersonWhere(),
      },
    },
    select: {
      person: {
        select: {
          displayName: true,
        },
      },
    },
    orderBy: [
      { roleKey: 'asc' },
      { personId: 'asc' },
    ],
    take: 6,
  });

  const participantNames = participants
    .map((participant) => normalizeNullableString(participant.person.displayName))
    .filter((value): value is string => value !== undefined);

  return renderAgentHeader({
    resolved: input.resolved,
    authorDisplayName: undefined,
    participantNames,
  });
};

const resolveReadView = async (input: {
  readonly prisma: PrismaClient;
  readonly resolved: Awaited<ReturnType<typeof resolveRecordWithVersion>>;
  readonly textView: TextViewKey;
}): Promise<{
  readonly text?: string;
  readonly sections?: readonly {
    readonly chunkId: string;
    readonly chunkIndex: number;
    readonly text: string;
  }[];
  readonly chunkTypeKey?: string;
  readonly profileKey?: string;
}> => {
  if (input.textView === 'agent') {
    const mapping = resolveRecordViewMapping(input.resolved.record.recordTypeKey);
    const derivedView = mapping.views.agent?.derivedFrom ?? 'rendered';

    return readRecordView({
      prisma: input.prisma,
      resolved: input.resolved,
      textView: derivedView,
    });
  }

  return readRecordView({
    prisma: input.prisma,
    resolved: input.resolved,
    textView: input.textView,
  });
};

const resolveRecordSections = (input: {
  readonly resolved: Awaited<ReturnType<typeof resolveRecordWithVersion>>;
  readonly sections:
    | readonly {
        readonly chunkId: string;
        readonly chunkIndex: number;
        readonly text: string;
      }[]
    | undefined;
}): readonly PassageSection[] => {
  if (input.sections !== undefined && input.sections.length > 0) {
    return input.sections.map((section) => ({
      passageRef: encodePassageRef({
        recordId: input.resolved.record.id,
        recordVersionId: input.resolved.version.id,
        anchor: {
          textChunkId: section.chunkId,
          chunkIndex: section.chunkIndex,
        },
      }),
      text: section.text,
    }));
  }

  const fallbackText = normalizeNullableString(input.resolved.version.bodyText);

  if (fallbackText === undefined) {
    return [];
  }

  return [
    {
      passageRef: encodePassageRef({
        recordId: input.resolved.record.id,
        recordVersionId: input.resolved.version.id,
        anchor: {
          charStart: 0,
          charEnd: fallbackText.length,
        },
      }),
      text: fallbackText,
    },
  ];
};

const normalizeMaxChars = (maxChars: number | undefined): number => {
  const resolved = maxChars ?? DEFAULT_MAX_CHARS;

  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error('maxChars must be a positive integer.');
  }

  return Math.min(MAX_MAX_CHARS, resolved);
};

const normalizeReadFormat = (format: GetRequest['format']): {
  readonly includeText: boolean;
  readonly includeSections: boolean;
} => {
  const resolved = format ?? 'markdown';

  if (resolved === 'markdown') {
    return {
      includeText: true,
      includeSections: false,
    };
  }
  if (resolved === 'json') {
    return {
      includeText: false,
      includeSections: true,
    };
  }

  return {
    includeText: true,
    includeSections: true,
  };
};

const paginateSections = (input: {
  readonly sections: readonly PassageSection[];
  readonly cursor: string | undefined;
  readonly maxChars: number;
}): {
  readonly sections: readonly PassageSection[];
  readonly nextCursor?: string;
} => {
  if (input.sections.length === 0) {
    return {
      sections: [],
    };
  }

  const cursorState = decodeSectionCursor(input.cursor);
  const remaining = input.sections.slice(cursorState.offset);
  const page = remaining.reduce<{
    readonly sections: readonly PassageSection[];
    readonly totalChars: number;
    readonly consumedSections: number;
    readonly nextPartialCursor?:
      | {
          readonly offset: number;
          readonly charOffset: number;
        }
      | undefined;
    readonly done: boolean;
  }>(
    (accumulator, section, sectionIndex) => {
      if (accumulator.done) {
        return accumulator;
      }

      const remainingChars = input.maxChars - accumulator.totalChars;

      if (remainingChars <= 0) {
        return {
          ...accumulator,
          done: true,
        };
      }

      const sectionStartOffset = sectionIndex === 0 ? cursorState.charOffset : 0;
      const sectionText = section.text.slice(sectionStartOffset);

      if (sectionText.length === 0) {
        return {
          ...accumulator,
          consumedSections: accumulator.consumedSections + 1,
        };
      }

      const nextSection =
        sectionText.length <= remainingChars
          ? {
              ...section,
              text: sectionText,
            }
          : accumulator.sections.length > 0
            ? undefined
            : {
                ...section,
                text: sectionText.slice(0, remainingChars),
              };

      if (nextSection === undefined) {
        return {
          ...accumulator,
          done: true,
        };
      }

      return {
        sections: [...accumulator.sections, nextSection],
        totalChars: accumulator.totalChars + nextSection.text.length,
        consumedSections:
          sectionText.length <= remainingChars
            ? accumulator.consumedSections + 1
            : accumulator.consumedSections,
        nextPartialCursor:
          sectionText.length <= remainingChars
            ? accumulator.nextPartialCursor
            : {
                offset: cursorState.offset + sectionIndex,
                charOffset: sectionStartOffset + nextSection.text.length,
              },
        done: sectionText.length > remainingChars,
      };
    },
    {
      sections: [],
      totalChars: 0,
      consumedSections: 0,
      nextPartialCursor: undefined,
      done: false,
    },
  );

  const nextCursor =
    page.nextPartialCursor !== undefined
      ? encodeSectionCursor(page.nextPartialCursor)
      : (() => {
          const nextOffset = cursorState.offset + page.consumedSections;

          return nextOffset < input.sections.length
            ? encodeSectionCursor({
                offset: nextOffset,
                charOffset: 0,
              })
            : undefined;
        })();

  return {
    sections: page.sections,
    nextCursor,
  };
};

const decodeSectionCursor = (
  cursor: string | undefined,
): {
  readonly offset: number;
  readonly charOffset: number;
} => {
  if (cursor === undefined) {
    return {
      offset: 0,
      charOffset: 0,
    };
  }

  const offset = decodeOffsetCursor(cursor);
  const payload = JSON.parse(
    Buffer.from(cursor, 'base64url').toString('utf8'),
  ) as unknown;

  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('charOffset' in payload) ||
    (payload as { charOffset: unknown }).charOffset === undefined
  ) {
    return {
      offset,
      charOffset: 0,
    };
  }

  const rawCharOffset = (payload as { charOffset: unknown }).charOffset;

  if (
    typeof rawCharOffset !== 'number' ||
    !Number.isInteger(rawCharOffset) ||
    rawCharOffset < 0
  ) {
    throw new Error(`Invalid cursor "${cursor}": Cursor charOffset must be a non-negative integer.`);
  }

  const charOffset = rawCharOffset;

  return {
    offset,
    charOffset,
  };
};

const encodeSectionCursor = (
  cursor:
    | {
        readonly offset: number;
        readonly charOffset: number;
      }
    | undefined,
): string | undefined => {
  if (cursor === undefined) {
    return undefined;
  }

  if (!Number.isInteger(cursor.charOffset) || cursor.charOffset < 0) {
    throw new Error(
      `Cursor charOffset must be a non-negative integer, got ${String(cursor.charOffset)}.`,
    );
  }

  return cursor.charOffset === 0
    ? encodeOffsetCursor(cursor.offset)
    : Buffer.from(
        JSON.stringify({
          offset: cursor.offset,
          charOffset: cursor.charOffset,
        }),
        'utf8',
      ).toString('base64url');
};

const renderMarkdownForView = (input: {
  readonly textView: TextViewKey;
  readonly title?: string | null;
  readonly bodyText?: string;
  readonly agentHeader: string;
}): string | undefined => {
  const normalizedBody = normalizeNullableString(input.bodyText);

  if (normalizedBody === undefined) {
    return undefined;
  }

  if (input.textView === 'agent') {
    return renderMarkdownDocument({
      title: input.title,
      header: input.agentHeader,
      body: normalizedBody,
    });
  }

  return normalizedBody;
};

const buildRelatedBlock = async (input: {
  readonly prisma: PrismaClient;
  readonly recordId: string;
  readonly recordVersionId: string;
  readonly include: GetRequest['include'] | undefined;
  readonly exclude: GetRequest['exclude'];
}): Promise<GetResponse['related']> => {
  if (input.include === undefined) {
    return undefined;
  }

  const [participants, assets, locations, relationsSummary, rawProvenance, reactions] =
    await Promise.all([
      input.include.participants
        ? fetchParticipants(input.prisma, input.recordId)
        : Promise.resolve(undefined),
      input.include.assets
        ? fetchAssets(input.prisma, input.recordVersionId)
        : Promise.resolve(undefined),
      input.include.locations
        ? fetchLocations(input.prisma, input.recordVersionId)
        : Promise.resolve(undefined),
      input.include.relationsSummary
        ? fetchRelationsSummary(input.prisma, input.recordId)
        : Promise.resolve(undefined),
      input.include.rawProvenance
        ? fetchRawProvenance(input.prisma, input.recordVersionId)
        : Promise.resolve(undefined),
      input.include.reactions || input.include.reactionSnapshot
        ? getChatReactions(
            input.prisma,
            input.recordId,
            input.include.reactionSnapshot,
            input.exclude?.collectionIds
          )
        : Promise.resolve(undefined),
    ]);

  return {
    reactions,
    participants,
    assets,
    locations,
    relationsSummary,
    rawProvenance,
  };
};

const fetchParticipants = async (
  prisma: PrismaClient,
  recordId: string,
): Promise<GetResponse['related'] extends infer T
  ? T extends { readonly participants?: infer U }
    ? U
    : never
  : never> => {
  const rows = await prisma.recordParticipant.findMany({
    where: {
      recordId,
      person: {
        is: activePersonWhere(),
      },
    },
    select: {
      personId: true,
      roleKey: true,
      person: {
        select: {
          displayName: true,
        },
      },
    },
    orderBy: [
      { roleKey: 'asc' },
      { personId: 'asc' },
    ],
  });

  return rows.map((row) => ({
    personId: row.personId,
    displayName: normalizeNullableString(row.person.displayName),
    roleKey: row.roleKey,
  }));
};

const fetchAssets = async (
  prisma: PrismaClient,
  recordVersionId: string,
): Promise<GetResponse['related'] extends infer T
  ? T extends { readonly assets?: infer U }
    ? U
    : never
  : never> => {
  const rows = await prisma.recordVersionAsset.findMany({
    where: {
      recordVersionId,
      mediaAsset: {
        is: activeMediaAssetWhere(),
      },
    },
    select: {
      roleKey: true,
      mediaAsset: {
        select: {
          id: true,
          modality: true,
          mimeType: true,
          fileSizeBytes: true,
          width: true,
          height: true,
        },
      },
    },
    orderBy: {
      sortOrder: 'asc',
    },
  });

  return rows.map((row) => summarizeAsset({ ...row.mediaAsset, roleKey: row.roleKey }));
};

const fetchLocations = async (
  prisma: PrismaClient,
  recordVersionId: string,
): Promise<GetResponse['related'] extends infer T
  ? T extends { readonly locations?: infer U }
    ? U
    : never
  : never> => {
  // The ORM's Float JSON representation can round the last digits of a GPS observation.
  const rows = await prisma.$queryRaw<
    readonly { readonly latitude: string; readonly longitude: string; readonly capturedAt: Date | null }[]
  >`
    SELECT latitude::text, longitude::text, captured_at AS "capturedAt"
    FROM record_locations
    WHERE record_version_id = ${recordVersionId}::uuid
    ORDER BY sequence
  `;

  return rows.map((row) => ({
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    capturedAt: row.capturedAt?.toISOString(),
  }));
};

const fetchRelationsSummary = async (
  prisma: PrismaClient,
  recordId: string,
): Promise<GetResponse['related'] extends infer T
  ? T extends { readonly relationsSummary?: infer U }
  ? U
  : never
  : never> => {
  const activeEndpointWhere = activeRelationEndpointWhere();
  const [outgoingRows, incomingRows] = await Promise.all([
    prisma.recordRelation.groupBy({
      by: ['relationTypeKey'],
      where: {
        fromRecordId: recordId,
        toRecord: {
          is: activeEndpointWhere,
        },
      },
      _count: {
        _all: true,
      },
    }),
    prisma.recordRelation.groupBy({
      by: ['relationTypeKey'],
      where: {
        toRecordId: recordId,
        fromRecord: {
          is: activeEndpointWhere,
        },
      },
      _count: {
        _all: true,
      },
    }),
  ]);

  return {
    outgoing: outgoingRows.reduce<Record<string, number>>(
      (accumulator, row) => ({
        ...accumulator,
        [row.relationTypeKey]: row._count._all,
      }),
      {},
    ),
    incoming: incomingRows.reduce<Record<string, number>>(
      (accumulator, row) => ({
        ...accumulator,
        [row.relationTypeKey]: row._count._all,
      }),
      {},
    ),
  };
};

const fetchRawProvenance = async (
  prisma: PrismaClient,
  recordVersionId: string,
): Promise<GetResponse['related'] extends infer T
  ? T extends { readonly rawProvenance?: infer U }
    ? U
    : never
  : never> => {
  const [version, rawItems] = await Promise.all([
    prisma.recordVersion.findUnique({
      where: { id: recordVersionId },
      select: {
        ingestionRun: {
          select: {
            id: true,
            importBatchId: true,
          },
        },
      },
    }),
    prisma.recordVersionRawItem.findMany({
      where: {
        recordVersionId,
        rawItem: {
          is: activeRawItemWhere(),
        },
      },
      select: {
        rawItem: {
          select: {
            id: true,
            sourcePath: true,
            sha256: true,
            mimeType: true,
          },
        },
      },
      orderBy: {
        createdAt: 'asc',
      },
    }),
  ]);

  return {
    importBatchId: version?.ingestionRun?.importBatchId,
    ingestionRunId: version?.ingestionRun?.id,
    rawItems: rawItems.map((row) => ({
      id: row.rawItem.id,
      sourcePath: row.rawItem.sourcePath,
      sha256: normalizeNullableString(row.rawItem.sha256),
      mimeType: normalizeNullableString(row.rawItem.mimeType),
    })),
  };
};

const toMetadataRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, unknown>;
};

const minOptionalBigInt = (
  left: bigint | undefined,
  right: bigint | undefined,
): bigint | undefined => {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }

  return left < right ? left : right;
};

const maxOptionalBigInt = (
  left: bigint | undefined,
  right: bigint | undefined,
): bigint | undefined => {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }

  return left > right ? left : right;
};
