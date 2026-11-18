import { PrismaClient } from '@prisma/client';

import { activeRecordWhere } from './soft-delete';
import { RecordRef, RecordVersionSelector } from './types';

const recordSelect = {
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
} as const;

export type ResolvedRecord = Awaited<ReturnType<typeof fetchRecordById>>;

export interface ResolvedRecordWithVersion {
  readonly record: NonNullable<ResolvedRecord>;
  readonly version: {
    readonly id: string;
    readonly version: number;
    readonly title: string | null;
    readonly bodyText: string | null;
    readonly languageCode: string | null;
    readonly startAt: Date | null;
    readonly endAt: Date | null;
    readonly durationMs: number | null;
    readonly localTimezone: string | null;
    readonly localUtcOffsetMinutes: number | null;
    readonly metadata: unknown;
    readonly ingestionRunId: string | null;
  };
}

export const isIdRef = (ref: RecordRef): ref is { readonly id: string } =>
  'id' in ref;

export const resolveRecordRef = async (
  prisma: PrismaClient,
  ref: RecordRef,
): Promise<NonNullable<ResolvedRecord>> => {
  const resolved = isIdRef(ref)
    ? await fetchRecordById(prisma, ref.id)
    : await fetchRecordByExternalRef(prisma, ref);

  if (resolved === null) {
    throw new Error('Record reference could not be resolved.');
  }

  return resolved;
};

export const resolveRecordWithVersion = async (
  prisma: PrismaClient,
  input: {
    readonly ref: RecordRef;
    readonly version: RecordVersionSelector;
  },
): Promise<ResolvedRecordWithVersion> => {
  const record = await resolveRecordRef(prisma, input.ref);

  const version =
    input.version === 'current'
      ? await fetchCurrentVersion(prisma, record)
      : await fetchVersionNumber(prisma, record.id, input.version);

  if (version === null) {
    throw new Error(
      `Record "${record.id}" does not have version "${String(input.version)}".`,
    );
  }

  return {
    record,
    version,
  };
};

export const resolveVersionFromChunk = async (
  prisma: PrismaClient,
  textChunkId: string,
): Promise<{
  readonly record: NonNullable<ResolvedRecord>;
  readonly version: ResolvedRecordWithVersion['version'];
  readonly textChunk: {
    readonly id: string;
    readonly chunkTypeKey: string;
    readonly profileKey: string;
    readonly chunkIndex: number;
    readonly recordVersionId: string;
  };
}> => {
  const row = await prisma.textChunk.findFirst({
    where: {
      id: textChunkId,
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
      recordVersion: {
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
          record: {
            select: recordSelect,
          },
        },
      },
    },
  });

  if (row === null) {
    throw new Error(`textChunkId "${textChunkId}" could not be resolved.`);
  }

  return {
    record: row.recordVersion.record,
    version: {
      id: row.recordVersion.id,
      version: row.recordVersion.version,
      title: row.recordVersion.title,
      bodyText: row.recordVersion.bodyText,
      languageCode: row.recordVersion.languageCode,
      startAt: row.recordVersion.startAt,
      endAt: row.recordVersion.endAt,
      durationMs: row.recordVersion.durationMs,
      localTimezone: row.recordVersion.localTimezone,
      localUtcOffsetMinutes: row.recordVersion.localUtcOffsetMinutes,
      metadata: row.recordVersion.metadata,
      ingestionRunId: row.recordVersion.ingestionRunId,
    },
    textChunk: {
      id: row.id,
      chunkTypeKey: row.chunkTypeKey,
      profileKey: row.profileKey,
      chunkIndex: row.chunkIndex,
      recordVersionId: row.recordVersionId,
    },
  };
};

const fetchRecordById = async (
  prisma: PrismaClient,
  recordId: string,
) =>
  prisma.record.findFirst({
    where: {
      AND: [
        activeRecordWhere(),
        {
          id: recordId,
        },
      ],
    },
    select: recordSelect,
  });

const fetchRecordByExternalRef = async (
  prisma: PrismaClient,
  ref: {
    readonly sourceKey: string;
    readonly recordTypeKey: string;
    readonly externalId: string;
  },
) => {
  const candidateIds = buildExternalIdCandidates(ref.externalId);
  const direct = await candidateIds.reduce<Promise<ResolvedRecord>>(
    async (promise, candidateId) => {
      const resolved = await promise;

      return resolved !== null
        ? resolved
        : fetchRecordByExactExternalRef(prisma, { ...ref, externalId: candidateId });
    },
    Promise.resolve(null),
  );

  if (direct !== null) {
    return direct;
  }

  return fetchNoteBlockByAddress(prisma, ref);
};

// Note lookups accept the raw file path form ("Folder/Note.md") in addition to
// the canonical Obsidian external id ("Folder/Note"). File-derived ids are
// stored in the filesystem's Unicode form (NFD on macOS) while callers
// normally type NFC, so both normalization forms are tried. Candidates run in
// order; fallbacks only fire when the exact id missed.
export const buildExternalIdCandidates = (externalId: string): readonly string[] => {
  const mdStripped = externalId.replace(/\.md$/iu, '');
  const bases = mdStripped === externalId ? [externalId] : [externalId, mdStripped];

  return dedupeStrings(
    bases.flatMap((base) => [base, base.normalize('NFD'), base.normalize('NFC')]),
  );
};

const dedupeStrings = (values: readonly string[]): readonly string[] =>
  values.filter((value, index) => values.indexOf(value) === index);

// "Folder/Note#^anchor" (with or without .md) addresses an Obsidian block.
// Stored note_block external ids are either the bare anchor id (when globally
// unique in the vault) or "<pagePath.md>#^<anchor>"; the page path in record
// metadata (source_path) disambiguates bare-anchor matches.
const fetchNoteBlockByAddress = async (
  prisma: PrismaClient,
  ref: {
    readonly sourceKey: string;
    readonly recordTypeKey: string;
    readonly externalId: string;
  },
): Promise<ResolvedRecord> => {
  const address = parseNoteBlockAddress(ref.externalId);
  const supportsBlockAddress =
    ref.recordTypeKey === 'note_block' || ref.recordTypeKey === 'note_page';

  if (address === undefined || !supportsBlockAddress) {
    return null;
  }

  const pagePathVariants = dedupeStrings([
    address.pagePathWithMd,
    address.pagePathWithMd.normalize('NFD'),
    address.pagePathWithMd.normalize('NFC'),
  ]);
  const qualified = await pagePathVariants.reduce<Promise<ResolvedRecord>>(
    async (promise, pagePath) => {
      const resolved = await promise;

      return resolved !== null
        ? resolved
        : fetchRecordByExactExternalRef(prisma, {
            sourceKey: ref.sourceKey,
            recordTypeKey: 'note_block',
            externalId: `${pagePath}#^${address.anchorId}`,
          });
    },
    Promise.resolve(null),
  );

  if (qualified !== null) {
    return qualified;
  }

  return pagePathVariants.reduce<Promise<ResolvedRecord>>(
    async (promise, pagePath) => {
      const resolved = await promise;

      return resolved !== null
        ? resolved
        : prisma.record.findFirst({
            where: {
              AND: [
                activeRecordWhere(),
                {
                  source: {
                    is: {
                      key: ref.sourceKey,
                    },
                  },
                  recordTypeKey: 'note_block',
                  externalId: address.anchorId,
                  metadata: {
                    path: ['source_path'],
                    equals: pagePath,
                  },
                },
              ],
            },
            select: recordSelect,
          });
    },
    Promise.resolve(null),
  );
};

export const parseNoteBlockAddress = (
  externalId: string,
): { readonly pagePathWithMd: string; readonly anchorId: string } | undefined => {
  const match = externalId.match(/^(?<pagePath>.+?)#\^(?<anchorId>[A-Za-z0-9_-]+)$/u);
  const pagePath = match?.groups?.pagePath;
  const anchorId = match?.groups?.anchorId;

  if (pagePath === undefined || anchorId === undefined) {
    return undefined;
  }

  return {
    pagePathWithMd: /\.md$/iu.test(pagePath) ? pagePath : `${pagePath}.md`,
    anchorId,
  };
};

const fetchRecordByExactExternalRef = async (
  prisma: PrismaClient,
  ref: {
    readonly sourceKey: string;
    readonly recordTypeKey: string;
    readonly externalId: string;
  },
) =>
  prisma.record.findFirst({
    where: {
      AND: [
        activeRecordWhere(),
        {
          source: {
            is: {
              key: ref.sourceKey,
            },
          },
          recordTypeKey: ref.recordTypeKey,
          externalId: ref.externalId,
        },
      ],
    },
    select: recordSelect,
  });

const fetchCurrentVersion = async (
  prisma: PrismaClient,
  record: NonNullable<ResolvedRecord>,
): Promise<ResolvedRecordWithVersion['version'] | null> => {
  if (record.currentVersionId === null) {
    return null;
  }

  const row = await prisma.recordVersion.findUnique({
    where: { id: record.currentVersionId },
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

  if (row === null) {
    return null;
  }

  return {
    id: row.id,
    version: row.version,
    title: row.title,
    bodyText: row.bodyText,
    languageCode: row.languageCode,
    startAt: row.startAt,
    endAt: row.endAt,
    durationMs: row.durationMs,
    localTimezone: row.localTimezone,
    localUtcOffsetMinutes: row.localUtcOffsetMinutes,
    metadata: row.metadata,
    ingestionRunId: row.ingestionRunId,
  };
};

const fetchVersionNumber = async (
  prisma: PrismaClient,
  recordId: string,
  versionNumber: number,
): Promise<ResolvedRecordWithVersion['version'] | null> => {
  const row = await prisma.recordVersion.findUnique({
    where: {
      recordId_version: {
        recordId,
        version: versionNumber,
      },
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

  if (row === null) {
    return null;
  }

  return {
    id: row.id,
    version: row.version,
    title: row.title,
    bodyText: row.bodyText,
    languageCode: row.languageCode,
    startAt: row.startAt,
    endAt: row.endAt,
    durationMs: row.durationMs,
    localTimezone: row.localTimezone,
    localUtcOffsetMinutes: row.localUtcOffsetMinutes,
    metadata: row.metadata,
    ingestionRunId: row.ingestionRunId,
  };
};
