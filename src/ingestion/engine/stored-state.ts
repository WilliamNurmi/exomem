import { Prisma } from '@prisma/client';

import { groupByKey } from './grouping';
import { buildChunkFingerprintByVersionId } from './planner';
import {
  SYNC_CONTENT_SIGNATURE_METADATA_KEY,
  SyncScope,
  SyncStoredRawItemRef,
  SyncStoredRecord,
  SyncStoredRelation,
  SyncStoredState,
} from './types';

export const loadStoredSyncState = async (
  prisma: Prisma.TransactionClient,
  input: {
    readonly sourceId: string;
    readonly scope: SyncScope;
    readonly embeddingModelKey?: string;
  }
): Promise<SyncStoredState> => {
  const { sourceId, scope } = input;
  const storedRecords = await loadStoredRecords(prisma, { sourceId, scope });
  const chunkTupleRows = await loadStoredChunkTuples(prisma, { sourceId, scope });
  const chunkIdsMissingEmbeddingByVersionId =
    input.embeddingModelKey === undefined
      ? {}
      : await loadChunkIdsMissingEmbedding(prisma, {
          sourceId,
          scope,
          embeddingModelKey: input.embeddingModelKey,
        });
  const latestRawItemBySourcePathByType = await loadLatestRawItemsByType(prisma, {
    sourceId,
    rawItemTypeKeys: scope.rawItemTypeKeys,
  });
  const storedRelations = await loadStoredRelations(prisma, { sourceId, scope });

  return {
    storedRecords,
    chunkFingerprintByVersionId: buildChunkFingerprintByVersionId(chunkTupleRows),
    chunkIdsMissingEmbeddingByVersionId,
    latestRawItemBySourcePathByType,
    storedRelations,
  };
};

const buildSignatureSqlExpression = (scope: SyncScope): Prisma.Sql => {
  const customEntries = Object.entries(scope.signatureMetadataKeyByRecordTypeKey ?? {}).filter(
    ([, metadataKey]) => metadataKey !== SYNC_CONTENT_SIGNATURE_METADATA_KEY
  );

  if (customEntries.length === 0) {
    return Prisma.sql`rv.metadata->>${SYNC_CONTENT_SIGNATURE_METADATA_KEY}`;
  }

  const whenClauses = customEntries.map(
    ([recordTypeKey, metadataKey]) =>
      Prisma.sql`WHEN ${recordTypeKey} THEN rv.metadata->>${metadataKey}`
  );

  return Prisma.sql`CASE r.record_type_key ${Prisma.join(whenClauses, ' ')} ELSE rv.metadata->>${SYNC_CONTENT_SIGNATURE_METADATA_KEY} END`;
};

const loadStoredRecords = async (
  prisma: Prisma.TransactionClient,
  input: {
    readonly sourceId: string;
    readonly scope: SyncScope;
  }
): Promise<readonly SyncStoredRecord[]> => {
  if (input.scope.recordTypeKeys.length === 0) {
    return [];
  }

  const recordTypeKeyList = Prisma.join([...input.scope.recordTypeKeys]);
  const signatureExpression = buildSignatureSqlExpression(input.scope);
  const rows = await prisma.$queryRaw<
    readonly {
      readonly record_id: string;
      readonly record_type_key: string;
      readonly external_id: string | null;
      readonly collection_id: string | null;
      readonly author_person_id: string | null;
      readonly current_version_id: string | null;
      readonly is_deleted: boolean;
      readonly content_signature: string | null;
    }[]
  >(Prisma.sql`
    SELECT
      r.id AS record_id,
      r.record_type_key,
      r.external_id,
      r.collection_id,
      r.author_person_id,
      r.current_version_id,
      (r.deleted_at IS NOT NULL) AS is_deleted,
      ${signatureExpression} AS content_signature
    FROM records r
    LEFT JOIN record_versions rv ON rv.id = r.current_version_id
    WHERE r.source_id = ${input.sourceId}::uuid
      AND r.record_type_key IN (${recordTypeKeyList})
  `);

  return rows.flatMap((row) =>
    row.external_id === null
      ? []
      : [
          {
            recordId: row.record_id,
            recordTypeKey: row.record_type_key,
            externalId: row.external_id,
            collectionId: row.collection_id,
            authorPersonId: row.author_person_id,
            currentVersionId: row.current_version_id,
            isDeleted: row.is_deleted,
            contentSignature: row.content_signature,
          },
        ]
  );
};

const loadStoredChunkTuples = async (
  prisma: Prisma.TransactionClient,
  input: {
    readonly sourceId: string;
    readonly scope: SyncScope;
  }
): Promise<
  readonly {
    readonly recordVersionId: string;
    readonly chunkTypeKey: string;
    readonly profileKey: string;
    readonly chunkIndex: number;
    readonly chunkingVersion: string;
    readonly textMd5: string;
  }[]
> => {
  if (
    input.scope.chunkOwnerRecordTypeKeys.length === 0 ||
    input.scope.managedChunkTypeKeys.length === 0
  ) {
    return [];
  }

  const ownerTypeKeyList = Prisma.join([...input.scope.chunkOwnerRecordTypeKeys]);
  const chunkTypeKeyList = Prisma.join([...input.scope.managedChunkTypeKeys]);
  const rows = await prisma.$queryRaw<
    readonly {
      readonly record_version_id: string;
      readonly chunk_type_key: string;
      readonly profile_key: string;
      readonly chunk_index: number;
      readonly chunking_version: string;
      readonly text_md5: string;
    }[]
  >(Prisma.sql`
    SELECT
      tc.record_version_id,
      tc.chunk_type_key,
      tc.profile_key,
      tc.chunk_index,
      tc.chunking_version,
      md5(tc.text) AS text_md5
    FROM text_chunks tc
    JOIN records r ON r.current_version_id = tc.record_version_id
    WHERE r.source_id = ${input.sourceId}::uuid
      AND r.record_type_key IN (${ownerTypeKeyList})
      AND tc.chunk_type_key IN (${chunkTypeKeyList})
  `);

  return rows.map((row) => ({
    recordVersionId: row.record_version_id,
    chunkTypeKey: row.chunk_type_key,
    profileKey: row.profile_key,
    chunkIndex: row.chunk_index,
    chunkingVersion: row.chunking_version,
    textMd5: row.text_md5,
  }));
};

const loadChunkIdsMissingEmbedding = async (
  prisma: Prisma.TransactionClient,
  input: {
    readonly sourceId: string;
    readonly scope: SyncScope;
    readonly embeddingModelKey: string;
  }
): Promise<Readonly<Record<string, readonly string[] | undefined>>> => {
  if (
    input.scope.chunkOwnerRecordTypeKeys.length === 0 ||
    input.scope.managedChunkTypeKeys.length === 0
  ) {
    return {};
  }

  const ownerTypeKeyList = Prisma.join([...input.scope.chunkOwnerRecordTypeKeys]);
  const chunkTypeKeyList = Prisma.join([...input.scope.managedChunkTypeKeys]);
  const rows = await prisma.$queryRaw<
    readonly {
      readonly record_version_id: string;
      readonly chunk_id: string;
    }[]
  >(Prisma.sql`
    SELECT
      tc.record_version_id,
      tc.id AS chunk_id
    FROM text_chunks tc
    JOIN records r ON r.current_version_id = tc.record_version_id
    LEFT JOIN chunk_embeddings ce
      ON ce.text_chunk_id = tc.id
      AND ce.model_key = ${input.embeddingModelKey}
    WHERE r.source_id = ${input.sourceId}::uuid
      AND r.record_type_key IN (${ownerTypeKeyList})
      AND tc.chunk_type_key IN (${chunkTypeKeyList})
      AND ce.id IS NULL
  `);
  const grouped = groupByKey(rows, (row) => row.record_version_id);

  return Object.fromEntries(
    Object.entries(grouped).map(([versionId, versionRows]) => [
      versionId,
      (versionRows ?? []).map((row) => row.chunk_id),
    ])
  );
};

const loadLatestRawItemsByType = async (
  prisma: Prisma.TransactionClient,
  input: {
    readonly sourceId: string;
    readonly rawItemTypeKeys: readonly string[];
  }
): Promise<
  Readonly<Record<string, Readonly<Record<string, SyncStoredRawItemRef | undefined>> | undefined>>
> =>
  input.rawItemTypeKeys.reduce<
    Promise<
      Readonly<
        Record<string, Readonly<Record<string, SyncStoredRawItemRef | undefined>> | undefined>
      >
    >
  >(async (promise, rawTypeKey) => {
    const accumulator = await promise;
    const latestBySourcePath = await loadLatestRawItemsBySourcePath(prisma, {
      sourceId: input.sourceId,
      rawTypeKey,
    });

    return {
      ...accumulator,
      [rawTypeKey]: latestBySourcePath,
    };
  }, Promise.resolve({}));

const loadLatestRawItemsBySourcePath = async (
  prisma: Prisma.TransactionClient,
  input: {
    readonly sourceId: string;
    readonly rawTypeKey: string;
  }
): Promise<Readonly<Record<string, SyncStoredRawItemRef | undefined>>> => {
  const rows = await prisma.$queryRaw<
    readonly {
      readonly source_path: string;
      readonly raw_item_id: string;
      readonly sha256: string | null;
    }[]
  >(Prisma.sql`
    SELECT DISTINCT ON (ri.source_path)
      ri.source_path,
      ri.id AS raw_item_id,
      ri.sha256
    FROM raw_items ri
    WHERE ri.source_id = ${input.sourceId}::uuid
      AND ri.raw_type_key = ${input.rawTypeKey}
      AND ri.deleted_at IS NULL
    ORDER BY ri.source_path, ri.created_at DESC, ri.id DESC
  `);
  const byPath = new Map<string, SyncStoredRawItemRef>();

  rows.forEach((row) => {
    byPath.set(row.source_path, {
      rawItemId: row.raw_item_id,
      sha256: row.sha256,
    });
  });

  return Object.fromEntries(byPath);
};

const loadStoredRelations = async (
  prisma: Prisma.TransactionClient,
  input: {
    readonly sourceId: string;
    readonly scope: SyncScope;
  }
): Promise<readonly SyncStoredRelation[]> => {
  if (input.scope.relationTypeKeys.length === 0 || input.scope.recordTypeKeys.length === 0) {
    return [];
  }

  const recordTypeKeyList = Prisma.join([...input.scope.recordTypeKeys]);
  const relationTypeKeyList = Prisma.join([...input.scope.relationTypeKeys]);
  const rows = await prisma.$queryRaw<
    readonly {
      readonly relation_id: string;
      readonly from_record_id: string;
      readonly to_record_id: string;
      readonly relation_type_key: string;
    }[]
  >(Prisma.sql`
    SELECT
      rr.id AS relation_id,
      rr.from_record_id,
      rr.to_record_id,
      rr.relation_type_key
    FROM record_relations rr
    WHERE rr.relation_type_key IN (${relationTypeKeyList})
      AND (
        EXISTS (
          SELECT 1 FROM records r
          WHERE r.id = rr.from_record_id
            AND r.source_id = ${input.sourceId}::uuid
            AND r.record_type_key IN (${recordTypeKeyList})
        )
        OR EXISTS (
          SELECT 1 FROM records r
          WHERE r.id = rr.to_record_id
            AND r.source_id = ${input.sourceId}::uuid
            AND r.record_type_key IN (${recordTypeKeyList})
        )
      )
  `);

  return rows.map((row) => ({
    relationId: row.relation_id,
    fromRecordId: row.from_record_id,
    toRecordId: row.to_record_id,
    relationTypeKey: row.relation_type_key,
  }));
};
