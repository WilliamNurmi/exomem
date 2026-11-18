import { ContentModality } from '@prisma/client';

import { RecordSummary } from './types';

export interface RecordSummaryRow {
  readonly id: string;
  readonly sourceKey: string;
  readonly collectionId: string | null;
  readonly recordTypeKey: string;
  readonly modality: ContentModality;
  readonly occurredAt: Date | null;
  readonly externalId: string | null;
  readonly title: string | null;
  readonly authorPersonId: string | null;
  readonly authorDisplayName: string | null;
}

export const toRecordSummary = (row: RecordSummaryRow): RecordSummary => ({
  id: row.id,
  externalRef:
    row.externalId === null
      ? undefined
      : {
          sourceKey: row.sourceKey,
          recordTypeKey: row.recordTypeKey,
          externalId: row.externalId,
        },
  sourceKey: row.sourceKey,
  collectionId: row.collectionId ?? undefined,
  recordTypeKey: row.recordTypeKey,
  modality: row.modality,
  occurredAt: row.occurredAt?.toISOString(),
  title: normalizeNullableString(row.title),
  author:
    row.authorPersonId === null && row.authorDisplayName === null
      ? undefined
      : {
          personId: row.authorPersonId ?? undefined,
          displayName: normalizeNullableString(row.authorDisplayName),
        },
});

export const normalizeNullableString = (
  value: string | null | undefined,
): string | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

export const truncateText = (value: string, maxCharacters: number): string => {
  if (value.length <= maxCharacters) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxCharacters - 1))}…`;
};
