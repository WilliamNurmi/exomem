import { reusableEmbeddings, copyEmbeddings } from './reuse-embeddings';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { splitIntoBatches } from '../shared/batching';
import { md5Hex } from '../shared/hash';
import { ChunkEmbeddingInsertRow, persistChunkEmbeddings } from '../vectorization/persistence';
import { VectorizationService } from '../vectorization/types';

import { countByKey, groupByKey, indexByKey, uniqueStrings } from './grouping';
import {
  diffDesiredRelations,
  diffRawItemsAgainstStored,
  planChunkSync,
  planSyncRecordAction,
  resolveStaleSyncRecordIds,
  SyncDesiredRelationRow,
  SyncRelationDiff,
} from './planner';
import { loadStoredSyncState } from './stored-state';
import {
  SourceSyncBundle,
  SourceSyncConfig,
  SourceSyncResult,
  SyncActiveVersionRef,
  SyncChunkRowDraft,
  SyncChunkTuple,
  SyncPlanMetrics,
  SyncRawItemDiff,
  SyncRawItemDraft,
  SyncRecordActionPlan,
  SyncRecordDraft,
  syncRecordIdentityKey,
  SyncStoredRecord,
  SyncStoredState,
} from './types';

const SYNC_CHUNK_PERSIST_TRANSACTION_TIMEOUT_MS = 30 * 60_000;
const SYNC_CHUNK_PERSIST_TRANSACTION_MAX_WAIT_MS = 30_000;
const DRY_RUN_VERSION_ID_PREFIX = 'dry_run_version:';
const DRY_RUN_RECORD_ID_PREFIX = 'dry_run_record:';

interface RecordPlanEntry {
  readonly identityKey: string;
  readonly draft: SyncRecordDraft;
  readonly stored: SyncStoredRecord | undefined;
  readonly collectionId: string | null;
  readonly plan: SyncRecordActionPlan;
}

interface RecordVersionCreationResult {
  readonly newVersionIdByRecordId: Readonly<Record<string, string | undefined>>;
  readonly supersededVersionIds: readonly string[];
}

export const persistSourceSync = async (
  config: SourceSyncConfig,
  bundle: SourceSyncBundle
): Promise<SourceSyncResult> => {
  const log = config.writeProgress ?? (() => {});
  assertUniqueDraftIdentities(bundle.records);
  if (
    config.vectorization === undefined &&
    (config.scope.chunkOwnerRecordTypeKeys.length > 0 ||
      config.scope.managedChunkTypeKeys.length > 0)
  ) {
    throw new Error('Configure vectorization for sources that manage text chunks.');
  }

  log('Loading stored sync state...');
  const loaded = await loadStoredSyncState(config.prisma, {
    sourceId: config.sourceId,
    scope: config.scope,
    embeddingModelKey: config.vectorization?.embeddingModelKey,
  });
  const projected = config.dryRun ? bundle.dryRunAdoption : undefined;
  const storedState = projected
    ? { ...loaded, storedRecords: [...loaded.storedRecords, ...projected.records] }
    : loaded;
  const storedRecordByIdentityKey = indexByKey(storedState.storedRecords, (record) =>
    syncRecordIdentityKey(record)
  );
  const collectionIdByKey = config.dryRun
    ? { ...projected?.collections, ...(await findCollections(config, bundle)) }
    : await ensureCollections(config, bundle);
  const recordPlanEntries = bundle.records.map<RecordPlanEntry>((draft) => {
    const identityKey = syncRecordIdentityKey(draft);
    const stored = storedRecordByIdentityKey[identityKey];
    const collectionId = resolveDraftCollectionId({
      draft,
      collectionIdByKey,
      dryRun: config.dryRun,
    });

    return {
      identityKey,
      draft,
      stored,
      collectionId,
      plan: planSyncRecordAction({
        draftContentSignature: draft.contentSignature,
        stored,
        collectionId,
      }),
    };
  });
  const rawItemDiffByType = diffRawItemsByType(bundle.rawItems, storedState);
  const versionEntries = recordPlanEntries.filter((entry) => entry.plan.needsNewVersion);
  const staleRecordCountByRecordType = countPlannedStaleRecordsByType(storedState, bundle.records);

  if (config.dryRun) {
    return buildDryRunResult({
      config,
      bundle,
      storedState,
      recordPlanEntries,
      versionEntries,
      rawItemDiffByType,
      staleRecordCountByRecordType,
      collectionIdByKey,
    });
  }

  const rawItemsToWrite = summarizeRawItemDiffs(rawItemDiffByType);
  log(`Storing raw items (${rawItemsToWrite})...`);
  const rawItemIdBySourcePathByType = await ensureRawItems(config, {
    rawItems: bundle.rawItems,
    rawItemDiffByType,
    storedState,
  });

  const createCount = recordPlanEntries.filter((entry) => entry.plan.action === 'create').length;
  const updateCount = recordPlanEntries.filter((entry) => entry.plan.action === 'update').length;
  log(
    `Applying record plan (create=${String(createCount)} update=${String(updateCount)} skip=${String(recordPlanEntries.length - createCount - updateCount)})...`
  );
  const recordIdByIdentityKey = await applyRecordPlan(config, recordPlanEntries);

  log(`Creating ${String(versionEntries.length)} record versions...`);
  const versionCreation = await createRecordVersions(config, {
    entries: versionEntries,
    recordIdByIdentityKey,
    rawItemIdBySourcePathByType,
  });
  const activeVersionByIdentityKey = buildActiveVersionByIdentityKey({
    entries: recordPlanEntries,
    recordIdByIdentityKey,
    newVersionIdByRecordId: versionCreation.newVersionIdByRecordId,
  });
  if (config.policies.accumulateRawItemLinks) {
    await accumulateRawItemLinks(
      config,
      recordPlanEntries,
      activeVersionByIdentityKey,
      rawItemIdBySourcePathByType
    );
  }
  const pendingCurrentVersionUpdates = versionEntries.map((entry) => {
    const recordId = recordIdByIdentityKey[entry.identityKey];
    const versionId =
      recordId === undefined ? undefined : versionCreation.newVersionIdByRecordId[recordId];

    if (recordId === undefined || versionId === undefined) {
      throw new Error(`Missing created sync record version for "${entry.identityKey}".`);
    }

    return {
      recordId,
      versionId,
    };
  });

  log('Computing chunk sync plan...');
  const desiredRows = await bundle.buildDesiredChunkRows({
    activeVersionByIdentityKey,
    collectionIdByKey,
  });
  const chunkSync = planChunkSync({
    ownerVersionIds: selectChunkOwnerVersionIds({
      entries: recordPlanEntries,
      activeVersionByIdentityKey,
      chunkOwnerRecordTypeKeys: config.scope.chunkOwnerRecordTypeKeys,
    }),
    desiredTuplesByVersionId: buildDesiredChunkTuplesByVersionId(desiredRows),
    storedFingerprintByVersionId: storedState.chunkFingerprintByVersionId,
    forcedRebuildVersionIds: new Set(
      pendingCurrentVersionUpdates.map((update) => update.versionId)
    ),
    chunkRefreshMode: config.chunking.chunkRefreshMode,
  });
  const rebuildOwnerVersionIdSet = new Set(chunkSync.rebuildOwnerVersionIds);
  const chunkRowsToInsert = desiredRows.filter((row) =>
    rebuildOwnerVersionIdSet.has(row.recordVersionId)
  );

  log(
    `Rebuilding chunks for ${String(chunkSync.rebuildOwnerVersionIds.length)} owners (${String(chunkRowsToInsert.length)} chunks; ${String(chunkSync.keptOwnerVersionIds.length)} owners kept)...`
  );
  const chunkWriteResult = await applyChunkRebuild(config, {
    rebuildOwnerVersionIds: chunkSync.rebuildOwnerVersionIds,
    rows: chunkRowsToInsert,
  });

  const healChunkIdsByVersionId = selectHealChunkIds({
    keptOwnerVersionIds: chunkSync.keptOwnerVersionIds,
    chunkIdsMissingEmbeddingByVersionId: storedState.chunkIdsMissingEmbeddingByVersionId,
  });
  const healChunkIds = Object.values(healChunkIdsByVersionId).flatMap((ids) => ids ?? []);
  const healedEmbeddingCount =
    healChunkIds.length === 0
      ? 0
      : await healChunkEmbeddings(config, { chunkIds: healChunkIds });

  log(`Reconciling ${String(bundle.relations.length)} relations...`);
  const relationDiff = diffDesiredRelations({
    relationDrafts: bundle.relations,
    recordIdByIdentityKey,
    storedRecordIdByIdentityKey: buildStoredRecordIdByIdentityKey(storedState),
    storedRelations: storedState.storedRelations,
    reconciliationPolicy: config.policies.relationReconciliation,
    unresolvedPolicy: config.policies.unresolvedRelations,
  });
  await applyRelationDiff(config, relationDiff);

  log(`Persisting ${String(bundle.mediaAssets.length)} media asset references...`);
  const mediaAssetResult = await persistMediaAssets(config, {
    bundle,
    activeVersionByIdentityKey,
  });

  log(`Activating ${pendingCurrentVersionUpdates.length} record versions...`);
  await activateRecordCurrentVersions(config.prisma, pendingCurrentVersionUpdates, log);
  await deleteManagedChunksForVersionIds(config, versionCreation.supersededVersionIds);

  const staleRecordCount =
    config.policies.staleRecords === 'soft-delete'
      ? await softDeleteStaleRecords(config, bundle.records)
      : 0;

  return {
    syncPlan: {
      chunkRefreshMode: config.chunking.chunkRefreshMode,
      createdRecordCount: createCount,
      updatedRecordCount: updateCount,
      unchangedRecordCount: recordPlanEntries.length - createCount - updateCount,
      restoredRecordCount: recordPlanEntries.filter(
        (entry) => entry.plan.isRestore && entry.plan.action !== 'skip'
      ).length,
      newVersionCount: pendingCurrentVersionUpdates.length,
      supersededVersionCount: versionCreation.supersededVersionIds.length,
      chunkRebuildOwnerCount: chunkSync.rebuildOwnerVersionIds.length,
      chunkKeptOwnerCount: chunkSync.keptOwnerVersionIds.length,
      chunkRowsWrittenCount: chunkWriteResult.chunkCount,
      chunkRowsWrittenCountByChunkType: countByKey(chunkRowsToInsert, (row) => row.chunkTypeKey),
      embeddingHealOwnerCount: Object.keys(healChunkIdsByVersionId).length,
      embeddingHealChunkCount: healedEmbeddingCount,
      relationUpsertCount: relationDiff.desiredRows.length,
      relationDeleteCount: relationDiff.staleRelationIds.length,
      rawItemsByType: buildRawItemTypeMetrics(rawItemDiffByType),
      staleRecordCountByRecordType,
      staleRecordCount,
    },
    chunkCount: chunkWriteResult.chunkCount,
    embeddingCount: chunkWriteResult.embeddingCount + healedEmbeddingCount,
    createdOrUpdatedVersionCount: pendingCurrentVersionUpdates.length,
    mediaAssetCount: mediaAssetResult.mediaAssetCount,
    collectionIdByKey,
    recordIdByIdentityKey,
    changedRecordIdentityKeys: recordPlanEntries
      .filter((entry) => entry.plan.action !== 'skip')
      .map((entry) => entry.identityKey),
    createdRecordIdentityKeys: recordPlanEntries
      .filter((entry) => entry.plan.action === 'create')
      .map((entry) => entry.identityKey),
  };
};

const assertUniqueDraftIdentities = (drafts: readonly SyncRecordDraft[]): void => {
  const seen = new Set<string>();

  drafts.forEach((draft) => {
    const identityKey = syncRecordIdentityKey(draft);

    if (seen.has(identityKey)) {
      throw new Error(`Duplicate sync record draft identity "${identityKey}".`);
    }

    seen.add(identityKey);
  });
};

const resolveDraftCollectionId = (input: {
  readonly draft: SyncRecordDraft;
  readonly collectionIdByKey: Readonly<Record<string, string | undefined>>;
  readonly dryRun: boolean;
}): string | null => {
  if (input.draft.collectionKey === undefined) {
    return null;
  }

  const collectionId = input.collectionIdByKey[input.draft.collectionKey];

  if (collectionId === undefined) {
    if (input.dryRun) {
      return null;
    }

    throw new Error(
      `Missing ensured collection for sync record collection key "${input.draft.collectionKey}".`
    );
  }

  return collectionId;
};

const findCollections = async (
  config: SourceSyncConfig,
  bundle: SourceSyncBundle
): Promise<Readonly<Record<string, string | undefined>>> =>
  bundle.collections.reduce<Promise<Readonly<Record<string, string | undefined>>>>(
    async (promise, draft) => {
      const accumulator = await promise;
      const collection = await config.prisma.collection.findUnique({
        where: {
          sourceId_collectionTypeKey_externalId: {
            sourceId: config.sourceId,
            collectionTypeKey: draft.collectionTypeKey,
            externalId: draft.externalId,
          },
        },
        select: {
          id: true,
        },
      });

      return collection === null
        ? accumulator
        : {
            ...accumulator,
            [draft.collectionKey]: collection.id,
          };
    },
    Promise.resolve({})
  );

const ensureCollections = async (
  config: SourceSyncConfig,
  bundle: SourceSyncBundle
): Promise<Readonly<Record<string, string | undefined>>> =>
  bundle.collections.reduce<Promise<Readonly<Record<string, string | undefined>>>>(
    async (promise, draft) => {
      const accumulator = await promise;
      const collection = await config.prisma.collection.upsert({
        where: {
          sourceId_collectionTypeKey_externalId: {
            sourceId: config.sourceId,
            collectionTypeKey: draft.collectionTypeKey,
            externalId: draft.externalId,
          },
        },
        update: {
          externalPath: draft.externalPath,
          title: draft.title,
          isPending: draft.isPending,
          isStillParticipant: draft.isStillParticipant,
          deletedAt: null,
          metadata: draft.metadata as Prisma.InputJsonValue,
        },
        create: {
          sourceId: config.sourceId,
          collectionTypeKey: draft.collectionTypeKey,
          externalId: draft.externalId,
          externalPath: draft.externalPath,
          title: draft.title,
          isPending: draft.isPending,
          isStillParticipant: draft.isStillParticipant,
          metadata: draft.metadata as Prisma.InputJsonValue,
        },
        select: {
          id: true,
        },
      });

      return {
        ...accumulator,
        [draft.collectionKey]: collection.id,
      };
    },
    Promise.resolve({})
  );

const diffRawItemsByType = (
  rawItems: readonly SyncRawItemDraft[],
  storedState: SyncStoredState
): Readonly<Record<string, SyncRawItemDiff>> => {
  const itemsByType = groupByKey(rawItems, (item) => item.rawTypeKey);

  return Object.fromEntries(
    Object.entries(itemsByType).map(([rawTypeKey, items]) => [
      rawTypeKey,
      diffRawItemsAgainstStored({
        items: items ?? [],
        latestBySourcePath: storedState.latestRawItemBySourcePathByType[rawTypeKey] ?? {},
      }),
    ])
  );
};

const summarizeRawItemDiffs = (
  rawItemDiffByType: Readonly<Record<string, SyncRawItemDiff>>
): string =>
  Object.entries(rawItemDiffByType)
    .map(
      ([rawTypeKey, diff]) =>
        `${rawTypeKey}: new=${String(diff.newPaths.length)} changed=${String(diff.changedPaths.length)} unchanged=${String(diff.unchangedPaths.length)}`
    )
    .join('; ') || 'none';

const buildRawItemTypeMetrics = (
  rawItemDiffByType: Readonly<Record<string, SyncRawItemDiff>>
): SyncPlanMetrics['rawItemsByType'] =>
  Object.fromEntries(
    Object.entries(rawItemDiffByType).map(([rawTypeKey, diff]) => [
      rawTypeKey,
      {
        newCount: diff.newPaths.length,
        changedCount: diff.changedPaths.length,
        unchangedCount: diff.unchangedPaths.length,
        writtenCount: diff.newPaths.length + diff.changedPaths.length,
      },
    ])
  );

const ensureRawItems = async (
  config: SourceSyncConfig,
  input: {
    readonly rawItems: readonly SyncRawItemDraft[];
    readonly rawItemDiffByType: Readonly<Record<string, SyncRawItemDiff>>;
    readonly storedState: SyncStoredState;
  }
): Promise<Readonly<Record<string, Readonly<Record<string, string | undefined>> | undefined>>> => {
  const itemsByType = groupByKey(input.rawItems, (item) => item.rawTypeKey);

  return Object.keys(itemsByType).reduce<
    Promise<Readonly<Record<string, Readonly<Record<string, string | undefined>> | undefined>>>
  >(async (promise, rawTypeKey) => {
    const accumulator = await promise;
    const diff = input.rawItemDiffByType[rawTypeKey];
    const items = itemsByType[rawTypeKey] ?? [];
    const pathsToStore = new Set([...diff.newPaths, ...diff.changedPaths]);
    const itemsToStore = items.filter((item) => pathsToStore.has(item.sourcePath));
    const rows = itemsToStore.map((item) => ({
      sourceId: config.sourceId,
      importBatchId: config.importBatchId,
      rawTypeKey: item.rawTypeKey,
      sourcePath: item.sourcePath,
      externalId: item.externalId,
      sourceTimestamp: item.sourceTimestamp,
      timezoneOffsetMinutes: item.timezoneOffsetMinutes,
      payloadJson: item.payloadJson as Prisma.InputJsonValue | undefined,
      textPayload: item.textPayload,
      filePath: item.filePath,
      mimeType: item.mimeType,
      fileSizeBytes: item.fileSizeBytes,
      sha256: item.sha256,
      metadata: item.metadata as Prisma.InputJsonValue,
    }));

    const latestByPath = input.storedState.latestRawItemBySourcePathByType[rawTypeKey] ?? {};
    const idByPath = new Map<string, string>();

    Object.entries(latestByPath).forEach(([sourcePath, ref]) => {
      if (ref !== undefined) {
        idByPath.set(sourcePath, ref.rawItemId);
      }
    });
    await forEachBatch(rows, config.batchSize, async (batch) => {
      await config.prisma.rawItem.createMany({ data: [...batch], skipDuplicates: true });
      const storedRows = await config.prisma.rawItem.findMany({
        where: {
          importBatchId: config.importBatchId,
          rawTypeKey,
          sourcePath: { in: batch.map((item) => item.sourcePath) },
        },
        select: { id: true, sourcePath: true },
      });
      storedRows.forEach((row) => idByPath.set(row.sourcePath, row.id));
    });

    return {
      ...accumulator,
      [rawTypeKey]: Object.fromEntries(idByPath),
    };
  }, Promise.resolve({}));
};

const applyRecordPlan = async (
  config: SourceSyncConfig,
  entries: readonly RecordPlanEntry[]
): Promise<Readonly<Record<string, string | undefined>>> => {
  const createEntries = entries.filter((entry) => entry.plan.action === 'create');
  const createRows = createEntries.map((entry) => ({
    id: randomUUID(),
    sourceId: config.sourceId,
    collectionId: entry.collectionId,
    recordTypeKey: entry.draft.recordTypeKey,
    modality: entry.draft.modality,
    externalId: entry.draft.externalId,
    authorPersonId: entry.draft.authorPersonId,
    authorIdentityId: entry.draft.authorIdentityId,
    occurredAt: entry.draft.occurredAt,
    sourceOrderKey: entry.draft.sourceOrderKey,
    metadata: entry.draft.metadata as Prisma.InputJsonValue,
  }));

  await forEachBatch(createRows, config.batchSize, async (batch) => {
    await config.prisma.record.createMany({ data: [...batch] });
  });

  const updateEntries = entries.filter((entry) => entry.plan.action === 'update');

  await updateEntries.reduce<Promise<void>>(async (promise, entry) => {
    await promise;

    const recordId = entry.stored?.recordId;

    if (recordId === undefined) {
      throw new Error(`Missing stored sync record for planned update "${entry.identityKey}".`);
    }

    const preserveStoredAuthor =
      entry.draft.authorContinuity === 'prefer-stored' &&
      entry.stored?.authorPersonId != null;

    await config.prisma.record.update({
      where: {
        id: recordId,
      },
      data: {
        collectionId: entry.collectionId,
        modality: entry.draft.modality,
        authorPersonId: preserveStoredAuthor ? undefined : entry.draft.authorPersonId,
        authorIdentityId: preserveStoredAuthor ? undefined : entry.draft.authorIdentityId,
        occurredAt: entry.draft.occurredAt,
        sourceOrderKey: entry.draft.sourceOrderKey,
        metadata: entry.draft.metadata as Prisma.InputJsonValue,
        deletedAt: null,
      },
    });
  }, Promise.resolve());

  const idByIdentityKey = new Map<string, string>();

  createEntries.forEach((entry, index) => {
    idByIdentityKey.set(entry.identityKey, createRows[index].id);
  });
  entries.forEach((entry) => {
    if (entry.stored !== undefined) {
      idByIdentityKey.set(entry.identityKey, entry.stored.recordId);
    }
  });

  return Object.fromEntries(idByIdentityKey);
};

const createRecordVersions = async (
  config: SourceSyncConfig,
  input: {
    readonly entries: readonly RecordPlanEntry[];
    readonly recordIdByIdentityKey: Readonly<Record<string, string | undefined>>;
    readonly rawItemIdBySourcePathByType: Readonly<
      Record<string, Readonly<Record<string, string | undefined>> | undefined>
    >;
  }
): Promise<RecordVersionCreationResult> => {
  if (input.entries.length === 0) {
    return {
      newVersionIdByRecordId: {},
      supersededVersionIds: [],
    };
  }

  const entryRecords = input.entries.map((entry) => {
    const recordId = input.recordIdByIdentityKey[entry.identityKey];

    if (recordId === undefined) {
      throw new Error(`Missing sync record id for version creation "${entry.identityKey}".`);
    }

    return {
      entry,
      recordId,
    };
  });
  const previousVersions = await loadLatestVersionNumbers(config, entryRecords);
  const reusableVersions = new Map(
    entryRecords.flatMap(({ entry, recordId }) => {
      const latest = previousVersions.get(recordId);
      // A failed first import can have durable versions and raw links before its chunks are ready.
      return entry.stored?.currentVersionId === null &&
        latest?.failed &&
        latest.signature === entry.draft.contentSignature
        ? [[recordId, latest.id] as const]
        : [];
    })
  );
  const versionRows = entryRecords.map((item) => ({
    id: reusableVersions.get(item.recordId) ?? randomUUID(),
    recordId: item.recordId,
    version: (previousVersions.get(item.recordId)?.version ?? 0) + 1,
    ingestionRunId: config.ingestionRunId,
    title: item.entry.draft.version.title,
    bodyText: item.entry.draft.version.bodyText,
    languageCode: item.entry.draft.version.languageCode,
    startAt: item.entry.draft.version.startAt,
    endAt: item.entry.draft.version.endAt,
    durationMs: item.entry.draft.version.durationMs,
    localTimezone: item.entry.draft.version.localTimezone,
    localUtcOffsetMinutes: item.entry.draft.version.localUtcOffsetMinutes,
    metadata: {
      ...item.entry.draft.version.metadata,
      [resolveSignatureMetadataKey(config, item.entry.draft.recordTypeKey)]:
        item.entry.draft.contentSignature,
    } as Prisma.InputJsonValue,
  }));

  const newVersions = versionRows.filter((row) => !reusableVersions.has(row.recordId));
  await forEachBatch(newVersions, config.batchSize, async (batch) => {
    await config.prisma.recordVersion.createMany({ data: [...batch] });
  });

  await forEachBatch([...reusableVersions.values()], config.batchSize, async (batch) => {
    await config.prisma.recordVersion.updateMany({
      where: { id: { in: [...batch] } },
      data: { ingestionRunId: config.ingestionRunId },
    });
  });

  const locations = entryRecords.flatMap(({ entry }, index) =>
    (entry.draft.version.locations ?? []).map((location, sequence) => ({
      recordVersionId: versionRows[index].id,
      sequence,
      ...location,
    }))
  );
  await forEachBatch(locations, config.batchSize, async (batch) => {
    // Send the batch as text so the Prisma JSON protocol cannot round double-precision coordinates.
    const payload = JSON.stringify(batch);
    await config.prisma.$executeRaw`
      INSERT INTO record_locations (id, record_version_id, sequence, latitude, longitude, captured_at)
      SELECT gen_random_uuid(), p."recordVersionId", p.sequence, p.latitude, p.longitude, p."capturedAt"
      FROM jsonb_to_recordset(${payload}::jsonb) AS p(
        "recordVersionId" uuid, sequence integer, latitude double precision,
        longitude double precision, "capturedAt" timestamptz
      )
      ON CONFLICT (record_version_id, sequence) DO NOTHING
    `;
  });

  const rawLinks = entryRecords.flatMap(({ entry }, index) =>
    resolveRawItemLinks(entry, versionRows[index].id, input.rawItemIdBySourcePathByType)
  );
  await forEachBatch(rawLinks, config.batchSize, async (batch) => {
    await config.prisma.recordVersionRawItem.createMany({ data: [...batch], skipDuplicates: true });
  });

  const newVersionIdByRecordId = new Map<string, string>();

  entryRecords.forEach((item, index) => {
    newVersionIdByRecordId.set(item.recordId, versionRows[index].id);
  });

  return {
    newVersionIdByRecordId: Object.fromEntries(newVersionIdByRecordId),
    supersededVersionIds: uniqueStrings(
      entryRecords.flatMap((item) =>
        item.entry.stored?.currentVersionId == null ? [] : [item.entry.stored.currentVersionId]
      )
    ),
  };
};

interface LatestVersion {
  readonly record_id: string;
  readonly id: string;
  readonly version: number;
  readonly signature: string | null;
  readonly failed: boolean;
}

const loadLatestVersionNumbers = async (
  config: SourceSyncConfig,
  records: readonly { readonly recordId: string; readonly entry: RecordPlanEntry }[]
): Promise<ReadonlyMap<string, LatestVersion>> => {
  const existing = records.filter(({ entry }) => entry.stored !== undefined);
  const versions = new Map<string, LatestVersion>();
  // Grouping unbounded id lists exceeds PostgreSQL's maximum bind parameter count.
  await splitIntoBatches(existing, config.batchSize).reduce<Promise<void>>(
    async (previous, batch) => {
      await previous;
      const keys = batch.map(({ recordId, entry }) => ({
        id: recordId,
        signature_key: resolveSignatureMetadataKey(config, entry.draft.recordTypeKey),
      }));
      const latest = await config.prisma.$queryRaw<LatestVersion[]>`
      SELECT v.record_id, v.id, v.version, v.metadata ->> k.signature_key AS signature,
             COALESCE(ir.status = 'FAILED', false) AS failed
      FROM jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS k(id uuid, signature_key text)
      CROSS JOIN LATERAL (
        SELECT record_id, id, version, metadata, ingestion_run_id FROM record_versions
        WHERE record_id = k.id ORDER BY version DESC LIMIT 1
      ) v
      LEFT JOIN ingestion_runs ir ON ir.id = v.ingestion_run_id
    `;
      latest.forEach((row) => {
        versions.set(row.record_id, row);
      });
    },
    Promise.resolve()
  );
  return versions;
};

type RawItemIdsByPath = Readonly<
  Record<string, Readonly<Record<string, string | undefined>> | undefined>
>;

const resolveRawItemLinks = (
  entry: RecordPlanEntry,
  recordVersionId: string,
  ids: RawItemIdsByPath
) =>
  entry.draft.rawItemLinks.map((link) => {
    const rawItemId = ids[link.rawTypeKey]?.[link.sourcePath];
    if (rawItemId === undefined) {
      throw new Error(
        `Missing raw item for sync record version link "${link.rawTypeKey}:${link.sourcePath}" of "${entry.identityKey}".`
      );
    }
    return { recordVersionId, rawItemId, derivationTypeKey: link.derivationTypeKey };
  });

const accumulateRawItemLinks = async (
  config: SourceSyncConfig,
  entries: readonly RecordPlanEntry[],
  activeVersions: Readonly<Record<string, SyncActiveVersionRef | undefined>>,
  rawItemIds: RawItemIdsByPath
): Promise<void> => {
  await forEachBatch(entries, config.batchSize, async (batch) => {
    const keptLinks = batch.flatMap((entry) => {
      const versionId = entry.stored?.currentVersionId;
      return versionId && !entry.plan.needsNewVersion
        ? resolveRawItemLinks(entry, versionId, rawItemIds)
        : [];
    });
    const replacements = new Map(
      batch.flatMap((entry) => {
        const prior = entry.stored?.currentVersionId;
        const current = activeVersions[entry.identityKey]?.versionId;
        return prior && current && prior !== current ? [[prior, current] as const] : [];
      })
    );
    const priorLinks =
      replacements.size === 0
        ? []
        : await config.prisma.recordVersionRawItem.findMany({
            where: { recordVersionId: { in: [...replacements.keys()] } },
            select: { recordVersionId: true, rawItemId: true, derivationTypeKey: true },
          });
    const inheritedLinks = priorLinks.map((link) => ({
      ...link,
      recordVersionId: replacements.get(link.recordVersionId) as string,
    }));
    await forEachBatch([...keptLinks, ...inheritedLinks], config.batchSize, async (links) => {
      await config.prisma.recordVersionRawItem.createMany({
        data: [...links],
        skipDuplicates: true,
      });
    });
  });
};

const resolveSignatureMetadataKey = (config: SourceSyncConfig, recordTypeKey: string): string =>
  config.scope.signatureMetadataKeyByRecordTypeKey?.[recordTypeKey] ?? 'content_signature_v1';

const buildActiveVersionByIdentityKey = (input: {
  readonly entries: readonly RecordPlanEntry[];
  readonly recordIdByIdentityKey: Readonly<Record<string, string | undefined>>;
  readonly newVersionIdByRecordId: Readonly<Record<string, string | undefined>>;
}): Readonly<Record<string, SyncActiveVersionRef | undefined>> => {
  const byIdentityKey = new Map<string, SyncActiveVersionRef>();

  input.entries.forEach((entry) => {
    const recordId = input.recordIdByIdentityKey[entry.identityKey];
    const versionId =
      (recordId === undefined ? undefined : input.newVersionIdByRecordId[recordId]) ??
      entry.stored?.currentVersionId ??
      undefined;

    if (versionId === undefined) {
      throw new Error(`Unable to resolve active sync record version for "${entry.identityKey}".`);
    }

    byIdentityKey.set(entry.identityKey, { versionId });
  });

  return Object.fromEntries(byIdentityKey);
};

const selectChunkOwnerVersionIds = (input: {
  readonly entries: readonly RecordPlanEntry[];
  readonly activeVersionByIdentityKey: Readonly<Record<string, SyncActiveVersionRef | undefined>>;
  readonly chunkOwnerRecordTypeKeys: readonly string[];
}): readonly string[] => {
  const ownerTypeKeySet = new Set(input.chunkOwnerRecordTypeKeys);

  return uniqueStrings(
    input.entries
      .filter((entry) => ownerTypeKeySet.has(entry.draft.recordTypeKey))
      .flatMap((entry) => {
        const version = input.activeVersionByIdentityKey[entry.identityKey];

        return version === undefined ? [] : [version.versionId];
      })
  );
};

const buildDesiredChunkTuplesByVersionId = (
  rows: readonly SyncChunkRowDraft[]
): Readonly<Record<string, readonly SyncChunkTuple[] | undefined>> => {
  const tuples = rows.map<SyncChunkTuple>((row) => ({
    recordVersionId: row.recordVersionId,
    chunkTypeKey: row.chunkTypeKey,
    profileKey: row.profileKey,
    chunkIndex: row.chunkIndex,
    chunkingVersion: row.chunkingVersion,
    textMd5: md5Hex(row.text),
  }));

  return groupByKey(tuples, (tuple) => tuple.recordVersionId);
};

const selectHealChunkIds = (input: {
  readonly keptOwnerVersionIds: readonly string[];
  readonly chunkIdsMissingEmbeddingByVersionId: Readonly<
    Record<string, readonly string[] | undefined>
  >;
}): Readonly<Record<string, readonly string[] | undefined>> => {
  const byVersionId = new Map<string, readonly string[]>();

  input.keptOwnerVersionIds.forEach((versionId) => {
    const chunkIds = input.chunkIdsMissingEmbeddingByVersionId[versionId] ?? [];

    if (chunkIds.length > 0) {
      byVersionId.set(versionId, chunkIds);
    }
  });

  return Object.fromEntries(byVersionId);
};

const applyChunkRebuild = async (
  config: SourceSyncConfig,
  input: {
    readonly rebuildOwnerVersionIds: readonly string[];
    readonly rows: readonly SyncChunkRowDraft[];
  }
): Promise<{
  readonly chunkCount: number;
  readonly embeddingCount: number;
}> => {
  if (input.rebuildOwnerVersionIds.length === 0) {
    return {
      chunkCount: 0,
      embeddingCount: 0,
    };
  }

  if (config.vectorization === undefined)
    throw new Error('Missing chunk vectorization configuration.');
  const vectorization = config.vectorization;
  const textChunkRows = input.rows.map((row) => ({
    id: row.id,
    recordVersionId: row.recordVersionId,
    chunkTypeKey: row.chunkTypeKey,
    profileKey: row.profileKey,
    chunkingVersion: row.chunkingVersion,
    chunkIndex: row.chunkIndex,
    windowGroupKey: row.windowGroupKey ?? null,
    windowGroupOrder: row.windowGroupOrder ?? null,
    text: row.text,
    tokenCount: row.tokenCount,
    charStart: row.charStart,
    charEnd: row.charEnd,
    startMs: toNullableBigInt(row.startMs),
    endMs: toNullableBigInt(row.endMs),
    metadata: {
      ...row.metadata,
      chunking_version: row.chunkingVersion,
      token_counter_key: config.chunking.tokenCounterKey,
    } as Prisma.InputJsonValue,
  }));
  const textChunkSourceRows = input.rows.flatMap((row) =>
    row.sources.map((source) => ({
      id: randomUUID(),
      textChunkId: row.id,
      sourceRecordVersionId: source.sourceRecordVersionId,
      sourceUnitKey: source.sourceUnitKey,
      sourceUnitIndex: source.sourceUnitIndex,
      charStart: source.charStart ?? null,
      charEnd: source.charEnd ?? null,
      startMs: toNullableBigInt(source.startMs),
      endMs: toNullableBigInt(source.endMs),
      metadata: (source.metadata ?? {}) as Prisma.InputJsonValue,
    }))
  );
  const copies = await reusableEmbeddings(config, input.rows);
  const copied = new Set(copies.map((c) => c.chunk));
  const pending = input.rows.filter((r) => !copied.has(r.id));
  const vectors =
    pending.length === 0
      ? undefined
      : await vectorizeWithProgress({
          texts: pending.map((row) => row.text),
          vectorizationService: vectorization.service,
          writeProgress: config.writeProgress,
          label: 'Vectorizing chunks',
        });
  const embeddingRows: readonly ChunkEmbeddingInsertRow[] =
    vectors === undefined
      ? []
      : pending.map((row, index) => ({
          id: randomUUID(),
          textChunkId: row.id,
          modelKey: vectors.modelKey,
          dimensions: vectors.dimensions,
          chunkTypeKey: row.chunkTypeKey,
          profileKey: row.profileKey,
          values: vectors.vectors[index],
          metadata: {
            vectorization_version: vectorization.vectorizationVersion,
            normalize_vectors: vectorization.service.config.normalizeVectors,
            provider_key: vectors.providerKey,
            backend_type: vectors.backendType,
            chunk_type_key: row.chunkTypeKey,
            profile_key: row.profileKey,
          },
        }));

  await config.prisma.$transaction(
    async (transaction) => {
      await splitIntoBatches(input.rebuildOwnerVersionIds, config.batchSize).reduce<Promise<void>>(
        async (promise, batch) => {
          await promise;

          if (batch.length === 0) {
            return;
          }

          await transaction.textChunk.deleteMany({
            where: {
              recordVersionId: {
                in: [...batch],
              },
              chunkTypeKey: {
                in: [...config.scope.managedChunkTypeKeys],
              },
            },
          });
        },
        Promise.resolve()
      );

      await forEachBatch(textChunkRows, config.batchSize, async (batch) => {
        await transaction.textChunk.createMany({ data: [...batch] });
      });
      await forEachBatch(textChunkSourceRows, config.batchSize, async (batch) => {
        await transaction.textChunkSource.createMany({ data: [...batch] });
      });

      await persistChunkEmbeddings(transaction, embeddingRows, config.batchSize);
      await copyEmbeddings(transaction, copies, config.batchSize);
    },
    {
      timeout: SYNC_CHUNK_PERSIST_TRANSACTION_TIMEOUT_MS,
      maxWait: SYNC_CHUNK_PERSIST_TRANSACTION_MAX_WAIT_MS,
    }
  );

  return {
    chunkCount: textChunkRows.length,
    embeddingCount: embeddingRows.length + copies.length,
  };
};

const healChunkEmbeddings = async (
  config: SourceSyncConfig,
  input: {
    readonly chunkIds: readonly string[];
  }
): Promise<number> => {
  const vectorization = config.vectorization;
  if (vectorization === undefined) throw new Error('Missing chunk vectorization configuration.');
  const chunks = await config.prisma.textChunk.findMany({
    where: {
      id: {
        in: [...input.chunkIds],
      },
    },
    select: {
      id: true,
      chunkTypeKey: true,
      profileKey: true,
      text: true,
    },
  });

  if (chunks.length === 0) {
    return 0;
  }

  const vectors = await vectorizeWithProgress({
    texts: chunks.map((chunk) => chunk.text),
    vectorizationService: vectorization.service,
    writeProgress: config.writeProgress,
    label: 'Healing chunk embeddings',
  });
  const embeddingRows: readonly ChunkEmbeddingInsertRow[] = chunks.map((chunk, index) => ({
    id: randomUUID(),
    textChunkId: chunk.id,
    modelKey: vectors.modelKey,
    dimensions: vectors.dimensions,
    chunkTypeKey: chunk.chunkTypeKey,
    profileKey: chunk.profileKey,
    values: vectors.vectors[index],
    metadata: {
      vectorization_version: vectorization.vectorizationVersion,
      provider_key: vectors.providerKey,
      backend_type: vectors.backendType,
      chunk_type_key: chunk.chunkTypeKey,
      profile_key: chunk.profileKey,
      embedding_heal: true,
      normalize_vectors: vectorization.service.config.normalizeVectors,
    },
  }));

  await persistChunkEmbeddings(config.prisma, embeddingRows, config.batchSize);

  return embeddingRows.length;
};

const vectorizeWithProgress = async (input: {
  readonly texts: readonly string[];
  readonly vectorizationService: VectorizationService;
  readonly writeProgress?: (message: string) => void;
  readonly label: string;
}): Promise<{
  readonly vectors: readonly (readonly number[])[];
  readonly modelKey: string;
  readonly dimensions: number;
  readonly providerKey: string;
  readonly backendType: string;
}> => {
  const chunkLog = input.writeProgress ?? (() => {});
  const startMs = performance.now();
  let mutatingLastProgressLogMs = 0;
  // Progress throttling needs a small mutable timestamp across provider callbacks.
  const result = await input.vectorizationService.vectorize({
    inputKind: 'document',
    texts: input.texts,
    onProgress: (completed, total) => {
      const nowMs = performance.now();

      if (nowMs - mutatingLastProgressLogMs < 10_000 && completed < total) {
        return;
      }

      mutatingLastProgressLogMs = nowMs;
      const elapsedMs = nowMs - startMs;
      const percent = ((completed / total) * 100).toFixed(1);
      const rate = completed > 0 ? (completed / elapsedMs) * 1000 : 0;
      const remainingEstimate = rate > 0 ? (total - completed) / rate : 0;
      chunkLog(
        `  ${input.label}: ${String(completed)}/${String(total)} (${percent}%) - ${rate.toFixed(1)} emb/s - ~${formatSeconds(remainingEstimate * 1000)} remaining`
      );
    },
  });

  return result;
};

const applyRelationDiff = async (
  config: SourceSyncConfig,
  diff: SyncRelationDiff
): Promise<void> => {
  await upsertRelationsInBatches(config.prisma, diff.desiredRows, config.batchSize);

  await splitIntoBatches(diff.staleRelationIds, config.batchSize).reduce<Promise<void>>(
    async (promise, batch) => {
      await promise;

      if (batch.length === 0) {
        return;
      }

      await config.prisma.recordRelation.deleteMany({
        where: {
          id: {
            in: [...batch],
          },
        },
      });
    },
    Promise.resolve()
  );
};

const upsertRelationsInBatches = async (
  prisma: Prisma.TransactionClient,
  rows: readonly SyncDesiredRelationRow[],
  batchSize: number
): Promise<void> => {
  const batches = splitIntoBatches(rows, batchSize);

  await batches.reduce<Promise<void>>(async (promise, batch) => {
    await promise;

    if (batch.length === 0) {
      return;
    }

    const payload = JSON.stringify(
      batch.map((row) => ({
        id: randomUUID(),
        from_record_id: row.fromRecordId,
        to_record_id: row.toRecordId,
        relation_type_key: row.relationTypeKey,
        metadata: row.metadata,
      }))
    );

    await prisma.$executeRawUnsafe(
      `
        INSERT INTO record_relations (
          id,
          from_record_id,
          to_record_id,
          relation_type_key,
          metadata,
          created_at
        )
        SELECT
          row.id::uuid,
          row.from_record_id::uuid,
          row.to_record_id::uuid,
          row.relation_type_key,
          row.metadata,
          NOW()
        FROM jsonb_to_recordset($1::jsonb) AS row(
          id text,
          from_record_id text,
          to_record_id text,
          relation_type_key text,
          metadata jsonb
        )
        ON CONFLICT (from_record_id, to_record_id, relation_type_key)
        DO UPDATE SET metadata = EXCLUDED.metadata
        WHERE record_relations.metadata IS DISTINCT FROM EXCLUDED.metadata
      `,
      payload
    );
  }, Promise.resolve());
};

const persistMediaAssets = async (
  config: SourceSyncConfig,
  input: {
    readonly bundle: SourceSyncBundle;
    readonly activeVersionByIdentityKey: Readonly<
      Record<string, SyncActiveVersionRef | undefined>
    >;
  }
): Promise<{
  readonly mediaAssetCount: number;
}> => {
  const assets = input.bundle.mediaAssets;

  if (assets.length === 0 && input.bundle.versionAssetLinks.length === 0) {
    return {
      mediaAssetCount: 0,
    };
  }

  const existingAssets =
    assets.length === 0
      ? []
      : await config.prisma.mediaAsset.findMany({
          where: {
            sourceId: config.sourceId,
            storagePath: {
              in: assets.map((asset) => asset.storagePath),
            },
          },
          select: {
            storagePath: true,
            sha256: true,
            deletedAt: true,
          },
        });
  const existingAssetByPath = indexByKey(existingAssets, (asset) => asset.storagePath);
  const assetsToUpsert = assets.filter((asset) => {
    const existing = existingAssetByPath[asset.storagePath];

    return (
      existing === undefined || existing.sha256 !== asset.sha256 || existing.deletedAt !== null
    );
  });

  await assetsToUpsert.reduce<Promise<void>>(async (promise, asset) => {
    await promise;

    const row = {
      sourceId: config.sourceId,
      externalId: asset.externalId,
      modality: asset.modality,
      mimeType: asset.mimeType,
      storagePath: asset.storagePath,
      sha256: asset.sha256,
      fileSizeBytes: asset.fileSizeBytes,
      durationMs: asset.durationMs,
      width: asset.width,
      height: asset.height,
      metadata: asset.metadata as Prisma.InputJsonValue,
    };

    await config.prisma.mediaAsset.upsert({
      where: {
        sourceId_storagePath: {
          sourceId: row.sourceId,
          storagePath: row.storagePath,
        },
      },
      update: {
        externalId: row.externalId,
        modality: row.modality,
        mimeType: row.mimeType,
        sha256: row.sha256,
        fileSizeBytes: row.fileSizeBytes,
        durationMs: row.durationMs,
        width: row.width,
        height: row.height,
        metadata: row.metadata,
        deletedAt: null,
      },
      create: row,
    });
  }, Promise.resolve());

  const mediaAssets =
    assets.length === 0
      ? []
      : await config.prisma.mediaAsset.findMany({
          where: {
            sourceId: config.sourceId,
            storagePath: {
              in: assets.map((asset) => asset.storagePath),
            },
          },
          select: {
            id: true,
            storagePath: true,
          },
        });
  const mediaAssetIdByPath = new Map(mediaAssets.map((asset) => [asset.storagePath, asset.id]));
  const versionAssetRows = input.bundle.versionAssetLinks.flatMap((link) => {
    const ownerVersion =
      input.activeVersionByIdentityKey[
        syncRecordIdentityKey({
          recordTypeKey: link.ownerRecordTypeKey,
          externalId: link.ownerExternalId,
        })
      ];
    const mediaAssetId = mediaAssetIdByPath.get(link.storagePath);

    if (ownerVersion === undefined || mediaAssetId === undefined) {
      return [];
    }

    return [
      {
        recordVersionId: ownerVersion.versionId,
        mediaAssetId,
        roleKey: link.roleKey,
        sortOrder: link.sortOrder,
        metadata: link.metadata as Prisma.InputJsonValue,
      },
    ];
  });

  await forEachBatch(versionAssetRows, config.batchSize, async (batch) => {
    const insert = config.prisma.recordVersionAsset.createMany({
      data: [...batch],
      skipDuplicates: true,
    });
    const singleAssets = batch.filter((row) =>
      config.policies.singleAssetRoleKeys?.includes(row.roleKey)
    );
    if (!singleAssets.length) {
      await insert;
      return;
    }
    const removeStale = config.prisma.recordVersionAsset.deleteMany({
      where: {
        OR: singleAssets.map(({ recordVersionId, roleKey, mediaAssetId }) => ({
          recordVersionId,
          roleKey,
          mediaAssetId: { not: mediaAssetId },
        })),
      },
    });
    if ('$transaction' in config.prisma) {
      await config.prisma.$transaction([insert, removeStale]);
    } else {
      await insert;
      await removeStale;
    }
  });

  return {
    mediaAssetCount: mediaAssets.length,
  };
};

const activateRecordCurrentVersions = async (
  prisma: Prisma.TransactionClient,
  updates: readonly {
    readonly recordId: string;
    readonly versionId: string;
  }[],
  report: (message: string) => void
): Promise<void> => {
  for (const [index, update] of updates.entries()) {
    await prisma.record.update({
      where: { id: update.recordId },
      data: { currentVersionId: update.versionId },
    });
    const completed = index + 1;
    if (completed % 1000 === 0 || completed === updates.length) {
      report(`Activated ${completed}/${updates.length} record versions.`);
    }
  }
};

const deleteManagedChunksForVersionIds = async (
  config: SourceSyncConfig,
  versionIds: readonly string[]
): Promise<void> => {
  if (config.scope.managedChunkTypeKeys.length === 0) {
    return;
  }

  await splitIntoBatches(versionIds, config.batchSize).reduce<Promise<void>>(
    async (promise, batch) => {
      await promise;

      if (batch.length === 0) {
        return;
      }

      await config.prisma.textChunk.deleteMany({
        where: {
          recordVersionId: {
            in: [...batch],
          },
          chunkTypeKey: {
            in: [...config.scope.managedChunkTypeKeys],
          },
        },
      });
    },
    Promise.resolve()
  );
};

const softDeleteStaleRecords = async (
  config: SourceSyncConfig,
  drafts: readonly SyncRecordDraft[]
): Promise<number> => {
  const activeRecords = await config.prisma.record.findMany({
    where: {
      sourceId: config.sourceId,
      recordTypeKey: {
        in: [...config.scope.recordTypeKeys],
      },
      deletedAt: null,
    },
    select: {
      id: true,
      recordTypeKey: true,
      externalId: true,
    },
  });
  const staleRecordIds = resolveStaleSyncRecordIds({
    activeRecordIdentities: drafts.map((draft) => ({
      recordTypeKey: draft.recordTypeKey,
      externalId: draft.externalId,
    })),
    storedRecords: activeRecords,
  });

  if (staleRecordIds.length === 0) {
    return 0;
  }

  const result = await config.prisma.record.updateMany({
    where: {
      sourceId: config.sourceId,
      id: {
        in: [...staleRecordIds],
      },
      deletedAt: null,
    },
    data: {
      deletedAt: new Date(),
    },
  });

  return result.count;
};

const countPlannedStaleRecordsByType = (
  storedState: SyncStoredState,
  drafts: readonly SyncRecordDraft[]
): Readonly<Record<string, number>> => {
  const draftIdentityKeys = new Set(drafts.map((draft) => syncRecordIdentityKey(draft)));
  const staleActiveRecords = storedState.storedRecords.filter(
    (record) => !record.isDeleted && !draftIdentityKeys.has(syncRecordIdentityKey(record))
  );

  return countByKey(staleActiveRecords, (record) => record.recordTypeKey);
};

const buildStoredRecordIdByIdentityKey = (
  storedState: SyncStoredState
): Readonly<Record<string, string | undefined>> => {
  const byIdentityKey = new Map<string, string>();

  storedState.storedRecords.forEach((record) => {
    byIdentityKey.set(syncRecordIdentityKey(record), record.recordId);
  });

  return Object.fromEntries(byIdentityKey);
};

const buildDryRunResult = async (input: {
  readonly config: SourceSyncConfig;
  readonly bundle: SourceSyncBundle;
  readonly storedState: SyncStoredState;
  readonly recordPlanEntries: readonly RecordPlanEntry[];
  readonly versionEntries: readonly RecordPlanEntry[];
  readonly rawItemDiffByType: Readonly<Record<string, SyncRawItemDiff>>;
  readonly staleRecordCountByRecordType: Readonly<Record<string, number>>;
  readonly collectionIdByKey: Readonly<Record<string, string | undefined>>;
}): Promise<SourceSyncResult> => {
  const activeVersionByIdentityKey = Object.fromEntries(
    input.recordPlanEntries.map((entry) => {
      const versionId = entry.plan.needsNewVersion
        ? `${DRY_RUN_VERSION_ID_PREFIX}${entry.identityKey}`
        : (entry.stored?.currentVersionId ?? `${DRY_RUN_VERSION_ID_PREFIX}${entry.identityKey}`);

      return [entry.identityKey, { versionId }];
    })
  ) as Readonly<Record<string, SyncActiveVersionRef | undefined>>;
  const desiredRows = await input.bundle.buildDesiredChunkRows({
    activeVersionByIdentityKey,
    collectionIdByKey: input.collectionIdByKey,
  });
  const chunkSync = planChunkSync({
    ownerVersionIds: selectChunkOwnerVersionIds({
      entries: input.recordPlanEntries,
      activeVersionByIdentityKey,
      chunkOwnerRecordTypeKeys: input.config.scope.chunkOwnerRecordTypeKeys,
    }),
    desiredTuplesByVersionId: buildDesiredChunkTuplesByVersionId(desiredRows),
    storedFingerprintByVersionId: input.storedState.chunkFingerprintByVersionId,
    forcedRebuildVersionIds: new Set(
      input.versionEntries.map((entry) => `${DRY_RUN_VERSION_ID_PREFIX}${entry.identityKey}`)
    ),
    chunkRefreshMode: input.config.chunking.chunkRefreshMode,
  });
  const rebuildOwnerVersionIdSet = new Set(chunkSync.rebuildOwnerVersionIds);
  const chunkRowsToInsert = desiredRows.filter((row) =>
    rebuildOwnerVersionIdSet.has(row.recordVersionId)
  );
  const healChunkIdsByVersionId = selectHealChunkIds({
    keptOwnerVersionIds: chunkSync.keptOwnerVersionIds,
    chunkIdsMissingEmbeddingByVersionId: input.storedState.chunkIdsMissingEmbeddingByVersionId,
  });
  const healChunkIds = Object.values(healChunkIdsByVersionId).flatMap((ids) => ids ?? []);
  const dryRunRecordIdByIdentityKey = Object.fromEntries(
    input.recordPlanEntries.map((entry) => [
      entry.identityKey,
      entry.stored?.recordId ?? `${DRY_RUN_RECORD_ID_PREFIX}${entry.identityKey}`,
    ])
  ) as Readonly<Record<string, string | undefined>>;
  const relationDiff = diffDesiredRelations({
    relationDrafts: input.bundle.relations,
    recordIdByIdentityKey: dryRunRecordIdByIdentityKey,
    storedRecordIdByIdentityKey: buildStoredRecordIdByIdentityKey(input.storedState),
    storedRelations: input.storedState.storedRelations,
    reconciliationPolicy: input.config.policies.relationReconciliation,
    unresolvedPolicy: input.config.policies.unresolvedRelations,
  });
  const createCount = input.recordPlanEntries.filter(
    (entry) => entry.plan.action === 'create'
  ).length;
  const updateCount = input.recordPlanEntries.filter(
    (entry) => entry.plan.action === 'update'
  ).length;
  const supersededVersionCount = input.versionEntries.filter(
    (entry) => entry.stored?.currentVersionId != null
  ).length;
  const staleRecordCount = Object.values(input.staleRecordCountByRecordType).reduce(
    (sum, count) => sum + count,
    0
  );

  return {
    syncPlan: {
      chunkRefreshMode: input.config.chunking.chunkRefreshMode,
      createdRecordCount: createCount,
      updatedRecordCount: updateCount,
      unchangedRecordCount: input.recordPlanEntries.length - createCount - updateCount,
      restoredRecordCount: input.recordPlanEntries.filter(
        (entry) => entry.plan.isRestore && entry.plan.action !== 'skip'
      ).length,
      newVersionCount: input.versionEntries.length,
      supersededVersionCount,
      chunkRebuildOwnerCount: chunkSync.rebuildOwnerVersionIds.length,
      chunkKeptOwnerCount: chunkSync.keptOwnerVersionIds.length,
      chunkRowsWrittenCount: chunkRowsToInsert.length,
      chunkRowsWrittenCountByChunkType: countByKey(chunkRowsToInsert, (row) => row.chunkTypeKey),
      embeddingHealOwnerCount: Object.keys(healChunkIdsByVersionId).length,
      embeddingHealChunkCount: healChunkIds.length,
      relationUpsertCount: relationDiff.desiredRows.length,
      relationDeleteCount: relationDiff.staleRelationIds.length,
      rawItemsByType: buildRawItemTypeMetrics(input.rawItemDiffByType),
      staleRecordCountByRecordType: input.staleRecordCountByRecordType,
      staleRecordCount:
        input.config.policies.staleRecords === 'soft-delete' ? staleRecordCount : 0,
    },
    chunkCount: chunkRowsToInsert.length,
    embeddingCount: chunkRowsToInsert.length + healChunkIds.length,
    createdOrUpdatedVersionCount: input.versionEntries.length,
    mediaAssetCount: input.bundle.mediaAssets.length,
    collectionIdByKey: input.collectionIdByKey,
    recordIdByIdentityKey: dryRunRecordIdByIdentityKey,
    changedRecordIdentityKeys: input.recordPlanEntries
      .filter((entry) => entry.plan.action !== 'skip')
      .map((entry) => entry.identityKey),
    createdRecordIdentityKeys: input.recordPlanEntries
      .filter((entry) => entry.plan.action === 'create')
      .map((entry) => entry.identityKey),
  };
};

const forEachBatch = async <T>(
  rows: readonly T[],
  batchSize: number,
  writeBatch: (batch: readonly T[]) => Promise<void>
): Promise<void> => {
  const batches = splitIntoBatches(rows, batchSize);

  await batches.reduce<Promise<void>>(async (promise, batch) => {
    await promise;
    await writeBatch(batch);
  }, Promise.resolve());
};

const toNullableBigInt = (value: number | undefined): bigint | null =>
  value === undefined ? null : BigInt(Math.round(value));

const formatSeconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;
