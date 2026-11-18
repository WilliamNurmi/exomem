import { ChunkLayerConfig } from '../chunking';
import { VectorizationBackendConfig } from '../vectorization';

export interface ObsidianVaultAppConfig {
  readonly attachmentFolderPath?: string;
  readonly userIgnoreFilters: readonly string[];
  readonly propertiesInDocument?: string;
}

export interface ObsidianFileStatSnapshot {
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly mode: number;
}

export interface ObsidianManifestFile {
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly stat: ObsidianFileStatSnapshot;
}

export interface ObsidianVaultManifest {
  readonly vaultPath: string;
  readonly vaultName: string;
  readonly appConfig: ObsidianVaultAppConfig;
  readonly markdownFiles: readonly ObsidianManifestFile[];
  readonly attachmentFiles: readonly ObsidianManifestFile[];
  readonly ignoredPathCount: number;
}

export interface ObsidianReadMarkdownFile extends ObsidianManifestFile {
  readonly rawMarkdown: string;
  readonly sha256: string;
  readonly preReadStat: ObsidianFileStatSnapshot;
  readonly postReadStat: ObsidianFileStatSnapshot;
}

export interface ObsidianReadAttachmentFile extends ObsidianManifestFile {
  readonly sha256: string;
  readonly mimeType: string | null;
}

export interface ObsidianFrontmatter {
  readonly title?: string;
  readonly aliases: readonly string[];
  readonly tags: readonly string[];
  readonly created?: Date;
  readonly updated?: Date;
  readonly llmOwned: boolean;
  readonly exomemGenerated?: string;
  readonly raw: Record<string, unknown>;
}

export interface ObsidianHeading {
  readonly lineNumber: number;
  readonly depth: number;
  readonly text: string;
  readonly path: readonly string[];
}

export interface ObsidianTask {
  readonly lineNumber: number;
  readonly checked: boolean;
  readonly text: string;
}

export interface ObsidianTag {
  readonly tag: string;
  readonly lineNumber: number;
}

export type ObsidianLinkSubpath =
  | {
      readonly kind: 'heading';
      readonly heading: string;
    }
  | {
      readonly kind: 'block';
      readonly blockId: string;
    };

export interface ObsidianLinkOccurrence {
  readonly sourcePath: string;
  readonly lineNumber: number;
  readonly startColumn: number;
  readonly endColumn: number;
  readonly rawText: string;
  readonly rawTarget: string;
  readonly targetPath: string;
  readonly subpath?: ObsidianLinkSubpath;
  readonly alias?: string;
  readonly embed: boolean;
}

export interface ObsidianMarkdownLinkOccurrence {
  readonly sourcePath: string;
  readonly lineNumber: number;
  readonly rawText: string;
  readonly label: string;
  readonly href: string;
}

export interface ObsidianBlockAnchor {
  readonly anchorId: string;
  readonly externalId: string;
  readonly pagePath: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly siblingIndex: number;
  readonly listDepth: number;
  readonly headingPath: readonly string[];
  readonly text: string;
  readonly sourceLines: readonly {
    readonly lineNumber: number;
    readonly text: string;
  }[];
  readonly normalizationSteps: readonly string[];
}

export interface ParsedObsidianNote {
  readonly sourcePath: string;
  readonly externalId: string;
  readonly title: string;
  readonly frontmatter: ObsidianFrontmatter;
  readonly rawMarkdown: string;
  readonly bodyMarkdown: string;
  readonly bodyText: string;
  readonly contentSha256: string;
  readonly sourceStat: ObsidianFileStatSnapshot;
  readonly occurredAt: Date | null;
  readonly headings: readonly ObsidianHeading[];
  readonly blocks: readonly ObsidianBlockAnchor[];
  readonly links: readonly ObsidianLinkOccurrence[];
  readonly markdownLinks: readonly ObsidianMarkdownLinkOccurrence[];
  readonly tasks: readonly ObsidianTask[];
  readonly tags: readonly ObsidianTag[];
  readonly commentCount: number;
}

export interface ObsidianResolutionWarning {
  readonly code: string;
  readonly message: string;
  readonly context?: Record<string, unknown>;
}

export interface ResolvedObsidianLinkOccurrence extends ObsidianLinkOccurrence {
  readonly targetKind: 'page' | 'block' | 'attachment' | 'unresolved';
  readonly targetPagePath?: string;
  readonly targetBlockExternalId?: string;
  readonly targetAttachmentPath?: string;
  readonly resolutionStrategy?: string;
  readonly unresolvedReason?: string;
}

export interface ResolvedObsidianAttachmentReference {
  readonly sourcePath: string;
  readonly lineNumber: number;
  readonly rawText: string;
  readonly rawTarget: string;
  readonly targetAttachmentPath: string;
  readonly resolutionStrategy: string;
  readonly linkSyntax: 'wikilink' | 'markdown';
}

export interface ObsidianRelationDraft {
  readonly fromExternalId: string;
  readonly fromRecordTypeKey: 'note_page' | 'note_block';
  readonly toExternalId: string;
  readonly toRecordTypeKey: 'note_page' | 'note_block';
  readonly relationType: ObsidianRelationType;
  readonly metadata: Record<string, unknown>;
}

export type ObsidianRelationType =
  | 'outline_parent'
  | 'ref_page'
  | 'ref_block'
  | 'embed_page'
  | 'embed_block';

export interface ObsidianDerivedGraph {
  readonly relations: readonly ObsidianRelationDraft[];
  readonly resolvedLinks: readonly ResolvedObsidianLinkOccurrence[];
  readonly attachmentReferences: readonly ResolvedObsidianAttachmentReference[];
  readonly referencedAttachmentPaths: readonly string[];
  readonly warnings: readonly ObsidianResolutionWarning[];
  readonly unresolvedLinkCount: number;
  readonly ambiguousLinkCount: number;
}

export interface ObsidianRenderConstraints {
  readonly maxEmbedDepth: number;
  readonly maxExpandedNodes: number;
  readonly maxOutputChars: number;
}

export interface ObsidianBlockViewDraft {
  readonly blockExternalId: string;
  readonly canonicalText: string;
  readonly renderedText: string;
  readonly shouldPersistRendered: boolean;
  readonly metadata: Record<string, unknown>;
}

export interface ObsidianPageSectionLineDraft {
  readonly lineKey: string;
  readonly lineIndex: number;
  readonly depth: number;
  readonly sourceBlockExternalId?: string;
  readonly text: string;
  readonly metadata: Record<string, unknown>;
}

export interface ObsidianPageSectionDraft {
  readonly pageExternalId: string;
  readonly sectionKey: string;
  readonly sectionIndex: number;
  readonly text: string;
  readonly lines: readonly ObsidianPageSectionLineDraft[];
  readonly metadata: Record<string, unknown>;
}

export interface ObsidianPageOutlineLineDraft {
  readonly lineKey: string;
  readonly lineIndex: number;
  readonly depth: number;
  readonly sourceBlockExternalId?: string;
  readonly text: string;
  readonly metadata: Record<string, unknown>;
}

export interface ObsidianPageOutlineDraft {
  readonly pageExternalId: string;
  readonly outlineKey: string;
  readonly text: string;
  readonly lines: readonly ObsidianPageOutlineLineDraft[];
  readonly metadata: Record<string, unknown>;
}

export interface ObsidianRenderedViews {
  readonly blockViews: readonly ObsidianBlockViewDraft[];
  readonly pageSections: readonly ObsidianPageSectionDraft[];
  readonly pageOutlines: readonly ObsidianPageOutlineDraft[];
  readonly warnings: readonly ObsidianResolutionWarning[];
}

export interface ObsidianChunkingConfig {
  readonly chunkingVersion: string;
  readonly layers: readonly ChunkLayerConfig[];
  readonly maxEmbedDepth: number;
  readonly maxExpandedNodes: number;
  readonly maxOutputChars: number;
}

export interface ObsidianVectorizationConfig {
  readonly vectorizationVersion: string;
  readonly backend: VectorizationBackendConfig;
}

export interface ObsidianIngestionConfig {
  readonly vaultPath: string;
  readonly vaultKey: string;
  readonly importLabel?: string;
  readonly includeGlobs: readonly string[];
  readonly excludeGlobs: readonly string[];
  readonly honorObsidianIgnoreFilters: boolean;
  readonly includeLlmWiki: boolean;
  readonly llmOwnedPathPrefixes: readonly string[];
  readonly includeExomemGenerated: boolean;
  readonly includeAttachments: boolean;
  readonly includeUnreferencedAttachments: boolean;
  readonly noteLimit?: number;
  readonly fileLimit?: number;
  readonly batchSize: number;
  readonly parserVersion: string;
  readonly rendererVersion: string;
  readonly localTimezone: string;
  readonly failOnFileChangeDuringRead: boolean;
  readonly chunkRefreshMode: 'changed' | 'all';
  readonly chunking: ObsidianChunkingConfig;
  readonly vectorization: ObsidianVectorizationConfig;
  readonly profile: boolean;
}
