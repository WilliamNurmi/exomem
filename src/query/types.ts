import { ContentModality } from '@prisma/client';

export type IdRef = {
  readonly id: string;
};

export type ExternalRef = {
  readonly sourceKey: string;
  readonly recordTypeKey: string;
  readonly externalId: string;
};

export type RecordRef = IdRef | ExternalRef;

export type TextViewKey = 'canonical' | 'rendered' | 'agent';

export type ReadFormat = 'markdown' | 'json' | 'both';

export type SearchMode = 'semantic' | 'lexical' | 'hybrid';

export type RecordVersionSelector = 'current' | number;

export interface TimeRange {
  readonly gte?: string;
  readonly lte?: string;
}

export interface PersonFilter {
  readonly personIds?: readonly string[];
  readonly identityIds?: readonly string[];
  readonly nameQuery?: string;
  readonly rolesAnyOf?: readonly string[];
  readonly includeAuthor?: boolean;
  readonly includeParticipants?: boolean;
}

export interface LocationFilter {
  readonly near?: {
    readonly lat: number;
    readonly lon: number;
    readonly radiusMeters: number;
  };
  readonly capturedAt?: TimeRange;
}

export type MetadataPredicate =
  | {
      readonly path: string;
      readonly op: 'exists';
    }
  | {
      readonly path: string;
      readonly op: 'eq';
      readonly value: unknown;
    }
  | {
      readonly path: string;
      readonly op: 'contains';
      readonly value: unknown;
    };

// Internal-only: hides whole sources or collections from a query. Produced by the
// remote exposure policy; never accepted from MCP tool input (strict schemas).
// A media asset as hosts see it: addressed by exomem://asset URIs, never by a
// storage path. thumbnailUri is set for images only.
export interface RecordAssetSummary {
  readonly id: string;
  readonly modality: ContentModality;
  readonly roleKey: string;
  readonly mimeType?: string;
  readonly fileSizeBytes?: number;
  readonly width?: number;
  readonly height?: number;
  readonly uri: string;
  readonly thumbnailUri?: string;
}

export type AssetVariant = 'original' | 'thumbnail';

export interface ReadAssetRequest {
  readonly assetId: string;
  readonly variant?: AssetVariant;
  // Internal: set by the exposure policy scoping, never by hosts.
  readonly exclude?: RecordVisibilityExclusions;
}

export interface ReadAssetResponse {
  readonly asset: RecordAssetSummary & {
    readonly sourceKey: string;
  };
  readonly variant: AssetVariant;
  readonly mimeType: string;
  readonly bytes: Buffer;
}

export interface RecordVisibilityExclusions {
  readonly sourceKeys?: readonly string[];
  readonly collectionIds?: readonly string[];
}

export interface ExomemFilter {
  readonly sourceKeys?: readonly string[];
  readonly sourceCategoryKeys?: readonly string[];
  readonly collectionIds?: readonly string[];
  readonly collectionTypeKeys?: readonly string[];
  readonly recordTypeKeys?: readonly string[];
  readonly modalities?: readonly ContentModality[];
  readonly occurredAt?: TimeRange;
  readonly startAt?: TimeRange;
  readonly endAt?: TimeRange;
  readonly people?: PersonFilter;
  readonly location?: LocationFilter;
  readonly metadata?: readonly MetadataPredicate[];
  readonly hasOutgoingRelations?: {
    readonly relationTypeKeys?: readonly string[];
    readonly to?: RecordRef;
  };
  readonly hasIncomingRelations?: {
    readonly relationTypeKeys?: readonly string[];
    readonly from?: RecordRef;
  };
  readonly exclude?: RecordVisibilityExclusions;
}

export interface RecordSummary {
  readonly id: string;
  readonly externalRef?: {
    readonly sourceKey: string;
    readonly recordTypeKey: string;
    readonly externalId?: string;
  };
  readonly sourceKey: string;
  readonly collectionId?: string;
  readonly recordTypeKey: string;
  readonly modality: ContentModality;
  readonly occurredAt?: string;
  readonly title?: string;
  readonly author?: {
    readonly personId?: string;
    readonly displayName?: string;
  };
  readonly snippet?: string;
}

export interface ChunkSummary {
  readonly id: string;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly chunkIndex: number;
  readonly text: string;
  readonly tokenCount?: number;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: string;
  readonly endMs?: string;
}

export interface ParticipantPreview {
  readonly personId: string;
  readonly displayName?: string;
  readonly roleKey: string;
}

export interface TextChunkSourceSummary {
  readonly sourceRecordVersionId: string;
  readonly sourceUnitKey: string;
  readonly sourceUnitIndex: number;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: string;
  readonly endMs?: string;
  readonly metadata?: {
    readonly chunk_text_char_start?: number;
    readonly chunk_text_char_end?: number;
    readonly window_group_key?: string;
    readonly window_group_order?: number;
  };
}

export interface SearchScore {
  readonly semantic?: number;
  readonly lexical?: number;
  readonly hybrid?: number;
  readonly matchKind?: string;
  readonly pinned?: boolean;
}

export type PassageRef = string;

export interface Passage {
  readonly passageRef: PassageRef;
  readonly text: string;
  readonly anchorRank?: number;
  readonly score?: SearchScore;
  readonly orientingLabel?: string;
  readonly additionalMatchesCount?: number;
  readonly highlights?: readonly {
    readonly start: number;
    readonly end: number;
  }[];
}

export interface RecordPassageHit {
  readonly hitType: 'record';
  readonly score?: SearchScore;
  readonly record: RecordSummary & {
    readonly participantsPreview?: readonly ParticipantPreview[];
  };
  readonly version: {
    readonly id: string;
    readonly version?: number;
  };
  readonly passages: readonly Passage[];
  readonly internals?: Record<string, unknown>;
  readonly resources: {
    readonly recordMarkdownUri: string;
  };
}

export interface SearchRequest {
  readonly query: string;
  readonly queryInstruction?: string;
  readonly mode?: SearchMode;
  readonly textView?: Exclude<TextViewKey, 'agent'>;
  readonly filter?: ExomemFilter;
  readonly topK?: number;
  readonly cursor?: string;
  readonly includeInternals?: boolean;
  readonly includeHighlights?: boolean;
  readonly includeFacets?: boolean;
  readonly chunkTypeKeys?: readonly string[];
  readonly profileKey?: string;
}

export interface SearchResponse {
  readonly hits: readonly RecordPassageHit[];
  readonly facets?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly nextCursor?: string;
}

export interface GetRequest {
  readonly exclude?: RecordVisibilityExclusions;
  readonly target:
    | {
        readonly ref: RecordRef;
      }
    | {
        readonly passageRef: PassageRef;
      }
    | {
        readonly textChunkId: string;
      };
  readonly version?: RecordVersionSelector;
  readonly textView?: TextViewKey;
  readonly format?: ReadFormat;
  readonly include?: {
    readonly metadata?: boolean;
    readonly participants?: boolean;
    readonly reactions?: boolean;
    readonly reactionSnapshot?: string;
    readonly relationsSummary?: boolean;
    readonly rawProvenance?: boolean;
    readonly assets?: boolean;
    readonly locations?: boolean;
  };
  readonly includeInternals?: boolean;
  readonly sectionCursor?: string;
  readonly maxChars?: number;
  readonly chunkWindow?: {
    readonly before?: number;
    readonly after?: number;
  };
}

export interface GetResponse {
  readonly record: {
    readonly id: string;
    readonly externalRef?: {
      readonly sourceKey: string;
      readonly recordTypeKey: string;
      readonly externalId?: string;
    };
    readonly sourceKey: string;
    readonly collectionId?: string;
    readonly recordTypeKey: string;
    readonly modality: ContentModality;
    readonly occurredAt?: string;
    readonly metadata?: unknown;
  };
  readonly version: {
    readonly id: string;
    readonly version: number;
    readonly title?: string;
    readonly languageCode?: string;
    readonly startAt?: string;
    readonly endAt?: string;
    readonly durationMs?: number;
    readonly localTimezone?: string;
    readonly localUtcOffsetMinutes?: number;
    readonly metadata?: unknown;
  };
  readonly text?: string;
  readonly focusPassageRef?: PassageRef;
  readonly sections?: readonly {
    readonly passageRef: PassageRef;
    readonly text: string;
    readonly orientingLabel?: string;
  }[];
  readonly nextSectionCursor?: string;
  readonly internals?: Record<string, unknown>;
  readonly related?: {
    readonly participants?: readonly ParticipantPreview[];
    readonly assets?: readonly RecordAssetSummary[];
    readonly locations?: readonly {
      readonly latitude: number;
      readonly longitude: number;
      readonly capturedAt?: string;
    }[];
    readonly reactions?: import('./chat-reactions').ReactionSummary;
    readonly relationsSummary?: {
      readonly outgoing: Readonly<Record<string, number>>;
      readonly incoming: Readonly<Record<string, number>>;
    };
    readonly rawProvenance?: {
      readonly importBatchId?: string;
      readonly ingestionRunId?: string;
      readonly rawItems?: readonly {
        readonly id: string;
        readonly sourcePath: string;
        readonly sha256?: string;
        readonly mimeType?: string;
      }[];
    };
  };
  readonly resources: {
    readonly recordMarkdownUri: string;
  };
}

export interface ExpandRequest {
  readonly ref: RecordRef;
  readonly textView?: Exclude<TextViewKey, 'agent'>;
  readonly outline?: {
    readonly relationTypeKey?: 'outline_parent';
    readonly ancestorsDepth?: number;
    readonly childrenDepth?: number;
    readonly includeSiblings?: boolean;
    readonly siblingLimit?: number;
  };
  readonly temporalContext?: {
    readonly withinCollection?: boolean;
    readonly before?: number;
    readonly after?: number;
  };
  readonly links?: {
    readonly outgoing?: {
      readonly relationTypeKeys?: readonly string[];
      readonly limit?: number;
    };
    readonly incoming?: {
      readonly relationTypeKeys?: readonly string[];
      readonly limit?: number;
    };
    readonly hops?: number;
  };
  readonly include?: {
    readonly recordSnippets?: boolean;
    readonly edgeMetadata?: boolean;
  };
}

export interface ExpandResponse {
  readonly focus: {
    readonly record: RecordSummary;
  };
  readonly outline?: {
    readonly ancestors: readonly {
      readonly record: RecordSummary;
      readonly edge?: {
        readonly relationTypeKey: string;
        readonly metadata?: unknown;
      };
    }[];
    readonly siblings: readonly {
      readonly record: RecordSummary;
      readonly edge?: {
        readonly relationTypeKey: string;
        readonly metadata?: unknown;
      };
    }[];
    readonly children: readonly {
      readonly record: RecordSummary;
      readonly edge?: {
        readonly relationTypeKey: string;
        readonly metadata?: unknown;
      };
    }[];
  };
  readonly temporal?: {
    readonly before: readonly {
      readonly record: RecordSummary;
    }[];
    readonly after: readonly {
      readonly record: RecordSummary;
    }[];
  };
  readonly links?: {
    readonly outgoing: readonly {
      readonly relationTypeKey: string;
      readonly to: {
        readonly record: RecordSummary;
      };
      readonly metadata?: unknown;
    }[];
    readonly incoming: readonly {
      readonly relationTypeKey: string;
      readonly from: {
        readonly record: RecordSummary;
      };
      readonly metadata?: unknown;
    }[];
    readonly subgraph?: {
      readonly nodes: readonly RecordSummary[];
      readonly edges: readonly {
        readonly fromRecordId: string;
        readonly toRecordId: string;
        readonly relationTypeKey: string;
        readonly metadata?: unknown;
      }[];
    };
  };
  readonly resources?: {
    readonly focusRecordMarkdownUri: string;
  };
}

export interface ListCollectionsRequest {
  readonly query?: string;
  readonly filter?: {
    readonly sourceKeys?: readonly string[];
    readonly collectionTypeKeys?: readonly string[];
    readonly personId?: string;
    readonly exclude?: RecordVisibilityExclusions;
  };
  readonly limit?: number;
  readonly cursor?: string;
}

export interface ListCollectionsResponse {
  readonly collections: readonly {
    readonly id: string;
    readonly sourceKey: string;
    readonly collectionTypeKey: string;
    readonly externalId?: string;
    readonly externalPath?: string;
    readonly title?: string;
    readonly isPending?: boolean;
    readonly isStillParticipant?: boolean;
    readonly metadata?: unknown;
  }[];
  readonly nextCursor?: string;
}

export interface ListRecordsRequest {
  readonly reaction?: {
    readonly emoji?: string;
    readonly actorKey?: string;
    readonly actor?: string;
    readonly status?: 'observed' | 'retained';
  };
  readonly filter?: ExomemFilter;
  readonly sort?: 'occurredAt_asc' | 'occurredAt_desc' | 'startAt_asc' | 'startAt_desc';
  readonly limit?: number;
  readonly cursor?: string;
  readonly includeSnippets?: boolean;
  readonly textView?: Exclude<TextViewKey, 'agent'>;
}

export interface ListRecordsResponse {
  readonly records: readonly {
    readonly id: string;
    readonly externalRef?: {
      readonly sourceKey: string;
      readonly recordTypeKey: string;
      readonly externalId?: string;
    };
    readonly sourceKey: string;
    readonly collectionId?: string;
    readonly recordTypeKey: string;
    readonly modality: ContentModality;
    readonly occurredAt?: string;
    readonly title?: string;
    readonly snippet?: string;
    readonly resources: {
      readonly recordMarkdownUri: string;
    };
  }[];
  readonly nextCursor?: string;
}

export interface ResolvePersonRequest {
  readonly query: string;
  readonly sourceKey?: string;
  readonly limit?: number;
  readonly exclude?: RecordVisibilityExclusions;
}

export interface ResolvePersonResponse {
  readonly matches: readonly {
    readonly person: {
      readonly id: string;
      readonly displayName?: string;
      readonly isPrimaryUser: boolean;
    };
    readonly identities: readonly {
      readonly id: string;
      readonly sourceKey: string;
      readonly externalId?: string;
      readonly username?: string;
      readonly displayName?: string;
      readonly profileUrl?: string;
    }[];
    readonly score: number;
    readonly reasons: readonly string[];
  }[];
}

export interface CapabilitiesRequest {
  readonly includeStats?: boolean;
  readonly includeInternals?: boolean;
  readonly includeMappings?: boolean;
  readonly exclude?: RecordVisibilityExclusions;
}

export type QueryChannel = 'direct' | 'relay';

export interface QueryInstructionGuide {
  readonly pattern: string;
  readonly composeFrom: readonly string[];
  readonly rules: readonly string[];
  readonly examples: readonly {
    readonly label: string;
    readonly instruction: string;
  }[];
}

export interface SearchScoringGuide {
  readonly semantic: {
    readonly formula: string;
    readonly interpretation: string;
    readonly observedBands: string;
    readonly noRealHitHint: string;
  };
  readonly lexical: {
    readonly description: string;
    readonly matchKindTierScores: Readonly<Record<string, number>>;
    readonly pinThreshold: number;
  };
  readonly hybrid: {
    readonly description: string;
  };
}

export interface CapabilitiesResponse {
  readonly service: {
    readonly name: string;
    readonly description: string;
    readonly aliasNote: string;
  };
  readonly serverVersion: string;
  readonly schemaVersion: string;
  readonly features: {
    readonly semanticSearch: boolean;
    readonly lexicalSearch: boolean;
    readonly hybridSearch: boolean;
    readonly rerank: boolean;
    readonly locationSearch: boolean;
    readonly resources: boolean;
  };
  readonly sources: readonly {
    readonly sourceKey: string;
    readonly name: string;
    readonly categoryKey: string;
  }[];
  readonly recordTypeKeys: readonly string[];
  readonly relationTypeKeys: readonly string[];
  readonly defaults: {
    readonly search: {
      readonly mode: SearchMode;
      readonly topK: number;
      readonly maxTopK: number;
      readonly queryInstruction: string;
      readonly queryInstructionGuide: QueryInstructionGuide;
      readonly scoring: SearchScoringGuide;
      readonly pagingHint: string;
    };
    readonly get: {
      readonly textView: TextViewKey;
      readonly format: ReadFormat;
      readonly maxChars: number;
    };
  };
  readonly feedback: {
    readonly tool: 'log_feedback';
    readonly dogfoodingLogPath?: string;
    readonly note: string;
  };
  readonly access: {
    readonly channel: QueryChannel;
    readonly remoteExposurePolicy: 'applied' | 'not_applied';
  };
  readonly stats?: Record<string, unknown>;
  readonly internals?: {
    readonly chunkTypes: readonly {
      readonly chunkTypeKey: string;
      readonly profileKeys: readonly string[];
    }[];
    readonly viewMappings: readonly {
      readonly recordTypeKey: string;
      readonly views: {
        readonly canonical?: {
          readonly chunkTypeKey?: string;
          readonly profileKey?: string;
          readonly fallback: 'bodyText' | 'none';
        };
        readonly rendered?: {
          readonly chunkTypeKey?: string;
          readonly profileKey?: string;
          readonly fallback: 'bodyText' | 'none';
        };
        readonly agent?: {
          readonly derivedFrom: 'rendered' | 'canonical';
          readonly header: boolean;
        };
      };
    }[];
  };
}

export interface ExomemQueryServices {
  readonly capabilities: (request: CapabilitiesRequest) => Promise<CapabilitiesResponse>;
  readonly search: (request: SearchRequest) => Promise<SearchResponse>;
  readonly get: (request: GetRequest) => Promise<GetResponse>;
  readonly expand: (request: ExpandRequest) => Promise<ExpandResponse>;
  readonly listCollections: (
    request: ListCollectionsRequest,
  ) => Promise<ListCollectionsResponse>;
  readonly listRecords: (request: ListRecordsRequest) => Promise<ListRecordsResponse>;
  readonly resolvePerson: (request: ResolvePersonRequest) => Promise<ResolvePersonResponse>;
  readonly readAsset: (request: ReadAssetRequest) => Promise<ReadAssetResponse>;
}
