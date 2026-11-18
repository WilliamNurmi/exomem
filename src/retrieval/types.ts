export type SearchMode = 'interactive' | 'strict';

export interface SearchFilters {
  readonly sourceIds?: readonly string[];
  readonly sourceKeys?: readonly string[];
  readonly collectionIds?: readonly string[];
  readonly collectionExternalPaths?: readonly string[];
  readonly collectionExternalPathPrefixes?: readonly string[];
  readonly personIds?: readonly string[];
  readonly occurredAtStart?: Date;
  readonly occurredAtEnd?: Date;
  readonly recordTypeKeys?: readonly string[];
  readonly chunkTypeKeys?: readonly string[];
  readonly profileKeys?: readonly string[];
}

export interface SearchLimits {
  readonly perProfileCandidateLimit?: number;
  readonly candidateLimit?: number;
  readonly rerankLimit?: number;
  readonly resultLimit?: number;
}

export interface SearchQueryEmbedding {
  readonly vector: readonly number[];
  readonly modelKey: string;
  readonly dimensions: number;
}

export interface SearchRequest {
  readonly queryText: string;
  readonly queryInstruction?: string;
  readonly queryEmbedding?: SearchQueryEmbedding;
  readonly filters?: SearchFilters;
  readonly limits?: SearchLimits;
  readonly mode?: SearchMode;
}

export interface SearchCandidateProvenance {
  readonly recordId: string;
  readonly recordVersionId: string;
  readonly recordTypeKey: string;
  readonly occurredAt: Date | null;
  readonly authorPersonId: string | null;
  readonly source: {
    readonly id: string;
    readonly key: string;
  };
  readonly collection: {
    readonly id: string;
    readonly externalId: string | null;
    readonly externalPath: string | null;
    readonly title: string | null;
  } | null;
}

export interface SearchCandidate {
  readonly textChunkId: string;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly chunkIndex: number;
  readonly chunkText: string;
  readonly tokenCount: number | null;
  readonly charStart: number | null;
  readonly charEnd: number | null;
  readonly startMs: bigint | null;
  readonly endMs: bigint | null;
  readonly retrieval: {
    readonly distance: number;
    readonly modelKey: string;
    readonly dimensions: number;
  };
  readonly provenance: SearchCandidateProvenance;
}

export interface SearchResultScoreBreakdown {
  readonly retrievalRrfScore: number;
  readonly retrievalNormalizedScore: number;
  readonly rerankScore: number | null;
  readonly rerankNormalizedScore: number | null;
  readonly blendWeight: number;
  readonly blendedScore: number;
}

export interface SearchResult {
  readonly rank: number;
  readonly candidate: SearchCandidate;
  readonly scores: SearchResultScoreBreakdown;
}

export interface SearchResponse {
  readonly queryText: string;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly candidateCount: number;
  readonly rerankedCount: number;
  readonly timingsMs: {
    readonly embeddingMs: number;
    readonly candidateRetrievalMs: number;
    readonly rerankingMs: number;
    readonly totalMs: number;
  };
  readonly results: readonly SearchResult[];
}

export interface RerankRequest {
  readonly queryText: string;
  readonly documents: readonly string[];
}

export interface RerankResult {
  readonly documentIndex: number;
  readonly score: number;
}
