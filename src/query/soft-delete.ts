import { Prisma } from '@prisma/client';

export const ACTIVE_SQL_VIEW_NAMES = {
  source: 'active_sources',
  person: 'active_people',
  personIdentity: 'active_person_identities',
  collection: 'active_collections',
  record: 'active_records',
  mediaAsset: 'active_media_assets',
  rawItem: 'active_raw_items',
} as const;

export const SOFT_DELETABLE_SQL_TABLE_NAMES = [
  'sources',
  'people',
  'person_identities',
  'collections',
  'records',
  'media_assets',
  'raw_items',
] as const;

export const SOFT_DELETABLE_PRISMA_MODEL_NAMES = [
  'source',
  'person',
  'personIdentity',
  'collection',
  'record',
  'mediaAsset',
  'rawItem',
] as const;

export type SoftDeletablePrismaModelName =
  (typeof SOFT_DELETABLE_PRISMA_MODEL_NAMES)[number];

export const qualifyActiveView = (
  viewName: (typeof ACTIVE_SQL_VIEW_NAMES)[keyof typeof ACTIVE_SQL_VIEW_NAMES],
  alias: string,
): string => `${viewName} ${alias}`;

export const activeSourceWhere = (): Prisma.SourceWhereInput => ({
  deletedAt: null,
});

export const activePersonWhere = (): Prisma.PersonWhereInput => ({
  deletedAt: null,
});

export const activePersonIdentityWhere = (): Prisma.PersonIdentityWhereInput => ({
  deletedAt: null,
  source: {
    is: activeSourceWhere(),
  },
});

export const activeCollectionWhere = (): Prisma.CollectionWhereInput => ({
  deletedAt: null,
  source: {
    is: activeSourceWhere(),
  },
});

export const activeRecordWhere = (): Prisma.RecordWhereInput => ({
  deletedAt: null,
  source: {
    is: activeSourceWhere(),
  },
  OR: [
    {
      collectionId: null,
    },
    {
      collection: {
        is: activeCollectionWhere(),
      },
    },
  ],
});

export const activeMediaAssetWhere = (): Prisma.MediaAssetWhereInput => ({
  deletedAt: null,
  source: {
    is: activeSourceWhere(),
  },
});

export const activeRawItemWhere = (): Prisma.RawItemWhereInput => ({
  deletedAt: null,
  source: {
    is: activeSourceWhere(),
  },
});

export const activeRelationEndpointWhere = (): Prisma.RecordWhereInput =>
  activeRecordWhere();

export const buildActiveSourceSqlPredicate = (sourceAlias: string): string =>
  `${sourceAlias}.deleted_at IS NULL`;

export const buildActivePersonSqlPredicate = (personAlias: string): string =>
  `${personAlias}.deleted_at IS NULL`;

export const buildActivePersonIdentitySqlPredicate = (input: {
  readonly identityAlias: string;
  readonly sourceAlias: string;
}): string =>
  joinSqlConditions([
    `${input.identityAlias}.deleted_at IS NULL`,
    buildActiveSourceSqlPredicate(input.sourceAlias),
  ]);

export const buildActiveCollectionSqlPredicate = (input: {
  readonly collectionAlias: string;
  readonly sourceAlias: string;
}): string =>
  joinSqlConditions([
    `${input.collectionAlias}.deleted_at IS NULL`,
    buildActiveSourceSqlPredicate(input.sourceAlias),
  ]);

export const buildActiveRecordSqlPredicate = (input: {
  readonly recordAlias: string;
  readonly sourceAlias: string;
  readonly collectionAlias: string;
}): string =>
  joinSqlConditions([
    `${input.recordAlias}.deleted_at IS NULL`,
    buildActiveSourceSqlPredicate(input.sourceAlias),
    buildOptionalActiveCollectionSqlPredicate({
      recordAlias: input.recordAlias,
      collectionAlias: input.collectionAlias,
    }),
  ]);

export const buildActiveMediaAssetSqlPredicate = (input: {
  readonly mediaAssetAlias: string;
  readonly sourceAlias: string;
}): string =>
  joinSqlConditions([
    `${input.mediaAssetAlias}.deleted_at IS NULL`,
    buildActiveSourceSqlPredicate(input.sourceAlias),
  ]);

export const buildActiveRawItemSqlPredicate = (input: {
  readonly rawItemAlias: string;
  readonly sourceAlias: string;
}): string =>
  joinSqlConditions([
    `${input.rawItemAlias}.deleted_at IS NULL`,
    buildActiveSourceSqlPredicate(input.sourceAlias),
  ]);

export const buildActiveRelationEndpointSqlPredicate = (input: {
  readonly recordAlias: string;
  readonly sourceAlias: string;
  readonly collectionAlias: string;
}): string =>
  buildActiveRecordSqlPredicate({
    recordAlias: input.recordAlias,
    sourceAlias: input.sourceAlias,
    collectionAlias: input.collectionAlias,
  });

export const buildOptionalActiveCollectionSqlPredicate = (input: {
  readonly recordAlias: string;
  readonly collectionAlias: string;
}): string =>
  `(${input.recordAlias}.collection_id IS NULL OR ${input.collectionAlias}.id IS NOT NULL)`;

export const joinSqlConditions = (
  conditions: readonly string[],
): string => `(${conditions.join(' AND ')})`;
