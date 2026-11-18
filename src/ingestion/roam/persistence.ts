import { ContentModality, PrismaClient } from '@prisma/client';

import { ChunkLayerConfig, TokenCounter } from '../chunking';
import {
  buildWindowedChunkRowsFromUnits,
  persistSourceSync,
  SourceSyncBundle,
  SyncActiveVersionRef,
  SyncChunkRefreshMode,
  SyncChunkRowDraft,
  SyncPlanMetrics,
  SyncRecordDraft,
  SyncRelationDraft,
  summarizeWindowProfiles,
} from '../engine';
import { sha256Hex } from '../shared/hash';
import { VectorizationService } from '../vectorization/types';

import { buildRoamChunkDraftBundle, ROAM_SUPPORTED_CHUNK_LAYER_KEYS } from './layers';
import {
  ParsedRoamBlock,
  ParsedRoamPage,
  RoamDerivedGraph,
  RoamRenderedViews,
} from './types';

const ROAM_ROOT_COLLECTION_TYPE_KEY = 'roam_graph';
const ROAM_ROOT_COLLECTION_EXTERNAL_ID = 'roam_graph_root';
const ROAM_ROOT_COLLECTION_KEY = 'roam_graph_root';
const PAGE_RECORD_TYPE_KEY = 'note_page';
const BLOCK_RECORD_TYPE_KEY = 'note_block';
const ROAM_NORMALIZATION_VERSION = 'roam_text_v1';
const ROAM_RAW_ITEM_TYPE_KEY = 'roam_export_json';

export interface RoamRecordDraft extends SyncRecordDraft {
  readonly isPlaceholder: boolean;
}

interface PersistRoamGraphConfig {
  readonly prisma: PrismaClient;
  readonly sourceId: string;
  readonly importBatchId: string;
  readonly ingestionRunId: string;
  readonly batchSize: number;
  readonly parserVersion: string;
  readonly rendererVersion: string;
  readonly chunkingVersion: string;
  readonly chunkLayers: readonly ChunkLayerConfig[];
  readonly tokenCounterKey: string;
  readonly vectorizationVersion: string;
  readonly embeddingModelKey: string;
  readonly chunkRefreshMode: SyncChunkRefreshMode;
  readonly tokenCounter: TokenCounter;
  readonly vectorizationService: VectorizationService;
  readonly dryRun: boolean;
  readonly writeProgress?: (message: string) => void;
}

interface PersistRoamGraphInput {
  readonly exportPath: string;
  readonly exportRawJson: string;
  readonly pages: readonly ParsedRoamPage[];
  readonly blocks: readonly ParsedRoamBlock[];
  readonly derivedGraph: RoamDerivedGraph;
  readonly renderedViews: RoamRenderedViews;
}

export interface RoamPersistenceMetrics {
  readonly pageCount: number;
  readonly blockCount: number;
  readonly placeholderCount: number;
  readonly relationCount: number;
  readonly unresolvedReferenceCount: number;
  readonly createdOrUpdatedVersionCount: number;
  readonly staleRecordCount: number;
  readonly chunkCount: number;
  readonly embeddingCount: number;
  readonly syncPlan: SyncPlanMetrics;
  readonly chunkProfileSnapshot: Readonly<
    Record<string, readonly Readonly<Record<string, unknown>>[]>
  >;
}

export const persistRoamGraph = async (
  config: PersistRoamGraphConfig,
  input: PersistRoamGraphInput
): Promise<RoamPersistenceMetrics> => {
  const allRecordDrafts = buildRoamRecordDrafts({
    pages: input.pages,
    blocks: input.blocks,
    placeholders: input.derivedGraph.placeholders,
    parserVersion: config.parserVersion,
    rendererVersion: config.rendererVersion,
  }).map((draft) => withRoamRunContext(draft, config, input.exportPath));
  const recordDrafts = await excludeExistingPlaceholderDrafts(config.prisma, {
    sourceId: config.sourceId,
    drafts: allRecordDrafts,
  });
  const exportSha256 = sha256Hex(input.exportRawJson);
  const bundle: SourceSyncBundle = {
    collections: [
      {
        collectionKey: ROAM_ROOT_COLLECTION_KEY,
        collectionTypeKey: ROAM_ROOT_COLLECTION_TYPE_KEY,
        externalId: ROAM_ROOT_COLLECTION_EXTERNAL_ID,
        title: 'Roam Graph',
        metadata: {
          graph_root: true,
        },
      },
    ],
    records: recordDrafts,
    relations: buildRoamRelationDrafts({
      relations: input.derivedGraph.relations,
      drafts: recordDrafts,
    }),
    rawItems: [
      {
        rawTypeKey: ROAM_RAW_ITEM_TYPE_KEY,
        sourcePath: input.exportPath,
        sha256: exportSha256,
        textPayload: input.exportRawJson,
        payloadJson: JSON.parse(input.exportRawJson) as unknown,
        metadata: {
          export_path: input.exportPath,
          export_sha256: exportSha256,
        },
      },
    ],
    mediaAssets: [],
    versionAssetLinks: [],
    buildDesiredChunkRows: (context) =>
      buildRoamDesiredChunkRows({
        pages: input.pages,
        blocks: input.blocks,
        renderedViews: input.renderedViews,
        recordDrafts,
        activeVersionByIdentityKey: context.activeVersionByIdentityKey,
        chunkLayers: config.chunkLayers,
        chunkingVersion: config.chunkingVersion,
        tokenCounter: config.tokenCounter,
      }),
  };

  const result = await persistSourceSync(
    {
      prisma: config.prisma,
      sourceId: config.sourceId,
      importBatchId: config.importBatchId,
      ingestionRunId: config.ingestionRunId,
      batchSize: config.batchSize,
      scope: {
        recordTypeKeys: [PAGE_RECORD_TYPE_KEY, BLOCK_RECORD_TYPE_KEY],
        chunkOwnerRecordTypeKeys: [PAGE_RECORD_TYPE_KEY, BLOCK_RECORD_TYPE_KEY],
        managedChunkTypeKeys: [...ROAM_SUPPORTED_CHUNK_LAYER_KEYS],
        relationTypeKeys: [
          'outline_parent',
          'ref_page',
          'ref_block',
          'embed_block',
          'embed_page',
        ],
        rawItemTypeKeys: [ROAM_RAW_ITEM_TYPE_KEY],
      },
      policies: {
        staleRecords: 'soft-delete',
        relationReconciliation: 'source-scope',
        unresolvedRelations: 'throw',
      },
      chunking: {
        tokenCounterKey: config.tokenCounterKey,
        chunkRefreshMode: config.chunkRefreshMode,
      },
      vectorization: {
        vectorizationVersion: config.vectorizationVersion,
        embeddingModelKey: config.embeddingModelKey,
        service: config.vectorizationService,
      },
      dryRun: config.dryRun,
      writeProgress: config.writeProgress,
    },
    bundle
  );

  return {
    pageCount: input.pages.length,
    blockCount: input.blocks.length,
    placeholderCount: input.derivedGraph.placeholders.length,
    relationCount: input.derivedGraph.relations.length,
    unresolvedReferenceCount: input.derivedGraph.unresolvedRefCount,
    createdOrUpdatedVersionCount: result.createdOrUpdatedVersionCount,
    staleRecordCount: result.syncPlan.staleRecordCount,
    chunkCount: result.chunkCount,
    embeddingCount: result.embeddingCount,
    syncPlan: result.syncPlan,
    chunkProfileSnapshot: summarizeWindowProfiles(config.chunkLayers),
  };
};

export const buildRoamRecordDrafts = (input: {
  readonly pages: readonly ParsedRoamPage[];
  readonly blocks: readonly ParsedRoamBlock[];
  readonly placeholders: RoamDerivedGraph['placeholders'];
  readonly parserVersion: string;
  readonly rendererVersion: string;
}): readonly RoamRecordDraft[] => {
  const pageDrafts = input.pages.map<RoamRecordDraft>((page) => {
    const signaturePayload = {
      kind: 'page',
      parser_version: input.parserVersion,
      renderer_version: input.rendererVersion,
      title: page.titleNormalized,
      edit_time_ms: page.editTimeMs,
      create_time_ms: page.createTimeMs ?? null,
    };
    const metadata = {
      source_kind: 'roam_page',
      raw: page.rawMetadata,
      normalization_steps: page.normalizationSteps,
    };

    return {
      externalId: page.uid,
      recordTypeKey: PAGE_RECORD_TYPE_KEY,
      collectionKey: ROAM_ROOT_COLLECTION_KEY,
      modality: ContentModality.TEXT,
      isPlaceholder: false,
      occurredAt: page.occurredAt,
      metadata,
      contentSignature: sha256Hex(JSON.stringify(signaturePayload)),
      version: {
        title: page.titleNormalized,
        bodyText: page.titleNormalized,
        metadata,
      },
      rawItemLinks: [],
    };
  });
  const blockDrafts = input.blocks.map<RoamRecordDraft>((block) => {
    const signaturePayload = {
      kind: 'block',
      parser_version: input.parserVersion,
      renderer_version: input.rendererVersion,
      text: block.textNormalized,
      edit_time_ms: block.editTimeMs,
      create_time_ms: block.createTimeMs ?? null,
    };
    const metadata = {
      source_kind: 'roam_block',
      page_uid: block.pageUid,
      parent_uid: block.parentUid,
      parent_type: block.parentType,
      sibling_index: block.siblingIndex,
      outline_index: block.outlineIndex,
      refs_uids: block.refsUids,
      raw: block.rawMetadata,
      normalization_steps: block.normalizationSteps,
    };

    return {
      externalId: block.uid,
      recordTypeKey: BLOCK_RECORD_TYPE_KEY,
      collectionKey: ROAM_ROOT_COLLECTION_KEY,
      modality: ContentModality.TEXT,
      isPlaceholder: false,
      occurredAt: block.occurredAt,
      metadata,
      contentSignature: sha256Hex(JSON.stringify(signaturePayload)),
      version: {
        title: null,
        bodyText: block.textNormalized,
        metadata,
      },
      rawItemLinks: [],
    };
  });
  const placeholderDrafts = input.placeholders.map<RoamRecordDraft>((placeholder) => {
    const signaturePayload = {
      kind: 'placeholder',
      inferred_record_type_key: placeholder.inferredRecordTypeKey,
      reason: placeholder.reason,
    };
    const metadata = {
      pending: true,
      unresolved: true,
      reason: placeholder.reason,
    };
    const title =
      placeholder.inferredRecordTypeKey === PAGE_RECORD_TYPE_KEY
        ? `Unresolved page ${placeholder.uid}`
        : null;
    const bodyText =
      placeholder.inferredRecordTypeKey === BLOCK_RECORD_TYPE_KEY
        ? `Unresolved block ${placeholder.uid}`
        : null;

    return {
      externalId: placeholder.uid,
      recordTypeKey: placeholder.inferredRecordTypeKey,
      collectionKey: ROAM_ROOT_COLLECTION_KEY,
      modality: ContentModality.TEXT,
      isPlaceholder: true,
      occurredAt: null,
      metadata,
      contentSignature: sha256Hex(JSON.stringify(signaturePayload)),
      version: {
        title,
        bodyText,
        metadata,
      },
      rawItemLinks: [],
    };
  });

  return [...pageDrafts, ...blockDrafts, ...placeholderDrafts];
};

const withRoamRunContext = (
  draft: RoamRecordDraft,
  config: Pick<
    PersistRoamGraphConfig,
    'parserVersion' | 'rendererVersion' | 'chunkingVersion' | 'tokenCounterKey'
  >,
  exportPath: string
): RoamRecordDraft => ({
  ...draft,
  version: {
    ...draft.version,
    metadata: {
      ...draft.version.metadata,
      normalization_version: ROAM_NORMALIZATION_VERSION,
      parser_version: config.parserVersion,
      renderer_version: config.rendererVersion,
      chunking_version: config.chunkingVersion,
      token_counter_key: config.tokenCounterKey,
    },
  },
  rawItemLinks: [
    {
      rawTypeKey: ROAM_RAW_ITEM_TYPE_KEY,
      sourcePath: exportPath,
      derivationTypeKey: 'source_export',
    },
  ],
});

/**
 * A placeholder draft is dropped only when a real (non-placeholder) record
 * already exists for the identity: drafting it would stomp the real record
 * with pending metadata. Existing placeholder records keep their draft so the
 * mirror stale sweep does not soft-delete still-referenced placeholders.
 */
export const excludeExistingPlaceholderDrafts = async (
  prisma: PrismaClient,
  input: {
    readonly sourceId: string;
    readonly drafts: readonly RoamRecordDraft[];
  }
): Promise<readonly RoamRecordDraft[]> => {
  const placeholderDrafts = input.drafts.filter((draft) => draft.isPlaceholder);

  if (placeholderDrafts.length === 0) {
    return input.drafts;
  }

  const placeholderUids = [...new Set(placeholderDrafts.map((draft) => draft.externalId))];
  const existingRecords = await prisma.record.findMany({
    where: {
      sourceId: input.sourceId,
      recordTypeKey: {
        in: [PAGE_RECORD_TYPE_KEY, BLOCK_RECORD_TYPE_KEY],
      },
      externalId: {
        in: [...placeholderUids],
      },
    },
    select: {
      recordTypeKey: true,
      externalId: true,
      metadata: true,
    },
  });
  const existingRealKeySet = new Set(
    existingRecords.flatMap((record) =>
      record.externalId === null || isPlaceholderRecordMetadata(record.metadata)
        ? []
        : [recordIdentityKey(record.recordTypeKey, record.externalId)]
    )
  );

  return input.drafts.filter(
    (draft) =>
      !(
        draft.isPlaceholder &&
        existingRealKeySet.has(recordIdentityKey(draft.recordTypeKey, draft.externalId))
      )
  );
};

const isPlaceholderRecordMetadata = (metadata: unknown): boolean =>
  metadata !== null &&
  typeof metadata === 'object' &&
  !Array.isArray(metadata) &&
  (metadata as Record<string, unknown>).unresolved === true;

/**
 * Roam relation drafts carry bare uids; record types are resolved from the
 * relation semantics (ref/embed targets have fixed types, outline parents by
 * parent_type) with a draft-set fallback mirroring the legacy in-scope lookup.
 */
export const buildRoamRelationDrafts = (input: {
  readonly relations: RoamDerivedGraph['relations'];
  readonly drafts: readonly RoamRecordDraft[];
}): readonly SyncRelationDraft[] => {
  const pageDraftUids = new Set(
    input.drafts
      .filter((draft) => draft.recordTypeKey === PAGE_RECORD_TYPE_KEY)
      .map((draft) => draft.externalId)
  );

  return input.relations.map((relation) => ({
    fromRecordTypeKey: resolveRelationFromTypeKey(relation, pageDraftUids),
    fromExternalId: relation.fromUid,
    toRecordTypeKey: resolveRelationToTypeKey(relation),
    toExternalId: relation.toUid,
    relationTypeKey: relation.relationType,
    metadata: relation.metadata,
  }));
};

const resolveRelationFromTypeKey = (
  relation: RoamDerivedGraph['relations'][number],
  pageDraftUids: ReadonlySet<string>
): string => {
  if (
    relation.relationType === 'ref_page' ||
    relation.relationType === 'ref_block' ||
    relation.relationType === 'embed_page' ||
    relation.relationType === 'embed_block'
  ) {
    return BLOCK_RECORD_TYPE_KEY;
  }

  const parentType = relation.metadata.parent_type;

  if (parentType === 'page') {
    return PAGE_RECORD_TYPE_KEY;
  }

  if (parentType === 'block') {
    return BLOCK_RECORD_TYPE_KEY;
  }

  return pageDraftUids.has(relation.fromUid) ? PAGE_RECORD_TYPE_KEY : BLOCK_RECORD_TYPE_KEY;
};

const resolveRelationToTypeKey = (
  relation: RoamDerivedGraph['relations'][number]
): string =>
  relation.relationType === 'ref_page' || relation.relationType === 'embed_page'
    ? PAGE_RECORD_TYPE_KEY
    : BLOCK_RECORD_TYPE_KEY;

export const buildRoamDesiredChunkRows = async (input: {
  readonly pages: readonly ParsedRoamPage[];
  readonly blocks: readonly ParsedRoamBlock[];
  readonly renderedViews: RoamRenderedViews;
  readonly recordDrafts: readonly RoamRecordDraft[];
  readonly activeVersionByIdentityKey: Readonly<
    Record<string, SyncActiveVersionRef | undefined>
  >;
  readonly chunkLayers: readonly ChunkLayerConfig[];
  readonly chunkingVersion: string;
  readonly tokenCounter: TokenCounter;
}): Promise<readonly SyncChunkRowDraft[]> => {
  const activeVersionByUid = buildActiveVersionByUid({
    recordDrafts: input.recordDrafts,
    activeVersionByIdentityKey: input.activeVersionByIdentityKey,
  });
  const chunkDraftBundle = buildRoamChunkDraftBundle({
    pages: input.pages,
    blocks: input.blocks,
    renderedViews: input.renderedViews,
    activeVersionByUid,
    chunkLayers: input.chunkLayers,
  });
  const unitsByLayerKey = Object.fromEntries(
    Object.entries(chunkDraftBundle.unitsByLayerKey).map(([layerKey, units]) => [
      layerKey,
      units.map((unit) => ({
        ...unit,
        ownerRecordVersionId: unit.ownerRecordVersionId ?? unit.recordVersionId,
      })),
    ])
  );

  return buildWindowedChunkRowsFromUnits({
    unitsByLayerKey,
    chunkLayers: input.chunkLayers,
    chunkingVersion: input.chunkingVersion,
    tokenCounter: input.tokenCounter,
  });
};

const buildActiveVersionByUid = (input: {
  readonly recordDrafts: readonly RoamRecordDraft[];
  readonly activeVersionByIdentityKey: Readonly<
    Record<string, SyncActiveVersionRef | undefined>
  >;
}): Readonly<Record<string, { readonly versionId: string } | undefined>> => {
  const byUid = new Map<string, { readonly versionId: string }>();

  input.recordDrafts.forEach((draft) => {
    const active =
      input.activeVersionByIdentityKey[
        recordIdentityKey(draft.recordTypeKey, draft.externalId)
      ];

    if (active !== undefined) {
      byUid.set(draft.externalId, { versionId: active.versionId });
    }
  });

  return Object.fromEntries(byUid);
};

const recordIdentityKey = (recordTypeKey: string, uid: string): string =>
  `${recordTypeKey}::${uid}`;
