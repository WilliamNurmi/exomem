import { ContentModality, Prisma, PrismaClient } from '@prisma/client';

import { VectorizationService } from '../vectorization/types';

export const SYNC_CONTENT_SIGNATURE_METADATA_KEY = 'content_signature_v1';

export interface SyncRecordIdentity {
  readonly recordTypeKey: string;
  readonly externalId: string;
}

export const syncRecordIdentityKey = (identity: SyncRecordIdentity): string =>
  `${identity.recordTypeKey}::${identity.externalId}`;

/**
 * Scope of database state managed (and reconciled) by one engine sync run.
 * Anything outside the scope is never read or written by the engine.
 */
export interface SyncScope {
  readonly recordTypeKeys: readonly string[];
  readonly chunkOwnerRecordTypeKeys: readonly string[];
  readonly managedChunkTypeKeys: readonly string[];
  readonly relationTypeKeys: readonly string[];
  readonly rawItemTypeKeys: readonly string[];
  readonly signatureMetadataKeyByRecordTypeKey?: Readonly<Record<string, string>>;
}

export type SyncStaleRecordPolicy = 'soft-delete' | 'keep';
export type SyncRelationReconciliationPolicy = 'source-scope' | 'bundle-from-scope';
export type SyncUnresolvedRelationPolicy = 'throw' | 'skip';

export interface SyncPolicies {
  /**
   * 'soft-delete' (mirror sources: the export is a full snapshot, absence means
   * deletion) soft-deletes in-scope records missing from the bundle; 'keep'
   * (additive sources: exports can lose earlier-seen data) never deletes.
   */
  readonly staleRecords: SyncStaleRecordPolicy;
  /** Additional evidence for the same observation survives subsequent export drops. */
  readonly accumulateRawItemLinks?: boolean;
  /** Each version supplies one asset for these roles, even if the file moves between imports. */
  readonly singleAssetRoleKeys?: readonly string[];
  /**
   * 'source-scope' reconciles every stored in-scope relation against the desired
   * set; 'bundle-from-scope' only reconciles relations whose from-record is part
   * of the current bundle, so edges from earlier-seen records survive lossy dumps.
   */
  readonly relationReconciliation: SyncRelationReconciliationPolicy;
  readonly unresolvedRelations: SyncUnresolvedRelationPolicy;
}

export interface SyncCollectionDraft {
  readonly collectionKey: string;
  readonly collectionTypeKey: string;
  readonly externalId: string;
  readonly externalPath?: string;
  readonly title: string | null;
  readonly isPending?: boolean | null;
  readonly isStillParticipant?: boolean | null;
  readonly metadata: Record<string, unknown>;
}

export interface SyncRawItemDraft {
  readonly rawTypeKey: string;
  readonly sourcePath: string;
  readonly externalId?: string;
  readonly sha256: string;
  readonly sourceTimestamp?: Date | null;
  readonly timezoneOffsetMinutes?: number;
  readonly payloadJson?: unknown;
  readonly textPayload?: string | null;
  readonly filePath?: string;
  readonly mimeType?: string | null;
  readonly fileSizeBytes?: number | null;
  readonly metadata: Record<string, unknown>;
}

export interface SyncRawItemLink {
  readonly rawTypeKey: string;
  readonly sourcePath: string;
  readonly derivationTypeKey: string;
}

export interface SyncRecordVersionDraft {
  readonly locations?: readonly {
    readonly latitude: number;
    readonly longitude: number;
    readonly capturedAt: Date;
  }[];
  readonly title: string | null;
  readonly bodyText: string | null;
  readonly languageCode?: string | null;
  readonly startAt?: Date | null;
  readonly endAt?: Date | null;
  readonly durationMs?: number | null;
  readonly localTimezone?: string | null;
  readonly localUtcOffsetMinutes?: number | null;
  readonly metadata: Record<string, unknown>;
}

export interface SyncRecordDraft {
  readonly recordTypeKey: string;
  readonly externalId: string;
  readonly collectionKey?: string;
  readonly modality: ContentModality;
  readonly occurredAt: Date | null;
  readonly sourceOrderKey?: string;
  readonly authorPersonId?: string;
  readonly authorIdentityId?: string;
  /**
   * 'prefer-stored' keeps the stored record's author on updates when one
   * exists — for lossy sources where a newer dump degrades the author (e.g. a
   * deleted account tombstone) and earlier-seen data must win.
   */
  readonly authorContinuity?: 'prefer-stored';
  readonly metadata: Record<string, unknown>;
  readonly contentSignature: string;
  readonly version: SyncRecordVersionDraft;
  readonly rawItemLinks: readonly SyncRawItemLink[];
}

export interface SyncRelationDraft {
  readonly fromRecordTypeKey: string;
  readonly fromExternalId: string;
  readonly toRecordTypeKey: string;
  readonly toExternalId: string;
  readonly relationTypeKey: string;
  readonly metadata: Record<string, unknown>;
}

export interface SyncMediaAssetDraft {
  readonly storagePath: string;
  readonly externalId?: string;
  readonly modality: ContentModality;
  readonly mimeType: string | null;
  readonly sha256: string;
  readonly fileSizeBytes?: number | null;
  readonly durationMs?: number;
  readonly width?: number;
  readonly height?: number;
  readonly metadata: Record<string, unknown>;
}

export interface SyncVersionAssetLinkDraft {
  readonly ownerRecordTypeKey: string;
  readonly ownerExternalId: string;
  readonly storagePath: string;
  readonly roleKey: string;
  readonly sortOrder: number;
  readonly metadata: Record<string, unknown>;
}

export interface SyncChunkSourceDraft {
  readonly sourceRecordVersionId: string;
  readonly sourceUnitKey: string;
  readonly sourceUnitIndex: number;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly metadata?: Record<string, unknown>;
}

export interface SyncChunkRowDraft {
  readonly id: string;
  readonly recordVersionId: string;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly chunkingVersion: string;
  readonly chunkIndex: number;
  readonly windowGroupKey?: string;
  readonly windowGroupOrder?: number;
  readonly text: string;
  readonly tokenCount: number;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly metadata: Record<string, unknown>;
  readonly sources: readonly SyncChunkSourceDraft[];
}

export interface SyncActiveVersionRef {
  readonly versionId: string;
}

export interface SyncChunkBuildContext {
  readonly activeVersionByIdentityKey: Readonly<
    Record<string, SyncActiveVersionRef | undefined>
  >;
  readonly collectionIdByKey: Readonly<Record<string, string | undefined>>;
}

export interface SourceSyncBundle {
  /** Identities a source migration will adopt before the real sync. Only the read-only planner uses this projection. */
  readonly dryRunAdoption?: {
    readonly records: readonly SyncStoredRecord[];
    readonly collections: Readonly<Record<string, string>>;
  };
  readonly collections: readonly SyncCollectionDraft[];
  readonly records: readonly SyncRecordDraft[];
  readonly relations: readonly SyncRelationDraft[];
  readonly rawItems: readonly SyncRawItemDraft[];
  readonly mediaAssets: readonly SyncMediaAssetDraft[];
  readonly versionAssetLinks: readonly SyncVersionAssetLinkDraft[];
  readonly buildDesiredChunkRows: (
    context: SyncChunkBuildContext
  ) => Promise<readonly SyncChunkRowDraft[]> | readonly SyncChunkRowDraft[];
}

export type SyncChunkRefreshMode = 'changed' | 'all';

type SyncDatabase =
  | { readonly prisma: PrismaClient; readonly vectorization: SyncVectorization }
  | { readonly prisma: Prisma.TransactionClient; readonly vectorization?: undefined };

interface SyncVectorization {
  readonly reusePrevious?: boolean;
  readonly vectorizationVersion: string;
  readonly embeddingModelKey: string;
  readonly service: VectorizationService;
}

export type SourceSyncConfig = SyncDatabase & {
  readonly sourceId: string;
  readonly importBatchId: string;
  readonly ingestionRunId: string;
  readonly batchSize: number;
  readonly scope: SyncScope;
  readonly policies: SyncPolicies;
  readonly chunking: {
    readonly tokenCounterKey: string;
    readonly chunkRefreshMode: SyncChunkRefreshMode;
  };
  readonly dryRun: boolean;
  readonly writeProgress?: (message: string) => void;
};

export interface SyncStoredRecord {
  readonly recordId: string;
  readonly recordTypeKey: string;
  readonly externalId: string;
  readonly collectionId: string | null;
  readonly authorPersonId: string | null;
  readonly currentVersionId: string | null;
  readonly isDeleted: boolean;
  readonly contentSignature: string | null;
}

export interface SyncStoredRawItemRef {
  readonly rawItemId: string;
  readonly sha256: string | null;
}

export interface SyncStoredRelation {
  readonly relationId: string;
  readonly fromRecordId: string;
  readonly toRecordId: string;
  readonly relationTypeKey: string;
}

export interface SyncChunkTuple {
  readonly recordVersionId: string;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly chunkIndex: number;
  readonly chunkingVersion: string;
  readonly textMd5: string;
}

export interface SyncStoredState {
  readonly storedRecords: readonly SyncStoredRecord[];
  readonly chunkFingerprintByVersionId: Readonly<Record<string, string | undefined>>;
  readonly chunkIdsMissingEmbeddingByVersionId: Readonly<
    Record<string, readonly string[] | undefined>
  >;
  readonly latestRawItemBySourcePathByType: Readonly<
    Record<string, Readonly<Record<string, SyncStoredRawItemRef | undefined>> | undefined>
  >;
  readonly storedRelations: readonly SyncStoredRelation[];
}

export type SyncRecordAction = 'create' | 'update' | 'skip';

export interface SyncRecordActionPlan {
  readonly action: SyncRecordAction;
  readonly needsNewVersion: boolean;
  readonly isRestore: boolean;
}

export interface SyncRawItemDiff {
  readonly newPaths: readonly string[];
  readonly changedPaths: readonly string[];
  readonly unchangedPaths: readonly string[];
}

export interface SyncChunkSyncDecision {
  readonly rebuildOwnerVersionIds: readonly string[];
  readonly keptOwnerVersionIds: readonly string[];
}

export interface SyncRawItemTypeMetrics {
  readonly newCount: number;
  readonly changedCount: number;
  readonly unchangedCount: number;
  readonly writtenCount: number;
}

export interface SyncPlanMetrics {
  readonly chunkRefreshMode: SyncChunkRefreshMode;
  readonly createdRecordCount: number;
  readonly updatedRecordCount: number;
  readonly unchangedRecordCount: number;
  readonly restoredRecordCount: number;
  readonly newVersionCount: number;
  readonly supersededVersionCount: number;
  readonly chunkRebuildOwnerCount: number;
  readonly chunkKeptOwnerCount: number;
  readonly chunkRowsWrittenCount: number;
  readonly chunkRowsWrittenCountByChunkType: Readonly<Record<string, number>>;
  readonly embeddingHealOwnerCount: number;
  readonly embeddingHealChunkCount: number;
  readonly relationUpsertCount: number;
  readonly relationDeleteCount: number;
  readonly rawItemsByType: Readonly<Record<string, SyncRawItemTypeMetrics>>;
  readonly staleRecordCountByRecordType: Readonly<Record<string, number>>;
  readonly staleRecordCount: number;
}

export interface SourceSyncResult {
  readonly syncPlan: SyncPlanMetrics;
  readonly chunkCount: number;
  readonly embeddingCount: number;
  readonly createdOrUpdatedVersionCount: number;
  readonly mediaAssetCount: number;
  readonly collectionIdByKey: Readonly<Record<string, string | undefined>>;
  readonly recordIdByIdentityKey: Readonly<Record<string, string | undefined>>;
  /** Identity keys of records planned as create or update (not skip). */
  readonly changedRecordIdentityKeys: readonly string[];
  /** Identity keys of records created by this run. */
  readonly createdRecordIdentityKeys: readonly string[];
}
