import { ContentModality, PrismaClient } from '@prisma/client';

import { ChunkLayerConfig, TokenCounter } from '../chunking';
import {
  buildWindowedChunkRowsFromUnits,
  persistSourceSync,
  resolveStaleSyncRecordIds,
  SourceSyncBundle,
  SourceSyncResult,
  summarizeWindowProfiles,
  SyncMediaAssetDraft,
  SyncRawItemDraft,
  SyncRawItemTypeMetrics,
  SyncRecordDraft,
  SyncRelationDraft,
  SyncVersionAssetLinkDraft,
} from '../engine';
import { sha256Hex } from '../shared/hash';
import { VectorizationService } from '../vectorization/types';

import { ObsidianChunkRefreshMode, OBSIDIAN_RELATION_TYPES_IN_SCOPE } from './incremental';
import { OBSIDIAN_SUPPORTED_CHUNK_LAYER_KEYS, buildObsidianChunkDraftBundle } from './layers';
import {
  ObsidianDerivedGraph,
  ObsidianReadAttachmentFile,
  ObsidianReadMarkdownFile,
  ObsidianRenderedViews,
  ParsedObsidianNote,
} from './types';
import {
  OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
  OBSIDIAN_PAGE_RECORD_TYPE_KEY,
  ObsidianRecordIdentity,
} from './identity';
import { hasStableObsidianOccurredAt } from './parse';

const OBSIDIAN_ROOT_COLLECTION_TYPE_KEY = 'obsidian_vault';
const OBSIDIAN_NORMALIZATION_VERSION = 'obsidian_markdown_v1';
const OBSIDIAN_MARKDOWN_RAW_ITEM_TYPE_KEY = 'obsidian_markdown_file';
const OBSIDIAN_ATTACHMENT_RAW_ITEM_TYPE_KEY = 'obsidian_attachment_file';
const OBSIDIAN_VAULT_COLLECTION_KEY = 'obsidian_vault_root';

interface PersistObsidianVaultConfig {
  readonly prisma: PrismaClient;
  readonly sourceId: string;
  readonly importBatchId: string;
  readonly ingestionRunId: string;
  readonly vaultKey: string;
  readonly vaultPath: string;
  readonly vaultName: string;
  readonly batchSize: number;
  readonly parserVersion: string;
  readonly rendererVersion: string;
  readonly chunkingVersion: string;
  readonly chunkLayers: readonly ChunkLayerConfig[];
  readonly tokenCounterKey: string;
  readonly vectorizationVersion: string;
  readonly embeddingModelKey: string;
  readonly chunkRefreshMode: ObsidianChunkRefreshMode;
  readonly tokenCounter: TokenCounter;
  readonly vectorizationService: VectorizationService;
  readonly dryRun: boolean;
  readonly fullVaultImport: boolean;
  readonly writeProgress?: (message: string) => void;
}

interface PersistObsidianVaultInput {
  readonly markdownFiles: readonly ObsidianReadMarkdownFile[];
  readonly attachmentFiles: readonly ObsidianReadAttachmentFile[];
  readonly notes: readonly ParsedObsidianNote[];
  readonly derivedGraph: ObsidianDerivedGraph;
  readonly renderedViews: ObsidianRenderedViews;
}

export interface ObsidianSyncPlanMetrics {
  readonly chunkRefreshMode: ObsidianChunkRefreshMode;
  readonly newFileCount: number;
  readonly changedFileCount: number;
  readonly unchangedFileCount: number;
  readonly deletedNoteCount: number;
  readonly createdRecordCount: number;
  readonly updatedRecordCount: number;
  readonly unchangedRecordCount: number;
  readonly restoredRecordCount: number;
  readonly newVersionCount: number;
  readonly supersededVersionCount: number;
  readonly chunkRebuildOwnerCount: number;
  readonly chunkKeptOwnerCount: number;
  readonly chunkRowsWrittenCount: number;
  readonly embeddingHealOwnerCount: number;
  readonly embeddingHealChunkCount: number;
  readonly relationUpsertCount: number;
  readonly relationDeleteCount: number;
  readonly rawMarkdownItemsWrittenCount: number;
  readonly rawAttachmentItemsWrittenCount: number;
}

export interface ObsidianPersistenceMetrics {
  readonly pageCount: number;
  readonly blockCount: number;
  readonly relationCount: number;
  readonly unresolvedLinkCount: number;
  readonly ambiguousLinkCount: number;
  readonly rawMarkdownItemCount: number;
  readonly rawAttachmentItemCount: number;
  readonly mediaAssetCount: number;
  readonly createdOrUpdatedVersionCount: number;
  readonly staleRecordCount: number;
  readonly chunkCount: number;
  readonly embeddingCount: number;
  readonly syncPlan: ObsidianSyncPlanMetrics;
  readonly chunkProfileSnapshot: Readonly<
    Record<string, readonly Readonly<Record<string, unknown>>[]>
  >;
}

export const assertPersistableObsidianImportScope = (input: {
  readonly dryRun: boolean;
  readonly fullVaultImport: boolean;
}): void => {
  if (input.dryRun || input.fullVaultImport) {
    return;
  }

  throw new Error(
    'Refusing to persist a limited Obsidian import. Use dryRun=true with noteLimit/fileLimit, or run a full vault import.'
  );
};

export const persistObsidianVault = async (
  config: PersistObsidianVaultConfig,
  input: PersistObsidianVaultInput
): Promise<ObsidianPersistenceMetrics> => {
  assertPersistableObsidianImportScope({
    dryRun: config.dryRun,
    fullVaultImport: config.fullVaultImport,
  });

  const recordDrafts = buildObsidianRecordDrafts({
    notes: input.notes,
    parserVersion: config.parserVersion,
    rendererVersion: config.rendererVersion,
  }).map((draft) => withObsidianVersionStamps(draft, config));
  const bundle: SourceSyncBundle = {
    collections: [
      {
        collectionKey: OBSIDIAN_VAULT_COLLECTION_KEY,
        collectionTypeKey: OBSIDIAN_ROOT_COLLECTION_TYPE_KEY,
        externalId: config.vaultKey,
        title: config.vaultName,
        metadata: {
          vault_key: config.vaultKey,
          vault_path: config.vaultPath,
          vault_name: config.vaultName,
        },
      },
    ],
    records: recordDrafts,
    relations: buildObsidianRelationDrafts(input.derivedGraph),
    rawItems: [
      ...buildMarkdownRawItemDrafts(input.markdownFiles),
      ...buildAttachmentRawItemDrafts(input.attachmentFiles),
    ],
    mediaAssets: buildObsidianMediaAssetDrafts(input.attachmentFiles),
    versionAssetLinks: buildObsidianVersionAssetLinks(input.derivedGraph, input.notes),
    buildDesiredChunkRows: async (context) => {
      const chunkDraftBundle = buildObsidianChunkDraftBundle({
        notes: input.notes,
        renderedViews: input.renderedViews,
        activeVersionByRecordIdentity: context.activeVersionByIdentityKey,
        chunkLayers: config.chunkLayers,
      });

      return buildWindowedChunkRowsFromUnits({
        unitsByLayerKey: chunkDraftBundle.unitsByLayerKey,
        chunkLayers: config.chunkLayers,
        chunkingVersion: config.chunkingVersion,
        tokenCounter: config.tokenCounter,
      });
    },
  };

  const result = await persistSourceSync(
    {
      prisma: config.prisma,
      sourceId: config.sourceId,
      importBatchId: config.importBatchId,
      ingestionRunId: config.ingestionRunId,
      batchSize: config.batchSize,
      scope: {
        recordTypeKeys: [OBSIDIAN_PAGE_RECORD_TYPE_KEY, OBSIDIAN_BLOCK_RECORD_TYPE_KEY],
        chunkOwnerRecordTypeKeys: [OBSIDIAN_PAGE_RECORD_TYPE_KEY, OBSIDIAN_BLOCK_RECORD_TYPE_KEY],
        managedChunkTypeKeys: [...OBSIDIAN_SUPPORTED_CHUNK_LAYER_KEYS],
        relationTypeKeys: [...OBSIDIAN_RELATION_TYPES_IN_SCOPE],
        rawItemTypeKeys: [
          OBSIDIAN_MARKDOWN_RAW_ITEM_TYPE_KEY,
          OBSIDIAN_ATTACHMENT_RAW_ITEM_TYPE_KEY,
        ],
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

  return buildObsidianMetrics({ config, input, result });
};

const EMPTY_RAW_ITEM_TYPE_METRICS: SyncRawItemTypeMetrics = {
  newCount: 0,
  changedCount: 0,
  unchangedCount: 0,
  writtenCount: 0,
};

const buildObsidianMetrics = (input: {
  readonly config: PersistObsidianVaultConfig;
  readonly input: PersistObsidianVaultInput;
  readonly result: SourceSyncResult;
}): ObsidianPersistenceMetrics => {
  const { result } = input;
  const markdownMetrics =
    result.syncPlan.rawItemsByType[OBSIDIAN_MARKDOWN_RAW_ITEM_TYPE_KEY] ??
    EMPTY_RAW_ITEM_TYPE_METRICS;
  const attachmentMetrics =
    result.syncPlan.rawItemsByType[OBSIDIAN_ATTACHMENT_RAW_ITEM_TYPE_KEY] ??
    EMPTY_RAW_ITEM_TYPE_METRICS;

  return {
    pageCount: input.input.notes.length,
    blockCount: input.input.notes.flatMap((note) => note.blocks).length,
    relationCount: input.input.derivedGraph.relations.length,
    unresolvedLinkCount: input.input.derivedGraph.unresolvedLinkCount,
    ambiguousLinkCount: input.input.derivedGraph.ambiguousLinkCount,
    rawMarkdownItemCount: input.input.markdownFiles.length,
    rawAttachmentItemCount: input.input.attachmentFiles.length,
    mediaAssetCount: result.mediaAssetCount,
    createdOrUpdatedVersionCount: result.createdOrUpdatedVersionCount,
    staleRecordCount: result.syncPlan.staleRecordCount,
    chunkCount: result.chunkCount,
    embeddingCount: result.embeddingCount,
    syncPlan: {
      chunkRefreshMode: result.syncPlan.chunkRefreshMode,
      newFileCount: markdownMetrics.newCount,
      changedFileCount: markdownMetrics.changedCount,
      unchangedFileCount: markdownMetrics.unchangedCount,
      deletedNoteCount:
        result.syncPlan.staleRecordCountByRecordType[OBSIDIAN_PAGE_RECORD_TYPE_KEY] ?? 0,
      createdRecordCount: result.syncPlan.createdRecordCount,
      updatedRecordCount: result.syncPlan.updatedRecordCount,
      unchangedRecordCount: result.syncPlan.unchangedRecordCount,
      restoredRecordCount: result.syncPlan.restoredRecordCount,
      newVersionCount: result.syncPlan.newVersionCount,
      supersededVersionCount: result.syncPlan.supersededVersionCount,
      chunkRebuildOwnerCount: result.syncPlan.chunkRebuildOwnerCount,
      chunkKeptOwnerCount: result.syncPlan.chunkKeptOwnerCount,
      chunkRowsWrittenCount: result.syncPlan.chunkRowsWrittenCount,
      embeddingHealOwnerCount: result.syncPlan.embeddingHealOwnerCount,
      embeddingHealChunkCount: result.syncPlan.embeddingHealChunkCount,
      relationUpsertCount: result.syncPlan.relationUpsertCount,
      relationDeleteCount: result.syncPlan.relationDeleteCount,
      rawMarkdownItemsWrittenCount: markdownMetrics.writtenCount,
      rawAttachmentItemsWrittenCount: attachmentMetrics.writtenCount,
    },
    chunkProfileSnapshot: summarizeWindowProfiles(input.config.chunkLayers),
  };
};

export const buildObsidianRecordDrafts = (input: {
  readonly notes: readonly ParsedObsidianNote[];
  readonly parserVersion: string;
  readonly rendererVersion: string;
}): readonly SyncRecordDraft[] => {
  const pageDrafts = input.notes.map<SyncRecordDraft>((note) => {
    const signaturePayload = {
      kind: 'obsidian_page',
      parser_version: input.parserVersion,
      renderer_version: input.rendererVersion,
      source_path: note.sourcePath,
      content_sha256: note.contentSha256,
      title: note.title,
      frontmatter: note.frontmatter.raw,
    };
    const metadata = {
      source_kind: 'obsidian_page',
      source_path: note.sourcePath,
      title: note.title,
      aliases: note.frontmatter.aliases,
      tags: [...new Set([...note.frontmatter.tags, ...note.tags.map((tag) => tag.tag)])],
      headings: note.headings,
      tasks: note.tasks,
      markdown_links: note.markdownLinks,
      comments_hidden_count: note.commentCount,
      frontmatter: note.frontmatter.raw,
      content_sha256: note.contentSha256,
      source_stat: note.sourceStat,
    };

    return {
      externalId: note.externalId,
      recordTypeKey: OBSIDIAN_PAGE_RECORD_TYPE_KEY,
      collectionKey: OBSIDIAN_VAULT_COLLECTION_KEY,
      modality: ContentModality.TEXT,
      occurredAt: note.occurredAt,
      metadata,
      contentSignature: sha256Hex(JSON.stringify(signaturePayload)),
      version: {
        title: note.title,
        bodyText: note.bodyText,
        startAt: note.occurredAt,
        metadata: {
          ...metadata,
          normalization_version: OBSIDIAN_NORMALIZATION_VERSION,
          parser_version: input.parserVersion,
          renderer_version: input.rendererVersion,
        },
      },
      rawItemLinks: [
        {
          rawTypeKey: OBSIDIAN_MARKDOWN_RAW_ITEM_TYPE_KEY,
          sourcePath: note.sourcePath,
          derivationTypeKey: 'source_markdown',
        },
      ],
    };
  });
  const blockDrafts = input.notes.flatMap((note) => {
    // Stat-derived occurredAt values are volatile under iCloud; only dates
    // derived from note content may participate in the change signature.
    const stableOccurredAtIso = hasStableObsidianOccurredAt(note)
      ? note.occurredAt?.toISOString() ?? null
      : null;

    return note.blocks.map<SyncRecordDraft>((block) => {
      const signaturePayload = {
        kind: 'obsidian_block',
        parser_version: input.parserVersion,
        renderer_version: input.rendererVersion,
        source_path: note.sourcePath,
        page_external_id: note.externalId,
        occurred_at: stableOccurredAtIso,
        anchor_id: block.anchorId,
        block_external_id: block.externalId,
        line_start: block.lineStart,
        line_end: block.lineEnd,
        sibling_index: block.siblingIndex,
        list_depth: block.listDepth,
        heading_path: block.headingPath,
        normalization_steps: block.normalizationSteps,
        text: block.text,
      };
      const metadata = {
        source_kind: 'obsidian_block',
        source_path: note.sourcePath,
        page_external_id: note.externalId,
        anchor_id: block.anchorId,
        line_start: block.lineStart,
        line_end: block.lineEnd,
        sibling_index: block.siblingIndex,
        list_depth: block.listDepth,
        heading_path: block.headingPath,
        normalization_steps: block.normalizationSteps,
      };

      return {
        externalId: block.externalId,
        recordTypeKey: OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
        collectionKey: OBSIDIAN_VAULT_COLLECTION_KEY,
        modality: ContentModality.TEXT,
        occurredAt: note.occurredAt,
        metadata,
        contentSignature: sha256Hex(JSON.stringify(signaturePayload)),
        version: {
          title: null,
          bodyText: block.text,
          startAt: note.occurredAt,
          metadata: {
            ...metadata,
            normalization_version: OBSIDIAN_NORMALIZATION_VERSION,
            parser_version: input.parserVersion,
            renderer_version: input.rendererVersion,
          },
        },
        rawItemLinks: [
          {
            rawTypeKey: OBSIDIAN_MARKDOWN_RAW_ITEM_TYPE_KEY,
            sourcePath: note.sourcePath,
            derivationTypeKey: 'source_markdown',
          },
        ],
      };
    });
  });

  return [...pageDrafts, ...blockDrafts];
};

const withObsidianVersionStamps = (
  draft: SyncRecordDraft,
  config: Pick<PersistObsidianVaultConfig, 'chunkingVersion' | 'tokenCounterKey'>
): SyncRecordDraft => ({
  ...draft,
  version: {
    ...draft.version,
    metadata: {
      ...draft.version.metadata,
      chunking_version: config.chunkingVersion,
      token_counter_key: config.tokenCounterKey,
    },
  },
});

const buildObsidianRelationDrafts = (
  derivedGraph: ObsidianDerivedGraph
): readonly SyncRelationDraft[] =>
  derivedGraph.relations.map((relation) => ({
    fromRecordTypeKey: relation.fromRecordTypeKey,
    fromExternalId: relation.fromExternalId,
    toRecordTypeKey: relation.toRecordTypeKey,
    toExternalId: relation.toExternalId,
    relationTypeKey: relation.relationType,
    metadata: relation.metadata,
  }));

const buildMarkdownRawItemDrafts = (
  files: readonly ObsidianReadMarkdownFile[]
): readonly SyncRawItemDraft[] =>
  files.map((file) => ({
    rawTypeKey: OBSIDIAN_MARKDOWN_RAW_ITEM_TYPE_KEY,
    sourcePath: file.relativePath,
    externalId: file.relativePath,
    textPayload: file.rawMarkdown,
    filePath: file.absolutePath,
    mimeType: 'text/markdown',
    fileSizeBytes: file.postReadStat.sizeBytes,
    sha256: file.sha256,
    metadata: {
      source_path: file.relativePath,
      pre_read_stat: file.preReadStat,
      post_read_stat: file.postReadStat,
    },
  }));

const buildAttachmentRawItemDrafts = (
  files: readonly ObsidianReadAttachmentFile[]
): readonly SyncRawItemDraft[] =>
  files.map((file) => ({
    rawTypeKey: OBSIDIAN_ATTACHMENT_RAW_ITEM_TYPE_KEY,
    sourcePath: file.relativePath,
    externalId: file.relativePath,
    filePath: file.absolutePath,
    mimeType: file.mimeType,
    fileSizeBytes: file.stat.sizeBytes,
    sha256: file.sha256,
    metadata: {
      source_path: file.relativePath,
      stat: file.stat,
    },
  }));

const buildObsidianMediaAssetDrafts = (
  files: readonly ObsidianReadAttachmentFile[]
): readonly SyncMediaAssetDraft[] =>
  files.map((file) => ({
    storagePath: file.relativePath,
    externalId: file.relativePath,
    modality: toAssetModality(file.mimeType),
    mimeType: file.mimeType,
    sha256: file.sha256,
    fileSizeBytes: file.stat.sizeBytes,
    metadata: {
      source_path: file.relativePath,
      vault_relative_path: file.relativePath,
      stat: file.stat,
    },
  }));

const buildObsidianVersionAssetLinks = (
  derivedGraph: ObsidianDerivedGraph,
  notes: readonly ParsedObsidianNote[]
): readonly SyncVersionAssetLinkDraft[] => {
  const attachmentPathsByNoteExternalId = buildAttachmentPathsByNoteExternalId(
    derivedGraph,
    notes
  );

  return notes.flatMap((note) => {
    const attachmentPaths = attachmentPathsByNoteExternalId[note.externalId] ?? [];

    return attachmentPaths.map((attachmentPath, index) => ({
      ownerRecordTypeKey: OBSIDIAN_PAGE_RECORD_TYPE_KEY,
      ownerExternalId: note.externalId,
      storagePath: attachmentPath,
      roleKey: 'referenced_asset',
      sortOrder: index,
      metadata: {
        source_path: note.sourcePath,
        asset_path: attachmentPath,
      },
    }));
  });
};

const buildAttachmentPathsByNoteExternalId = (
  derivedGraph: ObsidianDerivedGraph,
  notes: readonly ParsedObsidianNote[]
): Readonly<Record<string, readonly string[] | undefined>> => {
  const sourcePathToExternalId = new Map(notes.map((note) => [note.sourcePath, note.externalId]));
  const pathsByNote = new Map<string, string[]>();

  derivedGraph.attachmentReferences.forEach((reference) => {
    const noteExternalId = sourcePathToExternalId.get(reference.sourcePath);

    if (noteExternalId === undefined) {
      return;
    }

    const existing = pathsByNote.get(noteExternalId);

    if (existing === undefined) {
      pathsByNote.set(noteExternalId, [reference.targetAttachmentPath]);
      return;
    }

    if (!existing.includes(reference.targetAttachmentPath)) {
      existing.push(reference.targetAttachmentPath);
    }
  });

  return Object.fromEntries(pathsByNote);
};

export const resolveStaleObsidianRecordIds = (input: {
  readonly activeRecordIdentities: readonly ObsidianRecordIdentity[];
  readonly storedRecords: readonly {
    readonly id: string;
    readonly recordTypeKey: string;
    readonly externalId: string | null;
  }[];
}): readonly string[] => resolveStaleSyncRecordIds(input);

const toAssetModality = (mimeType: string | null): ContentModality => {
  if (mimeType?.startsWith('image/') === true) {
    return ContentModality.IMAGE;
  }

  if (mimeType?.startsWith('audio/') === true) {
    return ContentModality.AUDIO;
  }

  if (mimeType?.startsWith('video/') === true) {
    return ContentModality.VIDEO;
  }

  return ContentModality.MIXED;
};
