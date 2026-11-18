export type {
  SearchCandidate,
  SearchCandidateProvenance,
  SearchFilters,
  SearchLimits,
  SearchMode,
  SearchQueryEmbedding,
  SearchRequest,
  SearchResponse,
  SearchResult,
  SearchResultScoreBreakdown,
} from './types';
export { createPgVectorCandidateRetriever } from './pgvector-candidate-retriever';
export type {
  CandidateRetriever,
  PgVectorCandidateRetrievalRequest,
  PgVectorCandidateRetrieverConfig,
} from './pgvector-candidate-retriever';
export { toHalfvecLiteral } from './pgvector';
export type { VectorSearchMode, VectorSearchSettings } from './vector-search';
export { parseVectorSearchMode, resolveVectorSearchSettings } from './vector-search';
export { reciprocalRankFusion } from './fusion';
export type { RrfScoredCandidate } from './fusion';
export { computeLinearBlendWeight, minMaxNormalize } from './scoring';
export {
  createRerankedSearchService,
} from './search-orchestrator';
export type {
  RerankedSearchConfig,
  RerankedSearchService,
} from './search-orchestrator';
export {
  assembleChunkReadSections,
  assembleChunkReadText,
} from './chunk-read-view';
export type {
  ChunkReadSection,
} from './chunk-read-view';
export * as reranking from './reranking';
