import { PrismaClient } from '@prisma/client';

import { decodeOffsetCursor, encodeOffsetCursor } from './cursor';
import {
  activeCollectionWhere,
  activePersonWhere,
  activeSourceWhere,
} from './soft-delete';
import { ListCollectionsRequest, ListCollectionsResponse } from './types';
import { withCollectionExclusions } from './visibility-exclusions';

export const createListCollectionsService = (input: {
  readonly prisma: PrismaClient;
}): ((request: ListCollectionsRequest) => Promise<ListCollectionsResponse>) => {
  return async (request: ListCollectionsRequest): Promise<ListCollectionsResponse> => {
    const offset = decodeOffsetCursor(request.cursor);
    const limit = normalizeLimit(request.limit, 20, 100);
    const sourceKeys = normalizeStringList(request.filter?.sourceKeys);
    const collectionTypeKeys = normalizeStringList(request.filter?.collectionTypeKeys);
    const query = normalizeString(request.query);

    const rows = await input.prisma.collection.findMany({
      where: withCollectionExclusions({
        ...activeCollectionWhere(),
        source: {
          is: {
            ...activeSourceWhere(),
            ...(sourceKeys === undefined
              ? {}
              : {
                  key: {
                    in: sourceKeys,
                  },
                }),
          },
        },
        ...(collectionTypeKeys === undefined
          ? {}
          : {
              collectionTypeKey: {
                in: collectionTypeKeys,
              },
            }),
        ...(request.filter?.personId === undefined
          ? {}
          : {
              members: {
                some: {
                  personId: request.filter.personId,
                  person: {
                    is: activePersonWhere(),
                  },
                },
              },
            }),
        ...(query === undefined
          ? {}
          : {
              OR: [
                {
                  title: {
                    contains: query,
                    mode: 'insensitive',
                  },
                },
                {
                  externalPath: {
                    contains: query,
                    mode: 'insensitive',
                  },
                },
              ],
            }),
      }, request.filter?.exclude),
      select: {
        id: true,
        source: {
          select: {
            key: true,
          },
        },
        collectionTypeKey: true,
        externalId: true,
        externalPath: true,
        title: true,
        isPending: true,
        isStillParticipant: true,
        metadata: true,
      },
      orderBy: [
        { updatedAt: 'desc' },
        { id: 'asc' },
      ],
      skip: offset,
      take: limit + 1,
    });

    const pageRows = rows.slice(0, limit);

    return {
      collections: pageRows.map((row) => ({
        id: row.id,
        sourceKey: row.source.key,
        collectionTypeKey: row.collectionTypeKey,
        externalId: normalizeString(row.externalId),
        externalPath: normalizeString(row.externalPath),
        title: normalizeString(row.title),
        isPending: row.isPending ?? undefined,
        isStillParticipant: row.isStillParticipant ?? undefined,
        metadata: row.metadata,
      })),
      nextCursor: rows.length > limit ? encodeOffsetCursor(offset + limit) : undefined,
    };
  };
};

const normalizeLimit = (value: number | undefined, fallback: number, max: number): number => {
  const resolved = value ?? fallback;

  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error('limit must be a positive integer.');
  }

  return Math.min(max, resolved);
};

const normalizeString = (value: string | null | undefined): string | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const normalizeStringList = (
  values: readonly string[] | undefined,
): string[] | undefined => {
  if (values === undefined) {
    return undefined;
  }

  const normalized = values
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

  return normalized.length > 0 ? normalized : undefined;
};
