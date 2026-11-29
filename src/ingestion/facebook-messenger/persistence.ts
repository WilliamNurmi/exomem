import { ContentModality, Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { buildTextChunks, ChunkLayerConfig, TokenCounter } from '../chunking';
import {
  WINDOW_GROUP_KEY_METADATA_KEY,
  WINDOW_GROUP_ORDER_METADATA_KEY,
} from '../chunking/reconstruction';
import {
  persistSourceSync,
  SourceSyncBundle,
  SourceSyncResult,
  SyncChunkBuildContext,
  SyncChunkRefreshMode,
  SyncChunkRowDraft,
  SyncCollectionDraft,
  SyncPlanMetrics,
  SyncRawItemDraft,
  SyncRecordDraft,
  syncRecordIdentityKey,
} from '../engine';
import { splitIntoBatches } from '../shared/batching';
import { sha256Hex } from '../shared/hash';
import { associateIdentityWithPrimaryUser, findActivePrimaryUserId } from '../shared/primary-user';
import { normalizeText } from '../shared/text-normalization';
import { VectorizationService } from '../vectorization/types';

import {
  extractMessengerThreadExternalIdFromThreadPath,
  extractMessengerThreadSlugFromThreadPath,
} from './thread-identifiers';
import { MESSENGER_MESSAGE_IDENTITY_V2_PREFIX, MessengerMessageIdentityVersion } from './transform';
import { buildThreadTranscript, isMessengerTombstoneDisplayName } from './transcript-history';
import { NormalizedMessage, ThreadAggregation } from './types';

const MESSAGE_RECORD_TYPE_KEY = 'messenger_message';
const TRANSCRIPT_RECORD_TYPE_KEY = 'messenger_thread_transcript';
const THREAD_COLLECTION_TYPE_KEY = 'messenger_thread';
const MESSENGER_NORMALIZATION_VERSION = 'messenger_text_v1';
const TRANSCRIPT_EXTERNAL_ID_PREFIX = 'thread_transcript:';
const MESSAGE_RAW_ITEM_TYPE_KEY = 'messenger_message_json';
const MESSENGER_MANAGED_CHUNK_TYPE_KEYS = ['message_atomic', 'message_window'] as const;
const TRANSCRIPT_SIGNATURE_METADATA_KEY = 'transcript_signature_v1';

export interface MessengerPersistenceConfig {
  readonly prisma: PrismaClient;
  readonly sourceId: string;
  readonly importBatchId: string;
  readonly ingestionRunId: string;
  readonly primaryUserName?: string;
  readonly batchSize: number;
  readonly dryRun: boolean;
  readonly chunkingVersion: string;
  readonly chunkLayers: readonly ChunkLayerConfig[];
  readonly chunkRefreshMode: SyncChunkRefreshMode;
  readonly messageIdentityVersion: MessengerMessageIdentityVersion;
  readonly tokenCounter: TokenCounter;
  readonly vectorizationVersion: string;
  readonly vectorizationService: VectorizationService;
  readonly writeProgress?: (message: string) => void;
}

export interface MessengerPersistenceMetrics {
  readonly threadCount: number;
  readonly messageCount: number;
  readonly participantCount: number;
  readonly transcriptChunkCount: number;
  readonly embeddingCount: number;
  readonly chunkCountsByLayer: Readonly<Record<string, number>>;
  readonly syncPlan: SyncPlanMetrics;
}

interface ParticipantEntity {
  readonly personId: string;
  readonly personIdentityId: string;
  readonly normalizedName: string;
}

interface ThreadDraftContext {
  readonly thread: ThreadAggregation;
  readonly threadExternalId: string;
  readonly normalizedThreadTitle: string;
  readonly transcript: Awaited<ReturnType<typeof buildThreadTranscript>>;
  readonly participantEntities: readonly ParticipantEntity[];
}

export const persistMessengerThreads = async (
  config: MessengerPersistenceConfig,
  threads: readonly ThreadAggregation[],
  sourcePages: readonly SyncRawItemDraft[] = []
): Promise<MessengerPersistenceMetrics> => {
  const log = config.writeProgress ?? (() => {});

  await assertStoredMessageIdentityVersionMatches(config);

  const participantResolution = config.dryRun
    ? emptyParticipantResolution()
    : await ensureMessengerParticipants(config, threads);
  const storedCollections = await loadThreadCollections(config, threads);

  log(`Building sync drafts for ${String(threads.length)} threads...`);
  const threadContexts = await threads.reduce<Promise<readonly ThreadDraftContext[]>>(
    async (previous, thread) => {
      const contexts = await previous;
      const threadExternalId = extractMessengerThreadExternalIdFromThreadPath(thread.threadPath);
      const collection = storedCollections.get(threadExternalId);
      const transcript = await buildThreadTranscript(config.prisma, thread, collection?.id);
      return [
        ...contexts,
        buildThreadDraftContext(
          thread,
          threadExternalId,
          participantResolution,
          collection?.title,
          transcript
        ),
      ];
    },
    Promise.resolve([])
  );
  const bundle: SourceSyncBundle = {
    collections: threadContexts.map((context) => buildThreadCollectionDraft(context)),
    records: threadContexts.flatMap((context) => [
      ...buildMessageRecordDrafts(context, participantResolution),
      buildTranscriptRecordDraft(config, context),
    ]),
    relations: [],
    rawItems: [...sourcePages, ...threadContexts.flatMap(buildMessageRawItemDrafts)],
    mediaAssets: [],
    versionAssetLinks: [],
    buildDesiredChunkRows: (chunkContext) =>
      buildMessengerDesiredChunkRows(config, threadContexts, chunkContext),
  };

  const result = await persistSourceSync(
    {
      prisma: config.prisma,
      sourceId: config.sourceId,
      importBatchId: config.importBatchId,
      ingestionRunId: config.ingestionRunId,
      batchSize: config.batchSize,
      scope: {
        recordTypeKeys: [MESSAGE_RECORD_TYPE_KEY, TRANSCRIPT_RECORD_TYPE_KEY],
        chunkOwnerRecordTypeKeys: [TRANSCRIPT_RECORD_TYPE_KEY],
        managedChunkTypeKeys: [...MESSENGER_MANAGED_CHUNK_TYPE_KEYS],
        relationTypeKeys: [],
        rawItemTypeKeys: [
          ...new Set([MESSAGE_RAW_ITEM_TYPE_KEY, ...sourcePages.map((page) => page.rawTypeKey)]),
        ],
        signatureMetadataKeyByRecordTypeKey: {
          [TRANSCRIPT_RECORD_TYPE_KEY]: TRANSCRIPT_SIGNATURE_METADATA_KEY,
        },
      },
      policies: {
        // Facebook dumps are lossy over time (deleted accounts, pruned
        // threads): earlier-seen data must never be deleted by a newer dump.
        staleRecords: 'keep',
        accumulateRawItemLinks: sourcePages.length > 0,
        relationReconciliation: 'bundle-from-scope',
        unresolvedRelations: 'skip',
      },
      chunking: {
        tokenCounterKey: config.tokenCounter.key,
        chunkRefreshMode: config.chunkRefreshMode,
      },
      vectorization: {
        vectorizationVersion: config.vectorizationVersion,
        reusePrevious: sourcePages.length > 0,
        embeddingModelKey: config.vectorizationService.provider.modelKey,
        service: config.vectorizationService,
      },
      dryRun: config.dryRun,
      writeProgress: config.writeProgress,
    },
    bundle
  );

  if (!config.dryRun) {
    log('Reconciling messenger participants and collection members...');
    await appendCollectionMembers(config, threadContexts, result);
    await appendTranscriptParticipants(config, threadContexts, result);
    if (threads.some((t) => t.messages.some((m) => m.observation))) {
      await reconcileObservedAuthors(config);
    } else {
      await appendMessageAuthorParticipants(config, threadContexts, participantResolution, result);
    }
  }

  return {
    threadCount: threads.length,
    messageCount: threads.reduce((count, thread) => count + thread.messages.length, 0),
    participantCount: participantResolution.entityByExternalId.size,
    transcriptChunkCount: result.chunkCount,
    embeddingCount: result.embeddingCount,
    chunkCountsByLayer: result.syncPlan.chunkRowsWrittenCountByChunkType,
    syncPlan: result.syncPlan,
  };
};

interface ParticipantResolution {
  readonly entityByExternalId: ReadonlyMap<string, ParticipantEntity>;
  readonly entityByNormalizedNameLower: ReadonlyMap<string, ParticipantEntity>;
}

const emptyParticipantResolution = (): ParticipantResolution => ({
  entityByExternalId: new Map(),
  entityByNormalizedNameLower: new Map(),
});

const normalizeParticipantExternalId = (normalizedNameLower: string): string =>
  `messenger_name:${sha256Hex(normalizedNameLower)}`;

const collectParticipantNames = (threads: readonly ThreadAggregation[]): readonly string[] => {
  const normalizedNames = new Set<string>();

  threads.forEach((thread) => {
    thread.participants.forEach((participant) => {
      const normalized = normalizeText(participant.name).normalizedText;

      if (normalized.length > 0) {
        normalizedNames.add(normalized);
      }
    });
    thread.messages.forEach((message) => {
      const normalized = normalizeText(message.senderDisplayName).normalizedText;

      if (normalized.length > 0) {
        normalizedNames.add(normalized);
      }
    });
  });

  return [...normalizedNames];
};

const ensureMessengerParticipants = async (
  config: MessengerPersistenceConfig,
  threads: readonly ThreadAggregation[]
): Promise<ParticipantResolution> => {
  const primaryUserNormalizedName =
    config.primaryUserName === undefined
      ? undefined
      : normalizeText(config.primaryUserName).normalizedText.toLowerCase();
  const normalizedNames = collectParticipantNames(threads);
  const entityByExternalId = new Map<string, ParticipantEntity>();
  const entityByNormalizedNameLower = new Map<string, ParticipantEntity>();

  await normalizedNames.reduce<Promise<void>>(async (promise, normalizedName) => {
    await promise;

    const normalizedNameLower = normalizedName.toLowerCase();
    const participantExternalId = normalizeParticipantExternalId(normalizedNameLower);

    if (entityByExternalId.has(participantExternalId)) {
      const existing = entityByExternalId.get(participantExternalId);

      if (existing !== undefined) {
        entityByNormalizedNameLower.set(normalizedNameLower, existing);
      }

      return;
    }

    const isPrimaryUser =
      primaryUserNormalizedName !== undefined &&
      normalizedNameLower === primaryUserNormalizedName;
    const existingIdentity = await config.prisma.personIdentity.findUnique({
      where: {
        sourceId_externalId: {
          sourceId: config.sourceId,
          externalId: participantExternalId,
        },
      },
      select: {
        id: true,
        personId: true,
      },
    });

    const entity = await (async (): Promise<ParticipantEntity> => {
      if (existingIdentity !== null) {
        const personId = isPrimaryUser
          ? await associateIdentityWithPrimaryUser(config.prisma, existingIdentity)
          : existingIdentity.personId;

        return {
          personId,
          personIdentityId: existingIdentity.id,
          normalizedName,
        };
      }

      const created = await config.prisma.$transaction(async (prismaTransaction) => {
        const existingPrimaryUserId = isPrimaryUser
          ? await findActivePrimaryUserId(prismaTransaction)
          : null;
        const personId =
          existingPrimaryUserId ??
          (
            await prismaTransaction.person.create({
              data: {
                displayName: normalizedName,
                isPrimaryUser,
                metadata: {
                  canonical_name: normalizedName,
                },
              },
              select: {
                id: true,
              },
            })
          ).id;
        const personIdentity = await prismaTransaction.personIdentity.create({
          data: {
            personId,
            sourceId: config.sourceId,
            externalId: participantExternalId,
            username: normalizedName,
            displayName: normalizedName,
            metadata: {
              raw_display_name: normalizedName,
            },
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

      return {
        personId: created.personId,
        personIdentityId: created.personIdentityId,
        normalizedName,
      };
    })();

    entityByExternalId.set(participantExternalId, entity);
    entityByNormalizedNameLower.set(normalizedNameLower, entity);
  }, Promise.resolve());

  return {
    entityByExternalId,
    entityByNormalizedNameLower,
  };
};

const buildThreadDraftContext = (
  thread: ThreadAggregation,
  threadExternalId: string,
  participants: ParticipantResolution,
  continuityTitle: string | null | undefined,
  transcript: ThreadDraftContext['transcript']
): ThreadDraftContext => {
  const draftThreadTitle = normalizeText(thread.threadTitle).normalizedText;
  const normalizedThreadTitle =
    isMessengerTombstoneDisplayName(draftThreadTitle) &&
    continuityTitle != null &&
    !isMessengerTombstoneDisplayName(continuityTitle)
      ? continuityTitle
      : draftThreadTitle;
  const participantEntities = resolveThreadParticipants(thread, participants);

  return {
    thread,
    threadExternalId,
    normalizedThreadTitle,
    transcript,
    participantEntities,
  };
};

const resolveThreadParticipants = (
  thread: ThreadAggregation,
  participants: ParticipantResolution
): readonly ParticipantEntity[] => {
  const seen = new Set<string>();
  const entities: ParticipantEntity[] = [];
  const names = [
    ...thread.participants.map((participant) => participant.name),
    ...thread.messages.map((message) => message.senderDisplayName),
  ];

  names.forEach((name) => {
    const normalizedLower = normalizeText(name).normalizedText.toLowerCase();

    if (normalizedLower.length === 0 || seen.has(normalizedLower)) {
      return;
    }

    seen.add(normalizedLower);
    const entity = participants.entityByNormalizedNameLower.get(normalizedLower);

    if (entity !== undefined) {
      entities.push(entity);
    }
  });

  return entities;
};

const buildThreadCollectionDraft = (context: ThreadDraftContext): SyncCollectionDraft => {
  const threadSlug = extractMessengerThreadSlugFromThreadPath(context.thread.threadPath);

  return {
    collectionKey: context.threadExternalId,
    collectionTypeKey: THREAD_COLLECTION_TYPE_KEY,
    externalId: context.threadExternalId,
    externalPath: context.thread.threadPath,
    title: context.normalizedThreadTitle,
    isPending: context.thread.isPending,
    isStillParticipant: context.thread.isStillParticipant,
    metadata: {
      thread_path: context.thread.threadPath,
      thread_slug: threadSlug,
      thread_external_id: context.threadExternalId,
      thread_title_raw: context.thread.threadTitle,
    },
  };
};

export const buildMessengerMessageSignature = (message: NormalizedMessage): string =>
  sha256Hex(
    JSON.stringify({
      normalizationVersion: MESSENGER_NORMALIZATION_VERSION,
      normalizedTextSha256: sha256Hex(message.normalizedContent),
      senderDisplayName: message.senderDisplayName,
    })
  );

const buildMessageRecordDrafts = (
  context: ThreadDraftContext,
  participants: ParticipantResolution
): readonly SyncRecordDraft[] =>
  context.thread.messages.map((message) => {
    const author = participants.entityByNormalizedNameLower.get(
      normalizeText(message.senderDisplayName).normalizedText.toLowerCase()
    );
    const body =
      message.normalizedContent || context.transcript.priorText.get(message.sourceMessageKey) || '';
    const normalizedTextSha256 = sha256Hex(body);

    return {
      recordTypeKey: MESSAGE_RECORD_TYPE_KEY,
      externalId: message.sourceMessageKey,
      collectionKey: context.threadExternalId,
      modality: ContentModality.TEXT,
      occurredAt: message.occurredAt,
      sourceOrderKey: message.sourceOrderKey,
      authorPersonId: author?.personId,
      authorIdentityId: author?.personIdentityId,
      authorContinuity: isMessengerTombstoneDisplayName(message.senderDisplayName)
        ? ('prefer-stored' as const)
        : undefined,
      metadata: {
        thread_path: context.thread.threadPath,
        thread_title: context.normalizedThreadTitle,
        source_order_key: message.sourceOrderKey,
        message_file_index: message.messageFileIndex,
        message_index_in_file: message.messageIndexInFile,
        has_text: body.length > 0,
        has_reactions: (message.payload.reactions ?? []).length > 0,
        has_media:
          (message.payload.photos ?? []).length > 0 ||
          (message.payload.videos ?? []).length > 0 ||
          (message.payload.gifs ?? []).length > 0 ||
          (message.payload.audio_files ?? []).length > 0 ||
          (message.payload.files ?? []).length > 0,
      },
      contentSignature: message.observation?.signature ?? buildMessengerMessageSignature(message),
      version: {
        title: context.normalizedThreadTitle,
        bodyText: body || null,
        startAt: message.occurredAt,
        endAt: message.occurredAt,
        metadata: {
          thread_path: context.thread.threadPath,
          source_message_key: message.sourceMessageKey,
          source_order_key: message.sourceOrderKey,
          normalization_version:
            message.observation?.normalizationVersion ?? MESSENGER_NORMALIZATION_VERSION,
          observation_signature: message.observation?.signature,
          normalization_steps: message.normalizationSteps,
          raw_text_sha256: sha256Hex(message.rawContent),
          normalized_text_sha256: normalizedTextSha256,
          sender_raw_name: message.senderRawName,
          sender_display_name: message.senderDisplayName,
        },
      },
      rawItemLinks: [
        {
          rawTypeKey: MESSAGE_RAW_ITEM_TYPE_KEY,
          sourcePath: message.sourcePath,
          derivationTypeKey: 'normalized_from_raw_message',
        },
        ...(message.observation
          ? [message.observation.pageLink]
          : message.originalPageLink
            ? [message.originalPageLink]
            : []),
      ],
    };
  });

export const buildMessengerTranscriptSignature = (options: {
  readonly transcriptBodyText: string;
  readonly sourceSignature: string;
  readonly chunkingVersion: string;
  readonly chunkLayers: readonly ChunkLayerConfig[];
  readonly tokenCounterKey: string;
  readonly vectorizationVersion: string;
}): { readonly bodySha256: string; readonly signature: string } => {
  const bodySha256 = sha256Hex(options.transcriptBodyText);
  const signaturePayload = {
    transcript_body_sha256: bodySha256,
    source_signature: options.sourceSignature,
    chunking_version: options.chunkingVersion,
    chunking_layers: summarizeChunkLayers(options.chunkLayers),
    token_counter_key: options.tokenCounterKey,
    vectorization_version: options.vectorizationVersion,
    normalization_version: MESSENGER_NORMALIZATION_VERSION,
  };
  const signature = sha256Hex(JSON.stringify(signaturePayload));

  return { bodySha256, signature };
};

const buildTranscriptRecordDraft = (
  config: Pick<
    MessengerPersistenceConfig,
    'chunkingVersion' | 'chunkLayers' | 'tokenCounter' | 'vectorizationVersion'
  >,
  context: ThreadDraftContext
): SyncRecordDraft => {
  const transcriptSignature = buildMessengerTranscriptSignature({
    transcriptBodyText: context.transcript.bodyText,
    sourceSignature: context.transcript.sourceSignature,
    chunkingVersion: config.chunkingVersion,
    chunkLayers: config.chunkLayers,
    tokenCounterKey: config.tokenCounter.key,
    vectorizationVersion: config.vectorizationVersion,
  });
  const { messageCount, startAt: occurredAt, endAt, bodyText } = context.transcript;

  return {
    recordTypeKey: TRANSCRIPT_RECORD_TYPE_KEY,
    externalId: `${TRANSCRIPT_EXTERNAL_ID_PREFIX}${context.threadExternalId}`,
    collectionKey: context.threadExternalId,
    modality: ContentModality.TEXT,
    occurredAt,
    metadata: {
      thread_external_id: context.threadExternalId,
      thread_path: context.thread.threadPath,
      thread_title: context.normalizedThreadTitle,
      message_count: messageCount,
    },
    contentSignature: transcriptSignature.signature,
    version: {
      title: context.normalizedThreadTitle,
      bodyText,
      startAt: occurredAt,
      endAt,
      metadata: {
        thread_path: context.thread.threadPath,
        message_count: messageCount,
        chunking_version: config.chunkingVersion,
        chunking_layers: summarizeChunkLayers(config.chunkLayers),
        token_counter_key: config.tokenCounter.key,
        vectorization_version: config.vectorizationVersion,
        normalization_version: MESSENGER_NORMALIZATION_VERSION,
        transcript_body_sha256: transcriptSignature.bodySha256,
      },
    },
    rawItemLinks: [],
  };
};

const buildMessageRawItemDrafts = (context: ThreadDraftContext): readonly SyncRawItemDraft[] =>
  context.thread.messages.map((message) => ({
    rawTypeKey: MESSAGE_RAW_ITEM_TYPE_KEY,
    sourcePath: message.sourcePath,
    externalId: message.sourceMessageKey,
    sourceTimestamp: message.occurredAt,
    payloadJson: message.observation?.payload ?? message.originalPayload ?? message.payload,
    textPayload: message.rawContent.length > 0 ? message.rawContent : null,
    sha256: sha256Hex(
      JSON.stringify({
        payload_json: message.observation?.payload ?? message.originalPayload ?? message.payload,
        text_payload: message.rawContent.length > 0 ? message.rawContent : null,
      })
    ),
    metadata: {
      thread_path: context.thread.threadPath,
      thread_title: context.normalizedThreadTitle,
      source_order_key: message.sourceOrderKey,
      message_file_index: message.messageFileIndex,
      message_index_in_file: message.messageIndexInFile,
    },
  }));

export const buildMessengerDesiredChunkRows = async (
  config: Pick<
    MessengerPersistenceConfig,
    'chunkingVersion' | 'chunkLayers' | 'tokenCounter'
  >,
  threadContexts: readonly ThreadDraftContext[],
  chunkContext: SyncChunkBuildContext
): Promise<readonly SyncChunkRowDraft[]> =>
  threadContexts.reduce<Promise<readonly SyncChunkRowDraft[]>>(async (promise, context) => {
    const accumulator = await promise;
    const transcriptVersion =
      chunkContext.activeVersionByIdentityKey[
        syncRecordIdentityKey({
          recordTypeKey: TRANSCRIPT_RECORD_TYPE_KEY,
          externalId: `${TRANSCRIPT_EXTERNAL_ID_PREFIX}${context.threadExternalId}`,
        })
      ];

    if (transcriptVersion === undefined) {
      throw new Error(
        `Missing active transcript version for thread "${context.thread.threadPath}".`
      );
    }

    const transcriptUnits = context.transcript.units.map((unit) => {
      if (unit.sourceRecordVersionId) return unit;
      const messageVersion =
        chunkContext.activeVersionByIdentityKey[
          syncRecordIdentityKey({
            recordTypeKey: MESSAGE_RECORD_TYPE_KEY,
            externalId: unit.unitKey,
          })
        ];
      if (messageVersion === undefined) {
        throw new Error(`Missing record version id for message "${unit.unitKey}".`);
      }
      return { ...unit, sourceRecordVersionId: messageVersion.versionId };
    });

    if (transcriptUnits.length === 0) {
      return accumulator;
    }

    const chunkBuildResult = await buildTextChunks({
      units: transcriptUnits,
      layers: config.chunkLayers,
      tokenCounter: config.tokenCounter,
    });
    const rows = chunkBuildResult.chunks.map<SyncChunkRowDraft>((chunk) => {
      const resolvedProfileKey = chunk.profileKey ?? 'atomic';
      const resolvedWindowGroup = resolveTranscriptChunkWindowGroup({
        chunk,
        threadExternalId: context.threadExternalId,
      });

      return {
        id: randomUUID(),
        recordVersionId: transcriptVersion.versionId,
        chunkTypeKey: chunk.layerKey,
        profileKey: resolvedProfileKey,
        chunkingVersion: config.chunkingVersion,
        chunkIndex: chunk.chunkIndex,
        windowGroupKey: resolvedWindowGroup.windowGroupKey ?? undefined,
        windowGroupOrder: resolvedWindowGroup.windowGroupOrder ?? undefined,
        text: chunk.text,
        tokenCount: chunk.tokenCount,
        charStart: chunk.charStart,
        charEnd: chunk.charEnd,
        startMs: chunk.startMs,
        endMs: chunk.endMs,
        metadata: {
          ...chunk.metadata,
          profile_key: resolvedProfileKey,
        },
        sources: chunk.sources.map((source) => ({
          sourceRecordVersionId: source.sourceRecordVersionId,
          sourceUnitKey: source.sourceUnitKey,
          sourceUnitIndex: source.sourceUnitIndex,
          charStart: source.charStart,
          charEnd: source.charEnd,
          startMs: source.startMs,
          endMs: source.endMs,
          metadata: {
            ...(source.metadata ?? {}),
            ...(resolvedWindowGroup.windowGroupKey === null
              ? {}
              : {
                  window_group_key: resolvedWindowGroup.windowGroupKey,
                }),
            ...(resolvedWindowGroup.windowGroupOrder === null
              ? {}
              : {
                  window_group_order: resolvedWindowGroup.windowGroupOrder,
                }),
          },
        })),
      };
    });

    return [...accumulator, ...rows];
  }, Promise.resolve([]));

const appendCollectionMembers = async (
  config: MessengerPersistenceConfig,
  threadContexts: readonly ThreadDraftContext[],
  result: SourceSyncResult
): Promise<void> => {
  const rows = threadContexts.flatMap((context) => {
    const collectionId = result.collectionIdByKey[context.threadExternalId];

    if (collectionId === undefined) {
      throw new Error(`Missing ensured messenger collection "${context.threadExternalId}".`);
    }

    return context.participantEntities.map((participantEntity) => ({
      collectionId,
      personId: participantEntity.personId,
      personIdentityId: participantEntity.personIdentityId,
      roleKey: 'participant',
      metadata: {
        source: 'messenger_thread_participants',
      } as Prisma.InputJsonValue,
    }));
  });

  await runCreateManyInBatches(rows, config.batchSize, async (batch) => {
    await config.prisma.collectionMember.createMany({
      data: [...batch],
      skipDuplicates: true,
    });
  });
};

const appendTranscriptParticipants = async (
  config: MessengerPersistenceConfig,
  threadContexts: readonly ThreadDraftContext[],
  result: SourceSyncResult
): Promise<void> => {
  const rows = threadContexts.flatMap((context) => {
    const transcriptRecordId =
      result.recordIdByIdentityKey[
        syncRecordIdentityKey({
          recordTypeKey: TRANSCRIPT_RECORD_TYPE_KEY,
          externalId: `${TRANSCRIPT_EXTERNAL_ID_PREFIX}${context.threadExternalId}`,
        })
      ];

    if (transcriptRecordId === undefined) {
      throw new Error(
        `Missing transcript record id for thread "${context.thread.threadPath}".`
      );
    }

    return context.participantEntities.map((participant) => ({
      id: randomUUID(),
      recordId: transcriptRecordId,
      personId: participant.personId,
      personIdentityId: participant.personIdentityId,
      roleKey: 'participant',
      metadata: {
        source: 'messenger_thread_participants',
      } as Prisma.InputJsonValue,
    }));
  });

  await runCreateManyInBatches(rows, config.batchSize, async (batch) => {
    await config.prisma.recordParticipant.createMany({
      data: [...batch],
      skipDuplicates: true,
    });
  });
};

// Read the active author after version activation so renamed senders and interrupted imports converge.
async function reconcileObservedAuthors(config: MessengerPersistenceConfig): Promise<void> {
  await config.prisma.$transaction([
    config.prisma.$executeRaw`
      DELETE FROM record_participants p USING records r
      WHERE p.record_id = r.id AND p.role_key = 'author'
        AND r.source_id = ${config.sourceId}::uuid AND r.record_type_key = ${MESSAGE_RECORD_TYPE_KEY}
        AND p.person_id IS DISTINCT FROM r.author_person_id
    `,
    config.prisma.$executeRaw`
      INSERT INTO record_participants (id, record_id, person_id, person_identity_id, role_key, metadata, created_at, updated_at)
      SELECT gen_random_uuid(), r.id, r.author_person_id, r.author_identity_id, 'author',
             jsonb_build_object('source', 'message_sender'), now(), now()
      FROM records r WHERE r.source_id = ${config.sourceId}::uuid
        AND r.record_type_key = ${MESSAGE_RECORD_TYPE_KEY} AND r.author_person_id IS NOT NULL
      ON CONFLICT (record_id, person_id, role_key) DO UPDATE SET person_identity_id = EXCLUDED.person_identity_id,
        updated_at = now() WHERE record_participants.person_identity_id IS DISTINCT FROM EXCLUDED.person_identity_id
    `,
  ]);
}

/**
 * Author participants only need refreshing for records the engine created or
 * updated: an unchanged record cannot gain a new (person, author) tuple
 * because its author is part of the message content signature.
 */
const appendMessageAuthorParticipants = async (
  config: MessengerPersistenceConfig,
  threadContexts: readonly ThreadDraftContext[],
  participants: ParticipantResolution,
  result: SourceSyncResult
): Promise<void> => {
  const changedIdentityKeys = new Set(result.changedRecordIdentityKeys);
  const createdIdentityKeys = new Set(result.createdRecordIdentityKeys);
  const rows = threadContexts.flatMap((context) =>
    context.thread.messages.flatMap((message) => {
      const identityKey = syncRecordIdentityKey({
        recordTypeKey: MESSAGE_RECORD_TYPE_KEY,
        externalId: message.sourceMessageKey,
      });

      if (!changedIdentityKeys.has(identityKey)) {
        return [];
      }

      // A tombstoned sender on an existing record keeps its original author
      // participant; only brand-new records link the tombstone person.
      if (
        isMessengerTombstoneDisplayName(message.senderDisplayName) &&
        !createdIdentityKeys.has(identityKey)
      ) {
        return [];
      }

      const recordId = result.recordIdByIdentityKey[identityKey];
      const author = participants.entityByNormalizedNameLower.get(
        normalizeText(message.senderDisplayName).normalizedText.toLowerCase()
      );

      if (recordId === undefined || author === undefined) {
        throw new Error(
          `Missing record id or author for message "${message.sourceMessageKey}".`
        );
      }

      return [
        {
          id: randomUUID(),
          recordId,
          personId: author.personId,
          personIdentityId: author.personIdentityId,
          roleKey: 'author',
          metadata: {
            source: 'messenger_sender',
          } as Prisma.InputJsonValue,
        },
      ];
    })
  );

  await runCreateManyInBatches(rows, config.batchSize, async (batch) => {
    await config.prisma.recordParticipant.createMany({
      data: [...batch],
      skipDuplicates: true,
    });
  });
};

const runCreateManyInBatches = async <T>(
  rows: readonly T[],
  batchSize: number,
  executeBatch: (rows: readonly T[]) => Promise<void>
): Promise<void> => {
  const batches = splitIntoBatches(rows, batchSize);

  await batches.reduce<Promise<void>>(async (promise, batch) => {
    await promise;

    if (batch.length === 0) {
      return;
    }

    await executeBatch(batch);
  }, Promise.resolve());
};

const summarizeChunkLayers = (
  layers: readonly ChunkLayerConfig[]
): readonly Record<string, unknown>[] =>
  layers.map((layer) => ({
    layer_key: layer.layerKey,
    mode: layer.mode,
    profiles:
      layer.mode === 'windowed' ? layer.profiles.map((profile) => profile.profileKey) : [],
  }));

const resolveTranscriptChunkWindowGroup = (input: {
  readonly chunk: {
    readonly layerKey: string;
    readonly metadata: Record<string, unknown>;
    readonly startMs?: number;
    readonly sources: readonly {
      readonly startMs?: number;
    }[];
  };
  readonly threadExternalId: string;
}): {
  readonly windowGroupKey: string | null;
  readonly windowGroupOrder: number | null;
} => {
  const metadataWindowGroupKey = readChunkMetadataString(
    input.chunk.metadata,
    WINDOW_GROUP_KEY_METADATA_KEY
  );
  const metadataWindowGroupOrder = readChunkMetadataInteger(
    input.chunk.metadata,
    WINDOW_GROUP_ORDER_METADATA_KEY
  );

  if (metadataWindowGroupKey !== null && metadataWindowGroupOrder !== null) {
    return {
      windowGroupKey: metadataWindowGroupKey,
      windowGroupOrder: metadataWindowGroupOrder,
    };
  }

  if (input.chunk.layerKey !== 'message_window') {
    return {
      windowGroupKey: metadataWindowGroupKey,
      windowGroupOrder: metadataWindowGroupOrder,
    };
  }

  const startMs = input.chunk.startMs ?? input.chunk.sources[0]?.startMs;

  if (startMs === undefined) {
    return {
      windowGroupKey: metadataWindowGroupKey,
      windowGroupOrder: metadataWindowGroupOrder,
    };
  }

  const date = new Date(startMs);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const yearMonth = `${year}-${String(month).padStart(2, '0')}`;

  return {
    windowGroupKey: `thread:${input.threadExternalId}:${yearMonth}`,
    windowGroupOrder: year * 100 + month,
  };
};

const readChunkMetadataString = (
  metadata: Record<string, unknown>,
  key: string
): string | null => {
  const value = metadata[key];

  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
};

const readChunkMetadataInteger = (
  metadata: Record<string, unknown>,
  key: string
): number | null => {
  const value = metadata[key];

  if (typeof value !== 'number') {
    return null;
  }

  if (!Number.isInteger(value)) {
    return null;
  }

  return value;
};

const loadThreadCollections = async (
  config: MessengerPersistenceConfig,
  threads: readonly ThreadAggregation[]
): Promise<ReadonlyMap<string, { readonly id: string; readonly title: string | null }>> => {
  const threadExternalIds = threads.map((thread) =>
    extractMessengerThreadExternalIdFromThreadPath(thread.threadPath)
  );

  if (threadExternalIds.length === 0) {
    return new Map();
  }

  const collections = await config.prisma.collection.findMany({
    where: {
      sourceId: config.sourceId,
      collectionTypeKey: THREAD_COLLECTION_TYPE_KEY,
      externalId: {
        in: threadExternalIds,
      },
    },
    select: {
      id: true,
      externalId: true,
      title: true,
    },
  });

  return new Map(
    collections.flatMap((collection) =>
      collection.externalId === null ? [] : [[collection.externalId, collection] as const]
    )
  );
};

/**
 * A v2 ingest against records still carrying v1 external ids (or vice versa)
 * would silently duplicate the entire overlapping history; refuse instead.
 */
const assertStoredMessageIdentityVersionMatches = async (
  config: MessengerPersistenceConfig
): Promise<void> => {
  const mismatched = await config.prisma.record.findFirst({
    where: {
      sourceId: config.sourceId,
      recordTypeKey: MESSAGE_RECORD_TYPE_KEY,
      externalId:
        config.messageIdentityVersion === 'v2'
          ? { not: { startsWith: MESSENGER_MESSAGE_IDENTITY_V2_PREFIX } }
          : { startsWith: MESSENGER_MESSAGE_IDENTITY_V2_PREFIX },
    },
    select: {
      externalId: true,
    },
  });

  if (mismatched === null) {
    return;
  }

  throw new Error(
    config.messageIdentityVersion === 'v2'
      ? `Stored messenger records still use v1 message identity (e.g. "${mismatched.externalId ?? ''}"). ` +
        'Run `pnpm migrate:messenger:identity-v2 -- --apply` before ingesting with message identity v2.'
      : `Stored messenger records already use v2 message identity (e.g. "${mismatched.externalId ?? ''}"). ` +
        'Legacy v1 ingestion would duplicate these records.'
  );
};
