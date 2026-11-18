import { ContentModality, Prisma, PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { basename, extname, resolve as resolvePath } from 'node:path';

import {
  buildTextChunks,
  ChunkLayerConfig,
  TokenCounter,
} from '../chunking';
import { buildSingleTextWindowUnits } from '../chunking/adapters/single-text';
import { buildTranscriptTextUnits } from '../chunking/adapters/transcript';
import {
  persistSourceSync,
  SourceSyncBundle,
  SourceSyncResult,
  SyncChunkBuildContext,
  SyncChunkRefreshMode,
  SyncChunkRowDraft,
  SyncMediaAssetDraft,
  SyncPlanMetrics,
  SyncRawItemDraft,
  SyncRecordDraft,
  SyncRelationDraft,
  syncRecordIdentityKey,
  SyncVersionAssetLinkDraft,
} from '../engine';
import { splitIntoBatches } from '../shared/batching';
import { findActivePrimaryUserId } from '../shared/primary-user';
import { readZipBinaryFile } from '../shared/zip-archive';
import { VectorizationService } from '../vectorization/types';

import {
  TwitterIdentityDraft,
  TwitterImportBundle,
  TwitterRawItemDraft,
  TwitterRecordDraft,
} from './types';

const DOCUMENT_UNIT_MAX_CHARACTERS = 1_200;
const DOCUMENT_RECORD_TYPES = new Set([
  'twitter_tweet',
  'twitter_note_tweet',
  'twitter_like',
]);
const TRANSCRIPT_RECORD_TYPE = 'twitter_dm_transcript';
const RECORD_RAW_DERIVATION_TYPE = 'source_row';
const MEDIA_RAW_TYPE_KEY = 'twitter_media_file';
const TWITTER_RECORD_TYPE_KEYS = [
  'twitter_tweet',
  'twitter_note_tweet',
  'twitter_like',
  'twitter_dm_message',
  'twitter_dm_event',
  'twitter_dm_transcript',
] as const;
const TWITTER_CHUNK_OWNER_RECORD_TYPE_KEYS = [
  'twitter_tweet',
  'twitter_note_tweet',
  'twitter_like',
  'twitter_dm_transcript',
] as const;
const TWITTER_MANAGED_CHUNK_TYPE_KEYS = [
  'document_atomic',
  'document_window',
  'message_window',
] as const;
const TWITTER_RECONCILED_RELATION_TYPE_KEYS = ['reply_to'] as const;

interface TwitterPersistenceConfig {
  readonly prisma: PrismaClient;
  readonly sourceId: string;
  readonly importBatchId: string;
  readonly ingestionRunId: string;
  readonly dryRun: boolean;
  readonly batchSize: number;
  readonly parserVersion: string;
  readonly documentChunkingVersion: string;
  readonly transcriptChunkingVersion: string;
  readonly documentChunkLayers: readonly ChunkLayerConfig[];
  readonly transcriptChunkLayers: readonly ChunkLayerConfig[];
  readonly chunkRefreshMode: SyncChunkRefreshMode;
  readonly tokenCounter: TokenCounter;
  readonly vectorizationVersion: string;
  readonly vectorizationService: VectorizationService;
  readonly bundle: TwitterImportBundle;
  readonly profile: boolean;
  readonly writeProgress?: (message: string) => void;
}

export interface TwitterPersistenceMetrics {
  readonly createdVersionCount: number;
  readonly reusedVersionCount: number;
  readonly rawItemCount: number;
  readonly mediaAssetCount: number;
  readonly collectionCount: number;
  readonly collectionMemberCount: number;
  readonly recordCount: number;
  readonly recordParticipantCount: number;
  readonly recordRelationCount: number;
  readonly chunkCount: number;
  readonly embeddingCount: number;
  readonly chunkCountsByLayer: Readonly<Record<string, number>>;
  readonly syncPlan: SyncPlanMetrics;
}

interface IdentityResolution {
  readonly personId: string;
  readonly personIdentityId: string;
}

interface TwitterMediaDrafts {
  readonly mediaAssets: readonly SyncMediaAssetDraft[];
  readonly mediaRawItems: readonly SyncRawItemDraft[];
  readonly storagePathByArchiveEntryPath: ReadonlyMap<string, string>;
}

export const persistTwitterImportBundle = async (
  config: TwitterPersistenceConfig,
): Promise<TwitterPersistenceMetrics> => {
  const identityByStableKey = config.dryRun
    ? new Map<string, IdentityResolution>()
    : await ensureTwitterIdentities(config);
  const recordDrafts = buildTwitterSyncRecordDrafts(config, identityByStableKey);
  const media = config.dryRun
    ? {
        mediaAssets: [],
        mediaRawItems: [],
        storagePathByArchiveEntryPath: new Map<string, string>(),
      }
    : await resolveTwitterMediaDrafts(config);
  const bundle: SourceSyncBundle = {
    collections: config.bundle.collections.map((collection) => ({
      collectionKey: collection.externalId,
      collectionTypeKey: collection.collectionTypeKey,
      externalId: collection.externalId,
      title: collection.title,
      isPending: collection.isPending,
      isStillParticipant: collection.isStillParticipant,
      metadata: collection.metadata,
    })),
    records: recordDrafts,
    relations: buildTwitterRelationDrafts(config.bundle),
    rawItems: [
      ...config.bundle.rawItems.map((rawItem) => toSyncRawItemDraft(rawItem)),
      ...config.bundle.records.flatMap((record) =>
        record.rawItem === undefined ? [] : [toSyncRawItemDraft(record.rawItem)],
      ),
      ...media.mediaRawItems,
    ],
    mediaAssets: media.mediaAssets,
    versionAssetLinks: buildTwitterVersionAssetLinks(
      config.bundle,
      media.storagePathByArchiveEntryPath,
    ),
    buildDesiredChunkRows: (context) => buildTwitterDesiredChunkRows(config, context),
  };

  const result = await persistSourceSync(
    {
      prisma: config.prisma,
      sourceId: config.sourceId,
      importBatchId: config.importBatchId,
      ingestionRunId: config.ingestionRunId,
      batchSize: config.batchSize,
      scope: {
        recordTypeKeys: [...TWITTER_RECORD_TYPE_KEYS],
        chunkOwnerRecordTypeKeys: [...TWITTER_CHUNK_OWNER_RECORD_TYPE_KEYS],
        managedChunkTypeKeys: [...TWITTER_MANAGED_CHUNK_TYPE_KEYS],
        relationTypeKeys: [...TWITTER_RECONCILED_RELATION_TYPE_KEYS],
        rawItemTypeKeys: collectRawItemTypeKeys(config.bundle, media),
      },
      policies: {
        // Twitter exports are additive: a newer archive that lost earlier-seen
        // tweets must never delete them from exomem.
        staleRecords: 'keep',
        relationReconciliation: 'bundle-from-scope',
        unresolvedRelations: 'skip',
      },
      chunking: {
        tokenCounterKey: config.tokenCounter.key,
        chunkRefreshMode: config.chunkRefreshMode,
      },
      vectorization: {
        vectorizationVersion: config.vectorizationVersion,
        embeddingModelKey: config.vectorizationService.provider.modelKey,
        service: config.vectorizationService,
      },
      dryRun: config.dryRun,
      writeProgress: config.writeProgress,
    },
    bundle,
  );

  const recordParticipantCount = config.dryRun
    ? config.bundle.records.reduce((count, record) => count + record.participants.length, 0)
    : await replaceTwitterRecordParticipants(config, identityByStableKey, result);
  const collectionMemberCount = config.dryRun
    ? config.bundle.collections.reduce(
        (count, collection) => count + collection.participantStableKeys.length,
        0,
      )
    : await reconcileTwitterCollectionMembers(config, identityByStableKey, result);

  return {
    createdVersionCount: result.syncPlan.newVersionCount,
    reusedVersionCount: config.bundle.records.length - result.syncPlan.newVersionCount,
    rawItemCount: Object.values(result.syncPlan.rawItemsByType).reduce(
      (count, metrics) => count + metrics.writtenCount,
      0,
    ),
    mediaAssetCount: config.dryRun
      ? countUniqueMediaReferences(config.bundle.records)
      : result.mediaAssetCount,
    collectionCount: config.bundle.collections.length,
    collectionMemberCount,
    recordCount: config.bundle.records.length,
    recordParticipantCount,
    recordRelationCount: result.syncPlan.relationUpsertCount,
    chunkCount: result.chunkCount,
    embeddingCount: result.embeddingCount,
    chunkCountsByLayer: result.syncPlan.chunkRowsWrittenCountByChunkType,
    syncPlan: result.syncPlan,
  };
};

const collectRawItemTypeKeys = (
  bundle: TwitterImportBundle,
  media: TwitterMediaDrafts,
): readonly string[] => [
  ...new Set([
    ...bundle.rawItems.map((rawItem) => rawItem.rawTypeKey),
    ...bundle.records.flatMap((record) =>
      record.rawItem === undefined ? [] : [record.rawItem.rawTypeKey],
    ),
    ...(media.mediaRawItems.length > 0 ? [MEDIA_RAW_TYPE_KEY] : []),
  ]),
];

export const buildTwitterSyncRecordDrafts = (
  config: Pick<
    TwitterPersistenceConfig,
    | 'parserVersion'
    | 'documentChunkingVersion'
    | 'transcriptChunkingVersion'
    | 'tokenCounter'
    | 'vectorizationVersion'
    | 'bundle'
  >,
  identityByStableKey: ReadonlyMap<string, IdentityResolution>,
): readonly SyncRecordDraft[] => {
  const collectionExternalIds = new Set(
    config.bundle.collections.map((collection) => collection.externalId),
  );

  return config.bundle.records.map((draft) => {
    const author =
      draft.authorStableIdentityKey === undefined
        ? undefined
        : identityByStableKey.get(draft.authorStableIdentityKey);
    // Sidecar events can reference conversations absent from the DM datasets;
    // those records keep a null collection, matching the legacy behavior.
    const collectionKey =
      draft.collectionExternalId !== undefined &&
      collectionExternalIds.has(draft.collectionExternalId)
        ? draft.collectionExternalId
        : undefined;
    const contentSignature = computeResolvedContentSignature(config, draft);

    return {
      recordTypeKey: draft.recordTypeKey,
      externalId: draft.externalId,
      collectionKey,
      modality: draft.modality as ContentModality,
      occurredAt: draft.occurredAt,
      sourceOrderKey: draft.sourceOrderKey ?? undefined,
      authorPersonId: author?.personId,
      authorIdentityId: author?.personIdentityId,
      metadata: draft.recordMetadata,
      contentSignature,
      version: {
        title: draft.version.title,
        bodyText: draft.version.bodyText,
        languageCode: draft.version.languageCode ?? null,
        startAt: draft.version.startAt,
        endAt: draft.version.endAt,
        metadata: buildPersistedVersionMetadata(config, draft),
      },
      rawItemLinks:
        draft.rawItem === undefined
          ? []
          : [
              {
                rawTypeKey: draft.rawItem.rawTypeKey,
                sourcePath: draft.rawItem.sourcePath,
                derivationTypeKey: RECORD_RAW_DERIVATION_TYPE,
              },
            ],
    };
  });
};

const buildTwitterRelationDrafts = (
  bundle: TwitterImportBundle,
): readonly SyncRelationDraft[] =>
  bundle.records.flatMap((record) =>
    record.relations.map((relation) => ({
      fromRecordTypeKey: record.recordTypeKey,
      fromExternalId: record.externalId,
      toRecordTypeKey: relation.toRecordTypeKey,
      toExternalId: relation.toExternalId,
      relationTypeKey: relation.relationTypeKey,
      metadata: relation.metadata ?? {},
    })),
  );

const toSyncRawItemDraft = (rawItem: TwitterRawItemDraft): SyncRawItemDraft => ({
  rawTypeKey: rawItem.rawTypeKey,
  sourcePath: rawItem.sourcePath,
  externalId: rawItem.externalId,
  sourceTimestamp: rawItem.sourceTimestamp ?? null,
  timezoneOffsetMinutes: rawItem.timezoneOffsetMinutes,
  payloadJson: rawItem.payloadJson,
  textPayload: rawItem.textPayload ?? null,
  sha256: sha256String(
    stableJsonStringify({
      payload_json: rawItem.payloadJson ?? null,
      text_payload: rawItem.textPayload ?? null,
    }),
  ),
  metadata: rawItem.metadata ?? {},
});

const resolveTwitterMediaDrafts = async (
  config: TwitterPersistenceConfig,
): Promise<TwitterMediaDrafts> => {
  const uniqueArchiveEntryPaths = Array.from(
    new Set(
      config.bundle.records.flatMap((record) =>
        record.mediaReferences.map((reference) => reference.archiveEntryPath),
      ),
    ),
  ).sort((left, right) => left.localeCompare(right));
  const archivePath = resolvePath(config.bundle.archivePath);

  return uniqueArchiveEntryPaths.reduce<Promise<TwitterMediaDrafts>>(
    async (promise, archiveEntryPath) => {
      const accumulator = await promise;
      const buffer = await readZipBinaryFile(config.bundle.archivePath, archiveEntryPath);
      const fileSizeBytes = buffer.length;
      const sha256 = createHash('sha256').update(buffer).digest('hex');
      const inferred = inferMediaAttributes(archiveEntryPath);
      const storagePath = `zip://${archivePath}#${archiveEntryPath}`;
      const metadata = {
        archive_entry_path: archiveEntryPath,
        zip_archive_path: archivePath,
        file_name: basename(archiveEntryPath),
      };

      return {
        mediaAssets: [
          ...accumulator.mediaAssets,
          {
            storagePath,
            externalId: archiveEntryPath,
            modality: inferred.modality,
            mimeType: inferred.mimeType,
            sha256,
            fileSizeBytes,
            metadata,
          },
        ],
        mediaRawItems: [
          ...accumulator.mediaRawItems,
          {
            rawTypeKey: MEDIA_RAW_TYPE_KEY,
            sourcePath: `${archiveEntryPath}#file`,
            externalId: archiveEntryPath,
            payloadJson: undefined,
            textPayload: null,
            filePath: storagePath,
            mimeType: inferred.mimeType,
            fileSizeBytes,
            sha256,
            metadata: {
              archive_entry_path: archiveEntryPath,
              zip_archive_path: archivePath,
            },
          },
        ],
        storagePathByArchiveEntryPath: new Map([
          ...accumulator.storagePathByArchiveEntryPath,
          [archiveEntryPath, storagePath],
        ]),
      };
    },
    Promise.resolve({
      mediaAssets: [],
      mediaRawItems: [],
      storagePathByArchiveEntryPath: new Map<string, string>(),
    }),
  );
};

const buildTwitterVersionAssetLinks = (
  bundle: TwitterImportBundle,
  storagePathByArchiveEntryPath: ReadonlyMap<string, string>,
): readonly SyncVersionAssetLinkDraft[] =>
  bundle.records.flatMap((record) =>
    record.mediaReferences.flatMap((reference) => {
      const storagePath = storagePathByArchiveEntryPath.get(reference.archiveEntryPath);

      return storagePath === undefined
        ? []
        : [
            {
              ownerRecordTypeKey: record.recordTypeKey,
              ownerExternalId: record.externalId,
              storagePath,
              roleKey: reference.roleKey,
              sortOrder: reference.sortOrder,
              metadata: reference.metadata,
            },
          ];
    }),
  );

export const buildTwitterDesiredChunkRows = async (
  config: Pick<
    TwitterPersistenceConfig,
    | 'bundle'
    | 'documentChunkLayers'
    | 'transcriptChunkLayers'
    | 'documentChunkingVersion'
    | 'transcriptChunkingVersion'
    | 'tokenCounter'
  >,
  context: SyncChunkBuildContext,
): Promise<readonly SyncChunkRowDraft[]> => {
  const chunkableRecords = config.bundle.records.filter(isChunkableRecord);

  return chunkableRecords.reduce<Promise<readonly SyncChunkRowDraft[]>>(
    async (promise, draft) => {
      const accumulator = await promise;
      const ownerVersion =
        context.activeVersionByIdentityKey[
          syncRecordIdentityKey({
            recordTypeKey: draft.recordTypeKey,
            externalId: draft.externalId,
          })
        ];

      if (ownerVersion === undefined) {
        throw new Error(
          `Missing active version for chunkable Twitter record ${draft.recordTypeKey}:${draft.externalId}.`,
        );
      }

      const rows =
        draft.recordTypeKey === TRANSCRIPT_RECORD_TYPE
          ? await buildTranscriptChunkRows(config, draft, ownerVersion.versionId, context)
          : await buildDocumentChunkRows(config, draft, ownerVersion.versionId);

      return [...accumulator, ...rows];
    },
    Promise.resolve([]),
  );
};

const isChunkableRecord = (draft: TwitterRecordDraft): boolean =>
  (DOCUMENT_RECORD_TYPES.has(draft.recordTypeKey) &&
    (draft.version.bodyText ?? '').trim().length > 0) ||
  (draft.recordTypeKey === TRANSCRIPT_RECORD_TYPE &&
    (draft.transcriptUnits ?? []).length > 0);

const buildDocumentChunkRows = async (
  config: Pick<
    TwitterPersistenceConfig,
    'documentChunkLayers' | 'documentChunkingVersion' | 'tokenCounter'
  >,
  draft: TwitterRecordDraft,
  recordVersionId: string,
): Promise<readonly SyncChunkRowDraft[]> => {
  const bodyText = draft.version.bodyText ?? '';

  if (bodyText.trim().length === 0) {
    return [];
  }

  const units = buildSingleTextWindowUnits({
    sourceRecordVersionId: recordVersionId,
    unitKeyPrefix: `${draft.recordTypeKey}:${draft.externalId}`,
    text: bodyText,
    maxUnitCharacters: DOCUMENT_UNIT_MAX_CHARACTERS,
    metadata: {
      record_type_key: draft.recordTypeKey,
    },
  });
  const chunkBuildResult = await buildTextChunks({
    units,
    layers: config.documentChunkLayers,
    tokenCounter: config.tokenCounter,
  });

  return toSyncChunkRows({
    recordVersionId,
    chunkingVersion: config.documentChunkingVersion,
    chunks: chunkBuildResult.chunks,
  });
};

const buildTranscriptChunkRows = async (
  config: Pick<
    TwitterPersistenceConfig,
    'transcriptChunkLayers' | 'transcriptChunkingVersion' | 'tokenCounter'
  >,
  draft: TwitterRecordDraft,
  recordVersionId: string,
  context: SyncChunkBuildContext,
): Promise<readonly SyncChunkRowDraft[]> => {
  const transcriptUnits = draft.transcriptUnits ?? [];

  if (transcriptUnits.length === 0) {
    return [];
  }

  const textUnits = buildTranscriptTextUnits(
    transcriptUnits.map((unit, index) => {
      const sourceVersion =
        context.activeVersionByIdentityKey[
          syncRecordIdentityKey({
            recordTypeKey: unit.sourceRecordTypeKey,
            externalId: unit.sourceExternalId,
          })
        ];

      if (sourceVersion === undefined) {
        throw new Error(
          `Missing source record version for transcript unit ${unit.unitKey}.`,
        );
      }

      return {
        segmentKey: unit.unitKey,
        sourceRecordVersionId: sourceVersion.versionId,
        segmentIndex: index,
        speakerName: unit.speakerName,
        text: unit.text,
        startMs: unit.startAt.getTime(),
        endMs: unit.endAt.getTime(),
      };
    }),
  );
  const chunkBuildResult = await buildTextChunks({
    units: textUnits,
    layers: config.transcriptChunkLayers,
    tokenCounter: config.tokenCounter,
  });

  return toSyncChunkRows({
    recordVersionId,
    chunkingVersion: config.transcriptChunkingVersion,
    chunks: chunkBuildResult.chunks,
  });
};

const toSyncChunkRows = (input: {
  readonly recordVersionId: string;
  readonly chunkingVersion: string;
  readonly chunks: Awaited<ReturnType<typeof buildTextChunks>>['chunks'];
}): readonly SyncChunkRowDraft[] =>
  input.chunks.map((chunk) => ({
    id: randomUUID(),
    recordVersionId: input.recordVersionId,
    chunkTypeKey: chunk.layerKey,
    profileKey: chunk.profileKey ?? 'atomic',
    chunkingVersion: input.chunkingVersion,
    chunkIndex: chunk.chunkIndex,
    text: chunk.text,
    tokenCount: chunk.tokenCount,
    charStart: chunk.charStart,
    charEnd: chunk.charEnd,
    startMs: chunk.startMs,
    endMs: chunk.endMs,
    metadata: {
      ...chunk.metadata,
      profile_key: chunk.profileKey ?? 'atomic',
    },
    sources: chunk.sources.map((source) => ({
      sourceRecordVersionId: source.sourceRecordVersionId,
      sourceUnitKey: source.sourceUnitKey,
      sourceUnitIndex: source.sourceUnitIndex,
      charStart: source.charStart,
      charEnd: source.charEnd,
      startMs: source.startMs,
      endMs: source.endMs,
      metadata: source.metadata,
    })),
  }));

const replaceTwitterRecordParticipants = async (
  config: TwitterPersistenceConfig,
  identityByStableKey: ReadonlyMap<string, IdentityResolution>,
  result: SourceSyncResult,
): Promise<number> => {
  const recordIdByIdentityKey = result.recordIdByIdentityKey;
  const affectedRecordIds = config.bundle.records.flatMap((record) => {
    const recordId =
      recordIdByIdentityKey[
        syncRecordIdentityKey({
          recordTypeKey: record.recordTypeKey,
          externalId: record.externalId,
        })
      ];

    return recordId === undefined ? [] : [recordId];
  });

  await splitIntoBatches(affectedRecordIds, config.batchSize).reduce<Promise<void>>(
    async (promise, batch) => {
      await promise;

      if (batch.length === 0) {
        return;
      }

      await config.prisma.recordParticipant.deleteMany({
        where: {
          recordId: {
            in: [...batch],
          },
        },
      });
    },
    Promise.resolve(),
  );

  const participantRows = config.bundle.records.flatMap((record) => {
    const recordId =
      recordIdByIdentityKey[
        syncRecordIdentityKey({
          recordTypeKey: record.recordTypeKey,
          externalId: record.externalId,
        })
      ];

    if (recordId === undefined) {
      return [];
    }

    return record.participants.map((participant) => {
      const identity = identityByStableKey.get(participant.stableIdentityKey);

      if (identity === undefined) {
        throw new Error(
          `Missing Twitter identity "${participant.stableIdentityKey}" for record participant.`,
        );
      }

      return {
        id: randomUUID(),
        recordId,
        personId: identity.personId,
        personIdentityId: identity.personIdentityId,
        roleKey: participant.roleKey,
        metadata: asJson(participant.metadata ?? {}),
      };
    });
  });

  await splitIntoBatches(participantRows, config.batchSize).reduce<Promise<void>>(
    async (promise, batch) => {
      await promise;

      if (batch.length === 0) {
        return;
      }

      await config.prisma.recordParticipant.createMany({ data: [...batch] });
    },
    Promise.resolve(),
  );

  return participantRows.length;
};

const reconcileTwitterCollectionMembers = async (
  config: TwitterPersistenceConfig,
  identityByStableKey: ReadonlyMap<string, IdentityResolution>,
  result: SourceSyncResult,
): Promise<number> =>
  config.bundle.collections.reduce<Promise<number>>(async (promise, draft) => {
    const count = await promise;
    const collectionId = result.collectionIdByKey[draft.externalId];

    if (collectionId === undefined) {
      throw new Error(`Missing ensured Twitter collection "${draft.externalId}".`);
    }

    await config.prisma.collectionMember.deleteMany({
      where: {
        collectionId,
      },
    });

    const members = draft.participantStableKeys.map((stableKey) => {
      const identity = identityByStableKey.get(stableKey);

      if (identity === undefined) {
        throw new Error(`Missing Twitter identity "${stableKey}" for collection member.`);
      }

      return {
        id: randomUUID(),
        collectionId,
        personId: identity.personId,
        personIdentityId: identity.personIdentityId,
        roleKey: 'participant',
        metadata: asJson({
          source: 'twitter_dm_conversation',
        }),
      };
    });

    await splitIntoBatches(members, config.batchSize).reduce<Promise<void>>(
      async (batchPromise, batch) => {
        await batchPromise;

        if (batch.length === 0) {
          return;
        }

        await config.prisma.collectionMember.createMany({ data: [...batch] });
      },
      Promise.resolve(),
    );

    return count + members.length;
  }, Promise.resolve(0));

const ensureTwitterIdentities = async (
  config: TwitterPersistenceConfig,
): Promise<ReadonlyMap<string, IdentityResolution>> => {
  const entries = await config.bundle.identities.reduce<
    Promise<readonly [string, IdentityResolution][]>
  >(async (promise, identityDraft) => {
    const accumulator = await promise;
    const resolution = await ensureTwitterIdentity(config, identityDraft);
    return [...accumulator, [identityDraft.stableKey, resolution]];
  }, Promise.resolve([]));

  return new Map(entries);
};

const ensureTwitterIdentity = async (
  config: TwitterPersistenceConfig,
  draft: TwitterIdentityDraft,
): Promise<IdentityResolution> => {
  const existingByExternalId = await findTwitterIdentityByExternalId(
    config,
    draft.externalId,
  );
  const existingUsernamePlaceholder =
    existingByExternalId !== null ||
    draft.accountId === undefined ||
    draft.username === undefined
      ? null
      : await findTwitterIdentityByExternalId(
          config,
          resolveUsernamePlaceholderExternalId(draft.username),
        );
  const existing = existingByExternalId ?? existingUsernamePlaceholder;

  const resolvedDisplayName = resolveIdentityDisplayName(draft);

  if (existing !== null) {
    await config.prisma.person.update({
      where: {
        id: existing.personId,
      },
      data: {
        displayName: choosePreferredTwitterDisplayName([
          existing.person.displayName,
          existing.displayName,
          resolvedDisplayName,
        ]),
        isPrimaryUser: existing.person.isPrimaryUser || draft.isPrimaryUser,
        metadata: asJson(
          mergeRecordMetadata(
            toMetadataRecord(existing.person.metadata),
            {
              twitter_identity_stable_key: draft.stableKey,
              ...draft.metadata,
            },
          ),
        ),
      },
    });

    await config.prisma.personIdentity.update({
      where: {
        id: existing.id,
      },
      data: {
        externalId: draft.externalId,
        username: draft.username ?? existing.username,
        displayName: draft.displayName ?? existing.displayName ?? resolvedDisplayName,
        profileUrl: draft.profileUrl ?? existing.profileUrl,
        metadata: asJson(
          mergeRecordMetadata(toMetadataRecord(existing.metadata), draft.metadata),
        ),
        deletedAt: null,
      },
    });

    return {
      personId: existing.personId,
      personIdentityId: existing.id,
    };
  }

  return config.prisma.$transaction(async (tx) => {
    const existingPrimaryUserId = draft.isPrimaryUser
      ? await findActivePrimaryUserId(tx)
      : null;
    const personId =
      existingPrimaryUserId ??
      (
        await tx.person.create({
          data: {
            displayName: resolvedDisplayName,
            isPrimaryUser: draft.isPrimaryUser,
            metadata: asJson({
              twitter_identity_stable_key: draft.stableKey,
              ...draft.metadata,
            }),
          },
          select: {
            id: true,
          },
        })
      ).id;
    const personIdentity = await tx.personIdentity.create({
      data: {
        personId,
        sourceId: config.sourceId,
        externalId: draft.externalId,
        username: draft.username ?? null,
        displayName: draft.displayName ?? resolvedDisplayName,
        profileUrl: draft.profileUrl ?? null,
        metadata: asJson(draft.metadata),
      },
      select: {
        id: true,
      },
    });

    return {
      personId,
      personIdentityId: personIdentity.id,
    };
  });
};

const findTwitterIdentityByExternalId = (
  config: TwitterPersistenceConfig,
  externalId: string,
) =>
  config.prisma.personIdentity.findUnique({
    where: {
      sourceId_externalId: {
        sourceId: config.sourceId,
        externalId,
      },
    },
    select: {
      id: true,
      personId: true,
      externalId: true,
      username: true,
      displayName: true,
      profileUrl: true,
      metadata: true,
      person: {
        select: {
          displayName: true,
          isPrimaryUser: true,
          metadata: true,
        },
      },
    },
  });

const buildPersistedVersionMetadata = (
  config: Pick<
    TwitterPersistenceConfig,
    | 'parserVersion'
    | 'documentChunkingVersion'
    | 'transcriptChunkingVersion'
    | 'tokenCounter'
    | 'vectorizationVersion'
  >,
  draft: TwitterRecordDraft,
): Record<string, unknown> => {
  const baseMetadata = mergeRecordMetadata(draft.version.metadata, {
    parser_version: config.parserVersion,
  });

  if (draft.recordTypeKey === TRANSCRIPT_RECORD_TYPE) {
    return mergeRecordMetadata(baseMetadata, {
      chunking_version: config.transcriptChunkingVersion,
      token_counter_key: config.tokenCounter.key,
      vectorization_version: config.vectorizationVersion,
    });
  }

  if (DOCUMENT_RECORD_TYPES.has(draft.recordTypeKey)) {
    return mergeRecordMetadata(baseMetadata, {
      chunking_version: config.documentChunkingVersion,
      token_counter_key: config.tokenCounter.key,
      vectorization_version: config.vectorizationVersion,
    });
  }

  return baseMetadata;
};

export const computeResolvedContentSignature = (
  config: Pick<
    TwitterPersistenceConfig,
    | 'parserVersion'
    | 'documentChunkingVersion'
    | 'transcriptChunkingVersion'
    | 'tokenCounter'
    | 'vectorizationVersion'
  >,
  draft: TwitterRecordDraft,
): string => {
  const normalizationVersion = readNormalizationVersion(draft.version.metadata);
  const signaturePayload = {
    record_type_key: draft.recordTypeKey,
    parser_version: config.parserVersion,
    normalization_version: normalizationVersion,
    normalized_body_sha256: sha256String(draft.version.bodyText ?? ''),
    version_metadata_sha256: sha256String(stableJsonStringify(draft.version.metadata)),
    media_archive_entry_paths: draft.mediaReferences.map(
      (reference) => reference.archiveEntryPath,
    ),
    chunking_version:
      draft.recordTypeKey === TRANSCRIPT_RECORD_TYPE
        ? config.transcriptChunkingVersion
        : DOCUMENT_RECORD_TYPES.has(draft.recordTypeKey)
          ? config.documentChunkingVersion
          : undefined,
    token_counter_key:
      DOCUMENT_RECORD_TYPES.has(draft.recordTypeKey) ||
      draft.recordTypeKey === TRANSCRIPT_RECORD_TYPE
        ? config.tokenCounter.key
        : undefined,
    vectorization_version:
      DOCUMENT_RECORD_TYPES.has(draft.recordTypeKey) ||
      draft.recordTypeKey === TRANSCRIPT_RECORD_TYPE
        ? config.vectorizationVersion
        : undefined,
    language_code: draft.version.languageCode,
  };

  return sha256String(JSON.stringify(signaturePayload));
};

const stableJsonStringify = (value: unknown): string =>
  JSON.stringify(sortJsonValueDeep(value));

const sortJsonValueDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortJsonValueDeep);
  }

  if (value === null || typeof value !== 'object' || value instanceof Date) {
    return value;
  }

  return Object.keys(value)
    .sort((left, right) => left.localeCompare(right))
    .reduce<Record<string, unknown>>(
      (accumulator, key) => ({
        ...accumulator,
        [key]: sortJsonValueDeep((value as Record<string, unknown>)[key]),
      }),
      {},
    );
};

const inferMediaAttributes = (
  archiveEntryPath: string,
): {
  readonly modality: ContentModality;
  readonly mimeType: string;
} => {
  const extension = extname(archiveEntryPath).toLowerCase();

  switch (extension) {
    case '.jpg':
    case '.jpeg':
      return { modality: ContentModality.IMAGE, mimeType: 'image/jpeg' };
    case '.png':
      return { modality: ContentModality.IMAGE, mimeType: 'image/png' };
    case '.gif':
      return { modality: ContentModality.IMAGE, mimeType: 'image/gif' };
    case '.webp':
      return { modality: ContentModality.IMAGE, mimeType: 'image/webp' };
    case '.mp4':
      return { modality: ContentModality.VIDEO, mimeType: 'video/mp4' };
    case '.mov':
      return { modality: ContentModality.VIDEO, mimeType: 'video/quicktime' };
    case '.m4v':
      return { modality: ContentModality.VIDEO, mimeType: 'video/x-m4v' };
    case '.mp3':
      return { modality: ContentModality.AUDIO, mimeType: 'audio/mpeg' };
    case '.m4a':
      return { modality: ContentModality.AUDIO, mimeType: 'audio/mp4' };
    case '.wav':
      return { modality: ContentModality.AUDIO, mimeType: 'audio/wav' };
    default:
      throw new Error(
        `Unable to infer media modality for Twitter archive entry "${archiveEntryPath}".`,
      );
  }
};

const resolveIdentityDisplayName = (draft: TwitterIdentityDraft): string =>
  draft.displayName ??
  (draft.username === undefined ? undefined : `@${draft.username}`) ??
  (draft.accountId === undefined ? undefined : `Twitter user ${draft.accountId}`) ??
  draft.externalId;

const choosePreferredTwitterDisplayName = (
  candidates: readonly (string | null | undefined)[],
): string | null =>
  candidates.reduce<string | null>((best, candidate) => {
    if (candidate === undefined || candidate === null || candidate.trim().length === 0) {
      return best;
    }

    if (best === null) {
      return candidate;
    }

    return scoreTwitterDisplayName(candidate) > scoreTwitterDisplayName(best)
      ? candidate
      : best;
  }, null);

const scoreTwitterDisplayName = (displayName: string): number => {
  if (/^Twitter user \d+$/u.test(displayName)) {
    return 0;
  }

  if (/^@[^@\s]+$/u.test(displayName)) {
    return 1;
  }

  return 2;
};

const resolveUsernamePlaceholderExternalId = (username: string): string =>
  `username:${username}`;

const readNormalizationVersion = (metadata: Record<string, unknown>): string => {
  const rawValue = metadata.normalization_version;

  return typeof rawValue === 'string' && rawValue.trim().length > 0
    ? rawValue
    : 'twitter_text_v1';
};

const mergeRecordMetadata = (
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): Record<string, unknown> => ({
  ...left,
  ...right,
});

const countUniqueMediaReferences = (
  records: readonly TwitterRecordDraft[],
): number =>
  new Set(
    records.flatMap((record) =>
      record.mediaReferences.map((reference) => reference.archiveEntryPath),
    ),
  ).size;

const toMetadataRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, unknown>;
};

const sha256String = (value: string): string =>
  createHash('sha256').update(value).digest('hex');

const asJson = (value: unknown): Prisma.InputJsonValue =>
  value as Prisma.InputJsonValue;
