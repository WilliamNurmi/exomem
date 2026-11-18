export type EmbeddingInputKind = 'document' | 'query';

export interface EmbeddingQueryFormatOptions {
  readonly queryInstruction?: string;
}

export interface EmbeddingTextFormatter {
  readonly formatDocument: (text: string) => string;
  readonly formatQuery: (
    text: string,
    options?: EmbeddingQueryFormatOptions,
  ) => string;
}

export interface EmbeddingProviderCapabilities {
  readonly supportsBatching: boolean;
  readonly supportsQueryEmbedding: boolean;
  readonly expectedDimensions: number;
  readonly l2Normalized: boolean;
}

export interface EmbeddingProvider {
  readonly providerKey: string;
  readonly backendType: string;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly capabilities: EmbeddingProviderCapabilities;
  readonly formatter: EmbeddingTextFormatter;
  readonly embedBatch: (inputs: readonly string[]) => Promise<readonly (readonly number[])[]>;
}

export interface VectorizationRetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
}

export interface VectorizationRuntimeConfig {
  readonly batchSize: number;
  readonly concurrency: number;
  readonly retryPolicy: VectorizationRetryPolicy;
  readonly normalizeVectors: boolean;
}

export interface VectorizationRequest {
  readonly inputKind: EmbeddingInputKind;
  readonly texts: readonly string[];
  readonly queryInstruction?: string;
  readonly onProgress?: (completed: number, total: number) => void;
}

export interface VectorizationResult {
  readonly vectors: readonly (readonly number[])[];
  readonly modelKey: string;
  readonly dimensions: number;
  readonly providerKey: string;
  readonly backendType: string;
}

export interface VectorizationService {
  readonly provider: EmbeddingProvider;
  readonly config: VectorizationRuntimeConfig;
  readonly vectorize: (
    request: VectorizationRequest,
  ) => Promise<VectorizationResult>;
}

export interface RerankerResult {
  readonly itemIndex: number;
  readonly score: number;
}

export interface Reranker {
  readonly modelKey: string;
  readonly rerank: (
    query: string,
    documents: readonly string[],
  ) => Promise<readonly RerankerResult[]>;
}
