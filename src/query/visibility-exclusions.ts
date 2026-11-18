import { Prisma } from '@prisma/client';

import { RecordVisibilityExclusions } from './types';

// Single source of truth for hiding whole sources or collections from a query.
// The query services accept these exclusions on internal request fields (the
// public MCP input schemas are strict and never carry them); the remote
// exposure policy (`exposure-policy.ts`) is the only producer today.

export interface NormalizedVisibilityExclusions {
  readonly sourceKeys: readonly string[];
  readonly collectionIds: readonly string[];
}

export const normalizeVisibilityExclusions = (
  exclusions: RecordVisibilityExclusions | undefined,
): NormalizedVisibilityExclusions | undefined => {
  const sourceKeys = uniqueTrimmed(exclusions?.sourceKeys);
  const collectionIds = uniqueTrimmed(exclusions?.collectionIds);

  return sourceKeys.length === 0 && collectionIds.length === 0
    ? undefined
    : {
        sourceKeys,
        collectionIds,
      };
};

export const isRecordExcluded = (
  exclusions: RecordVisibilityExclusions | undefined,
  record: {
    readonly sourceKey: string;
    readonly collectionId?: string | null;
  },
): boolean => {
  const normalized = normalizeVisibilityExclusions(exclusions);

  if (normalized === undefined) {
    return false;
  }

  return (
    normalized.sourceKeys.includes(record.sourceKey) ||
    (record.collectionId !== undefined &&
      record.collectionId !== null &&
      normalized.collectionIds.includes(record.collectionId))
  );
};

export const buildExcludedSourceKeysSqlCondition = (
  sourceAlias: string,
  placeholder: string,
): string => `NOT (${sourceAlias}.key = ANY(${placeholder}::text[]))`;

export const buildExcludedCollectionIdsSqlCondition = (
  recordAlias: string,
  placeholder: string,
): string =>
  `(${recordAlias}.collection_id IS NULL OR NOT (${recordAlias}.collection_id = ANY(${placeholder}::uuid[])))`;

// Appends exclusion predicates to a raw-SQL condition list whose parameters are
// numbered after `existingParamCount`.
export const buildVisibilityExclusionSql = (input: {
  readonly exclusions: RecordVisibilityExclusions | undefined;
  readonly recordAlias: string;
  readonly sourceAlias: string;
  readonly existingParamCount: number;
}): {
  readonly conditions: readonly string[];
  readonly params: readonly unknown[];
} => {
  const normalized = normalizeVisibilityExclusions(input.exclusions);

  if (normalized === undefined) {
    return {
      conditions: [],
      params: [],
    };
  }

  const entries = [
    normalized.sourceKeys.length === 0
      ? undefined
      : {
          values: normalized.sourceKeys,
          condition: (placeholder: string) =>
            buildExcludedSourceKeysSqlCondition(input.sourceAlias, placeholder),
        },
    normalized.collectionIds.length === 0
      ? undefined
      : {
          values: normalized.collectionIds,
          condition: (placeholder: string) =>
            buildExcludedCollectionIdsSqlCondition(input.recordAlias, placeholder),
        },
  ].filter((entry) => entry !== undefined);

  return {
    conditions: entries.map((entry, index) =>
      entry.condition(`$${input.existingParamCount + index + 1}`),
    ),
    params: entries.map((entry) => entry.values),
  };
};

export const excludedCollectionWhere = (
  exclusions: RecordVisibilityExclusions | undefined,
): Prisma.CollectionWhereInput => {
  const normalized = normalizeVisibilityExclusions(exclusions);

  if (normalized === undefined) {
    return {};
  }

  return {
    AND: [
      ...(normalized.sourceKeys.length === 0
        ? []
        : [
            {
              source: {
                is: {
                  key: {
                    notIn: [...normalized.sourceKeys],
                  },
                },
              },
            },
          ]),
      ...(normalized.collectionIds.length === 0
        ? []
        : [
            {
              id: {
                notIn: [...normalized.collectionIds],
              },
            },
          ]),
    ],
  };
};

export const excludedRecordWhere = (
  exclusions: RecordVisibilityExclusions | undefined,
): Prisma.RecordWhereInput => {
  const normalized = normalizeVisibilityExclusions(exclusions);

  if (normalized === undefined) {
    return {};
  }

  return {
    AND: [
      ...(normalized.sourceKeys.length === 0
        ? []
        : [
            {
              source: {
                is: {
                  key: {
                    notIn: [...normalized.sourceKeys],
                  },
                },
              },
            },
          ]),
      ...(normalized.collectionIds.length === 0
        ? []
        : [
            {
              OR: [
                {
                  collectionId: null,
                },
                {
                  collectionId: {
                    notIn: [...normalized.collectionIds],
                  },
                },
              ],
            },
          ]),
    ],
  };
};

export const excludedSourceWhere = (
  exclusions: RecordVisibilityExclusions | undefined,
): Prisma.SourceWhereInput => {
  const normalized = normalizeVisibilityExclusions(exclusions);

  return normalized === undefined || normalized.sourceKeys.length === 0
    ? {}
    : {
        key: {
          notIn: [...normalized.sourceKeys],
        },
      };
};

const uniqueTrimmed = (values: readonly string[] | undefined): readonly string[] =>
  Array.from(
    new Set(
      (values ?? [])
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
    ),
  );

export const withRecordExclusions = (
  base: Prisma.RecordWhereInput,
  exclusions: RecordVisibilityExclusions | undefined,
): Prisma.RecordWhereInput =>
  normalizeVisibilityExclusions(exclusions) === undefined
    ? base
    : {
        AND: [base, excludedRecordWhere(exclusions)],
      };

export const withSourceExclusions = (
  base: Prisma.SourceWhereInput,
  exclusions: RecordVisibilityExclusions | undefined,
): Prisma.SourceWhereInput =>
  normalizeVisibilityExclusions(exclusions) === undefined
    ? base
    : {
        AND: [base, excludedSourceWhere(exclusions)],
      };

export const withCollectionExclusions = (
  base: Prisma.CollectionWhereInput,
  exclusions: RecordVisibilityExclusions | undefined,
): Prisma.CollectionWhereInput =>
  normalizeVisibilityExclusions(exclusions) === undefined
    ? base
    : {
        AND: [base, excludedCollectionWhere(exclusions)],
      };
