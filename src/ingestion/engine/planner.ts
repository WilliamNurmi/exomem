import { sha256Hex } from '../shared/hash';

import { groupByKey } from './grouping';
import {
  SyncChunkRefreshMode,
  SyncChunkSyncDecision,
  SyncChunkTuple,
  SyncRawItemDiff,
  SyncRecordActionPlan,
  SyncRecordIdentity,
  syncRecordIdentityKey,
  SyncRelationDraft,
  SyncStoredRawItemRef,
  SyncStoredRecord,
  SyncStoredRelation,
  SyncRelationReconciliationPolicy,
  SyncUnresolvedRelationPolicy,
} from './types';

export const planSyncRecordAction = (input: {
  readonly draftContentSignature: string;
  readonly stored: SyncStoredRecord | undefined;
  readonly collectionId: string | null;
}): SyncRecordActionPlan => {
  if (input.stored === undefined) {
    return {
      action: 'create',
      needsNewVersion: true,
      isRestore: false,
    };
  }

  const signatureChanged = input.stored.contentSignature !== input.draftContentSignature;
  const needsNewVersion = input.stored.currentVersionId === null || signatureChanged;
  const collectionChanged =
    input.collectionId !== null && input.stored.collectionId !== input.collectionId;
  const needsUpdate = signatureChanged || input.stored.isDeleted || collectionChanged;

  return {
    action: needsUpdate ? 'update' : 'skip',
    needsNewVersion,
    isRestore: input.stored.isDeleted,
  };
};

export const diffRawItemsAgainstStored = (input: {
  readonly items: readonly {
    readonly sourcePath: string;
    readonly sha256: string;
  }[];
  readonly latestBySourcePath: Readonly<Record<string, SyncStoredRawItemRef | undefined>>;
}): SyncRawItemDiff => {
  const newPaths: string[] = [];
  const changedPaths: string[] = [];
  const unchangedPaths: string[] = [];

  input.items.forEach((item) => {
    const stored = input.latestBySourcePath[item.sourcePath];

    if (stored === undefined) {
      newPaths.push(item.sourcePath);
      return;
    }

    if (stored.sha256 !== item.sha256) {
      changedPaths.push(item.sourcePath);
      return;
    }

    unchangedPaths.push(item.sourcePath);
  });

  return {
    newPaths,
    changedPaths,
    unchangedPaths,
  };
};

export const fingerprintChunkTuples = (
  tuples: readonly SyncChunkTuple[]
): string | undefined =>
  tuples.length === 0
    ? undefined
    : sha256Hex(
        tuples
          .map(
            (tuple) =>
              `${tuple.chunkTypeKey} ${tuple.profileKey} ${String(tuple.chunkIndex)} ${tuple.chunkingVersion} ${tuple.textMd5}`
          )
          .slice()
          .sort()
          .join('\n')
      );

export const buildChunkFingerprintByVersionId = (
  tuples: readonly SyncChunkTuple[]
): Readonly<Record<string, string | undefined>> => {
  const tuplesByVersionId = groupByKey(tuples, (tuple) => tuple.recordVersionId);

  return Object.fromEntries(
    Object.entries(tuplesByVersionId).map(([versionId, versionTuples]) => [
      versionId,
      fingerprintChunkTuples(versionTuples ?? []),
    ])
  );
};

export interface SyncChunkSyncDecisionInput {
  readonly ownerVersionIds: readonly string[];
  readonly desiredTuplesByVersionId: Readonly<
    Record<string, readonly SyncChunkTuple[] | undefined>
  >;
  readonly storedFingerprintByVersionId: Readonly<Record<string, string | undefined>>;
  readonly forcedRebuildVersionIds: ReadonlySet<string>;
  readonly chunkRefreshMode: SyncChunkRefreshMode;
}

export const planChunkSync = (input: SyncChunkSyncDecisionInput): SyncChunkSyncDecision => {
  const rebuildOwnerVersionIds: string[] = [];
  const keptOwnerVersionIds: string[] = [];

  input.ownerVersionIds.forEach((ownerVersionId) => {
    const desiredTuples = input.desiredTuplesByVersionId[ownerVersionId] ?? [];
    const desiredFingerprint = fingerprintChunkTuples(desiredTuples);
    const storedFingerprint = input.storedFingerprintByVersionId[ownerVersionId];

    if (desiredFingerprint === undefined && storedFingerprint === undefined) {
      return;
    }

    const forced = input.forcedRebuildVersionIds.has(ownerVersionId);
    const refreshAll = input.chunkRefreshMode === 'all';
    const fingerprintChanged = desiredFingerprint !== storedFingerprint;

    if (forced || refreshAll || fingerprintChanged) {
      rebuildOwnerVersionIds.push(ownerVersionId);
      return;
    }

    keptOwnerVersionIds.push(ownerVersionId);
  });

  return {
    rebuildOwnerVersionIds,
    keptOwnerVersionIds,
  };
};

export const resolveStaleSyncRecordIds = (input: {
  readonly activeRecordIdentities: readonly SyncRecordIdentity[];
  readonly storedRecords: readonly {
    readonly id: string;
    readonly recordTypeKey: string;
    readonly externalId: string | null;
  }[];
}): readonly string[] => {
  const activeIdentityKeys = new Set(input.activeRecordIdentities.map(syncRecordIdentityKey));

  return input.storedRecords
    .filter(
      (record) =>
        record.externalId === null ||
        !activeIdentityKeys.has(
          syncRecordIdentityKey({
            recordTypeKey: record.recordTypeKey,
            externalId: record.externalId,
          })
        )
    )
    .map((record) => record.id);
};

export interface SyncDesiredRelationRow {
  readonly fromRecordId: string;
  readonly toRecordId: string;
  readonly relationTypeKey: string;
  readonly metadata: Record<string, unknown>;
}

const relationKeyOf = (relation: {
  readonly fromRecordId: string;
  readonly toRecordId: string;
  readonly relationTypeKey: string;
}): string => `${relation.fromRecordId}|${relation.toRecordId}|${relation.relationTypeKey}`;

export interface SyncRelationDiff {
  readonly desiredRows: readonly SyncDesiredRelationRow[];
  readonly staleRelationIds: readonly string[];
  readonly skippedUnresolvedCount: number;
}

export const diffDesiredRelations = (input: {
  readonly relationDrafts: readonly SyncRelationDraft[];
  readonly recordIdByIdentityKey: Readonly<Record<string, string | undefined>>;
  readonly storedRecordIdByIdentityKey: Readonly<Record<string, string | undefined>>;
  readonly storedRelations: readonly SyncStoredRelation[];
  readonly reconciliationPolicy: SyncRelationReconciliationPolicy;
  readonly unresolvedPolicy: SyncUnresolvedRelationPolicy;
}): SyncRelationDiff => {
  const resolveRecordId = (identity: SyncRecordIdentity): string | undefined => {
    const identityKey = syncRecordIdentityKey(identity);

    return (
      input.recordIdByIdentityKey[identityKey] ?? input.storedRecordIdByIdentityKey[identityKey]
    );
  };

  const desiredRows: SyncDesiredRelationRow[] = [];
  const unresolved: SyncRelationDraft[] = [];

  input.relationDrafts.forEach((draft) => {
    const fromRecordId = resolveRecordId({
      recordTypeKey: draft.fromRecordTypeKey,
      externalId: draft.fromExternalId,
    });
    const toRecordId = resolveRecordId({
      recordTypeKey: draft.toRecordTypeKey,
      externalId: draft.toExternalId,
    });

    if (fromRecordId === undefined || toRecordId === undefined) {
      unresolved.push(draft);
      return;
    }

    desiredRows.push({
      fromRecordId,
      toRecordId,
      relationTypeKey: draft.relationTypeKey,
      metadata: draft.metadata,
    });
  });

  if (unresolved.length > 0 && input.unresolvedPolicy === 'throw') {
    const sample = unresolved[0];

    throw new Error(
      `Unable to resolve ${String(unresolved.length)} sync relation drafts to record ids ` +
        `(first: ${sample.fromRecordTypeKey}:${sample.fromExternalId} -> ${sample.toRecordTypeKey}:${sample.toExternalId} [${sample.relationTypeKey}]).`
    );
  }

  const desiredKeys = new Set(desiredRows.map(relationKeyOf));
  const bundleRecordIds = new Set(
    Object.values(input.recordIdByIdentityKey).flatMap((recordId) =>
      recordId === undefined ? [] : [recordId]
    )
  );
  const reconcilableStoredRelations =
    input.reconciliationPolicy === 'source-scope'
      ? input.storedRelations
      : input.storedRelations.filter((relation) => bundleRecordIds.has(relation.fromRecordId));
  const staleRelationIds = reconcilableStoredRelations
    .filter((relation) => !desiredKeys.has(relationKeyOf(relation)))
    .map((relation) => relation.relationId);

  return {
    desiredRows,
    staleRelationIds,
    skippedUnresolvedCount: unresolved.length,
  };
};
