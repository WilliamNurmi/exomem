import { ChunkLayerConfig } from '../chunking';
import { VectorizationBackendConfig } from '../vectorization';

export interface RoamUserReference {
  readonly ':user/uid'?: string;
}

export interface RoamUidReference {
  readonly uid?: string;
}

export interface RoamBlockUidReference {
  readonly ':block/uid'?: string;
}

export interface RoamBlockNodeRaw {
  readonly uid: string;
  readonly string: string;
  readonly 'edit-time': number;
  readonly 'create-time'?: number;
  readonly ':edit/user'?: RoamUserReference;
  readonly ':create/user'?: RoamUserReference;
  readonly children?: readonly RoamBlockNodeRaw[];
  readonly refs?: readonly RoamUidReference[];
  readonly ':block/refs'?: readonly RoamBlockUidReference[];
  readonly ':children/view-type'?: string;
  readonly heading?: 1 | 2 | 3;
  readonly props?: Record<string, unknown>;
  readonly ':block/props'?: Record<string, unknown>;
}

export interface RoamPageNodeRaw {
  readonly uid: string;
  readonly title: string;
  readonly 'edit-time': number;
  readonly 'create-time'?: number;
  readonly ':edit/user'?: RoamUserReference;
  readonly ':create/user'?: RoamUserReference;
  readonly ':log/id'?: number;
  readonly ':children/view-type'?: string;
  readonly children?: readonly RoamBlockNodeRaw[];
}

export type RoamSyntaxKind =
  | 'page_ref'
  | 'block_ref'
  | 'page_alias'
  | 'block_alias'
  | 'block_embed'
  | 'page_embed'
  | 'page_embed_variant'
  | 'tag_ref';

export interface RoamSyntaxOccurrence {
  readonly kind: RoamSyntaxKind;
  readonly rawText: string;
  readonly start: number;
  readonly end: number;
  readonly aliasText?: string;
  readonly blockUid?: string;
  readonly pageTitle?: string;
}

export interface RoamValidationWarning {
  readonly code: string;
  readonly message: string;
  readonly context?: Record<string, unknown>;
}

export interface ParsedRoamPage {
  readonly uid: string;
  readonly titleRaw: string;
  readonly titleNormalized: string;
  readonly normalizationSteps: readonly string[];
  readonly occurredAt: Date;
  readonly editTimeMs: number;
  readonly createTimeMs?: number;
  readonly topLevelBlockUids: readonly string[];
  readonly rawMetadata: Record<string, unknown>;
}

export interface ParsedRoamBlock {
  readonly uid: string;
  readonly pageUid: string;
  readonly parentUid: string;
  readonly parentType: 'page' | 'block';
  readonly siblingIndex: number;
  readonly outlineIndex: number;
  readonly childBlockUids: readonly string[];
  readonly textRaw: string;
  readonly textNormalized: string;
  readonly normalizationSteps: readonly string[];
  readonly isReferenceOnlyText: boolean;
  readonly occurredAt: Date;
  readonly editTimeMs: number;
  readonly createTimeMs?: number;
  readonly refsUids: readonly string[];
  readonly syntaxOccurrences: readonly RoamSyntaxOccurrence[];
  readonly rawMetadata: Record<string, unknown>;
}

export interface RoamParseResult {
  readonly pages: readonly ParsedRoamPage[];
  readonly blocks: readonly ParsedRoamBlock[];
  readonly warnings: readonly RoamValidationWarning[];
}

export type RoamRelationType =
  | 'outline_parent'
  | 'ref_page'
  | 'ref_block'
  | 'embed_block'
  | 'embed_page';

export interface RoamRelationDraft {
  readonly fromUid: string;
  readonly toUid: string;
  readonly relationType: RoamRelationType;
  readonly metadata: Record<string, unknown>;
}

export interface RoamPlaceholderDraft {
  readonly uid: string;
  readonly inferredRecordTypeKey: 'note_page' | 'note_block';
  readonly reason: string;
}

export interface RoamDerivedGraph {
  readonly relations: readonly RoamRelationDraft[];
  readonly placeholders: readonly RoamPlaceholderDraft[];
  readonly warnings: readonly RoamValidationWarning[];
  readonly unresolvedRefCount: number;
}

export interface RoamRenderConstraints {
  readonly maxEmbedDepth: number;
  readonly maxExpandedNodes: number;
  readonly maxOutputChars: number;
}

export interface RoamBlockViewDraft {
  readonly blockUid: string;
  readonly canonicalText: string;
  readonly renderedText: string;
  readonly shouldPersistRendered: boolean;
  readonly metadata: Record<string, unknown>;
}

export interface RoamPageSectionDraft {
  readonly pageUid: string;
  readonly sectionKey: string;
  readonly sectionIndex: number;
  readonly rootBlockUid?: string;
  readonly text: string;
  readonly sourceBlockUid?: string;
  readonly lines?: readonly RoamPageSectionLineDraft[];
  readonly metadata: Record<string, unknown>;
}

export interface RoamPageSectionLineDraft {
  readonly lineKey: string;
  readonly lineIndex: number;
  readonly depth: number;
  readonly sourceBlockUid?: string;
  readonly text: string;
  readonly metadata: Record<string, unknown>;
}

export interface RoamPageOutlineDraft {
  readonly pageUid: string;
  readonly outlineKey: string;
  readonly text: string;
  readonly lines: readonly RoamPageOutlineLineDraft[];
  readonly metadata: Record<string, unknown>;
}

export interface RoamPageOutlineLineDraft {
  readonly lineKey: string;
  readonly lineIndex: number;
  readonly depth: number;
  readonly sourceBlockUid?: string;
  readonly text: string;
  readonly metadata: Record<string, unknown>;
}

export interface RoamRenderedViews {
  readonly blockViews: readonly RoamBlockViewDraft[];
  readonly pageSections: readonly RoamPageSectionDraft[];
  readonly pageOutlines: readonly RoamPageOutlineDraft[];
  readonly warnings: readonly RoamValidationWarning[];
}

export interface RoamChunkingConfig {
  readonly chunkingVersion: string;
  readonly layers: readonly ChunkLayerConfig[];
  readonly forceRenderAllBlocks: boolean;
  readonly maxEmbedDepth: number;
  readonly maxExpandedNodes: number;
  readonly maxOutputChars: number;
}

export interface RoamVectorizationConfig {
  readonly vectorizationVersion: string;
  readonly backend: VectorizationBackendConfig;
}

export interface RoamIngestionConfig {
  readonly sourceDirectoryPath: string;
  readonly exportFilePath?: string;
  readonly fileNameContains?: string;
  readonly importLabel?: string;
  readonly pageLimit?: number;
  readonly blockLimit?: number;
  readonly batchSize: number;
  readonly parserVersion: string;
  readonly rendererVersion: string;
  readonly chunking: RoamChunkingConfig;
  readonly chunkRefreshMode: 'changed' | 'all';
  readonly vectorization: RoamVectorizationConfig;
  readonly profile: boolean;
}
